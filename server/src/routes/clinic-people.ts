import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { verifyAuthenticationResponse, verifyRegistrationResponse } from '@simplewebauthn/server';
import type { AuthenticationResponseJSON, AuthenticatorTransport, RegistrationResponseJSON } from '@simplewebauthn/server';
import { INTERFACE_LANGUAGES } from 'spine-core/languages.js';
import { getAccountsStore } from 'spine-core/store/index.js';
import type { ClinicAppRecord, ClinicPerson, ClinicWay, NewClinicWay } from 'spine-core/store/types.js';
import { issuer } from '../apps/assertion.js';
import { pathOf, proofKey } from '../apps/dpop.js';
import { hashOf, signerFrom, subjectFor } from '../apps/tokens.js';
import { countUse } from '../apps/usage.js';
import { browserKnown, browserMark, newChallenge, takeChallenge } from '../backbone/challenge.js';
import { discardUpload, erasePerson } from '../backbone/erase.js';
import { clinicsClaim, tellMember } from '../backbone/members.js';
import { tellWaits } from '../backbone/notify.js';
import { isRecent, personSession, RECENT, type PersonSession } from '../backbone/session.js';
import { personCodeMail, wayChangeMail, type CodePurpose, type WayChange } from '../backbone/people-mail.js';
import { emailCodeMatches, hashEmailCode, hashPassword, isPlausibleEmail, mailAfter, newEmailCode, normaliseEmail, verifyAgainstDummy, verifyPassword } from '../identity/index.js';
import { getMailer } from '../mail/index.js';
import { reasonOf } from '../failure.js';
import { windowCounter, type WindowLimit } from '../rate-limit.js';
import { AUTH_VALUE, DEFAULT_KDF, parseKdfParams, pretendSalt, sealed } from '../vault-keys.js';

/**
 * How a clinic's people sign in, inside the clinic's app and with no Spine account (docs/clinic-backbone.md, SECURITY.md **M-62**). The app's page calls these itself, each call proved by
 * the key it made for the visit (DPoP), and Spine answers that page and nobody else: the app's server is given an ID token that says who signed in, never a session.
 *
 * A person is proved by a passkey made for the app's own address, or by a password's derived value (the password stays in the page) with a code from the mail on a browser not seen before.
 * Each way in also seals the person's secret, which their clinic keys are made from and this server cannot open. A code from the mail alone opens nothing: it lets a person begin, or
 * begin again with a new secret, and whoever begins again is let back into each clinic by its people.
 */
const APP_ID = /^[A-Za-z0-9_-]{22}$/;
const MINUTE = 60_000;
const SESSION_MS = 12 * 3_600_000;
const CODE_MS = 10 * MINUTE;
const CODE_TRIES = 5;
const MAX_WAYS = 10;
const TOKEN_S = 600;
/**
 * Codes mailed to one address, whichever app asks: from one source, and from all. Passwords tried for one person: on browsers it knows, from one other source, and from all others. So one
 * stranger's tries do not use up the person's own; one with many addresses could, and then the person waits, or signs in with a passkey or on a browser that is known. The code for a new
 * browser is counted apart (by the person, `CODES`), since only the right password asks for it.
 */
const CODES: WindowLimit = { max: 6, windowMs: 60 * MINUTE };
const CODES_IN_ALL: WindowLimit = { max: 12, windowMs: 60 * MINUTE };
const PASSWORDS: WindowLimit = { max: 10, windowMs: 15 * MINUTE };
const PASSWORDS_IN_ALL: WindowLimit = { max: 50, windowMs: 15 * MINUTE };

const openToApps = (reply: FastifyReply) => reply.header('Access-Control-Allow-Origin', '*').header('Access-Control-Allow-Headers', 'Authorization, DPoP, Content-Type').header('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS').header('Cache-Control', 'no-store');
const clean = (v: unknown, most: number): string => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, most) : '');
const wayOut = (w: ClinicWay) => ({ id: w.id, kind: w.kind, name: w.name, created_at: w.created_at, last_used_at: w.last_used_at });

declare module 'fastify' {
  interface FastifyRequest { clinicPage?: { app: ClinicAppRecord; jkt: string }; clinicPerson?: PersonSession }
}

type Body = Record<string, unknown>;

