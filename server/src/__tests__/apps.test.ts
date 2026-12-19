import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto';
import { getAccountsStore } from 'spine-core/store/index.js';
import { buildTestApp, loginAs } from './helpers/app.js';
import { createTestUser, giveJob } from './helpers/seed.js';
import { deleteAccount } from '../identity/index.js';
import { resetMailer, type MailMessage } from '../mail/index.js';
import { runCli } from '../cli.js';
import { appGivenMail, ONE_ADDRESS } from '../apps/give.js';

/**
 * "Sign in with Spine" through the composed app, played from a clinic app's side as docs/integrations.md tells it (SECURITY.md M-61): an app is
 * registered and waits for the support job; a person allows it on the consent page with PKCE and an exact return address; the app exchanges the code
 * once for an ID token it checks with the published key; a wrong verifier, another address, a used code or an ended grant gets nothing; the person
 * ends it, and the inbox made for it ends too. Every key, address and name is invented.
 */
const ADMIN = 'admin-apps@example.com';
const BACK = 'https://clinic-app.example/after-spine';
const b64 = (n: number) => randomBytes(n).toString('base64url');
const verifier = b64(48);
const challenge = createHash('sha256').update(verifier).digest('base64url');

describe('Sign in with Spine', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  let dev: string, sofia: string, desk: string, mkt: string;
  let appId = '';
  let secret = '';
  beforeAll(async () => {
    app = await buildTestApp({ admin: { admins: () => new Set([ADMIN]), secondStep: false } });
    for (const e of [ADMIN, 'dev-ap@example.com', 'sofia-ap@example.com', 'desk-ap@example.com', 'mkt-ap@example.com']) await createTestUser(e);
    await giveJob('desk-ap@example.com', { support: true }, false);
    await giveJob('mkt-ap@example.com', { marketing: 'change' }, false);
    [dev, sofia, desk, mkt] = await Promise.all(['dev-ap@example.com', 'sofia-ap@example.com', 'desk-ap@example.com', 'mkt-ap@example.com'].map(e => loginAs(app, e)));
  });
  afterAll(async () => { await app.close(); });
  const call = (method: 'GET' | 'POST' | 'PUT', url: string, cookie: string | null, payload?: unknown, headers: Record<string, string> = {}) =>
    app.inject({ method, url, headers: { ...(cookie ? { cookie } : {}), ...headers }, ...(payload !== undefined ? { payload: payload as Record<string, unknown> } : {}) });
  const inbox = (n: number) => ({ id: `inbox-for-app-${String(n).padStart(6, '0')}`, profile_id: 'profile-1', public_key: b64(32), sealed_private_key: b64(60), token_hash: createHash('sha256').update(`t${n}`).digest('hex'), clinic_pin: b64(80) });
  // The device makes a new inbox each time the person allows the app.
  let made = 100;
  // As the page does: the version of the app it showed goes with the approval.
  const shownVersion = async () => (await call('GET', `/api/oauth/apps/${appId}?redirect_uri=${encodeURIComponent(BACK)}`, sofia)).json().app?.version ?? 0;
  const consent = async (over: Record<string, unknown> = {}) => call('POST', '/api/oauth/consent', sofia, {
    version: await shownVersion(), client_id: appId, redirect_uri: BACK, scope: ['openid', 'email', 'visits'], state: 'st-1', nonce: 'n-1', code_challenge: challenge, code_challenge_method: 'S256', sealed: b64(100), inbox: inbox(made++), ...over,
  });
  const exchange = (code: string, over: Record<string, string> = {}) => app.inject({
    method: 'POST', url: '/api/oauth/token', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'https://clinic-app.example' },
    payload: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: appId, redirect_uri: BACK, code_verifier: verifier, client_secret: secret, ...over }).toString(),
  });

  it('registers an app that waits for the support job, and shows nothing of it until it is open', async () => {
    const fields = { name: 'Clinica Exemplu', contact: 'dev@example.com', redirect_uris: [BACK], sign_key: b64(32), box_key: b64(32) };
    expect((await call('POST', '/api/clinic-apps', dev, { ...fields, redirect_uris: ['http://clinic-app.example/x'] })).statusCode).toBe(400);
    expect((await call('POST', '/api/clinic-apps', dev, { ...fields, redirect_uris: ['https://clinic-app.example/x#frag'] })).statusCode).toBe(400);
    const made = (await call('POST', '/api/clinic-apps', dev, { ...fields, confidential: true })).json();
    appId = made.app.id;
    secret = made.client_secret;
    expect(made.app).toMatchObject({ state: 'review', confidential: true });
    expect(secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect((await call('GET', `/api/oauth/apps/${appId}?redirect_uri=${encodeURIComponent(BACK)}`, null)).statusCode).toBe(404);
    expect((await call('GET', '/api/admin/clinic-apps', mkt)).statusCode).toBe(403);
    expect((await call('GET', '/api/admin/clinic-apps', desk)).json().apps).toEqual([expect.objectContaining({ id: appId, owner_email: 'dev-ap@example.com' })]);
    expect((await call('POST', `/api/admin/clinic-apps/${appId}/decision`, desk, { decision: 'open' })).statusCode).toBe(200);
    expect((await call('GET', `/api/oauth/apps/${appId}?redirect_uri=${encodeURIComponent(BACK)}`, null)).json().app).toMatchObject({ name: 'Clinica Exemplu' });
    // Only to an address it registered.
    expect((await call('GET', `/api/oauth/apps/${appId}?redirect_uri=${encodeURIComponent('https://evil.example/x')}`, null)).statusCode).toBe(404);
  });

  it('gives the app a code once, for its own address and PKCE, and an ID token signed with the published key', async () => {
    expect((await consent({ redirect_uri: 'https://evil.example/x' })).json().code).toBe('redirect_uri');
    expect((await consent({ scope: ['email'] })).json().code).toBe('scope');
    expect((await consent({ code_challenge_method: 'plain' })).json().code).toBe('pkce');
    expect((await consent({ inbox: undefined })).json().code).toBe('inbox');
    const back = new URL((await consent()).json().redirect);
    expect(back.origin + back.pathname).toBe(BACK);
    expect(back.searchParams.get('state')).toBe('st-1');
    const code = back.searchParams.get('code')!;
    // A wrong verifier or a missing secret costs the code: it is good once.
    expect((await exchange(code, { code_verifier: b64(48) })).json().error).toBe('invalid_grant');
    expect((await exchange(code)).json().error).toBe('invalid_grant');
    const code2 = new URL((await consent()).json().redirect).searchParams.get('code')!;
    expect((await exchange(code2, { client_secret: 'wrong' })).statusCode).toBe(401);
    const code3 = new URL((await consent()).json().redirect).searchParams.get('code')!;
    const res = await exchange(code3);
    expect(res.headers['access-control-allow-origin']).toBe('*');
    const tokens = res.json();
    expect(tokens).toMatchObject({ token_type: 'Bearer', scope: 'openid email visits', spine_sealed: expect.any(String) });
    // The app checks the token with the key Spine publishes.
    const discovery = (await call('GET', '/.well-known/openid-configuration', null)).json();
    expect(discovery).toMatchObject({ code_challenge_methods_supported: ['S256'], id_token_signing_alg_values_supported: ['EdDSA'] });
    const [jwk] = (await call('GET', '/api/oauth/jwks', null)).json().keys;
    const [h, p, sig] = tokens.id_token.split('.');
    expect(verify(null, Buffer.from(`${h}.${p}`), createPublicKey({ key: jwk, format: 'jwk' }), Buffer.from(sig, 'base64url'))).toBe(true);
    const claims = JSON.parse(Buffer.from(p, 'base64url').toString());
    expect(claims).toMatchObject({ aud: appId, nonce: 'n-1', email: 'sofia-ap@example.com', iss: discovery.issuer });
    expect(claims.sub).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect((await call('GET', '/api/oauth/userinfo', null, undefined, { authorization: `Bearer ${tokens.access_token}` })).json()).toMatchObject({ sub: claims.sub, email: 'sofia-ap@example.com' });
    expect((await call('GET', '/api/oauth/userinfo', null, undefined, { authorization: `Bearer ${tokens.id_token}` })).statusCode).toBe(401);
    // Neither token carries her account's id, so two apps cannot join her by it; the access token is typed as one.
    const sofiaId = (await getAccountsStore().users.findByEmail('sofia-ap@example.com'))!.id;
    for (const token of [tokens.id_token, tokens.access_token]) expect(Buffer.from(token.split('.')[1], 'base64url').toString()).not.toContain(sofiaId);
    expect(JSON.parse(Buffer.from(tokens.access_token.split('.')[0], 'base64url').toString()).typ).toBe('at+jwt');
  });

  it('hands back state and nonce exactly as sent, and leaves no inbox behind a consent it refused', async () => {
    const sofiaId = (await getAccountsStore().users.findByEmail('sofia-ap@example.com'))!.id;
    const back = new URL((await consent({ state: '  spaced state ', nonce: ' n ' })).json().redirect);
    expect(back.searchParams.get('state')).toBe('  spaced state ');
    const before = (await getAccountsStore().inboxes.list(sofiaId)).filter(i => i.state === 'open').length;
    expect((await consent({ practice: '../nope' })).statusCode).toBe(400);
    expect((await getAccountsStore().inboxes.list(sofiaId)).filter(i => i.state === 'open').length).toBe(before);
  });

  it('makes one inbox for the app, ends the one it replaces, and ends both what was allowed and the inbox when the person says', async () => {
    const sofiaId = (await getAccountsStore().users.findByEmail('sofia-ap@example.com'))!.id;
    // Allowed again with a new inbox: the earlier one ends.
    await consent({ inbox: inbox(2) });
    const inboxes = await getAccountsStore().inboxes.list(sofiaId);
    expect(inboxes.filter(i => i.state === 'open').map(i => i.id)).toEqual([inbox(2).id]);
    // Ten open at most for an account, so one cannot fill the server with inboxes; the one an app replaces does not count.
    for (let n = 0; n < 9; n++) await getAccountsStore().inboxes.create(sofiaId, { ...inbox(500 + n), label: 'x', created_at: new Date().toISOString() });
    expect((await consent({ inbox: inbox(600) })).statusCode).toBe(200);
    await getAccountsStore().inboxes.create(sofiaId, { ...inbox(700), label: 'x', created_at: new Date().toISOString() });
    expect((await consent({ inbox: inbox(601) })).json().code).toBe('too_many');
    for (let n = 0; n < 9; n++) await getAccountsStore().inboxes.end(sofiaId, inbox(500 + n).id, new Date().toISOString());
    await getAccountsStore().inboxes.end(sofiaId, inbox(700).id, new Date().toISOString());
    expect(inboxes.find(i => i.id === inbox(2).id)).toMatchObject({ app_id: appId, label: 'Clinica Exemplu' });
    const grants = (await call('GET', '/api/app-grants', sofia)).json().grants;
    expect(grants).toEqual([expect.objectContaining({ app: expect.objectContaining({ name: 'Clinica Exemplu' }), scopes: ['openid', 'email', 'visits'], state: 'open' })]);
    const code = new URL((await consent({ inbox: inbox(3) })).json().redirect).searchParams.get('code')!;
    expect((await call('POST', `/api/app-grants/${grants[0].id}/end`, sofia)).statusCode).toBe(200);
    expect((await getAccountsStore().inboxes.list(sofiaId)).every(i => i.state === 'ended')).toBe(true);
    expect((await exchange(code)).json().error).toBe('invalid_grant');
  });

  it('keeps the keys out of a change: they are replaced on their own, which sends the app back and tells the support job', async () => {
    const before = (await call('GET', '/api/clinic-apps', dev)).json().apps[0];
    const changed = (await call('PUT', `/api/clinic-apps/${appId}`, dev, { name: 'Clinica Exemplu', contact: 'dev@example.com', redirect_uris: [BACK], sign_key: b64(32), box_key: b64(32) })).json().app;
    expect(changed).toMatchObject({ sign_key: before.sign_key, box_key: before.box_key, state: 'review', keys_changed_at: null });
    expect((await call('POST', `/api/admin/clinic-apps/${appId}/decision`, desk, { decision: 'open' })).statusCode).toBe(200);
    expect((await call('PUT', `/api/clinic-apps/${appId}/keys`, sofia, { sign_key: b64(32), box_key: b64(32) })).statusCode).toBe(404);
    const same = b64(32);
    expect((await call('PUT', `/api/clinic-apps/${appId}/keys`, dev, { sign_key: same, box_key: same })).statusCode).toBe(400);
    const replaced = (await call('PUT', `/api/clinic-apps/${appId}/keys`, dev, { sign_key: b64(32), box_key: b64(32) })).json().app;
    expect(replaced.sign_key).not.toBe(before.sign_key);
    expect(replaced).toMatchObject({ state: 'review', keys_changed_at: expect.any(String) });
    expect((await call('GET', '/api/admin/clinic-apps', desk)).json().apps.find((a: { id: string }) => a.id === appId)).toMatchObject({ keys_changed_at: replaced.keys_changed_at });
    expect((await call('POST', `/api/admin/clinic-apps/${appId}/decision`, desk, { decision: 'open' })).statusCode).toBe(200);
  });

  it('keeps a sealed copy of the key file only for its owner, and only with a second step at sign-in', async () => {
    const sealed = b64(400);
    expect((await call('PUT', `/api/clinic-apps/${appId}/sealed-keys`, dev, { sealed })).json().code).toBe('second_step');
    const devId = (await getAccountsStore().users.findByEmail('dev-ap@example.com'))!.id;
    await getAccountsStore().users.setEmailSecondFactor(devId, true);
    expect((await call('PUT', `/api/clinic-apps/${appId}/sealed-keys`, dev, { sealed: 'not sealed!' })).statusCode).toBe(400);
    expect((await call('PUT', `/api/clinic-apps/${appId}/sealed-keys`, dev, { sealed })).statusCode).toBe(200);
    expect((await call('GET', '/api/clinic-apps', dev)).json().apps[0].has_sealed_keys).toBe(true);
    expect((await call('GET', `/api/clinic-apps/${appId}/sealed-keys`, dev)).json().sealed).toBe(sealed);
    // Another account gets nothing of it (refused before the app is looked up: it has no second step).
    const theirs = await call('GET', `/api/clinic-apps/${appId}/sealed-keys`, sofia);
    expect(theirs.statusCode).not.toBe(200);
    expect(theirs.body).not.toContain(sealed);
    // The list the support job reads never carries the copy.
    expect(JSON.stringify((await call('GET', '/api/admin/clinic-apps', desk)).json())).not.toContain(sealed);
    // The second step turned off: the copy is kept but not handed out, until it is on again.
    await getAccountsStore().users.setEmailSecondFactor(devId, false);
    expect((await call('GET', `/api/clinic-apps/${appId}/sealed-keys`, dev)).json().code).toBe('second_step');
    await getAccountsStore().users.setEmailSecondFactor(devId, true);
    expect((await call('GET', `/api/clinic-apps/${appId}/sealed-keys`, dev)).json().sealed).toBe(sealed);
    expect((await call('PUT', `/api/clinic-apps/${appId}/sealed-keys`, dev, { sealed: null })).statusCode).toBe(200);
    expect((await call('GET', `/api/clinic-apps/${appId}/sealed-keys`, dev)).statusCode).toBe(404);
    await getAccountsStore().users.setEmailSecondFactor(devId, false);
  });

  it('counts what the app used, month by month, for its builder and the support job, and never names a person', async () => {
    // Signed in twice this month by the same person: two sign-ins, one person. And a visit sent to the inbox made for it.
    const token = b64(32);
    const box = { ...inbox(950), token_hash: createHash('sha256').update(token).digest('hex') };
    for (const over of [{}, { inbox: box }]) {
      const res = await consent(over);
      expect(res.statusCode, res.body).toBe(200);
      expect((await exchange(new URL(res.json().redirect).searchParams.get('code')!)).statusCode).toBe(200);
    }
    const body = b64(300);
    expect((await call('POST', `/api/inbox/${box.id}/deliveries`, null, { body }, { authorization: `Bearer ${token}` })).statusCode).toBe(200);
    const used = (await call('GET', `/api/clinic-apps/${appId}/usage`, dev)).json();
    const month = new Date().toISOString().slice(0, 7);
    expect(used.months[0].month).toBe(month);
    // Three sign-ins in all this month (one in the test before), by one person.
    expect(used.months[0].amounts).toMatchObject({ sign_ins: 3, people: 1, deliveries: 1, delivery_bytes: body.length });
    expect(used.now).toEqual({ connected: 1, clinics: 0, stored_bytes: 0, patients: 0, treated: 0 });
    expect(JSON.stringify(used)).not.toContain('sofia');
    // Another account's app is not theirs to see; the support job sees it, marketing does not.
    expect((await call('GET', `/api/clinic-apps/${appId}/usage`, sofia)).statusCode).toBe(404);
    expect((await call('GET', `/api/admin/clinic-apps/${appId}/usage`, desk)).json().months[0].amounts.sign_ins).toBe(3);
    expect((await call('GET', `/api/admin/clinic-apps/${appId}/usage`, mkt)).statusCode).toBe(403);
  });

  it('lets the support job close an open app: what people allowed it ends, its inboxes take nothing, and its tokens stop working', async () => {
    const sofiaId = (await getAccountsStore().users.findByEmail('sofia-ap@example.com'))!.id;
    const code = new URL((await consent({ inbox: inbox(900) })).json().redirect).searchParams.get('code')!;
    const tokens = (await exchange(code)).json();
    expect((await call('GET', '/api/admin/clinic-apps', desk)).json().apps.map((a: { id: string; state: string }) => [a.id, a.state])).toEqual([[appId, 'open']]);
    expect((await call('POST', `/api/admin/clinic-apps/${appId}/decision`, desk, { decision: 'declined', note: 'It asked patients for their passwords.' })).statusCode).toBe(200);
    expect((await getAccountsStore().apps.grantOf(sofiaId, appId))?.state).toBe('ended');
    expect((await getAccountsStore().inboxes.list(sofiaId)).find(i => i.id === inbox(900).id)?.state).toBe('ended');
    expect((await call('GET', '/api/oauth/userinfo', null, undefined, { authorization: `Bearer ${tokens.access_token}` })).statusCode).toBe(401);
    expect((await call('GET', `/api/oauth/apps/${appId}?redirect_uri=${encodeURIComponent(BACK)}`, null)).statusCode).toBe(404);
  });
});

