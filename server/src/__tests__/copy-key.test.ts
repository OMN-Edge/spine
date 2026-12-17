import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import { getAccountsStore } from 'spine-core/store/index.js';
import { buildTestApp, loginAs } from './helpers/app.js';
import { createTestUser, giveJob } from './helpers/seed.js';

/**
 * The key for a clinic app's copies of a patient's chart (docs/clinic-backbone.md, step 10; SECURITY.md M-62), as the server sees it: the device makes it and
 * seals it to the app's page, the server only carries it to the app (`spine_page_sealed`) and counts its versions. An approval made again after the person
 * ended it moves the version on, so a key that leaked opens nothing sealed after; asking for the key alone (`/api/oauth/unlock`) changes nothing the person
 * allowed. Patients' keys are no longer made on the app's server from a half Spine kept. Every key, address and name is invented.
 */
const BACK = 'https://clinic-app.example/after-spine';
const b64 = (n: number) => randomBytes(n).toString('base64url');
const verifier = b64(48);
const challenge = createHash('sha256').update(verifier).digest('base64url');
/** What `crypto_box_seal` of a 32-byte seed is, in base64url: 80 bytes. */
const pageSealed = () => b64(80);

describe('the key for an app’s copies of the chart', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  let sofia = '', dev = '', desk = '';
  let appId = '', secret = '', sofiaId = '';
  const call = (method: 'GET' | 'POST' | 'PUT', url: string, cookie: string | null, payload?: unknown) =>
    app.inject({ method, url, headers: cookie ? { cookie } : {}, ...(payload !== undefined ? { payload: payload as Record<string, unknown> } : {}) });
  const version = async () => (await call('GET', `/api/oauth/apps/${appId}?redirect_uri=${encodeURIComponent(BACK)}`, sofia)).json().app.version as number;
  const copyVersion = async () => (await call('GET', `/api/oauth/apps/${appId}/copy-key`, sofia)).json().version as number;
  const consent = async (over: Record<string, unknown> = {}) => call('POST', '/api/oauth/consent', sofia, {
    version: await version(), client_id: appId, redirect_uri: BACK, scope: ['openid', 'email'], state: 'st-0', nonce: 'n-0', code_challenge: challenge, code_challenge_method: 'S256',
    sealed: b64(100), page_sealed: pageSealed(), copy_key_version: await copyVersion(), ...over,
  });
  const unlock = async (over: Record<string, unknown> = {}, cookie: string | null = sofia) => call('POST', '/api/oauth/unlock', cookie, {
    client_id: appId, redirect_uri: BACK, scope: ['openid'], state: 'st-1', nonce: 'n-1', code_challenge: challenge, code_challenge_method: 'S256',
    sealed: b64(100), page_sealed: pageSealed(), copy_key_version: (await getAccountsStore().apps.grantOf(sofiaId, appId))?.copy_key_version ?? 1, ...over,
  });
  const codeOf = (res: { json: () => { redirect: string } }) => new URL(res.json().redirect).searchParams;
  const exchange = (code: string) => app.inject({
    method: 'POST', url: '/api/oauth/token', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    payload: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: appId, redirect_uri: BACK, code_verifier: verifier, client_secret: secret }).toString(),
  });
  const grant = async () => (await getAccountsStore().apps.grantOf(sofiaId, appId))!;
  const end = async () => expect((await call('POST', `/api/app-grants/${(await grant()).id}/end`, sofia, {})).statusCode).toBe(200);

  beforeAll(async () => {
    app = await buildTestApp({ admin: { admins: () => new Set(['admin-ck@example.com']), secondStep: false } });
    for (const e of ['admin-ck@example.com', 'dev-ck@example.com', 'sofia-ck@example.com', 'desk-ck@example.com']) await createTestUser(e);
    await giveJob('desk-ck@example.com', { support: true }, false);
    [dev, sofia, desk] = await Promise.all(['dev-ck@example.com', 'sofia-ck@example.com', 'desk-ck@example.com'].map(e => loginAs(app, e)));
    const made = (await call('POST', '/api/clinic-apps', dev, { name: 'Clinica Exemplu', contact: 'dev-ck@example.com', redirect_uris: [BACK], sign_key: b64(32), box_key: b64(32), confidential: true })).json();
    appId = made.app.id;
    secret = made.client_secret;
    await call('POST', `/api/admin/clinic-apps/${appId}/decision`, desk, { decision: 'open' });
    sofiaId = (await getAccountsStore().users.findByEmail('sofia-ck@example.com'))!.id;
  });
  afterAll(async () => { await app.close(); });

  it('reaches the app beside what is sealed to it, at the version the server counts, and is refused at another', async () => {
    expect(await copyVersion()).toBe(1);
    expect((await consent({ copy_key_version: 2 })).json().code).toBe('copy_key_version');
    const page = pageSealed();
    const res = await consent({ page_sealed: page });
    expect(res.statusCode).toBe(200);
    const tokens = (await exchange(codeOf(res).get('code')!)).json();
    expect(tokens.spine_page_sealed).toBe(page);
    expect(tokens.spine_sealed).toMatch(/^[A-Za-z0-9_-]+$/);
    expect((await grant()).copy_key_version).toBe(1);
  });

  it('is never alone, never another length, and an approval without it carries none', async () => {
    expect((await consent({ sealed: null })).json().code).toBe('page_sealed');
    expect((await consent({ page_sealed: b64(81) })).json().code).toBe('page_sealed');
    expect((await consent({ page_sealed: `${pageSealed().slice(1)}=` })).json().code).toBe('page_sealed');
    const res = await consent({ page_sealed: undefined, copy_key_version: undefined });
    expect(res.statusCode).toBe(200);
    expect((await exchange(codeOf(res).get('code')!)).json().spine_page_sealed).toBeNull();
  });

  it('stays the same while the approval stands, and moves on when the person ended it and approved again', async () => {
    expect((await consent()).statusCode).toBe(200);
    expect((await grant()).copy_key_version).toBe(1);
    await end();
    expect(await copyVersion()).toBe(2);
    // The device made it at the old version: refused, so the app's copies are never sealed to a key the page cannot open.
    expect((await consent({ copy_key_version: 1 })).json().code).toBe('copy_key_version');
    expect((await consent()).statusCode).toBe(200);
    expect((await grant()).copy_key_version).toBe(2);
    expect(await copyVersion()).toBe(2);
  });

  it('is given alone within an approval that stands, and changes nothing the person allowed', async () => {
    expect((await consent({ scope: ['openid', 'email', 'visits'], inbox: { id: 'inbox-copykey-0001', profile_id: 'profile-1', public_key: b64(32), sealed_private_key: b64(60), token_hash: createHash('sha256').update('ck1').digest('hex'), clinic_pin: b64(80) } })).statusCode).toBe(200);
    const before = await grant();
    const inboxes = (await getAccountsStore().inboxes.list(sofiaId)).filter(i => i.state === 'open').map(i => i.id);
    const page = pageSealed();
    const res = await unlock({ page_sealed: page });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(codeOf(res).get('state')).toBe('st-1');
    const tokens = (await exchange(codeOf(res).get('code')!)).json();
    expect(tokens).toMatchObject({ scope: 'openid', spine_page_sealed: page });
    expect(tokens.spine_sealed).toMatch(/^[A-Za-z0-9_-]+$/);
    // The same approval, its scopes, its inbox and its version: asked alone, the key is not a new approval.
    expect(await grant()).toEqual(before);
    expect((await getAccountsStore().inboxes.list(sofiaId)).filter(i => i.state === 'open').map(i => i.id)).toEqual(inboxes);
  });

  it('is not given alone outside an approval that covers it: more than openid and email, an approval ended, an app changed since, or another version', async () => {
    expect(codeOf(await unlock({ scope: ['openid', 'visits'] })).get('error')).toBe('consent_required');
    expect((await unlock({ copy_key_version: 7 })).json().code).toBe('copy_key_version');
    expect((await unlock({ page_sealed: undefined })).json().code).toBe('page_sealed');
    expect((await unlock({ sealed: undefined })).json().code).toBe('page_sealed');
    expect((await unlock({}, null)).statusCode).toBe(401);
    expect((await call('POST', '/api/oauth/unlock', sofia, { client_id: appId, redirect_uri: 'https://elsewhere.example/', scope: ['openid'] })).statusCode).toBe(404);
    // The app changed what a person approves: the window again.
    expect((await call('PUT', `/api/clinic-apps/${appId}`, dev, { name: 'Clinica Exemplu Nouă', contact: 'dev-ck@example.com', redirect_uris: [BACK] })).statusCode).toBe(200);
    await call('POST', `/api/admin/clinic-apps/${appId}/decision`, desk, { decision: 'open' });
    expect(codeOf(await unlock()).get('error')).toBe('consent_required');
    expect((await consent()).statusCode).toBe(200);
    await end();
    expect(codeOf(await unlock()).get('error')).toBe('consent_required');
  });

  it('goes only to an app with a secret, so a code that leaked to whoever started the sign-in opens nothing', async () => {
    const pub = (await call('POST', '/api/clinic-apps', dev, { name: 'Clinica Fără Server', contact: 'dev-ck@example.com', redirect_uris: [BACK], sign_key: b64(32), box_key: b64(32), confidential: false })).json().app.id as string;
    await call('POST', `/api/admin/clinic-apps/${pub}/decision`, desk, { decision: 'open' });
    const shown = (await call('GET', `/api/oauth/apps/${pub}?redirect_uri=${encodeURIComponent(BACK)}`, sofia)).json().app.version;
    const base = { version: shown, client_id: pub, redirect_uri: BACK, scope: ['openid'], code_challenge: challenge, code_challenge_method: 'S256', sealed: b64(100) };
    expect((await call('POST', '/api/oauth/consent', sofia, { ...base, page_sealed: pageSealed(), copy_key_version: 1 })).json().code).toBe('confidential');
    expect((await call('POST', '/api/oauth/consent', sofia, base)).statusCode).toBe(200);
    expect((await call('POST', '/api/oauth/unlock', sofia, { ...base, page_sealed: pageSealed(), copy_key_version: 1 })).json().code).toBe('confidential');
  });

  it('keeps the app’s key as the device pinned it with the approval, gives it back to the device, and never changes it on its own', async () => {
    const pin = b64(72);
    expect((await consent({ app_pin: pin })).statusCode).toBe(200);
    expect((await call('GET', `/api/oauth/apps/${appId}/copy-key`, sofia)).json().pin).toBe(pin);
    // An approval that names none keeps the one kept; one the device made again replaces it; something that is not one is refused, and nothing is written.
    expect((await consent()).statusCode).toBe(200);
    expect((await grant()).app_pin).toBe(pin);
    expect((await consent({ app_pin: 'not a pin!' })).json().code).toBe('app_pin');
    const again = b64(72);
    expect((await consent({ app_pin: again })).statusCode).toBe(200);
    expect((await grant()).app_pin).toBe(again);
    // Asking for the key alone leaves it as it is; an ended approval still names it, so the next window can say whether the app's key changed.
    expect((await unlock()).statusCode).toBe(200);
    expect((await grant()).app_pin).toBe(again);
    await end();
    expect((await call('GET', `/api/oauth/apps/${appId}/copy-key`, sofia)).json().pin).toBe(again);
  });

  it('is never in a silent sign-in', async () => {
    expect((await consent()).statusCode).toBe(200);
    const res = await call('POST', '/api/oauth/silent', sofia, { client_id: appId, redirect_uri: BACK, response_type: 'code', scope: 'openid', prompt: 'none', code_challenge: challenge, code_challenge_method: 'S256' });
    expect((await exchange(codeOf(res).get('code')!)).json().spine_page_sealed).toBeNull();
  });

  it('is no longer made on the app’s server from a half Spine kept: the routes are gone', async () => {
    for (const url of ['/api/backbone/key-shares', '/api/backbone/key-shares/forget']) expect((await call('POST', url, null, { label: 'a'.repeat(32) })).statusCode).toBe(404);
    expect((await call('PUT', `/api/clinic-apps/${appId}/share-from`, dev, { addresses: [] })).statusCode).toBe(404);
  });
});