export async function clinicPeopleRoutes(app: FastifyInstance, opts: { secret: string }) {
  const store = () => getAccountsStore();
  const signer = signerFrom(opts.secret);
  const codesSent = windowCounter('clinic person codes');
  const passwordsTried = windowCounter('clinic person passwords');
  const perSource = { config: { rateLimit: { max: 60, timeWindow: '10 minutes' } } };

  app.addHook('onRequest', async (_req, reply) => { openToApps(reply); });
  app.options('/api/backbone/people/*', async (_req, reply) => reply.status(204).send());

  const invalid = (reply: FastifyReply, error: string) => reply.status(400).send({ error, code: 'invalid' });

  /** A call before anyone is signed in: an open app, and a proof by the page's key. */
  const page = async (req: FastifyRequest, reply: FastifyReply) => {
    const id = (req.body as Body | undefined)?.client_id;
    const a = typeof id === 'string' && APP_ID.test(id) ? await store().apps.byId(id) : null;
    if (!a || a.state !== 'open') return reply.status(404).send({ error: 'no such app', code: 'app' });
    const jkt = await proofKey(req.headers.dpop, req.method, pathOf(req));
    if (!jkt) return reply.status(401).send({ error: 'a proof by the page’s key (DPoP)', code: 'proof' });
    req.clinicPage = { app: a, jkt };
  };
  /** A call of someone signed in, proved by the key their session was made with. */
  const signedIn = async (req: FastifyRequest, reply: FastifyReply) => {
    const s = await personSession(req);
    if (!s) return reply.status(401).send({ error: 'sign in again', code: 'session' });
    req.clinicPerson = s;
  };
  const recent = async (req: FastifyRequest, reply: FastifyReply) => {
    if (!isRecent(req.clinicPerson!.signedInAt)) return reply.status(403).send(RECENT);
  };

  /** Where the app's pages are: a passkey made for any other address is refused. */
  const addressesOf = (a: ClinicAppRecord) => {
    const origins = [...new Set(a.redirect_uris.map(u => new URL(u).origin))];
    return { expectedOrigin: origins, expectedRPID: [...new Set(origins.map(o => new URL(o).hostname))] };
  };
  const recipient = (p: Pick<ClinicPerson, 'email' | 'name' | 'language'>) => ({ email: p.email, language: p.language, display_name: p.name });
  const tell = (p: ClinicPerson, a: ClinicAppRecord, what: WayChange) => mailAfter(p.id, wayChangeMail(recipient(p), a.name, what, new Date().toISOString()), 'clinic person sign-in change');

  const codeKey = (appId: string, email: string, purpose: string) => `clinic:${appId}:${email}:${purpose}`;
  /** Keeps and mails a code; its id, or null where the mail did not go. */
  const sendCode = async (req: FastifyRequest, a: ClinicAppRecord, to: { email: string; language: string | null; name?: string }, purpose: CodePurpose): Promise<string | null> => {
    const code = newEmailCode(), id = randomBytes(16).toString('base64url'), now = Date.now();
    await store().clinicPeople.putCode({ id, app_id: a.id, email: to.email, purpose, code_hash: hashEmailCode(codeKey(a.id, to.email, purpose), code), expires_at: new Date(now + CODE_MS).toISOString(), created_at: new Date(now).toISOString() });
    try {
      await getMailer().send(personCodeMail({ email: to.email, language: to.language, display_name: to.name ?? null }, a.name, code, purpose));
      return id;
    } catch (err) {
      req.log.error({ err: reasonOf(err) }, 'could not send a clinic person their code');
      return null;
    }
  };
  /** The address a code proves, for this app and purpose; the code is not spent. */
  const provedBy = async (a: ClinicAppRecord, id: unknown, typed: unknown, purpose: CodePurpose): Promise<string | null> => {
    if (typeof id !== 'string' || typeof typed !== 'string') return null;
    const c = await store().clinicPeople.tryCode(a.id, id, CODE_TRIES, new Date().toISOString());
    return c && c.purpose === purpose && emailCodeMatches(codeKey(a.id, c.email, purpose), typed, c.code_hash) ? c.email : null;
  };
  const CODE_WRONG = { error: 'that code is not right, or it ended: ask for a new one', code: 'code' };

  /** A way in as the page sends it, checked; or what is wrong with it. */
  const wayFrom = async (v: unknown, a: ClinicAppRecord, jkt: string): Promise<NewClinicWay | string> => {
    const w = (v && typeof v === 'object' ? v : {}) as Body;
    // 32 bytes sealed: nonce 24 + 32 + tag 16 = 72 bytes = 96 characters.
    if (!sealed(w.wrapped, 96, 96)) return 'wrapped: your secret, sealed by this way in';
    const wrapped = w.wrapped, created_at = new Date().toISOString();
    if (w.kind === 'password') {
      const params = parseKdfParams(w.kdf_params);
      if (typeof w.auth !== 'string' || !AUTH_VALUE.test(w.auth) || !sealed(w.kdf_salt, 22, 22) || !params) return 'auth, kdf_salt and kdf_params: what the page made from the password, never the password';
      return { id: randomBytes(16).toString('base64url'), kind: 'password', wrapped, name: '', public_key: null, transports: null, auth_hash: await hashPassword(w.auth), kdf_salt: w.kdf_salt, kdf_params: JSON.stringify(params), created_at };
    }
    if (w.kind !== 'passkey' || !w.response || typeof w.response !== 'object') return 'kind: passkey or password';
    try {
      const done = await verifyRegistrationResponse({ response: w.response as RegistrationResponseJSON, expectedChallenge: c => takeChallenge(c, a.id, 'register', jkt), ...addressesOf(a), requireUserVerification: true });
      if (!done.verified || !done.registrationInfo) return 'this passkey could not be verified';
      const { credential } = done.registrationInfo;
      return { id: credential.id, kind: 'passkey', wrapped, name: clean(w.name, 60) || 'Passkey', public_key: Buffer.from(credential.publicKey).toString('base64url'), counter: credential.counter, transports: (credential.transports as string[] | undefined) ?? null, auth_hash: null, kdf_salt: null, kdf_params: null, created_at };
    } catch { return 'this passkey could not be verified'; }
  };

  /** What a sign-in gives the page: its session, the secret as this way in seals it, and an ID token for the app's server. */
  const welcome = async (req: FastifyRequest, reply: FastifyReply, person: ClinicPerson, way: { id: string; wrapped: string; created_at: string }, more: Body = {}) => {
    const { app: a, jkt } = req.clinicPage!;
    const value = randomBytes(32).toString('base64url'), now = Date.now(), expires_at = new Date(now + SESSION_MS).toISOString();
    const kept = await store().clinicPeople.putSession({ token_hash: hashOf(value), person_id: person.id, secret_version: person.secret_version, jkt, expires_at, created_at: new Date(now).toISOString(), way_id: way.id, way_at: way.created_at });
    if (!kept) return reply.status(401).send({ error: 'how you sign in changed meanwhile: sign in again', code: 'changed' });
    await countUse(req.log, a.id, { sign_ins: 1 }, person.id);
    const nonce = (req.body as Body).nonce, iat = Math.floor(now / 1000);
    const id_token = signer.sign({ iss: issuer(), sub: subjectFor(opts.secret, a.id, person.id), aud: a.id, iat, exp: iat + TOKEN_S, ...(typeof nonce === 'string' && nonce.length <= 200 ? { nonce } : {}), email: person.email, email_verified: true, name: person.name, spine_clinics: await clinicsClaim(person.id) });
    return reply.send({ session: value, expires_at, id_token, person: { email: person.email, name: person.name, secret_version: person.secret_version }, way: way.id, wrapped: way.wrapped, ...more });
  };

  /**
   * Puts the person out of every clinic they are in, and tells each clinic's log, its people who may let them back in, and the app. What they were sending ends. Told at once and not at the
   * end of the beginning that asked for it: one that fails after this has put them out all the same.
   */
  const putOut = async (req: FastifyRequest, personId: string) => {
    const out = await store().backbone.suspend(personId);
    if (out.length) for (const u of await store().backbone.uploadsBy(personId)) await discardUpload(u, 'ended');
    for (const o of out) {
      const b = store().backbone;
      await b.log({ id: randomUUID(), clinic_id: o.clinic_id, member_id: o.member_id, action: 'suspended', target_id: o.member_id, file_id: null, record_id: null, at: new Date().toISOString() });
      const clinic = await b.clinicById(o.clinic_id), member = (await b.members(o.clinic_id)).find(m => m.id === o.member_id);
      if (clinic && member) await tellMember(req.log, 'member_suspended', clinic, member);
      await tellWaits(req.log, o.clinic_id, o.member_id);
    }
  };

  // ---- Beginning, and beginning again ----

  // The answer is the same whoever the address is, and the code says nothing of whether they are known here.
  app.post<{ Body: Body }>('/api/backbone/people/codes', { preHandler: page, config: { rateLimit: { max: 20, timeWindow: '10 minutes' } } }, async (req, reply) => {
    const email = typeof req.body.email === 'string' ? normaliseEmail(req.body.email) : '';
    if (!email || email.length > 254 || !isPlausibleEmail(email)) return invalid(reply, 'email');
    const language = INTERFACE_LANGUAGES.find(l => l === req.body.language) ?? null;
    const address = createHash('sha256').update(email).digest('hex');
    if (await codesSent.over(`${address}:${req.ip}`, CODES) || await codesSent.over(address, CODES_IN_ALL)) return reply.status(429).send({ error: 'too many codes for this address, try again later', code: 'rate_limited' });
    const id = await sendCode(req, req.clinicPage!.app, { email, language }, 'setup');
    return id ? reply.send({ code_id: id }) : reply.status(503).send({ error: 'could not send the code, try again', code: 'code_not_sent' });
  });

  app.post<{ Body: Body }>('/api/backbone/people/passkey-challenge', { preHandler: page, ...perSource }, async (req, reply) => {
    const what = req.body.for;
    if (what !== 'register' && what !== 'sign-in') return invalid(reply, 'for: register or sign-in');
    const { app: a, jkt } = req.clinicPage!;
    return reply.send({ challenge: newChallenge(a.id, what, jkt) });
  });

  // The first way in, with a code from the mail. For someone known already it is a new beginning, which the page must ask for in so many words (`again`): every way they had ends.
  app.post<{ Body: Body }>('/api/backbone/people', { preHandler: page, ...perSource }, async (req, reply) => {
    const { app: a, jkt } = req.clinicPage!;
    const people = store().clinicPeople;
    const email = await provedBy(a, req.body.code_id, req.body.code, 'setup');
    if (!email) return reply.status(401).send(CODE_WRONG);
    const known = await people.byEmail(a.id, email);
    const had = known ? (await people.ways(known.id)).length : 0;
    if (had > 0 && req.body.again !== true) return reply.status(409).send({ error: 'you sign in to this app already: sign in, or begin again and be let back in by your clinic', code: 'exists' });
    const name = clean(req.body.name, 120);
    if (!known && !name) return invalid(reply, 'name');
    const way = await wayFrom(req.body.way, a, jkt);
    if (typeof way === 'string') return invalid(reply, way);
    const CHANGED = { error: 'this passkey is used already, or you began somewhere else meanwhile', code: 'changed' };
    // Said before anything ends: a passkey that is someone's cannot be another's, and asking for it puts nobody out of a clinic.
    if (await people.wayTaken(way.id)) return reply.status(409).send(CHANGED);
    if (!(await people.spendCode(req.body.code_id as string))) return reply.status(401).send(CODE_WRONG);
    const language = INTERFACE_LANGUAGES.find(l => l === req.body.language) ?? null;
    const fresh = known ? null : await people.create({ id: randomBytes(16).toString('base64url'), app_id: a.id, email, name, language, created_at: new Date().toISOString() });
    // Nobody when the page looked, and someone by now: another beginning at the same moment has it.
    const person = known ?? fresh;
    if (!person) return reply.status(409).send(CHANGED);
    // Anyone but someone made just now is out of every clinic before the new way in works, however many ways they had, and again after for a clinic joined meanwhile: a stop between the two
    // leaves them out, never in with a mailbox alone.
    if (!fresh) await putOut(req, person.id);
    // The first way in starts a secret as any other does, so of two beginnings at the same moment one is refused.
    if (!(await people.startAgain(person.id, person.secret_version, way))) return reply.status(409).send(CHANGED);
    if (!fresh) {
      await putOut(req, person.id);
      await people.endSessions(person.id);
      if (had) tell(person, a, 'started_again');
    }
    const now = (await people.byId(person.id))!;
    return welcome(req, reply, now, way, way.kind === 'password' ? { browser: browserMark(now.id, now.secret_version, way.created_at) } : {});
  });

  // ---- Signing in ----

  app.post<{ Body: Body }>('/api/backbone/people/sign-in/passkey', { preHandler: page, ...perSource }, async (req, reply) => {
    const { app: a, jkt } = req.clinicPage!;
    const response = req.body.response as AuthenticationResponseJSON | undefined;
    const refused = () => reply.status(401).send({ error: 'this passkey could not be used', code: 'passkey' });
    const way = response && typeof response === 'object' && typeof response.id === 'string' ? await store().clinicPeople.passkey(a.id, response.id) : null;
    if (!way) return refused();
    let counter: number;
    try {
      const done = await verifyAuthenticationResponse({
        response: response!, expectedChallenge: c => takeChallenge(c, a.id, 'sign-in', jkt), ...addressesOf(a), requireUserVerification: true,
        credential: { id: way.id, publicKey: Buffer.from(way.public_key!, 'base64url'), counter: way.counter, transports: (way.transports ?? undefined) as AuthenticatorTransport[] | undefined },
      });
      if (!done.verified) return refused();
      counter = done.authenticationInfo.newCounter;
    } catch { return refused(); }
    const person = await store().clinicPeople.byId(way.person_id);
    if (!person || person.secret_version !== way.secret_version) return refused();
    await store().clinicPeople.touchWay(person.id, way.id, counter, new Date().toISOString());
    return welcome(req, reply, person, way);
  });

  // What the page needs to make the password's value; an address nobody signs in with a password at gets an answer made from it, the same each time.
  app.post<{ Body: Body }>('/api/backbone/people/kdf', { preHandler: page, config: { rateLimit: { max: 30, timeWindow: '10 minutes' } } }, async (req, reply) => {
    const email = typeof req.body.email === 'string' ? normaliseEmail(req.body.email) : '';
    if (!email || email.length > 254) return invalid(reply, 'email');
    const a = req.clinicPage!.app;
    const person = await store().clinicPeople.byEmail(a.id, email);
    const way = person ? (await store().clinicPeople.ways(person.id)).find(w => w.kind === 'password') : undefined;
    return reply.send({ salt: way?.kdf_salt ?? pretendSalt(`clinic:${a.id}:${email}`), params: way ? parseKdfParams(way.kdf_params) : DEFAULT_KDF });
  });

  app.post<{ Body: Body }>('/api/backbone/people/sign-in/password', { preHandler: page, ...perSource }, async (req, reply) => {
    const { app: a } = req.clinicPage!;
    const { auth, browser, code_id: codeId, code } = req.body;
    const email = typeof req.body.email === 'string' ? normaliseEmail(req.body.email) : '';
    if (!email || email.length > 254 || typeof auth !== 'string' || !AUTH_VALUE.test(auth)) return invalid(reply, 'email and auth');
    const people = store().clinicPeople;
    const person = await people.byEmail(a.id, email);
    const way = person ? (await people.ways(person.id)).find(w => w.kind === 'password') : undefined;
    const known = !!person && !!way && browserKnown(browser, person.id, person.secret_version, way.created_at), whom = hashOf(`${a.id}\n${email}`);
    if (known ? await passwordsTried.over(`known:${whom}`, PASSWORDS) : await passwordsTried.over(`new:${whom}:${req.ip}`, PASSWORDS) || await passwordsTried.over(`new:${whom}`, PASSWORDS_IN_ALL)) return reply.status(429).send({ error: 'too many tries, wait a quarter of an hour', code: 'rate_limited' });
    if (!person || !way || !way.auth_hash) { await verifyAgainstDummy(auth); return reply.status(401).send({ error: 'the address or the password is not right', code: 'password' }); }
    if (!(await verifyPassword(way.auth_hash, auth))) return reply.status(401).send({ error: 'the address or the password is not right', code: 'password' });
    if (!known) {
      if (codeId === undefined) {
        if (await codesSent.over(`device:${person.id}`, CODES)) return reply.status(429).send({ error: 'too many codes for this address, try again later', code: 'rate_limited' });
        const id = await sendCode(req, a, person, 'device');
        return id ? reply.status(403).send({ error: 'type the code mailed to you: this browser is new here', code: 'code_needed', code_id: id }) : reply.status(503).send({ error: 'could not send the code, try again', code: 'code_not_sent' });
      }
      if ((await provedBy(a, codeId, code, 'device')) !== email || !(await people.spendCode(codeId as string))) return reply.status(401).send(CODE_WRONG);
      tell(person, a, 'new_browser');
    }
    await people.touchWay(person.id, way.id, 0, new Date().toISOString());
    return welcome(req, reply, person, way, { browser: browserMark(person.id, person.secret_version, way.created_at) });
  });

  // ---- Signed in ----

  app.get('/api/backbone/people/me', { onRequest: signedIn, ...perSource }, async (req, reply) => {
    const { person } = req.clinicPerson!;
    return reply.send({ person: { email: person.email, name: person.name, secret_version: person.secret_version }, ways: (await store().clinicPeople.ways(person.id)).map(wayOut) });
  });

  app.post('/api/backbone/people/sign-out', { onRequest: signedIn, ...perSource }, async (req, reply) => {
    await store().clinicPeople.endSession(req.clinicPerson!.tokenHash);
    return reply.send({ ok: true });
  });

  app.post('/api/backbone/people/ways/challenge', { onRequest: signedIn, ...perSource }, async (req, reply) =>
    reply.send({ challenge: newChallenge(req.clinicPerson!.app.id, 'register', req.clinicPerson!.jkt) }));

  // Another way in, sealing the same secret, so no clinic's key changes. A password given by someone who has one takes its place.
  app.post<{ Body: Body }>('/api/backbone/people/ways', { onRequest: [signedIn, recent], ...perSource }, async (req, reply) => {
    const { person, app: a, jkt, tokenHash } = req.clinicPerson!;
    const people = store().clinicPeople;
    if (req.body?.secret_version !== person.secret_version) return reply.status(409).send({ error: 'you began again somewhere else: sign in again', code: 'changed' });
    const ways = await people.ways(person.id);
    const way = await wayFrom(req.body.way, a, jkt);
    if (typeof way === 'string') return invalid(reply, way);
    const replaces = way.kind === 'password' && ways.some(w => w.kind === 'password');
    if (!replaces && ways.length >= MAX_WAYS) return reply.status(409).send({ error: `${MAX_WAYS} ways in at most`, code: 'too_many' });
    if (!(replaces ? await people.changePassword(person.id, person.secret_version, way) : await people.addWay(person.id, person.secret_version, way))) return reply.status(409).send({ error: 'this passkey is used already, or you began again somewhere else', code: 'changed' });
    if (way.kind === 'password') await people.endSessions(person.id, tokenHash);
    tell(person, a, way.kind === 'password' ? 'password_set' : 'passkey_added');
    return reply.send({ way: wayOut((await people.ways(person.id)).find(w => w.kind === way.kind && (way.kind === 'password' || w.id === way.id))!), ...(way.kind === 'password' ? { browser: browserMark(person.id, person.secret_version, way.created_at) } : {}) });
  });

  app.delete<{ Params: { id: string } }>('/api/backbone/people/ways/:id', { onRequest: [signedIn, recent], ...perSource }, async (req, reply) => {
    const { person, app: a, tokenHash } = req.clinicPerson!;
    const people = store().clinicPeople;
    const way = (await people.ways(person.id)).find(w => w.id === req.params.id);
    if (!way) return reply.status(404).send({ error: 'no such way in', code: 'not_found' });
    if (!(await people.removeWay(person.id, way.id))) return reply.status(409).send({ error: 'it is the only way you sign in: add another first', code: 'last' });
    await people.endSessions(person.id, tokenHash);
    tell(person, a, way.kind === 'password' ? 'password_removed' : 'passkey_removed');
    return reply.send({ ok: true });
  });

  // Deleting how they sign in, with their places at clinics; what they wrote stays the clinic's. A clinic of theirs is handed to someone first, or goes with its records when nobody else is
  // in it and they say so (`delete_clinics`). Nothing goes while they are out of a clinic: a mailbox alone deletes nothing. The clinic lets them back in first, or removes them.
  app.delete<{ Body: Body | undefined }>('/api/backbone/people/me', { onRequest: [signedIn, recent], ...perSource }, async (req, reply) => {
    const { person, app: a } = req.clinicPerson!;
    const places = await store().backbone.clinicsOf(person.id, true), owned = places.filter(x => x.member.role === 'owner'), out = places.filter(x => x.member.state !== 'active');
    if (owned.some(x => x.member.state !== 'active')) return reply.status(409).send({ error: 'you own a clinic you are out of: open it with its printed recovery key first', code: 'owner_out' });
    if (out.length) return reply.status(409).send({ error: 'you wait to be let back in to a clinic: it lets you in, or removes you, first', code: 'out', clinics: out.map(x => ({ id: x.clinic.id, name: x.clinic.name })) });
    for (const x of owned) {
      if ((await store().backbone.members(x.clinic.id)).some(m => m.state !== 'removed' && m.id !== x.member.id)) return reply.status(409).send({ error: 'you own a clinic others work in: hand it to an admin first', code: 'owner' });
    }
    if (owned.length && req.body?.delete_clinics !== true) return reply.status(409).send({ error: 'your clinics have nobody else, and go with every record in them: say delete_clinics', code: 'delete_clinics', clinics: owned.map(x => ({ id: x.clinic.id, name: x.clinic.name })) });
    await erasePerson(person.id);
    tell(person, a, 'deleted');
    return reply.send({ ok: true });
  });
}
