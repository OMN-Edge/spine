import type { FastifyInstance, FastifyReply } from 'fastify';
import { randomBytes, randomUUID } from 'node:crypto';
import { parse as parseQuery } from 'node:querystring';
import { getAccountsStore } from 'spine-core/store/index.js';
import { discardStudiesOfApp, endInbox } from '../inbox-studies.js';
import { giveApp } from '../apps/give.js';
import { requireAuth, requireRecentAuth, sessionUser } from 'spine-core/routes/middleware.js';
import { APP_ALERT_KINDS, APP_FEED_KINDS, APP_LOG_KINDS, APP_MEMBER_KINDS, type AppGrantRecord, type ClinicAppDetails, type ClinicAppFields, type ClinicAppRecord } from 'spine-core/store/types.js';
import { mailAfter, secondFactorMethod, securityChangeMail } from '../identity/index.js';
import { publicUrl } from 'spine-core/config.js';
import { needs, type Doors } from '../staff/jobs.js';
import { adminEmails, historyEnds, inboxLimits } from '../config.js';
import { hashOf, pkceMatches, sameHash, signerFrom, subjectFor, type Signer } from '../apps/tokens.js';
import { appOfAssertion, issuer } from '../apps/assertion.js';
import { noteApp } from '../apps/events.js';
import { pathOf, proofKey } from '../apps/dpop.js';
import { clinicsClaim } from '../backbone/members.js';
import { inboxFields, OPEN_INBOXES_LIMIT } from './inboxes.js';
import { certificateNow } from './deposits.js';
import { stopsAt } from '../billing/clinics.js';
import { countUse, monthOf, usageSince } from '../apps/usage.js';
import { windowCounter } from '../rate-limit.js';

/**
 * "Sign in with Spine" and the clinic apps registered for it (docs/integrations.md, SECURITY.md **M-61**). An account registers an app (its name, the
 * addresses it may send a person back to, its Ed25519 signing key and X25519 box key); a person with the support job opens it. A person then signs in
 * to the app with Spine: the app sends them to Spine's consent page with PKCE (S256) and an exact return address; the person ticks what the app may
 * have; their device seals what only it can read (their name, their health summary, the address of an inbox for visits) to the app's box key, and
 * Spine answers the app a one-time code, which the app exchanges for an ID token (EdDSA) with that sealed part beside it. The server never reads the
 * sealed part. A person ends what they allowed at any time, and the inbox made for it ends with it.
 */
export const SCOPES = ['openid', 'email', 'profile', 'health', 'visits', 'links', 'practice', 'clinic'] as const;
/** What a code can be made for with no window, within what the person allowed: nothing here needs the device to seal anything. */
const SILENT_SCOPES: readonly Scope[] = ['openid', 'email'];
/** What a patient allows an app: never in the same sign-in as `clinic`, a person of the clinic's. */
const PATIENT_SCOPES: readonly Scope[] = ['health', 'visits', 'links'];
type Scope = typeof SCOPES[number];
const APP_ID = /^[A-Za-z0-9_-]{22}$/;
/** A backbone clinic's id, as `routes/backbone.ts` takes it. */
const CLINIC_ID = /^[A-Za-z0-9_-]{16,64}$/;
const KEY = /^[A-Za-z0-9_-]{43}$/;
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const SLUG = /^[a-z0-9]{10}$/;
const SEALED_BYTES = 64_000;
/**
 * The key for an app's copies of a person's chart, as their device seals it to the key the app's page made for the sign-in (`crypto_box_seal` of 32 bytes,
 * in base64url): exactly this long, so nothing else rides in its place (docs/clinic-backbone.md, step 10).
 */
const PAGE_SEALED = /^[A-Za-z0-9_-]{107}$/;
/**
 * Which key for the app's copies an approval made now carries: the one in use while the approval stands, the next after the person ended it (so a key that
 * leaked opens nothing sealed after), the first for a first approval. The store's `allow` counts it the same way.
 */
const copyKeyVersionNow = (g: AppGrantRecord | null): number => (!g ? 1 : g.state === 'ended' ? Number(g.copy_key_version) + 1 : Number(g.copy_key_version));
const CODE_MS = 2 * 60_000;
const TOKEN_S = 10 * 60;
const NAME = 80;
const ADDRESSES = 5;
/** The feed: what an app reads of the last thirty days, a hundred at a time, of events at least two seconds old (so none written in the same instant is passed over). */
const FEED_DAYS = 30;
const FEED_PAGE = 100;
const FEED_SETTLE_MS = 2_000;
/** The person's log: a year, the newest fifty for each app. */
const LOG_DAYS = 365;
/** How long a key change of one of the person's clinics is shown beside the app (M-62). */
const ALERT_DAYS = 30;
const LOG_ENTRIES = 50;
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
/** A feed's place, given back to the app as it was given: the time and id of the last event it read. */
const cursorOut = (at: string, id: string) => Buffer.from(`${at}|${id}`).toString('base64url');
function cursorIn(v: unknown): { at: string; id: string } | null | undefined {
  if (v === undefined || v === '') return null;
  if (typeof v !== 'string' || v.length > 200) return undefined;
  const [at, id, more] = Buffer.from(v, 'base64url').toString('utf8').split('|');
  return more === undefined && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(at ?? '') && /^[0-9a-f-]{36}$/.test(id ?? '') ? { at, id } : undefined;
}

const line = (v: unknown, max: number): string | null => (typeof v === 'string' && v.length <= max && !/[\u0000-\u001f]/.test(v) ? v.trim() : null);
/** A value the app gets back exactly as it sent it (`state`, `nonce`): checked, never changed. */
const exact = (v: unknown, max: number): string | null => (typeof v === 'string' && v.length <= max && !/[\u0000-\u001f]/.test(v) ? v : null);

