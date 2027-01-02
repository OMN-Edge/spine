import { sealedBody } from './helpers/sealed.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import { getAccountsStore } from 'spine-core/store/index.js';
import { buildTestApp, loginAs } from './helpers/app.js';
import { createTestUser, giveJob } from './helpers/seed.js';
import { auth, pageKey, proved } from './helpers/dpop.js';
import { signInStaff } from './helpers/staff.js';
import { appKeys, dropboxCertificateOf } from './helpers/app-keys.js';
import { resetMailer, type Mailer, type MailMessage } from '../mail/index.js';

/**
 * A clinic's people hold their backbone session in their own page, never in the app's server (SECURITY.md M-62, docs/clinic-backbone.md): the session and every call are bound to a key the
 * page made and cannot export (DPoP), a Spine account's own sign-in to the app opens no clinic, and a new drop-box key or a new clinic is told, by Spine, to the people it concerns. Names
 * and keys are invented.
 */
const BACK = 'https://clinic-app.example/after-spine';
const b64 = (n: number) => randomBytes(n).toString('base64url');

describe('a clinic’s person proves their page’s key', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  let appId = '';
  let secret = '';
  const cookies: Record<string, string> = {};
  let sent: MailMessage[] = [];
  const mailer: Mailer = { get enabled() { return true; }, async send(m) { sent.push(m); } };
  beforeEach(() => { sent = []; resetMailer(mailer); });

  /** The app's signing key, as its server holds it: it vouches for the drop box's key. */
  const signer = appKeys();
  beforeAll(async () => {
    app = await buildTestApp({ admin: { admins: () => new Set(['admin-dp@example.com']), secondStep: false } });
    for (const who of ['admin', 'dev', 'desk', 'ilinca', 'matei', 'nora']) await createTestUser(`${who}-dp@example.com`);
    await giveJob('desk-dp@example.com', { support: true }, false);
    for (const who of ['dev', 'desk', 'ilinca', 'matei', 'nora']) cookies[who] = await loginAs(app, `${who}-dp@example.com`);
    const made = (await app.inject({ method: 'POST', url: '/api/clinic-apps', headers: { cookie: cookies.dev }, payload: { name: 'Clinica Pinului', contact: 'dev-dp@example.com', redirect_uris: [BACK], sign_key: signer.x, box_key: b64(32), confidential: true } })).json();
    appId = made.app.id;
    secret = made.client_secret;
    await app.inject({ method: 'POST', url: `/api/admin/clinic-apps/${appId}/decision`, headers: { cookie: cookies.desk }, payload: { decision: 'open' } });
  });
  afterAll(async () => { resetMailer(); await app.close(); });

  const signIn = (who: string) => signInStaff(app, appId, `${who}-dp@example.com`);
  const bb = async (session: string, method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) =>
    app.inject({ method, url, headers: auth(session, method, url), ...(payload !== undefined ? { payload: (await sealedBody(method, url, payload)) as Record<string, unknown> } : {}) });

  it('has no clinic part in “Sign in with Spine”: the scope is unknown, and a token of an account opens no clinic', async () => {
    const consent = (scope: string[], verifier = b64(48)) => app.inject({ method: 'POST', url: '/api/oauth/consent', headers: { cookie: cookies.ilinca }, payload: { version: 0, client_id: appId, redirect_uri: BACK, scope, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', sealed: null } });
    const asked = await consent(['openid', 'clinic']);
    expect([asked.statusCode, asked.json().code]).toEqual([400, 'scope']);
    const verifier = b64(48);
    const code = new URL((await consent(['openid', 'email'], verifier)).json().redirect).searchParams.get('code')!;
    const tokens = (await app.inject({ method: 'POST', url: '/api/oauth/token', headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: appId, redirect_uri: BACK, code_verifier: verifier, client_secret: secret }).toString() })).json();
    expect(tokens).toMatchObject({ token_type: 'Bearer' });
    const url = '/api/backbone/clinics', key = pageKey();
    for (const headers of [{ authorization: `Bearer ${tokens.access_token}` }, proved(key, tokens.access_token, 'GET', url)]) expect((await app.inject({ method: 'GET', url, headers })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/api/backbone/sessions', headers: { dpop: key.proof('POST', '/api/backbone/sessions') }, payload: { access_token: tokens.access_token } })).statusCode).toBe(404);
  });

  it('refuses a backbone call with no proof, one by another key, one made for another call, and one sent twice', async () => {
    const { key, session } = await signIn('ilinca');
    const url = '/api/backbone/clinics';
    expect((await app.inject({ method: 'GET', url, headers: proved(key, session, 'GET', url) })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${session}` } })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url, headers: { authorization: `DPoP ${session}` } })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url, headers: proved(pageKey(), session, 'GET', url) })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url, headers: proved(key, session, 'POST', url) })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url, headers: proved(key, session, 'GET', '/api/backbone/invites') })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url, headers: { authorization: `DPoP ${session}`, dpop: key.proof('GET', url, 'another session') } })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url, headers: { authorization: `DPoP ${session}`, dpop: key.proof('GET', url, session, { iat: Math.floor(Date.now() / 1000) - 3600 }) } })).statusCode).toBe(401);
    const once = proved(key, session, 'GET', url);
    expect((await app.inject({ method: 'GET', url, headers: once })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url, headers: once })).statusCode).toBe(401);
  });

  it('tells the owner of a new clinic, and the owner and every reviewer of a new drop-box key, by mail', async () => {
    const ilinca = await signIn('ilinca');
    const matei = await signIn('matei');
    const nora = await signIn('nora');
    sent = [];
    const made = (await bb(ilinca.session, 'POST', '/api/backbone/clinics', { name: 'Clinica Pinului', public_key: b64(32), wrapped: b64(80), recovery_key: b64(32), recovery_wrapped: b64(80) })).json();
    const c = `/api/backbone/clinics/${made.clinic.id}`;
    expect(sent.map(m => [m.to, m.subject])).toEqual([['ilinca-dp@example.com', 'A clinic was created in your name']]);
    // Matei joins as a doctor (who reviews by default), Nora at the front desk (who does not).
    for (const [who, role] of [[matei, 'doctor'], [nora, 'desk']] as const) {
      const { code } = (await bb(ilinca.session, 'POST', `${c}/invites`, { role })).json();
      expect((await bb(who.session, 'POST', '/api/backbone/invites/accept', { code, public_key: b64(32) })).statusCode).toBe(200);
    }
    const members = (await bb(ilinca.session, 'GET', c)).json().members as Array<{ id: string; role: string }>;
    const reviewers = members.filter(m => m.role === 'owner' || m.role === 'doctor');
    sent = [];
    const dropKey = b64(32);
    const keyed = await bb(ilinca.session, 'POST', `${c}/dropbox`, { version: 1, public_key: dropKey, certificate: dropboxCertificateOf(signer.privateKey, appId, made.clinic.id, 1, dropKey), wrapped: reviewers.map(m => ({ member_id: m.id, wrapped: b64(80) })) });
    expect(keyed.statusCode).toBe(200);
    expect(sent.map(m => m.to).sort()).toEqual(['ilinca-dp@example.com', 'matei-dp@example.com']);
    expect(sent.every(m => m.subject === 'A new key for a clinic’s drop box' && m.text.includes('Clinica Pinului') && m.text.includes('ilinca-dp@example.com'))).toBe(true);
  });
});
