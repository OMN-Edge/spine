import { sealedBody } from './helpers/sealed.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import { getAccountsStore } from 'spine-core/store/index.js';
import { buildTestApp, loginAs } from './helpers/app.js';
import { createTestUser, giveJob } from './helpers/seed.js';
import { auth, codeOf, openSession, pageKey, proved, redeemClinic } from './helpers/dpop.js';
import { hashOf } from '../apps/tokens.js';
import { appKeys, dropboxCertificateOf } from './helpers/app-keys.js';
import { resetMailer, type Mailer, type MailMessage } from '../mail/index.js';

/**
 * A clinic's people hold their backbone session in their own page, never in the app's server (SECURITY.md M-62, docs/clinic-backbone.md): a `clinic`
 * sign-in's code comes back in the fragment and is redeemed with a proof by a key the page made (DPoP), never with the app's secret; the token, the
 * session and every call are bound to that key; a session made before calls were proved opens nothing; and a new drop-box key or a new clinic is told,
 * by Spine, to the people it concerns. Names and keys are invented.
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

  let from = 0;
  const consent = async (who: string, scope: string[] = ['openid', 'clinic'], verifier = b64(48)) => {
    const res = await app.inject({ method: 'POST', url: '/api/oauth/consent', headers: { cookie: cookies[who], 'x-forwarded-for': `10.11.0.${++from}` }, payload: { version: 0, client_id: appId, redirect_uri: BACK, scope, state: 'st-1', code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', sealed: null } });
    return { res, verifier };
  };
  const tokenForm = (code: string, verifier: string, extra: Record<string, string> = {}) => new URLSearchParams({ grant_type: 'authorization_code', code, client_id: appId, redirect_uri: BACK, code_verifier: verifier, ...extra }).toString();
  /** A person of the clinic signed in by their page: the key, the token and the session. */
  const signIn = async (who: string) => {
    const { res, verifier } = await consent(who);
    const page = await redeemClinic(app, { code: codeOf(res.json().redirect), client_id: appId, redirect_uri: BACK, code_verifier: verifier });
    const opened = await openSession(app, page.tokens.access_token, page.key);
    return { key: page.key, token: page.tokens.access_token!, session: opened.json().session as string };
  };
  const bb = async (session: string, method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) =>
    app.inject({ method, url, headers: auth(session, method, url), ...(payload !== undefined ? { payload: (await sealedBody(method, url, payload)) as Record<string, unknown> } : {}) });

  it('sends a clinic sign-in’s code back in the fragment, and refuses one that also asks for a patient’s scope', async () => {
    const { res } = await consent('ilinca');
    const back = new URL(res.json().redirect);
    expect(back.search).toBe('');
    expect(new URLSearchParams(back.hash.slice(1)).get('code')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(new URLSearchParams(back.hash.slice(1)).get('state')).toBe('st-1');
    // A patient's sign-in keeps its code in the query, for the app's server.
    expect(new URL((await consent('ilinca', ['openid', 'email'])).res.json().redirect).searchParams.get('code')).toBeTruthy();
    const mixed = await consent('ilinca', ['openid', 'clinic', 'health']);
    expect([mixed.res.statusCode, mixed.res.json().code]).toEqual([400, 'clinic_alone']);
  });

  it('keeps a dentist’s patient inbox through their staff sign-in, and their staff session through a patient’s approval', async () => {
    const noraId = (await getAccountsStore().users.findByEmail('nora-dp@example.com'))!.id;
    const inbox = (n: number) => ({ id: `inbox-both-${String(n).padStart(8, '0')}`, profile_id: 'profile-1', public_key: b64(32), sealed_private_key: b64(60), token_hash: createHash('sha256').update(`both${n}`).digest('hex'), clinic_pin: b64(80) });
    const asPatient = async (n: number) => {
      const res = await app.inject({ method: 'POST', url: '/api/oauth/consent', headers: { cookie: cookies.nora }, payload: { version: 0, client_id: appId, redirect_uri: BACK, scope: ['openid', 'visits'], code_challenge: b64(32), code_challenge_method: 'S256', sealed: b64(100), inbox: inbox(n) } });
      expect(res.statusCode).toBe(200);
    };
    const open = async () => (await getAccountsStore().inboxes.list(noraId)).filter(i => i.state === 'open').map(i => i.id);
    await asPatient(1);
    const staff = await signIn('nora');
    expect(await open()).toEqual([inbox(1).id]);
    await asPatient(2);
    expect(await open()).toEqual([inbox(2).id]);
    expect((await bb(staff.session, 'GET', '/api/backbone/clinics')).statusCode).toBe(200);
    // One connection under Account, with everything allowed; ending it ends both parts, and neither comes back with the other.
    const [grant] = (await app.inject({ method: 'GET', url: '/api/app-grants', headers: { cookie: cookies.nora } })).json().grants;
    expect(grant).toMatchObject({ scopes: ['openid', 'visits', 'clinic'], inbox_id: inbox(2).id });
    expect((await app.inject({ method: 'POST', url: `/api/app-grants/${grant.id}/end`, headers: { cookie: cookies.nora } })).statusCode).toBe(200);
    expect(await open()).toEqual([]);
    expect((await bb(staff.session, 'GET', '/api/backbone/clinics')).statusCode).toBe(401);
    await asPatient(3);
    expect(await getAccountsStore().apps.grantOf(noraId, appId)).toMatchObject({ scopes: ['openid', 'visits'], clinic_scopes: [] });
  });

  it('refuses a clinic code redeemed with the app’s secret, or with no proof by a key', async () => {
    const withSecret = await consent('ilinca');
    const refused = await app.inject({ method: 'POST', url: '/api/oauth/token', headers: { 'content-type': 'application/x-www-form-urlencoded', dpop: pageKey().proof('POST', '/api/oauth/token') }, payload: tokenForm(codeOf(withSecret.res.json().redirect), withSecret.verifier, { client_secret: secret }) });
    expect([refused.statusCode, refused.json().error]).toEqual([401, 'invalid_client']);
    const noProof = await consent('ilinca');
    const bare = await app.inject({ method: 'POST', url: '/api/oauth/token', headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: tokenForm(codeOf(noProof.res.json().redirect), noProof.verifier) });
    expect([bare.statusCode, bare.json().error]).toEqual([400, 'invalid_dpop_proof']);
    // Redeemed by the page, it is a token bound to the page's key.
    const ok = await consent('ilinca');
    const page = await redeemClinic(app, { code: codeOf(ok.res.json().redirect), client_id: appId, redirect_uri: BACK, code_verifier: ok.verifier });
    expect(page.tokens.token_type).toBe('DPoP');
    const claims = JSON.parse(Buffer.from(page.tokens.access_token!.split('.')[1], 'base64url').toString());
    expect(claims.cnf.jkt).toBe(createHash('sha256').update(JSON.stringify({ crv: 'P-256', kty: 'EC', x: page.key.jwk.x, y: page.key.jwk.y })).digest('base64url'));
  });

  it('opens a session only with a proof by the token’s key, and reads userinfo with a bound token only so', async () => {
    const { res, verifier } = await consent('ilinca', ['openid', 'email', 'clinic']);
    const page = await redeemClinic(app, { code: codeOf(res.json().redirect), client_id: appId, redirect_uri: BACK, code_verifier: verifier });
    const token = page.tokens.access_token!;
    // The app's server, holding the token but not the key, gets nothing with it.
    const copied = await app.inject({ method: 'POST', url: '/api/backbone/sessions', payload: { access_token: token } });
    expect([copied.statusCode, copied.json().code]).toEqual([401, 'proof']);
    expect((await openSession(app, token, pageKey())).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/oauth/userinfo', headers: { authorization: `Bearer ${token}` } })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/oauth/userinfo', headers: { authorization: `DPoP ${token}`, dpop: page.key.proof('GET', '/api/oauth/userinfo', token) } })).json().email).toBe('ilinca-dp@example.com');
    expect((await openSession(app, token, page.key)).statusCode).toBe(200);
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

  it('opens nothing with a session made before calls were proved', async () => {
    const userId = (await getAccountsStore().users.findByEmail('matei-dp@example.com'))!.id;
    const grantId = (await getAccountsStore().apps.grantOf(userId, appId))?.id ?? (await consent('matei'), (await getAccountsStore().apps.grantOf(userId, appId))!.id);
    const old = b64(32);
    const now = new Date();
    await getAccountsStore().backbone.putSession(userId, { token_hash: hashOf(old), app_id: appId, grant_id: grantId, jkt: '', expires_at: new Date(now.getTime() + 3_600_000).toISOString(), created_at: now.toISOString() });
    expect(await getAccountsStore().backbone.session(hashOf(old), new Date().toISOString())).toMatchObject({ jkt: '' });
    const url = '/api/backbone/clinics';
    for (const headers of [{ authorization: `Bearer ${old}` }, proved(pageKey(), old, 'GET', url)]) expect((await app.inject({ method: 'GET', url, headers })).statusCode).toBe(401);
  });

  it('tells the owner of a new clinic, and the owner and every reviewer of a new drop-box key, by mail and beside the app', async () => {
    const ilinca = await signIn('ilinca');
    const matei = await signIn('matei');
    const nora = await signIn('nora');
    sent = [];
    const made = (await bb(ilinca.session, 'POST', '/api/backbone/clinics', { name: 'Clinica Pinului', public_key: b64(32), wrapped: b64(80), recovery_key: b64(32), recovery_wrapped: b64(80) })).json();
    const c = `/api/backbone/clinics/${made.clinic.id}`;
    expect(sent.map(m => [m.to, m.subject])).toEqual([['ilinca-dp@example.com', 'A clinic was created under your account']]);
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
    // Beside the app under Account, without opening its log, and in the log with who made it; not in the app's feed.
    const grants = (await app.inject({ method: 'GET', url: '/api/app-grants', headers: { cookie: cookies.matei } })).json().grants;
    const mine = grants.find((g: { app: { id: string } | null }) => g.app?.id === appId);
    expect(mine.alerts).toEqual([expect.objectContaining({ kind: 'dropbox_keyed', clinic: 'Clinica Pinului', by: 'ilinca-dp@example.com' })]);
    const noraGrant = (await app.inject({ method: 'GET', url: '/api/app-grants', headers: { cookie: cookies.nora } })).json().grants.find((g: { app: { id: string } | null }) => g.app?.id === appId);
    expect(noraGrant.alerts).toEqual([]);
    const log = (await app.inject({ method: 'GET', url: `/api/app-grants/${mine.id}/log`, headers: { cookie: cookies.matei } })).json().entries;
    expect(log[0]).toMatchObject({ kind: 'dropbox_keyed', clinic: 'Clinica Pinului', by: 'ilinca-dp@example.com' });
  });
});