/** A return address an app may register: https, or http on the machine itself while it is being built; no fragment, no user in it. */
export function returnAddressOk(v: unknown): v is string {
  if (typeof v !== 'string' || v.length > 500) return false;
  let u: URL;
  try { u = new URL(v); } catch { return false; }
  if (u.hash || u.username || u.password) return false;
  return u.protocol === 'https:' || (u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1'));
}

/** An app's name, contact and return addresses, as its owner sends them. */
function detailsOf(b: Record<string, unknown>): ClinicAppDetails | null {
  const name = line(b.name, NAME);
  const contact = line(b.contact ?? '', 200);
  const uris = Array.isArray(b.redirect_uris) && b.redirect_uris.length >= 1 && b.redirect_uris.length <= ADDRESSES && b.redirect_uris.every(returnAddressOk) ? b.redirect_uris as string[] : null;
  return name && contact !== null && uris ? { name, contact, redirect_uris: [...new Set(uris)] } : null;
}
/** The public halves of its two key pairs, made on its owner's device (the private halves never reach Spine). */
const keysOf = (b: Record<string, unknown>): { sign_key: string; box_key: string } | null =>
  typeof b.sign_key === 'string' && KEY.test(b.sign_key) && typeof b.box_key === 'string' && KEY.test(b.box_key) && b.sign_key !== b.box_key ? { sign_key: b.sign_key, box_key: b.box_key } : null;
function appFieldsOf(b: Record<string, unknown>): ClinicAppFields | null {
  const details = detailsOf(b);
  const keys = keysOf(b);
  return details && keys ? { ...details, ...keys } : null;
}
/** The key file sealed under the owner's account key on their device: base64url, a few hundred bytes. */
const SEALED_KEYS = /^[A-Za-z0-9_-]{40,4000}$/;

const appOut = (a: ClinicAppRecord) => ({
  id: a.id, name: a.name, contact: a.contact, redirect_uris: a.redirect_uris, sign_key: a.sign_key, box_key: a.box_key, confidential: a.secret_hash !== null,
  keys_changed_at: a.keys_changed_at, has_sealed_keys: a.has_sealed_keys, reviewed_at: a.reviewed_at,
  state: a.state, review_note: a.review_note, created_at: a.created_at, updated_at: a.updated_at,
});
/** Where the window for sending the patient's history stands for the inbox of a grant: when it ends if it is open, and whether the patient may open one now. */
const HISTORY_GAP_MS = 24 * 3_600_000;
const historyOf = (inbox: { created_at: string; history_until: string | null; state: string } | undefined, now = Date.now()) => {
  const historyMs = inboxLimits().historyMs;
  if (!inbox || inbox.state !== 'open' || historyMs <= 0) return { open_until: null as string | null, may_open: false, next_at: null as string | null, hours: 0 };
  const ends = historyEnds(inbox, historyMs);
  // A window opened under Account counts from its start (its end less its length), the first hours of the inbox from the day it was made: one more may be opened a day after one began.
  const began = inbox.history_until ? Date.parse(inbox.history_until) - historyMs : Date.parse(inbox.created_at);
  const next = Math.max(ends, began + HISTORY_GAP_MS);
  return { open_until: now < ends ? new Date(ends).toISOString() : null, may_open: now >= next, next_at: now >= next ? null : new Date(next).toISOString(), hours: Math.round(historyMs / 3_600_000) };
};

const grantOut = (g: AppGrantRecord, app: ClinicAppRecord | null, inbox?: { created_at: string; history_until: string | null; state: string }) => ({
  id: g.id, app: app ? { id: app.id, name: app.name, box_key: app.box_key, sign_key: app.sign_key } : null, scopes: [...new Set([...g.scopes, ...g.clinic_scopes])], profile_id: g.profile_id, inbox_id: g.inbox_id,
  state: g.state, created_at: g.created_at, updated_at: g.updated_at, ended_at: g.ended_at,
  history: g.state === 'open' && g.inbox_id ? historyOf(inbox) : null,
});

/** Token routes are called by an app's own server or page: any origin, no cookie. */
const openToApps = (reply: FastifyReply) => reply.header('Access-Control-Allow-Origin', '*').header('Access-Control-Allow-Headers', 'Authorization, Content-Type, DPoP').header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS').header('Cache-Control', 'no-store').header('Pragma', 'no-cache');

export interface AppRouteOptions extends Partial<Doors> {
  /** What the tokens are signed with and people's identifiers made from (`SPINE_OIDC_SECRET`, else `SESSION_SECRET`). */
  secret: string;
}

export async function appRoutes(app: FastifyInstance, opts: AppRouteOptions) {
  const store = () => getAccountsStore();
  const doors: Doors = { admins: opts.admins ?? (() => adminEmails()), secondStep: opts.secondStep ?? true };
  const deskLook = needs(doors, 'support', 'look');
  const deskChange = needs(doors, 'support', 'change');
  const signer: Signer = signerFrom(opts.secret);

  // ---- What an app reads to sign people in (OpenID Connect Discovery) ----

  app.get('/.well-known/openid-configuration', async (_req, reply) => {
    const base = issuer();
    return openToApps(reply).send({
      issuer: base,
      authorization_endpoint: `${base}/connect-app`,
      token_endpoint: `${base}/api/oauth/token`,
      userinfo_endpoint: `${base}/api/oauth/userinfo`,
      jwks_uri: `${base}/api/oauth/jwks`,
      response_types_supported: ['code'],
      // A sign-in that asks `clinic` always answers in the fragment, for the person's page; every other in the query, for the app's server (SECURITY.md M-62).
      response_modes_supported: ['query', 'fragment'],
      // The proofs a clinic's person's page signs (RFC 9449): at the token endpoint, for a backbone session, and on every backbone call.
      dpop_signing_alg_values_supported: ['ES256'],
      grant_types_supported: ['authorization_code'],
      subject_types_supported: ['pairwise'],
      id_token_signing_alg_values_supported: ['EdDSA'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none', 'client_secret_post'],
      scopes_supported: [...SCOPES],
      // `prompt=none`: a person who allowed the app before is signed in again with no window (docs/integrations.md, "Signing in again without the window").
      // `prompt=unlock` (Spine's own): no window, the records opened on the device, and only the key for the app's copies of the chart (docs/clinic-backbone.md, step 10).
      prompt_values_supported: ['none', 'unlock'],
      claims_supported: ['iss', 'sub', 'aud', 'exp', 'iat', 'nonce', 'email', 'email_verified', 'spine_practice', 'spine_clinics'],
      authorization_response_iss_parameter_supported: true,
    });
  });

  app.get('/api/oauth/jwks', async (_req, reply) => openToApps(reply).send({ keys: [signer.jwk] }));

  // ---- An app, as the consent page and the link page show it ----

  // Its name and keys, only when it is open and the return address is one it registered: a page never sends a person back anywhere else.
  app.get<{ Params: { id: string }; Querystring: { redirect_uri?: string } }>('/api/oauth/apps/:id', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req, reply) => {
    const a = APP_ID.test(req.params.id) ? await store().apps.byId(req.params.id) : null;
    if (!a || a.state !== 'open' || !a.redirect_uris.includes(req.query.redirect_uri ?? '')) return reply.status(404).send({ error: 'no such app, or not that address' });
    // Its version goes with it: an approval names the version the window showed, so a change made while the window is open is not approved unseen (SECURITY.md M-61).
    return reply.header('Cache-Control', 'no-store').send({ app: { id: a.id, name: a.name, box_key: a.box_key, sign_key: a.sign_key, version: Number(a.version) } });
  });

  // ---- The person's side ----

  // Which key for this app's copies of the chart the device makes before it approves or unlocks: the server counts the versions, the device makes the key.
  app.get<{ Params: { id: string } }>('/api/oauth/apps/:id/copy-key', { preHandler: [requireAuth], config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req, reply) => {
    const a = APP_ID.test(req.params.id) ? await store().apps.byId(req.params.id) : null;
    if (!a || a.state !== 'open') return reply.status(404).send({ error: 'no such app' });
    const grant = await store().apps.grantOf(req.userId, a.id);
    // The app's key as the device pinned it with the approval, ended or not: the device compares the key shown now with it (SECURITY.md M-62).
    return reply.header('Cache-Control', 'no-store').send({ version: copyKeyVersionNow(grant), pin: grant?.app_pin ?? null });
  });

  // Whether this person may keep clinic keys in their account (a second step at sign-in), for the window to say so (docs/clinic-backbone.md, step 11).
  app.get<{ Params: { id: string } }>('/api/oauth/apps/:id/member-keys', { preHandler: [requireAuth], config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req, reply) => {
    const a = APP_ID.test(req.params.id) ? await store().apps.byId(req.params.id) : null;
    if (!a || (a.state !== 'open' && a.state !== 'review')) return reply.status(404).send({ error: 'no such app' });
    const who = await store().users.findById(req.userId);
    return reply.header('Cache-Control', 'no-store').send({ second_step: !!who && !!(await secondFactorMethod(who)) });
  });

  // The labels of the keys this person keeps in their account for the app's clinics, as the device is about to make the keys and seal them to a clinic sign-in's
  // page (docs/clinic-backbone.md, step 11): each clinic's log says the key was opened on a device. Only for an account with a second step at sign-in; the labels
  // say nothing without the account's own key, and the sealed keys go from the device to the app's page in the address's fragment, never through this server.
  app.post<{ Params: { id: string } }>('/api/oauth/apps/:id/member-keys/open', { preHandler: [requireAuth], config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
    const a = APP_ID.test(req.params.id) ? await store().apps.byId(req.params.id) : null;
    if (!a || (a.state !== 'open' && a.state !== 'review')) return reply.status(404).send({ error: 'no such app' });
    const who = await store().users.findById(req.userId);
    if (!who || !(await secondFactorMethod(who))) return reply.status(403).send({ error: 'turn on a second step at sign-in first', code: 'second_step' });
    const slots = await store().backbone.memberKeySlots(req.userId, a.id);
    const now = new Date().toISOString();
    for (const m of slots) await store().backbone.log({ id: randomUUID(), clinic_id: m.clinic_id, member_id: m.member_id, action: 'key_opened', target_id: m.member_id, file_id: null, record_id: null, at: now });
    return reply.header('Cache-Control', 'no-store').send({ slots: slots.map(m => m.key_slot) });
  });

  // The clinic an appointment link is for (docs/integrations.md, steps 5 and 6; SECURITY.md M-61): the person's device seals the link's address to this clinic's
  // drop box, once it has checked the app's certificate of the key, so the app's server carries it and cannot open it. Only a clinic of this app, and only to a person who let this app ask for links.
  app.get<{ Params: { id: string; cid: string } }>('/api/oauth/apps/:id/clinics/:cid', { preHandler: [requireAuth], config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req, reply) => {
    const s = store();
    const a = APP_ID.test(req.params.id) ? await s.apps.byId(req.params.id) : null;
    if (!a || a.state !== 'open') return reply.status(404).send({ error: 'no such app' });
    const grant = await s.apps.grantOf(req.userId, a.id);
    if (!grant || grant.state !== 'open' || !grant.scopes.includes('links') || Number(grant.approved_version ?? 0) !== Number(a.version)) return reply.status(403).send({ error: 'you did not let this app ask for links', code: 'links' });
    const clinic = CLINIC_ID.test(req.params.cid) ? await s.backbone.clinicById(req.params.cid) : null;
    // A clinic of another app is answered as one that does not exist: the app names its own clinics only.
    if (!clinic || clinic.app_id !== a.id) return reply.status(404).send({ error: 'no such clinic of this app', code: 'clinic' });
    const key = clinic.dropbox_version > 0 && !clinic.dropbox_stale ? await s.backbone.dropboxKey(clinic.id) : null;
    // With the app's certificate of the key: the device seals nothing to it unless the app's key it pinned signed it (null for a version made before, or
    // before the app's keys were replaced; M-62).
    return reply.header('Cache-Control', 'no-store').send({ clinic: { id: clinic.id, name: clinic.name }, dropbox: key ? { version: key.version, public_key: key.public_key, certificate: certificateNow(a, clinic.id, key) } : null });
  });

  // What the person allows: a code for the app, sent back to the address it registered. The device made the inbox and sealed what only it reads.
  app.post<{ Body: Record<string, unknown> }>('/api/oauth/consent', { preHandler: [requireAuth], bodyLimit: 100_000, config: { rateLimit: { max: 30, timeWindow: '1 hour' } } }, async (req, reply) => {
    const b = req.body ?? {};
    const s = store();
    const a = typeof b.client_id === 'string' && APP_ID.test(b.client_id) ? await s.apps.byId(b.client_id) : null;
    if (!a || a.state !== 'open') return reply.status(404).send({ error: 'no such app' });
    if (typeof b.redirect_uri !== 'string' || !a.redirect_uris.includes(b.redirect_uri)) return reply.status(400).send({ error: 'not an address this app registered', code: 'redirect_uri' });
    // The app as the window showed it: its name, addresses and keys may have changed since the page opened, and what was sealed was sealed to the keys shown.
    if (!Number.isInteger(b.version) || b.version !== Number(a.version)) return reply.status(409).send({ error: 'the app changed since the page showed it', code: 'changed' });
    const shown = b.version as number;
    const scopes = Array.isArray(b.scope) && b.scope.every(x => (SCOPES as readonly string[]).includes(x as string)) ? [...new Set(b.scope as Scope[])] : null;
    if (!scopes || !scopes.includes('openid')) return reply.status(400).send({ error: 'the scopes, with openid', code: 'scope' });
    if (typeof b.code_challenge !== 'string' || !CHALLENGE.test(b.code_challenge) || b.code_challenge_method !== 'S256') return reply.status(400).send({ error: 'a PKCE challenge, S256', code: 'pkce' });
    // A clinic sign-in is a person of the clinic's, redeemed by their page and never by the app's server (SECURITY.md M-62): it asks nothing of a patient's,
    // which the app's server redeems.
    const clinic = scopes.includes('clinic');
    if (clinic && (scopes.some(x => PATIENT_SCOPES.includes(x)) || (b.page_sealed !== undefined && b.page_sealed !== null))) return reply.status(400).send({ error: 'a clinic sign-in asks for no patient’s scope (health, visits, links) and carries no key for the app’s copies', code: 'clinic_alone' });

    const state = b.state === undefined ? null : exact(b.state, 500);
    const nonce = b.nonce === undefined ? null : exact(b.nonce, 200);
    if (state === null && b.state !== undefined || nonce === null && b.nonce !== undefined) return reply.status(400).send({ error: 'state and nonce are short text' });
    const sealed = b.sealed === undefined || b.sealed === null ? null : typeof b.sealed === 'string' && b.sealed.length <= SEALED_BYTES && /^[A-Za-z0-9_-]+$/.test(b.sealed) ? b.sealed : undefined;
    if (sealed === undefined) return reply.status(400).send({ error: 'what the device sealed, in base64url' });
    // The app's signing key, pinned by the device under the account key: kept with the approval, never read here.
    const appPin = b.app_pin === undefined || b.app_pin === null ? null : typeof b.app_pin === 'string' && /^[A-Za-z0-9_-]{40,200}$/.test(b.app_pin) ? b.app_pin : undefined;
    if (appPin === undefined) return reply.status(400).send({ error: 'the app’s key as the device pinned it, in base64url', code: 'app_pin' });
    // The key for the app's copies, sealed to the app's page: only beside what is sealed to the app (which tells it the public half), and made at the version
    // this approval will carry, so the app's copies are sealed to the key the page can open.
    const pageSealed = b.page_sealed === undefined || b.page_sealed === null ? null : typeof b.page_sealed === 'string' && PAGE_SEALED.test(b.page_sealed) ? b.page_sealed : undefined;
    if (pageSealed === undefined || (pageSealed !== null && sealed === null)) return reply.status(400).send({ error: 'the key for the app’s copies, sealed to its page, beside what is sealed to the app', code: 'page_sealed' });
    // Only for an app with a secret: the code is then exchanged by the app's server alone, so a code that leaked (to whoever started the sign-in with a page key of
    // their own) opens nothing.
    if (pageSealed !== null && !a.secret_hash) return reply.status(400).send({ error: 'the key for the app’s copies goes only to an app with a secret, which exchanges the code on its server', code: 'confidential' });
    if ((pageSealed !== null || b.copy_key_version !== undefined) && b.copy_key_version !== copyKeyVersionNow(await s.apps.grantOf(req.userId, a.id))) return reply.status(409).send({ error: 'made with another version of the key', code: 'copy_key_version' });
    const now = new Date().toISOString();
    // Everything is checked before anything is written, so a refusal leaves nothing behind.
    if (b.practice !== undefined && b.practice !== null && (typeof b.practice !== 'string' || !SLUG.test(b.practice))) return reply.status(400).send({ error: 'a practice’s address' });
    const inbox = scopes.includes('visits') || scopes.includes('links') ? inboxFields(b.inbox as Record<string, unknown> | undefined) : null;
    if ((scopes.includes('visits') || scopes.includes('links')) && !inbox) return reply.status(400).send({ error: 'visits and links need an inbox', code: 'inbox' });
    if (inbox) {
      const before = await s.apps.grantOf(req.userId, a.id);
      const open = (await s.inboxes.list(req.userId)).filter(i => i.state === 'open' && i.id !== before?.inbox_id);
      if (open.length >= OPEN_INBOXES_LIMIT) return reply.status(409).send({ error: 'ten clinics at most: disconnect one first', code: 'too_many' });
    }
    const code = randomBytes(32).toString('base64url');
    try {
      // Visits and appointment links go to an inbox, made on the device for this app.
      if (inbox) await s.inboxes.create(req.userId, { ...inbox, label: a.name, app_id: a.id, created_at: now });
      const replaced = await s.apps.allow(req.userId, { id: randomUUID(), app_id: a.id, scopes, profile_id: inbox?.profile_id ?? null, inbox_id: inbox?.id ?? null, approved_version: shown, app_pin: appPin }, now);
      // The app is told, as when the person disconnects it: it would send to an address that takes nothing.
      if (replaced && await endInbox(req.userId, replaced, now)) await noteApp(req.log, req.userId, a.id, 'inbox_ended', null, replaced, { reason: 'replaced' });
      // A doctor the app names, connected only because the person ticked it: the patient's move, as every connection (M-60).
      if (typeof b.practice === 'string') {
        const p = await s.practices.bySlug(b.practice);
        if (p && p.state === 'open' && p.user_id !== req.userId) await s.practices.connect(req.userId, p.user_id, 'clinic', randomUUID(), now);
      }
      await noteApp(req.log, req.userId, a.id, 'allowed');
      await s.apps.putCode(req.userId, { code_hash: hashOf(code), app_id: a.id, redirect_uri: b.redirect_uri, code_challenge: b.code_challenge, nonce, scopes, sealed, page_sealed: pageSealed, expires_at: new Date(Date.now() + CODE_MS).toISOString(), created_at: now });
    } catch (err) {
      // An inbox made for a consent that did not finish takes nothing in.
      if (inbox) await endInbox(req.userId, inbox.id, now).catch(e => req.log.warn({ err: (e as Error).message }, 'the inbox of a consent that did not finish was not ended'));
      throw err;
    }
    const back = new URL(b.redirect_uri);
    const answer = new URLSearchParams({ code, ...(state !== null ? { state } : {}), iss: issuer() });
    // A clinic sign-in's code comes back in the fragment (`response_mode=fragment`), which the browser never sends: the person's page reads it, and the
    // app's server never sees it in a request.
    if (clinic) back.hash = answer.toString();
    else for (const [k, v] of answer) back.searchParams.set(k, v);
    return reply.send({ redirect: back.toString() });
  });

  // ---- Signing in again without the window (prompt=none, OpenID Connect Core 3.1.2.1) ----

  const silentPerPerson = windowCounter('silent sign-ins of a person');
  /** Not an account: what the lookups ask for when nobody is signed in, so the answer takes much the same work whoever asks (best effort, not constant time: the shape of the answer never depends on the session). */
  const NOBODY = '00000000-0000-0000-0000-000000000000';
  // The consent page, asked to answer without showing anything. Only Spine's own page calls it (the cookie goes with it, so it is a same-origin route as the
  // consent is). Nobody being signed in is an answer, not a 401, and so is a person who never allowed this app: the same answer, `login_required`, so an
  // app cannot find out whether a visitor has a Spine session (M-61). A code only for what needs nothing the device must seal (openid and email), within
  // what the person allowed; the grant and the inbox of it stay as they are.
  app.post<{ Body: Record<string, unknown> }>('/api/oauth/silent', { bodyLimit: 8_000, config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req, reply) => {
    const b = req.body ?? {};
    const s = store();
    const a = typeof b.client_id === 'string' && APP_ID.test(b.client_id) ? await s.apps.byId(b.client_id) : null;
    // An app Spine does not know, one that is not open (waiting for review, declined, closed) and an address the app did not register are never gone back to,
    // whatever else is wrong and whoever asks: anyone can register an app, and a redirect from here to an address of theirs would be an open redirect.
    if (!a || a.state !== 'open' || typeof b.redirect_uri !== 'string' || !a.redirect_uris.includes(b.redirect_uri)) return reply.status(404).send({ error: 'no such app, or not that address' });
    const state = b.state === undefined ? null : exact(b.state, 500);
    const back = (answer: Record<string, string>) => {
      const to = new URL(b.redirect_uri as string);
      for (const [k, v] of Object.entries(answer)) to.searchParams.set(k, v);
      if (state !== null) to.searchParams.set('state', state);
      to.searchParams.set('iss', issuer());
      return reply.header('Cache-Control', 'no-store').send({ redirect: to.toString() });
    };
    // What is wrong with the request is said the same to everyone: it does not depend on who is signed in.
    const nonce = b.nonce === undefined ? null : exact(b.nonce, 200);
    const asked = typeof b.scope === 'string' && b.scope.length <= 200 ? b.scope.split(' ').filter(Boolean) : null;
    const scopes = asked && asked.every(x => (SCOPES as readonly string[]).includes(x)) ? [...new Set(asked as Scope[])] : null;
    if ((state === null && b.state !== undefined) || (nonce === null && b.nonce !== undefined) || b.prompt !== 'none' || b.response_type !== 'code'
      || typeof b.code_challenge !== 'string' || !CHALLENGE.test(b.code_challenge) || b.code_challenge_method !== 'S256' || !scopes || !scopes.includes('openid')) return back({ error: 'invalid_request' });
    const user = await sessionUser(req);
    // Counted by the person once they are known (an address is limited by the route's own limiter, which answers 429 before any of this): a person past the
    // limit is answered as nobody, so the limit tells an app nothing either. The lookups below are made for a visitor with no session as for one with it.
    const known = user && !(await silentPerPerson.over(`user:${user.id}`, { max: 30, windowMs: 60_000 })) ? user : null;
    if (!user) await s.users.findById(NOBODY);
    const grant = await s.apps.grantOf(known?.id ?? NOBODY, a.id);
    if (!known || !grant || grant.state !== 'open') return back({ error: 'login_required' });
    if (scopes.some(x => !grant.scopes.includes(x) || !SILENT_SCOPES.includes(x))) return back({ error: 'consent_required' });
    // An app whose name, addresses or keys changed after the person approved it is approved again in the window: the approval was of what it was (S-152).
    if (Number(grant.approved_version ?? 0) !== Number(a.version)) return back({ error: 'consent_required' });
    const code = randomBytes(32).toString('base64url');
    const now = new Date().toISOString();
    await s.apps.putCode(known.id, { code_hash: hashOf(code), app_id: a.id, redirect_uri: b.redirect_uri, code_challenge: b.code_challenge, nonce, scopes, sealed: null, page_sealed: null, expires_at: new Date(Date.now() + CODE_MS).toISOString(), created_at: now });
    return back({ code });
  });

  // ---- The key for the app's copies alone (prompt=unlock, or a returning person whose app's page asked for it) ----

  // Spine's own page, behind the gate that opens the records: the device made the key for the app's copies of the chart and sealed it to the app's page, and
  // told the app its public half. Nothing the person allowed changes (no window, no new approval, the inbox as it was), so it answers only within an approval
  // that stands, of the app as it is now, for what needs no window (openid, email); anything else is the app's to ask in the window (docs/clinic-backbone.md, step 10).
  app.post<{ Body: Record<string, unknown> }>('/api/oauth/unlock', { preHandler: [requireAuth], bodyLimit: SEALED_BYTES + 8_000, config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
    const b = req.body ?? {};
    const s = store();
    const a = typeof b.client_id === 'string' && APP_ID.test(b.client_id) ? await s.apps.byId(b.client_id) : null;
    if (!a || a.state !== 'open' || typeof b.redirect_uri !== 'string' || !a.redirect_uris.includes(b.redirect_uri)) return reply.status(404).send({ error: 'no such app, or not that address' });
    const state = b.state === undefined ? null : exact(b.state, 500);
    const nonce = b.nonce === undefined ? null : exact(b.nonce, 200);
    const scopes = Array.isArray(b.scope) && b.scope.every(x => (SCOPES as readonly string[]).includes(x as string)) ? [...new Set(b.scope as Scope[])] : null;
    if (state === null && b.state !== undefined || nonce === null && b.nonce !== undefined || !scopes || !scopes.includes('openid')
      || typeof b.code_challenge !== 'string' || !CHALLENGE.test(b.code_challenge) || b.code_challenge_method !== 'S256') return reply.status(400).send({ error: 'the request as the app sent it', code: 'invalid_request' });
    if (typeof b.sealed !== 'string' || b.sealed.length > SEALED_BYTES || !/^[A-Za-z0-9_-]+$/.test(b.sealed) || typeof b.page_sealed !== 'string' || !PAGE_SEALED.test(b.page_sealed)) {
      return reply.status(400).send({ error: 'the key for the app’s copies, sealed to its page, beside what is sealed to the app', code: 'page_sealed' });
    }
    if (!a.secret_hash) return reply.status(400).send({ error: 'the key for the app’s copies goes only to an app with a secret, which exchanges the code on its server', code: 'confidential' });
    const back = (answer: Record<string, string>) => {
      const to = new URL(b.redirect_uri as string);
      for (const [k, v] of Object.entries(answer)) to.searchParams.set(k, v);
      if (state !== null) to.searchParams.set('state', state);
      to.searchParams.set('iss', issuer());
      return reply.header('Cache-Control', 'no-store').send({ redirect: to.toString() });
    };
    const grant = await s.apps.grantOf(req.userId, a.id);
    if (!grant || grant.state !== 'open' || Number(grant.approved_version ?? 0) !== Number(a.version) || scopes.some(x => !grant.scopes.includes(x) || !SILENT_SCOPES.includes(x))) return back({ error: 'consent_required' });
    if (b.copy_key_version !== Number(grant.copy_key_version)) return reply.status(409).send({ error: 'made with another version of the key', code: 'copy_key_version' });
    const code = randomBytes(32).toString('base64url');
    const now = new Date().toISOString();
    await s.apps.putCode(req.userId, { code_hash: hashOf(code), app_id: a.id, redirect_uri: b.redirect_uri, code_challenge: b.code_challenge, nonce, scopes, sealed: b.sealed, page_sealed: b.page_sealed, expires_at: new Date(Date.now() + CODE_MS).toISOString(), created_at: now });
    return back({ code });
  });

  app.get('/api/app-grants', { preHandler: [requireAuth] }, async (req, reply) => {
    const grants = await store().apps.grants(req.userId);
    const apps = new Map(await Promise.all([...new Set(grants.map(g => g.app_id))].map(async id => [id, await store().apps.byId(id)] as const)));
    const inboxes = new Map((await store().inboxes.list(req.userId)).map(i => [i.id, i] as const));
    // A key of one of the person's clinics that changed in the last month, shown beside the app without opening its log (M-62).
    const alerts = new Map(await Promise.all(grants.map(async g => [g.id, (await store().apps.log(req.userId, g.id, APP_ALERT_KINDS, daysAgo(ALERT_DAYS), 5)).map(e => ({ kind: e.kind, at: e.at, clinic: e.detail?.clinic ?? null, by: e.detail?.by ?? null }))] as const)));
    return reply.header('Cache-Control', 'no-store').send({ grants: grants.map(g => ({ ...grantOut(g, apps.get(g.app_id) ?? null, g.inbox_id ? inboxes.get(g.inbox_id) : undefined), alerts: alerts.get(g.id) ?? [] })) });
  });

  // The patient lets the app send their history now (docs/integrations.md, "Sending a history"): a window of the larger limits on the inbox of this connection, for the hours
  // the first day has. Only the patient opens it (no request of an app can), never while one is open or within a day of one beginning, and the app's feed says when.
  app.post<{ Params: { id: string } }>('/api/app-grants/:id/history', { preHandler: [requireAuth], config: { rateLimit: { max: 10, timeWindow: '1 hour' } } }, async (req, reply) => {
    const g = (await store().apps.grants(req.userId)).find(x => x.id === req.params.id);
    if (!g) return reply.status(404).send({ error: 'no such connection' });
    const inbox = g.state === 'open' && g.inbox_id ? (await store().inboxes.list(req.userId)).find(i => i.id === g.inbox_id) : undefined;
    if (!inbox || inbox.state !== 'open') return reply.status(409).send({ error: 'this connection has no open inbox', code: 'no_inbox' });
    // A window is for an app that is open: one closed, or waiting for a person to look at it again after its builder changed it, is sent nothing to.
    const owner = await store().apps.byId(g.app_id);
    if (!owner || owner.state !== 'open') return reply.status(409).send({ error: 'the app is not open on Spine', code: 'app_closed' });
    const standing = historyOf(inbox);
    if (inboxLimits().historyMs <= 0) return reply.status(409).send({ error: 'the window for a history is off on this server', code: 'off' });
    if (!standing.may_open) return reply.status(409).send({ error: 'a window is open, or was opened a short while ago', code: standing.open_until ? 'open' : 'soon', open_until: standing.open_until, next_at: standing.next_at });
    const until = new Date(Date.now() + inboxLimits().historyMs).toISOString();
    // Two presses at once: the second finds the first's window and changes nothing.
    if (!(await store().inboxes.openHistory(req.userId, inbox.id, until, inbox.history_until))) {
      // The other press won: what it opened is said, not ours.
      const won = historyOf((await store().inboxes.list(req.userId)).find(i => i.id === inbox.id));
      return reply.status(409).send({ error: 'a window is open, or was opened a short while ago', code: 'open', open_until: won.open_until, next_at: won.next_at });
    }
    await noteApp(req.log, req.userId, g.app_id, 'history_window', null, inbox.id, { until });
    return reply.send({ ok: true, open_until: until });
  });

  app.post<{ Params: { id: string } }>('/api/app-grants/:id/end', { preHandler: [requireAuth], config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
    const now = new Date().toISOString();
    const g = await store().apps.endGrant(req.userId, req.params.id, now);
    if (!g) return reply.status(404).send({ error: 'no such connection' });
    if (g.inbox_id) await endInbox(req.userId, g.inbox_id, now);
    // And every session of the clinic backbone made from it (M-62).
    await store().backbone.endSessions(req.userId, g.id);
    await noteApp(req.log, req.userId, g.app_id, 'ended');
    return reply.send({ ok: true });
  });

  // What the app did, and what the person did about it: kinds and times, never what was sent.
  app.get<{ Params: { id: string } }>('/api/app-grants/:id/log', { preHandler: [requireAuth] }, async (req, reply) => {
    const g = (await store().apps.grants(req.userId)).find(x => x.id === req.params.id);
    if (!g) return reply.status(404).send({ error: 'no such connection' });
    const entries = await store().apps.log(req.userId, g.id, APP_LOG_KINDS, daysAgo(LOG_DAYS), LOG_ENTRIES);
    // An inbox replaced by the person's own approval is told to the app alone: to them it is that approval, not visits they stopped.
    return reply.header('Cache-Control', 'no-store').send({ entries: entries.filter(e => e.detail?.reason !== 'replaced').map(e => ({ kind: e.kind, at: e.at, ...(APP_ALERT_KINDS.includes(e.kind) ? { clinic: e.detail?.clinic ?? null, by: e.detail?.by ?? null } : {}) })) });
  });

  // ---- The app's side: the code for tokens, and who signed in ----

  await app.register(async scope => {
    // The token endpoint takes a form (RFC 6749), and JSON for apps that send it.
    scope.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: 8_192 }, (_req, body, done) => done(null, parseQuery(body as string)));
    scope.options('/api/oauth/token', async (_req, reply) => openToApps(reply).status(204).send());
    scope.post<{ Body: Record<string, unknown> }>('/api/oauth/token', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req, reply) => {
      openToApps(reply);
      const b = req.body ?? {};
      const refuse = (error: string, description: string, status = 400) => reply.status(status).send({ error, error_description: description });
      if (b.grant_type !== 'authorization_code') return refuse('unsupported_grant_type', 'authorization_code only');
      if (typeof b.code !== 'string' || typeof b.client_id !== 'string' || typeof b.redirect_uri !== 'string' || typeof b.code_verifier !== 'string') return refuse('invalid_request', 'code, client_id, redirect_uri and code_verifier');
      const s = store();
      const now = new Date().toISOString();
      // The code goes whatever happens next: it is good once.
      const code = await s.apps.takeCode(hashOf(b.code), now);
      const a = APP_ID.test(b.client_id) ? await s.apps.byId(b.client_id) : null;
      if (!a || a.state !== 'open') return refuse('invalid_client', 'no such app', 401);
      // A clinic sign-in's code is redeemed by the person's page, with a proof by a key it made and cannot export (DPoP), and never with the app's secret,
      // which only its server holds: the token is bound to that key, and nothing the app's server keeps opens the clinic (SECURITY.md M-62).
      const clinic = !!code?.scopes.includes('clinic');
      let jkt: string | null = null;
      if (clinic) {
        if (b.client_secret !== undefined) return refuse('invalid_client', 'a clinic sign-in is redeemed by the person’s page, without the app’s secret', 401);
        jkt = await proofKey(req.headers.dpop, 'POST', pathOf(req));
        if (!jkt) return refuse('invalid_dpop_proof', 'a clinic sign-in is redeemed with a proof by the page’s key (DPoP)');
      } else if (a.secret_hash && !(typeof b.client_secret === 'string' && sameHash(hashOf(b.client_secret), a.secret_hash))) return refuse('invalid_client', 'the app’s secret', 401);
      if (!code || code.app_id !== a.id || code.redirect_uri !== b.redirect_uri || !pkceMatches(b.code_verifier, code.code_challenge)) return refuse('invalid_grant', 'the code is not good for this');
      const grant = await s.apps.grantOf(code.user_id, a.id);
      const user = await s.users.findById(code.user_id);
      if (!grant || grant.state !== 'open' || !user) return refuse('invalid_grant', 'the person ended it');
      // What the person allowed when the code is exchanged, not only when it was made: allowed again with less in the two minutes between, it gives no more.
      const allowed = clinic ? grant.clinic_scopes : grant.scopes;
      const scopes = code.scopes.filter(x => allowed.includes(x));
      const iat = Math.floor(Date.now() / 1000);
      const sub = subjectFor(opts.secret, a.id, user.id);
      const claims: Record<string, unknown> = { iss: issuer(), sub, aud: a.id, iat, exp: iat + TOKEN_S };
      if (code.nonce) claims.nonce = code.nonce;
      if (scopes.includes('email')) { claims.email = user.email; claims.email_verified = !!user.email_verified_at; }
      // A person of the clinic: their clinics of this app and their role in each, signed, so the app's server trusts nothing the page says of them (M-62).
      if (scopes.includes('clinic')) claims.spine_clinics = await clinicsClaim(user.id, a.id);
      if (scopes.includes('practice')) {
        const p = await s.practices.mine(user.id);
        if (p?.state === 'open') claims.spine_practice = { slug: p.slug, name: `${p.title} ${p.name}`.trim(), profile: publicUrl(`/dr/${p.slug}`) };
      }
      // The access token names the grant (a random id for this person and this app), never the account: two apps cannot join people by it.
      const access = signer.sign({ iss: issuer(), sub, aud: `${issuer()}/api/oauth/userinfo`, client_id: a.id, scope: scopes.join(' '), iat, exp: iat + TOKEN_S, gid: grant.id, ...(jkt ? { cnf: { jkt } } : {}) }, 'at+jwt');
      await countUse(req.log, a.id, { sign_ins: 1 }, grant.id);
      await noteApp(req.log, user.id, a.id, 'signed_in');
      return reply.send({ access_token: access, token_type: jkt ? 'DPoP' : 'Bearer', expires_in: TOKEN_S, scope: scopes.join(' '), id_token: signer.sign(claims), spine_sealed: code.sealed, spine_page_sealed: code.page_sealed });
    });
  });

  app.options('/api/oauth/userinfo', async (_req, reply) => openToApps(reply).status(204).send());
  app.get('/api/oauth/userinfo', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req, reply) => {
    openToApps(reply);
    const m = typeof req.headers.authorization === 'string' ? /^(Bearer|DPoP) (\S+)$/.exec(req.headers.authorization) : null;
    const claims = m ? signer.verify(m[2], 'at+jwt') : null;
    const refuse = () => reply.status(401).header('WWW-Authenticate', 'Bearer error="invalid_token"').send({ error: 'invalid_token' });
    // A token bound to a key (a clinic sign-in's) is read only with a proof by that key: copied, it tells nothing.
    const jkt = (claims?.cnf as Record<string, unknown> | undefined)?.jkt;
    if (claims && (jkt !== undefined ? m![1] !== 'DPoP' || (await proofKey(req.headers.dpop, 'GET', pathOf(req), m![2])) !== jkt : m![1] !== 'Bearer')) return refuse();
    if (!claims || claims.aud !== `${issuer()}/api/oauth/userinfo` || typeof claims.gid !== 'string') return refuse();
    const grant = await store().apps.grantById(claims.gid);
    const a = grant ? await store().apps.byId(grant.app_id) : null;
    const user = grant ? await store().users.findById(grant.user_id) : null;
    if (!grant || grant.state !== 'open' || grant.app_id !== claims.client_id || a?.state !== 'open' || !user) return refuse();
    const scope = String(claims.scope ?? '').split(' ');
    return reply.send({ sub: claims.sub, ...(scope.includes('email') ? { email: user.email, email_verified: !!user.email_verified_at } : {}) });
  });

  // ---- The app's feed: what happened that it cannot learn otherwise ----

  // A visit taken in by the person's device, an inbox disconnected, all of it ended. The app proves itself with an assertion signed by its own key,
  // good once: no secret travels, and a page or a phone proves itself the same way as a server.
  app.options('/api/apps/events', async (_req, reply) => openToApps(reply).status(204).send());
  app.get<{ Querystring: { after?: string } }>('/api/apps/events', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req, reply) => {
    openToApps(reply);
    const refuse = () => reply.status(401).header('WWW-Authenticate', 'Bearer error="invalid_client"').send({ error: 'invalid_client' });
    // Each assertion once: one copied from a log or a proxy reads nothing.
    const a = await appOfAssertion(req, '/api/apps/events');
    if (!a) return refuse();
    const now = Date.now();
    const after = cursorIn(req.query.after);
    if (after === undefined) return reply.status(400).send({ error: 'invalid_request', error_description: 'after: the next value of an earlier answer' });
    const rows = await store().apps.feed(a.id, APP_FEED_KINDS, after, daysAgo(FEED_DAYS), new Date(now - FEED_SETTLE_MS).toISOString(), FEED_PAGE + 1);
    const page = rows.slice(0, FEED_PAGE);
    const last = page.at(-1);
    return reply.send({
      events: page.map(e => APP_MEMBER_KINDS.includes(e.kind) ? { id: e.id, kind: e.kind, sub: e.sub, clinic: e.ref, member: e.detail?.member ?? null, role: e.detail?.role ?? null, ...(e.detail?.reason ? { reason: e.detail.reason } : {}), at: e.at } : ({ id: e.id, kind: e.kind, sub: e.sub, inbox: e.inbox_id, ...(e.ref ? { delivery: e.ref } : {}), ...(e.detail?.study ? { study: e.detail.study } : {}), ...(e.detail?.reason ? { reason: e.detail.reason } : {}),
        ...(e.detail?.skipped ? { skipped: e.detail.skipped } : {}), ...(e.detail?.until ? { until: e.detail.until } : {}), at: e.at })),
      next: last ? cursorOut(last.at, last.id) : (typeof req.query.after === 'string' && req.query.after) || null,
      more: rows.length > FEED_PAGE,
    });
  });

  // ---- The account that registers apps ----

  app.get('/api/clinic-apps', { preHandler: [requireAuth] }, async (req, reply) => reply.header('Cache-Control', 'no-store').send({ apps: (await store().apps.mine(req.userId)).map(appOut) }));

  app.post<{ Body: Record<string, unknown> }>('/api/clinic-apps', { preHandler: [requireAuth, requireRecentAuth], config: { rateLimit: { max: 10, timeWindow: '1 hour' } } }, async (req, reply) => {
    const fields = appFieldsOf(req.body ?? {});
    if (!fields) return reply.status(400).send({ error: 'a name, one to five return addresses (https), a signing key and a box key' });
    if ((await store().apps.mine(req.userId)).length >= 5) return reply.status(409).send({ error: 'five apps at most', code: 'too_many' });
    const id = randomBytes(16).toString('base64url');
    // An app on a server gets a secret, shown once; one in a page or a phone proves itself by PKCE alone.
    const secret = req.body?.confidential === true ? randomBytes(32).toString('base64url') : null;
    await store().apps.register(req.userId, { ...fields, id, secret_hash: secret ? hashOf(secret) : null }, new Date().toISOString());
    return reply.send({ app: appOut((await store().apps.byId(id))!), client_secret: secret });
  });

  // Its name, contact and addresses; never its keys, which are replaced on their own below.
  app.put<{ Params: { id: string }; Body: Record<string, unknown> }>('/api/clinic-apps/:id', { preHandler: [requireAuth, requireRecentAuth], config: { rateLimit: { max: 10, timeWindow: '1 hour' } } }, async (req, reply) => {
    const fields = detailsOf(req.body ?? {});
    if (!fields) return reply.status(400).send({ error: 'a name and one to five return addresses (https)' });
    const done = await store().apps.change(req.userId, req.params.id, fields, new Date().toISOString());
    return done ? reply.send({ app: appOut((await store().apps.byId(req.params.id))!) }) : reply.status(404).send({ error: 'no such app' });
  });

  // New keys, after the old were lost or leaked: the app waits for a person again, who is told its keys changed, and everyone who allowed it signs
  // in to it again (their devices pinned the old signing key, and open nothing signed with another).
  app.put<{ Params: { id: string }; Body: Record<string, unknown> }>('/api/clinic-apps/:id/keys', { preHandler: [requireAuth, requireRecentAuth], config: { rateLimit: { max: 5, timeWindow: '1 hour' } } }, async (req, reply) => {
    const keys = keysOf(req.body ?? {});
    if (!keys) return reply.status(400).send({ error: 'a signing key and a box key, public, base64url' });
    const now = new Date().toISOString();
    if (!(await store().apps.replaceKeys(req.userId, req.params.id, keys, now))) return reply.status(404).send({ error: 'no such app' });
    // Told to the account's own address, as a password change is: someone who took the account over could change the app's contact, not this.
    const owner = await store().users.findById(req.userId);
    if (owner) mailAfter(owner.id, securityChangeMail(owner, 'appKeysReplaced', now), 'app keys replaced');
    return reply.send({ app: appOut((await store().apps.byId(req.params.id))!) });
  });

  // A copy of the app's key file, sealed on the owner's device under their account key, so a lost file is not lost keys. Spine cannot open it; it
  // is kept only for an account with a second step at sign-in, since the copy is as safe as the account.
  app.put<{ Params: { id: string }; Body: { sealed?: unknown } }>('/api/clinic-apps/:id/sealed-keys', { preHandler: [requireAuth, requireRecentAuth], config: { rateLimit: { max: 10, timeWindow: '1 hour' } } }, async (req, reply) => {
    const sealed = req.body?.sealed;
    if (!APP_ID.test(req.params.id)) return reply.status(404).send({ error: 'no such app' });
    if (sealed !== null && (typeof sealed !== 'string' || !SEALED_KEYS.test(sealed))) return reply.status(400).send({ error: 'the sealed key file, or null' });
    if (sealed !== null) {
      const user = await store().users.findById(req.userId);
      if (!user || !(await secondFactorMethod(user))) return reply.status(403).send({ error: 'turn on a second step at sign-in first', code: 'second_step' });
    }
    const done = await store().apps.keepSealedKeys(req.userId, req.params.id, sealed, new Date().toISOString());
    return done ? reply.send({ ok: true }) : reply.status(404).send({ error: 'no such app' });
  });

  app.get<{ Params: { id: string } }>('/api/clinic-apps/:id/sealed-keys', { preHandler: [requireAuth, requireRecentAuth], config: { rateLimit: { max: 20, timeWindow: '1 hour' } } }, async (req, reply) => {
    // Only while the account still has a second step: the copy is as safe as the account, and one left with a password alone does not get it.
    const user = await store().users.findById(req.userId);
    if (!user || !(await secondFactorMethod(user))) return reply.status(403).send({ error: 'turn on a second step at sign-in first', code: 'second_step' });
    const sealed = APP_ID.test(req.params.id) ? await store().apps.sealedKeys(req.userId, req.params.id) : null;
    return sealed ? reply.header('Cache-Control', 'no-store').send({ sealed }) : reply.status(404).send({ error: 'no copy is kept for this app' });
  });

  app.post<{ Params: { id: string } }>('/api/clinic-apps/:id/secret', { preHandler: [requireAuth, requireRecentAuth], config: { rateLimit: { max: 10, timeWindow: '1 hour' } } }, async (req, reply) => {
    const secret = randomBytes(32).toString('base64url');
    const done = await store().apps.setSecret(req.userId, req.params.id, hashOf(secret), new Date().toISOString());
    return done ? reply.send({ client_secret: secret }) : reply.status(404).send({ error: 'no such app' });
  });

  // What the app used, month by month, and what it holds now: for its builder, and for the support job (billing later).
  const usageOf = async (a: ClinicAppRecord) => ({ months: await store().apps.usage(a.id, usageSince()), now: await store().apps.standing(a.id, `${monthOf()}-01T00:00:00.000Z`) });

  app.get<{ Params: { id: string } }>('/api/clinic-apps/:id/usage', { preHandler: [requireAuth] }, async (req, reply) => {
    const a = APP_ID.test(req.params.id) ? (await store().apps.mine(req.userId)).find(x => x.id === req.params.id) : undefined;
    return a ? reply.header('Cache-Control', 'no-store').send(await usageOf(a)) : reply.status(404).send({ error: 'no such app' });
  });

  // ---- The operator's side (support): every app waits for a person ----

  app.get<{ Params: { id: string } }>('/api/admin/clinic-apps/:id/usage', { preHandler: [requireAuth, deskLook] }, async (req, reply) => {
    const a = APP_ID.test(req.params.id) ? await store().apps.byId(req.params.id) : null;
    return a ? reply.header('Cache-Control', 'no-store').send(await usageOf(a)) : reply.status(404).send({ error: 'no such app' });
  });

  app.get('/api/admin/clinic-apps', { preHandler: [requireAuth, deskLook] }, async (_req, reply) => {
    const listed = [...await store().apps.waiting(), ...await store().apps.opened()];
    const owners = await Promise.all(listed.map(a => (a.user_id ? store().users.findById(a.user_id) : null)));
    const pays = await Promise.all(listed.map(a => store().clinicBilling.get(a.id)));
    // One with no developer (its developer's account was deleted) waits to be given to another account, below.
    return reply.header('Cache-Control', 'no-store').send({ apps: listed.map((a, i) => ({ ...appOut(a), owner_email: owners[i]?.email ?? null, needs_developer: a.user_id === null, billing: pays[i] && { free_until: pays[i].free_until, status: pays[i].status, unpaid_since: pays[i].unpaid_since, stops_at: stopsAt(pays[i]) } })) });
  });

  // An app whose developer's account was deleted, given to another account (docs/integrations.md, "When its developer's account is deleted").
  app.post<{ Params: { id: string }; Body: { email?: unknown } }>('/api/admin/clinic-apps/:id/developer', { preHandler: [requireAuth, deskChange, requireRecentAuth] }, async (req, reply) => {
    const email = req.body?.email;
    if (typeof email !== 'string' || !email.trim() || email.length > 320) return reply.status(400).send({ error: 'the address of the account to give it to', code: 'invalid' });
    const done = APP_ID.test(req.params.id) ? await giveApp(store(), req.params.id, email, req.userId, new Date().toISOString()) : 'none';
    if (done === 'none') return reply.status(404).send({ error: 'no such app' });
    if (done === 'has developer') return reply.status(409).send({ error: 'it has a developer', code: 'has_developer' });
    if (done === 'no account') return reply.status(409).send({ error: 'no account of that address can take it: it must exist, its address be confirmed and it not wait for approval', code: 'no_account' });
    return reply.send({ ok: true });
  });

  app.post<{ Params: { id: string }; Body: { decision?: unknown; note?: unknown } }>('/api/admin/clinic-apps/:id/decision', { preHandler: [requireAuth, deskChange, requireRecentAuth] }, async (req, reply) => {
    const { decision, note } = req.body ?? {};
    const text = line(note ?? '', 500);
    if ((decision !== 'open' && decision !== 'declined') || text === null || (decision === 'declined' && !text)) return reply.status(400).send({ error: 'open, or declined with a reason' });
    const at = new Date().toISOString();
    // An app closed ends every inbox made for it, with the large files that wait in them: their bytes go before their rows.
    if (decision === 'declined') await discardStudiesOfApp(req.params.id);
    // An app waiting is opened; declined, whether it waits or is open, everything people allowed it ends with every inbox made for it: one back in review
    // after a change was open before, and what it was allowed must not come back if it is opened again (S-152).
    const done = decision === 'open'
      ? await store().apps.decide(req.params.id, 'open', null, req.userId, at)
      : await store().apps.close(req.params.id, text, req.userId, at);
    if (!done) return reply.status(404).send({ error: 'no app waits under that id' });
    await store().staff.log({ at, actor_id: req.userId, subject_id: req.params.id, kind: `clinic_app_${decision}`, detail: '' });
    return reply.send({ ok: true });
  });
}