/**
 * A clinic app outlives the account that registered it (docs/integrations.md, "When its developer's account is deleted"): the account goes, the app
 * keeps signing its people in with the keys its server holds, nobody can change it, and the support job gives it to another account, on the admin
 * page or the command line, which is told by mail and changes it from then on. Every address and name is invented.
 */
describe('a clinic app whose developer’s account is deleted', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  let dev: string, ana: string, desk: string, mkt: string, next: string;
  let appId = '';
  let secret = '';
  const sent: MailMessage[] = [];
  const lines: string[] = [];
  const io = { out: (l: string) => lines.push(l), err: (l: string) => lines.push(l), readPassword: async () => '' };
  beforeAll(async () => {
    resetMailer({ enabled: true, async send(message) { sent.push(message); } });
    app = await buildTestApp({ admin: { admins: () => new Set(), secondStep: false } });
    for (const e of ['dev-gone@example.com', 'ana-gone@example.com', 'desk-gone@example.com', 'mkt-gone@example.com', 'next-gone@example.com', 'later-gone@example.com']) await createTestUser(e);
    await giveJob('desk-gone@example.com', { support: true }, false);
    await giveJob('mkt-gone@example.com', { marketing: 'change' }, false);
    [dev, ana, desk, mkt, next] = await Promise.all(['dev-gone@example.com', 'ana-gone@example.com', 'desk-gone@example.com', 'mkt-gone@example.com', 'next-gone@example.com'].map(e => loginAs(app, e)));
    const made = (await call('POST', '/api/clinic-apps', dev, { name: 'Clinica Rămasă', contact: 'dev@example.com', redirect_uris: [BACK], sign_key: b64(32), box_key: b64(32), confidential: true })).json();
    appId = made.app.id;
    secret = made.client_secret;
    expect((await call('POST', `/api/admin/clinic-apps/${appId}/decision`, desk, { decision: 'open' })).statusCode).toBe(200);
  });
  afterAll(async () => { await app.close(); resetMailer(null); });
  const call = (method: 'GET' | 'POST' | 'PUT', url: string, cookie: string | null, payload?: unknown) =>
    app.inject({ method, url, headers: cookie ? { cookie } : {}, ...(payload !== undefined ? { payload: payload as Record<string, unknown> } : {}) });
  let n = 0;
  /** Ana allows the app and it exchanges the code with its secret: what its server does at every sign-in. */
  const signIn = async () => {
    const version = (await call('GET', `/api/oauth/apps/${appId}?redirect_uri=${encodeURIComponent(BACK)}`, ana)).json().app?.version ?? 0;
    const inbox = { id: `inbox-gone-${String(n++).padStart(10, '0')}`, profile_id: 'profile-1', public_key: b64(32), sealed_private_key: b64(60), token_hash: createHash('sha256').update(`g${n}`).digest('hex'), clinic_pin: b64(80) };
    const consent = await call('POST', '/api/oauth/consent', ana, { version, client_id: appId, redirect_uri: BACK, scope: ['openid', 'visits'], code_challenge: challenge, code_challenge_method: 'S256', sealed: b64(100), inbox });
    const code = new URL(consent.json().redirect).searchParams.get('code')!;
    return app.inject({ method: 'POST', url: '/api/oauth/token', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: appId, redirect_uri: BACK, code_verifier: verifier, client_secret: secret }).toString() });
  };

  it('keeps the app working, with what people allowed it, and lets nobody change it', async () => {
    expect((await signIn()).statusCode).toBe(200);
    const devId = (await getAccountsStore().users.findByEmail('dev-gone@example.com'))!.id;
    const anaId = (await getAccountsStore().users.findByEmail('ana-gone@example.com'))!.id;
    await deleteAccount(devId);
    expect(await getAccountsStore().apps.byId(appId)).toMatchObject({ user_id: null, state: 'open' });
    expect((await getAccountsStore().apps.grantOf(anaId, appId))?.state).toBe('open');
    expect((await getAccountsStore().inboxes.list(anaId)).filter(i => i.state === 'open').map(i => i.app_id)).toEqual([appId]);
    expect((await signIn()).statusCode).toBe(200);
    expect((await call('GET', '/api/admin/clinic-apps', desk)).json().apps).toEqual([expect.objectContaining({ id: appId, owner_email: null, needs_developer: true })]);
    expect((await call('GET', '/api/clinic-apps', next)).json().apps).toEqual([]);
    expect((await call('PUT', `/api/clinic-apps/${appId}`, next, { name: 'Taken', redirect_uris: [BACK] })).statusCode).toBe(404);
  });

  it('is given by the support job to an account with a confirmed address, which is told and changes it from then on', async () => {
    expect((await call('POST', `/api/admin/clinic-apps/${appId}/developer`, mkt, { email: 'next-gone@example.com' })).statusCode).toBe(403);
    expect((await call('POST', `/api/admin/clinic-apps/${appId}/developer`, desk, { email: 'nobody-gone@example.com' })).json()).toMatchObject({ code: 'no_account' });
    await getAccountsStore().users.create({ id: 'unconfirmed-gone', email: 'unconfirmed-gone@example.com', passwordHash: 'x', createdAt: new Date().toISOString(), verifiedAt: null });
    expect((await call('POST', `/api/admin/clinic-apps/${appId}/developer`, desk, { email: 'unconfirmed-gone@example.com' })).json()).toMatchObject({ code: 'no_account' });
    sent.length = 0;
    expect((await call('POST', `/api/admin/clinic-apps/${appId}/developer`, desk, { email: 'Next-Gone@example.com' })).statusCode).toBe(200);
    // The new developer is told, and so is the contact address the gone developer typed on the app: that it has a new developer, not who, and no secret.
    await vi.waitFor(() => expect(sent.map(m => m.to).sort()).toEqual(['dev@example.com', 'next-gone@example.com']));
    expect(sent.find(m => m.to === 'next-gone@example.com')!.text).toContain('Clinica Rămasă');
    const told = sent.find(m => m.to === 'dev@example.com')!;
    expect(told.subject).toBe('The clinic app “Clinica Rămasă” has a new developer');
    expect(`${told.subject}${told.text}${told.html ?? ''}`).not.toMatch(/next-gone|client_secret/);
    expect(told.text).not.toContain(secret);
    expect((await call('POST', `/api/admin/clinic-apps/${appId}/developer`, desk, { email: 'later-gone@example.com' })).json()).toMatchObject({ code: 'has_developer' });
    expect((await call('GET', '/api/clinic-apps', next)).json().apps).toEqual([expect.objectContaining({ id: appId, name: 'Clinica Rămasă' })]);
    expect((await call('PUT', `/api/clinic-apps/${appId}`, next, { name: 'Clinica Rămasă Nord', redirect_uris: [BACK] })).statusCode).toBe(200);
    expect((await call('GET', '/api/admin/clinic-apps', desk)).json().apps).toEqual([expect.objectContaining({ id: appId, owner_email: 'next-gone@example.com', needs_developer: false })]);
  });

  it('is given from the command line too, once its developer’s account is gone again, and tells no contact that is the new developer’s own address', async () => {
    expect((await call('PUT', `/api/clinic-apps/${appId}`, next, { name: 'Clinica Rămasă Nord', contact: 'Later-Gone@example.com', redirect_uris: [BACK] })).statusCode).toBe(200);
    await deleteAccount((await getAccountsStore().users.findByEmail('next-gone@example.com'))!.id);
    lines.length = 0;
    sent.length = 0;
    expect(await runCli(['give-app', 'not-an-id', 'later-gone@example.com'], io)).toBe(2);
    expect(await runCli(['give-app', appId, 'nobody-gone@example.com'], io)).toBe(1);
    expect(await runCli(['give-app', appId, 'later-gone@example.com'], io)).toBe(0);
    expect(await runCli(['give-app', appId, 'later-gone@example.com'], io)).toBe(1);
    expect(lines.join('\n')).toContain(`gave ${appId} to later-gone@example.com`);
    await vi.waitFor(() => expect(sent.map(m => m.subject)).toContain('A clinic app was given to you'));
    expect(sent.filter(m => m.subject.includes('has a new developer'))).toEqual([]);
    const laterId = (await getAccountsStore().users.findByEmail('later-gone@example.com'))!.id;
    expect((await getAccountsStore().apps.mine(laterId)).map(a => a.id)).toEqual([appId]);
  });
});

describe('the mail to the account an app is given to', () => {
  it('says that replacing the keys means a new drop-box version at each clinic, in every language', () => {
    expect(appGivenMail('new-dev@example.com', 'Clinica Exemplu').text).toContain('each of the app’s clinics makes a new version of its drop box');
    for (const [lang, words] of [['ro', 'cutiei ei de documente'], ['fr', 'boîte de dépôt'], ['de', 'Briefkastens']] as const) {
      expect(appGivenMail({ email: 'new-dev@example.com', language: lang }, 'Clinica Exemplu').text).toContain(words);
    }
  });
});

describe('the contact an app given to a new developer is told at', () => {
  it('is one address, never a list or a name with brackets the mailer could read as more recipients', () => {
    expect(ONE_ADDRESS.test('dev@example.com')).toBe(true);
    for (const typed of ['dev@example.com, other@example.com', 'dev@example.com;other@example.com', 'Dev <dev@example.com>', 'https://clinic-app.example', 'dev@example']) expect(ONE_ADDRESS.test(typed), typed).toBe(false);
  });
});
