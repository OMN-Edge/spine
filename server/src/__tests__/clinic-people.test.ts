import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import { SoftAuthenticator } from 'spine-core/testing/authenticator.js';
import { getAccountsStore } from 'spine-core/store/index.js';
import { buildTestApp, loginAs } from './helpers/app.js';
import { createTestUser, giveJob } from './helpers/seed.js';
import { pageKey, type PageKey } from './helpers/dpop.js';
import { sealedBody } from './helpers/sealed.js';
import { appKeys } from './helpers/app-keys.js';
import { resetMailer, type Mailer, type MailMessage } from '../mail/index.js';

/**
 * A clinic's people sign in inside the clinic's app, with a passkey or a password and no Spine account (docs/clinic-backbone.md, SECURITY.md M-62). Names and addresses are invented.
 */
const SITE = 'https://cabinet.example';
const b64 = (n: number) => randomBytes(n).toString('base64url');
const KDF = { alg: 'argon2id13', ops: 3, memKiB: 65536 };

describe('a clinic’s people sign in inside its app', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  let appId = '', otherApp = '', waiting = '';
  let sent: MailMessage[] = [];
  let down = false;
  const mailer: Mailer = { get enabled() { return true; }, async send(m) { if (down) throw new Error('mail is down'); sent.push(m); } };
  beforeEach(() => { sent = []; down = false; resetMailer(mailer); });

  beforeAll(async () => {
    app = await buildTestApp({ admin: { admins: () => new Set(['admin-cp@example.com']), secondStep: false } });
    for (const who of ['dev', 'desk']) await createTestUser(`${who}-cp@example.com`);
    await giveJob('desk-cp@example.com', { support: true }, false);
    const dev = await loginAs(app, 'dev-cp@example.com'), desk = await loginAs(app, 'desk-cp@example.com');
    const register = async (name: string, site: string, open = true) => {
      const id = (await app.inject({ method: 'POST', url: '/api/clinic-apps', headers: { cookie: dev }, payload: { name, contact: 'dev-cp@example.com', redirect_uris: [`${site}/back`], sign_key: appKeys().x, box_key: b64(32), confidential: true } })).json().app.id as string;
      if (open) await app.inject({ method: 'POST', url: `/api/admin/clinic-apps/${id}/decision`, headers: { cookie: desk }, payload: { decision: 'open' } });
      return id;
    };
    appId = await register('Cabinet Stejar', SITE); otherApp = await register('Cabinet Fag', 'https://fag.example'); waiting = await register('Cabinet Ulm', 'https://ulm.example', false);
  });
  afterAll(async () => { vi.useRealTimers(); resetMailer(); await app.close(); });

  let from = 0;
  const post = (key: PageKey, path: string, body: Record<string, unknown>, client = appId, ip = `10.44.${++from >> 8}.${from & 255}`) => {
    const url = `/api/backbone/people${path}`;
    return app.inject({ method: 'POST', url, headers: { dpop: key.proof('POST', url), origin: SITE, 'sec-fetch-site': 'cross-site', 'x-forwarded-for': ip }, payload: { client_id: client, ...body } });
  };
  const call = (key: PageKey, session: string, method: 'GET' | 'POST' | 'DELETE', path: string, payload?: Record<string, unknown>) => {
    const url = `/api/backbone/people${path}`;
    return app.inject({ method, url, headers: { authorization: `DPoP ${session}`, dpop: key.proof(method, url, session) }, ...(payload ? { payload } : {}) });
  };
  const codeIn = (m: MailMessage | undefined) => /\b(\d{6})\b/.exec(m?.subject ?? '')?.[1] ?? '';
  const phone = (site = SITE) => new SoftAuthenticator({ rpId: new URL(site).hostname, origin: site });
  const challenge = async (key: PageKey, what: string) => (await post(key, '/passkey-challenge', { for: what })).json().challenge as string;
  const passkey = async (key: PageKey, device: SoftAuthenticator, wrapped = b64(72)) => ({ kind: 'passkey', wrapped, name: 'Telefon', response: device.register(await challenge(key, 'register')) });
  const password = (auth = b64(32), wrapped = b64(72)) => ({ kind: 'password', wrapped, auth, kdf_salt: b64(16), kdf_params: KDF });
  const askCode = async (key: PageKey, email: string) => { const res = await post(key, '/codes', { email, language: 'ro' }); return { code_id: res.json().code_id as string, code: codeIn(sent.at(-1)) }; };
  /** Someone who begins with this way in. */
  const begin = async (email: string, way: (key: PageKey) => unknown, more: Record<string, unknown> = {}) => {
    const key = pageKey();
    const code = await askCode(key, email);
    const res = await post(key, '', { ...code, name: 'Ana Exemplu', language: 'ro', way: await way(key), ...more });
    return { key, res, body: res.json() };
  };

  it('begins with a code from the mail and a passkey, and signs in with it after, with the secret as the passkey sealed it', async () => {
    const device = phone(), wrapped = b64(72);
    const { key, res, body } = await begin('ana@cabinet.example', k => passkey(k, device, wrapped), { nonce: 'n-1' });
    expect(res.statusCode, res.body).toBe(200);
    expect(sent[0].subject).toContain('este codul tău pentru Cabinet Stejar');
    expect(sent[0].text).not.toContain('contul tău Spine');
    expect(body).toMatchObject({ person: { email: 'ana@cabinet.example', name: 'Ana Exemplu', secret_version: 2 }, wrapped });
    const claims = JSON.parse(Buffer.from(body.id_token.split('.')[1], 'base64url').toString());
    expect(claims).toMatchObject({ aud: appId, nonce: 'n-1', email: 'ana@cabinet.example' });
    // No account was made, and the app is told nothing that names the person elsewhere.
    expect(await getAccountsStore().users.findByEmail('ana@cabinet.example')).toBeFalsy();
    expect((await call(key, body.session, 'GET', '/me')).json().ways).toMatchObject([{ kind: 'passkey', name: 'Telefon' }]);

    const again = pageKey();
    const back = await post(again, '/sign-in/passkey', { response: device.assert(await challenge(again, 'sign-in')) });
    expect(back.statusCode, back.body).toBe(200);
    expect(back.json().wrapped).toBe(wrapped);
    expect(JSON.parse(Buffer.from(back.json().id_token.split('.')[1], 'base64url').toString()).sub).toBe(claims.sub);
    // A session is good with its own page's key alone.
    expect((await call(key, back.json().session, 'GET', '/me')).statusCode).toBe(401);
    expect((await call(again, back.json().session, 'POST', '/sign-out')).statusCode).toBe(200);
    expect((await call(again, back.json().session, 'GET', '/me')).statusCode).toBe(401);
  });

  it('refuses a passkey made elsewhere, for another page, without the person’s own yes, in another app, or sent twice', async () => {
    const device = phone();
    await begin('bogdan@cabinet.example', k => passkey(k, device));
    const attempt = async (make: (c: string) => unknown, client = appId) => { const k = pageKey(); return (await post(k, '/sign-in/passkey', { response: make(await challenge(k, 'sign-in')) }, client)).statusCode; };
    expect(await attempt(c => device.assert(c))).toBe(200);
    expect(await attempt(c => device.assert(c, { origin: 'https://cabinet-example.test' }))).toBe(401);
    expect(await attempt(c => device.assert(c, { userVerified: false }))).toBe(401);
    expect(await attempt(c => device.assert(c), otherApp)).toBe(401);
    expect(await attempt(() => device.assert(b64(56)))).toBe(401);
    const one = pageKey(), two = pageKey();
    const made = await challenge(one, 'sign-in');
    expect((await post(two, '/sign-in/passkey', { response: device.assert(made) })).statusCode).toBe(401);
    const answer = device.assert(await challenge(one, 'sign-in'));
    expect((await post(one, '/sign-in/passkey', { response: answer })).statusCode).toBe(200);
    expect((await post(one, '/sign-in/passkey', { response: answer })).statusCode).toBe(401);
    expect((await begin('carmen@cabinet.example', k => passkey(k, phone('https://fag.example')))).res.statusCode).toBe(400);
  });

  it('signs in with a password, and asks for a code from the mail on a browser it does not know', async () => {
    const auth = b64(32), wrapped = b64(72);
    const first = await begin('dan@cabinet.example', () => password(auth, wrapped));
    expect(first.res.statusCode, first.res.body).toBe(200);
    const email = 'dan@cabinet.example', key = pageKey();
    expect((await post(key, '/sign-in/password', { email, auth, browser: first.body.browser })).json().wrapped).toBe(wrapped);
    sent = [];
    expect((await post(key, '/sign-in/password', { email, auth: b64(32) })).json().code).toBe('password');
    expect(sent).toEqual([]); // a wrong password mails nobody
    const asked = await post(key, '/sign-in/password', { email, auth });
    expect([asked.statusCode, asked.json().code, asked.json().wrapped]).toEqual([403, 'code_needed', undefined]);
    const code_id = asked.json().code_id as string, code = codeIn(sent[0]);
    expect((await post(key, '/sign-in/password', { email, auth, code_id, code: code === '000000' ? '111111' : '000000' })).json().code).toBe('code');
    expect((await post(key, '/sign-in/password', { email, auth: b64(32), code_id, code })).json().code).toBe('password');
    const inside = await post(key, '/sign-in/password', { email, auth, code_id, code });
    expect(inside.statusCode, inside.body).toBe(200);
    expect(sent.at(-1)?.subject).toBe('O autentificare nouă în Cabinet Stejar');
    expect((await post(key, '/sign-in/password', { email, auth, code_id, code })).json().code).toBe('code');
    expect((await post(key, '/sign-in/password', { email, auth, browser: inside.json().browser })).statusCode).toBe(200);
  });

  it('does not say who is known: the same answers for an address nobody uses', async () => {
    await begin('elena@cabinet.example', () => password());
    const key = pageKey(), stranger = 'nimeni@cabinet.example';
    const salt = async (email: string) => (await post(key, '/kdf', { email })).json();
    expect(await salt(stranger)).toEqual(await salt(stranger));
    expect(Object.keys(await salt(stranger)).sort()).toEqual(Object.keys(await salt('elena@cabinet.example')).sort());
    const no = await post(key, '/sign-in/password', { email: stranger, auth: b64(32) }), wrong = await post(key, '/sign-in/password', { email: 'elena@cabinet.example', auth: b64(32) });
    expect([no.statusCode, no.json()]).toEqual([wrong.statusCode, wrong.json()]);
    expect(Object.keys((await post(key, '/codes', { email: stranger })).json())).toEqual(Object.keys((await post(key, '/codes', { email: 'elena@cabinet.example' })).json()));
  });

  it('stops a stranger guessing a password, and lets the person in meanwhile, from elsewhere and from a browser that is known', async () => {
    const auth = b64(32), email = 'florin@cabinet.example';
    const mine = await begin(email, () => password(auth));
    const key = pageKey();
    const guess = (ip: string, value = b64(32)) => post(key, '/sign-in/password', { email, auth: value }, appId, ip);
    for (let i = 0; i < 10; i++) expect((await guess('10.45.0.1')).statusCode).toBe(401);
    expect((await guess('10.45.0.1', auth)).statusCode).toBe(429);
    expect((await guess('10.45.0.2', auth)).json().code).toBe('code_needed');
    // From many addresses it is stopped for all of them, the browser that is known apart.
    for (let i = 0; i < 39; i++) expect((await guess(`10.45.1.${i}`)).statusCode).toBe(401);
    expect((await guess('10.45.2.1', auth)).statusCode).toBe(429);
    expect((await post(key, '/sign-in/password', { email, auth, browser: mine.body.browser })).statusCode).toBe(200);
  });

  it('begins again only when asked in so many words: every earlier way in, browser and session ends, and the person is told', async () => {
    const device = phone(), auth = b64(32), email = 'gabi@cabinet.example';
    const old = await begin(email, () => password(auth));
    const key = pageKey();
    const code = await askCode(key, email);
    const way = await passkey(key, device);
    const no = await post(key, '', { ...code, way });
    expect([no.statusCode, no.json().code]).toEqual([409, 'exists']);
    expect((await call(old.key, old.body.session, 'GET', '/me')).statusCode).toBe(200);
    const yes = await post(key, '', { ...code, way, again: true });
    expect(yes.statusCode, yes.body).toBe(200);
    expect(yes.json().person.secret_version).toBe(3);
    expect(sent.at(-1)?.subject).toBe('S-a schimbat felul în care te autentifici în Cabinet Stejar');
    expect((await call(old.key, old.body.session, 'GET', '/me')).statusCode).toBe(401);
    expect((await post(key, '/sign-in/password', { email, auth, browser: old.body.browser })).statusCode).toBe(401);
    // The code is spent.
    expect((await post(key, '', { ...code, way: password(), again: true })).json().code).toBe('code');
  });

  it('adds, changes and removes ways in for someone who signed in lately, never the last one, and tells them', async () => {
    const auth = b64(32), next = b64(32), email = 'horia@cabinet.example', device = phone();
    const { key, body } = await begin(email, () => password(auth));
    const other = pageKey();
    const elsewhere = (await post(other, '/sign-in/password', { email, auth, browser: body.browser })).json().session as string;
    const add = async (way: unknown) => call(key, body.session, 'POST', '/ways', { secret_version: 2, way });
    const made = (await call(key, body.session, 'POST', '/ways/challenge')).json().challenge as string;
    const added = await add({ kind: 'passkey', wrapped: b64(72), response: device.register(made) });
    expect(added.statusCode, added.body).toBe(200);
    // A new password takes the old one's place, and signs every other page out.
    const changed = await add(password(next));
    expect(changed.statusCode).toBe(200);
    expect((await call(other, elsewhere, 'GET', '/me')).statusCode).toBe(401);
    expect((await post(other, '/sign-in/password', { email, auth, browser: body.browser })).statusCode).toBe(401);
    // A browser known from before the change is not any more; the one the change was made in is.
    expect((await post(other, '/sign-in/password', { email, auth: next, browser: body.browser })).json().code).toBe('code_needed');
    expect((await post(other, '/sign-in/password', { email, auth: next, browser: changed.json().browser })).statusCode).toBe(200);
    const ways = (await call(key, body.session, 'GET', '/me')).json().ways as Array<{ id: string; kind: string }>;
    expect(ways.map(w => w.kind).sort()).toEqual(['passkey', 'password']);
    const pass = ways.find(w => w.kind === 'password')!.id;
    expect((await call(key, body.session, 'DELETE', `/ways/${pass}`)).statusCode).toBe(200);
    const last = await call(key, body.session, 'DELETE', `/ways/${added.json().way.id}`);
    expect([last.statusCode, last.json().code]).toEqual([409, 'last']);
    expect(sent.filter(m => m.subject.startsWith('S-a schimbat')).length).toBe(3);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 11 * 60_000 });
    try { expect((await add(password())).json().code).toBe('recent'); } finally { vi.useRealTimers(); }
  });

  it('takes a code five times at most, for its own app, and mails one address six an hour for one source and twelve for all', async () => {
    const key = pageKey(), email = 'ioana@cabinet.example';
    const { code_id, code } = await askCode(key, email);
    expect((await post(key, '', { code_id, code, name: 'I', way: password() }, otherApp)).json().code).toBe('code');
    const wrong = code === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) expect((await post(key, '', { code_id, code: wrong, name: 'I', way: password() })).json().code).toBe('code');
    expect((await post(key, '', { code_id, code, name: 'I', way: password() })).json().code).toBe('code');
    const ask = async (ip: string) => (await post(key, '/codes', { email }, appId, ip)).statusCode;
    for (let i = 0; i < 6; i++) expect(await ask('10.46.0.1')).toBe(200);
    expect(await ask('10.46.0.1')).toBe(429);
    for (let i = 0; i < 5; i++) expect(await ask(`10.46.1.${i}`)).toBe(200);
    expect(await ask('10.46.2.1')).toBe(429);
    down = true;
    expect((await post(key, '/codes', { email: 'jana@cabinet.example' })).json().code).toBe('code_not_sent');
  });

  it('keeps one of two beginnings at the same moment', async () => {
    const email = 'lia@cabinet.example';
    const two = await Promise.all([pageKey(), pageKey()].map(async key => ({ key, code: await askCode(key, email), way: await passkey(key, phone()) })));
    expect((await Promise.all(two.map(t => post(t.key, '', { ...t.code, name: 'Lia', way: t.way })))).map(r => r.statusCode).sort()).toEqual([200, 409]);
    expect(await getAccountsStore().clinicPeople.ways((await getAccountsStore().clinicPeople.byEmail(appId, email))!.id)).toHaveLength(1);
  });

  it('answers an open app alone, and only with a proof by the page’s key', async () => {
    const key = pageKey();
    expect((await post(key, '/codes', { email: 'x@cabinet.example' }, waiting)).statusCode).toBe(404);
    const bare = await app.inject({ method: 'POST', url: '/api/backbone/people/codes', payload: { client_id: appId, email: 'x@cabinet.example' } });
    expect([bare.statusCode, bare.json().code, bare.headers['access-control-allow-origin']]).toEqual([401, 'proof', '*']);
  });

  describe('someone who begins again, and how they come back or go', () => {
    type Who = { email: string; key: PageKey; session: string; member?: string };
    const bb = async (w: Who, method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, payload?: unknown) => {
      const url = `/api/backbone${path}`;
      return app.inject({ method, url, headers: { authorization: `DPoP ${w.session}`, dpop: w.key.proof(method, url, w.session) }, ...(payload === undefined ? {} : { payload: (await sealedBody(method, url, payload)) as Record<string, unknown> }) });
    };
    const person = async (name: string, more: Record<string, unknown> = {}): Promise<Who> => {
      const email = `${name}@suspendat.example`;
      const { key, body } = await begin(email, () => password(), more);
      return { email, key, session: body.session };
    };
    const feed = async () => (await getAccountsStore().apps.feed(appId, ['member_added', 'member_suspended', 'member_removed'], null, '2000-01-01T00:00:00.000Z', '2999-01-01T00:00:00.000Z', 200)).filter(e => e.ref === clinic);
    let clinic = '', file = '';
    let owner: Who, admin: Who, doctor: Who, desk: Who;
    const join = async (by: Who, w: Who, role: string) => {
      const code = (await bb(by, 'POST', `/clinics/${clinic}/invites`, { role })).json().code;
      w.member = (await bb(w, 'POST', '/invites/accept', { code, public_key: b64(32) })).json().me.id;
      expect((await bb(by, 'PUT', `/clinics/${clinic}/members/${w.member}/keys`, { version: 1, wrapped: b64(80) })).statusCode).toBe(200);
    };
    const back = (by: Who, member: string) => bb(by, 'POST', `/clinics/${clinic}/members/${member}/invite`, {});

    beforeAll(async () => {
      resetMailer(mailer);
      owner = await person('irina'); admin = await person('matei'); doctor = await person('nora'); desk = await person('paul');
      const made = (await bb(owner, 'POST', '/clinics', { name: 'Cabinet Suspendat', public_key: b64(32), wrapped: b64(80), recovery_key: b64(32), recovery_wrapped: b64(80) })).json();
      clinic = made.clinic.id; owner.member = made.member.id;
      await join(owner, admin, 'admin'); await join(owner, doctor, 'doctor'); await join(owner, desk, 'desk');
      file = (await bb(owner, 'POST', `/clinics/${clinic}/files`, { care_team: [doctor.member], keys: [owner, admin, doctor].map(w => ({ member_id: w.member, wrapped: b64(80) })), recovery_wrapped: b64(80) })).json().file.file_id;
      expect((await bb(doctor, 'GET', `/clinics/${clinic}/files/${file}`)).statusCode).toBe(200);
    });

    it('puts them out of their clinics, tells the app, the log and those who may let them in, and opens nothing by a mailbox alone', async () => {
      const member = doctor.member!;
      doctor = { ...(await person('nora', { again: true })), member };
      const list = (await bb(doctor, 'GET', '/clinics')).json();
      expect(list).toEqual({ clinics: [], waiting: [{ id: clinic, name: 'Cabinet Suspendat', member, role: 'doctor' }] });
      for (const [method, path, body] of [['GET', ''], ['GET', `/files/${file}`], ['PUT', '/me/key', { public_key: b64(32), wrapped: [] }], ['POST', '/files', { care_team: [], keys: [], recovery_wrapped: b64(80) }]] as const)
        expect((await bb(doctor, method, `/clinics/${clinic}${path}`, body)).statusCode, `${method} ${path}`).toBe(404);
      expect((await feed()).at(-1)).toMatchObject({ kind: 'member_suspended', detail: { role: 'doctor' } });
      expect((await bb(owner, 'GET', `/clinics/${clinic}/log`)).json().log.map((e: { action: string; member_id: string }) => `${e.action} ${e.member_id}`)).toContain(`suspended ${member}`);
      await vi.waitFor(() => expect(sent.filter(m => m.subject === 'Someone at a clinic waits to be let back in' || /așteaptă/.test(m.subject)).map(m => m.to).sort()).toEqual([owner.email, admin.email].sort()));
      // A colleague who does not run the clinic is not told they left: they are no longer among the members they see.
      expect((await bb(desk, 'GET', `/clinics/${clinic}`)).json().members.map((m: { id: string }) => m.id)).not.toContain(member);
    });

    it('lets them back in by a code for them alone, as the same member, with their care teams and no keys until someone seals them', async () => {
      const member = doctor.member!;
      expect((await back(desk, member)).statusCode).toBe(403);
      expect((await back(owner, admin.member!)).statusCode).toBe(404);
      const code = (await back(admin, member)).json().code;
      expect((await bb(await person('strain'), 'POST', '/invites/accept', { code, public_key: b64(32) })).statusCode).toBe(404);
      const pub = b64(32);
      expect((await bb(doctor, 'POST', '/invites/accept', { code, public_key: pub })).json().me).toMatchObject({ id: member, role: 'doctor' });
      expect((await bb(doctor, 'POST', '/invites/accept', { code, public_key: pub })).statusCode).toBe(404);
      const read = (await bb(doctor, 'GET', `/clinics/${clinic}`)).json();
      expect(read.keys).toEqual([]);
      expect((await bb(owner, 'GET', `/clinics/${clinic}`)).json().missing).toEqual([member]);
      expect((await bb(owner, 'GET', `/clinics/${clinic}/files/${file}`)).json()).toMatchObject({ missing: [member] });
      expect((await bb(admin, 'PUT', `/clinics/${clinic}/members/${member}/keys`, { version: 1, wrapped: b64(80) })).statusCode).toBe(200);
      expect((await bb(doctor, 'GET', `/clinics/${clinic}`)).json().keys).toHaveLength(1);
      expect((await feed()).at(-1)).toMatchObject({ kind: 'member_added', detail: { role: 'doctor' } });
    });

    it('deletes nothing while they are out, and puts out someone with no way in too', async () => {
      const member = doctor.member!;
      doctor = { ...(await person('nora', { again: true })), member };
      const no = await call(doctor.key, doctor.session, 'DELETE', '/me');
      expect([no.statusCode, no.json()]).toEqual([409, { error: expect.any(String), code: 'out', clinics: [{ id: clinic, name: 'Cabinet Suspendat' }] }]);
      expect((await getAccountsStore().backbone.members(clinic)).find(m => m.id === member)).toMatchObject({ state: 'suspended', role: 'doctor' });
      // Two codes made for them: only the last one works.
      const first = (await back(admin, member)).json().code, second = (await back(admin, member)).json().code;
      expect((await bb(doctor, 'POST', '/invites/accept', { code: first, public_key: b64(32) })).statusCode).toBe(404);
      expect((await bb(doctor, 'POST', '/invites/accept', { code: second, public_key: b64(32) })).statusCode).toBe(200);
      // A member with no way in, as two removals at once could leave: a code from the mail does not let them in as a first beginning would.
      const people = getAccountsStore().clinicPeople;
      const none = (await people.create({ id: b64(16), app_id: appId, email: 'sorin@suspendat.example', name: 'Sorin', language: null, created_at: new Date().toISOString() }))!;
      const code = (await bb(owner, 'POST', `/clinics/${clinic}/invites`, { role: 'desk' })).json().code;
      expect(await getAccountsStore().backbone.accept(none.id, createHash('sha256').update(code).digest('base64url'), { id: b64(16), public_key: b64(32), key_slot: b64(16), start_mark: b64(32) }, new Date().toISOString())).toMatchObject({ state: 'active' });
      expect((await bb(await person('sorin'), 'GET', '/clinics')).json()).toMatchObject({ clinics: [], waiting: [{ id: clinic }] });
    });

    it('puts nobody out for a passkey that is someone’s already', async () => {
      const key = pageKey(), code = await askCode(key, desk.email), taken = new SoftAuthenticator({ rpId: new URL(SITE).hostname, origin: SITE });
      const way = await passkey(key, taken);
      const people = getAccountsStore().clinicPeople, other = (await people.byEmail(appId, admin.email))!;
      expect(await people.addWay(other.id, other.secret_version, { id: way.response.id, kind: 'passkey', wrapped: 'x', name: '', public_key: 'pk', transports: null, auth_hash: null, kdf_salt: null, kdf_params: null, created_at: new Date().toISOString() })).toBe(true);
      expect((await post(key, '', { ...code, way, again: true })).json().code).toBe('changed');
      expect((await bb(desk, 'GET', `/clinics/${clinic}`)).statusCode).toBe(200);
    });

    it('changes the printed key, or the owner, only soon after a sign-in: a page left open does neither', async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 11 * 60_000 });
      try {
        expect((await bb(owner, 'PUT', `/clinics/${clinic}/recovery`, { recovery_key: b64(32), wrapped: [{ version: 1, wrapped: b64(80) }] })).json().code).toBe('recent');
        expect((await bb(owner, 'POST', `/clinics/${clinic}/owner`, { member_id: admin.member })).json().code).toBe('recent');
      } finally { vi.useRealTimers(); }
    });

    it('leaves an admin to the owner, and an owner to the printed key: nobody in the clinic lets those in', async () => {
      admin = { ...(await person('matei', { again: true })), member: admin.member };
      await vi.waitFor(() => expect(sent.filter(m => m.text.includes('Cabinet Suspendat')).map(m => m.to)).toEqual([owner.email]));
      const code = (await back(owner, admin.member!)).json().code;
      expect((await bb(admin, 'POST', '/invites/accept', { code, public_key: b64(32) })).statusCode).toBe(200);
      expect((await bb(owner, 'PUT', `/clinics/${clinic}/members/${admin.member}/keys`, { version: 1, wrapped: b64(80) })).statusCode).toBe(200);
      owner = { ...(await person('irina', { again: true })), member: owner.member };
      expect((await back(admin, owner.member!)).statusCode).toBe(404);
      // Out of it, they cannot delete it with themselves, whatever they say.
      expect((await call(owner.key, owner.session, 'DELETE', '/me', { delete_clinics: true })).json().code).toBe('owner_out');
      const attempt = (await bb(owner, 'POST', `/clinics/${clinic}/me/recovery`, {})).json();
      expect(attempt.recovery).toHaveLength(1);
      const wrong = await bb(owner, 'PUT', `/clinics/${clinic}/me/recovery`, { challenge: attempt.challenge, proof: b64(32), public_key: b64(32), key_slot: b64(16), start_mark: b64(32), wrapped: [{ version: 1, wrapped: b64(80) }] });
      expect(wrong.statusCode).toBeGreaterThanOrEqual(400);
      expect((await bb(owner, 'GET', `/clinics/${clinic}`)).statusCode).toBe(404);
    });

    it('lets a person delete how they sign in, soon after signing in, and keeps what others need', async () => {
      // The front desk: their place goes, the app and the clinic's log are told, and the same address begins as someone new.
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 11 * 60_000 });
      try { expect((await call(desk.key, desk.session, 'DELETE', '/me')).json().code).toBe('recent'); } finally { vi.useRealTimers(); }
      expect((await call(desk.key, desk.session, 'DELETE', '/me')).json()).toEqual({ ok: true });
      expect((await call(desk.key, desk.session, 'GET', '/me')).statusCode).toBe(401);
      expect((await feed()).at(-1)).toMatchObject({ kind: 'member_removed' });
      expect((await bb(admin, 'GET', `/clinics/${clinic}/log`)).json().log.map((e: { action: string }) => e.action)).toContain('person_deleted');
      expect((await bb(await person('paul'), 'GET', '/clinics')).json()).toEqual({ clinics: [], waiting: [] });
      // An owner whose clinic others work in hands it over first; one alone in theirs says it goes.
      const ana = await person('ana');
      const own = (await bb(ana, 'POST', '/clinics', { name: 'Cabinet Singur', public_key: b64(32), wrapped: b64(80), recovery_key: b64(32), recovery_wrapped: b64(80) })).json().clinic.id;
      const radu = await person('radu');
      const code = (await bb(ana, 'POST', `/clinics/${own}/invites`, { role: 'desk' })).json().code;
      const m = (await bb(radu, 'POST', '/invites/accept', { code, public_key: b64(32) })).json().me.id;
      expect((await call(ana.key, ana.session, 'DELETE', '/me', { delete_clinics: true })).json().code).toBe('owner');
      expect((await bb(ana, 'DELETE', `/clinics/${own}/members/${m}`)).statusCode).toBe(200);
      expect((await call(ana.key, ana.session, 'DELETE', '/me')).json()).toMatchObject({ code: 'delete_clinics', clinics: [{ id: own }] });
      expect((await call(ana.key, ana.session, 'DELETE', '/me', { delete_clinics: true })).json()).toEqual({ ok: true });
      expect(await getAccountsStore().backbone.clinicById(own)).toBeFalsy();
    });
  });
});
