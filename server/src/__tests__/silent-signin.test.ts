import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { getAccountsStore } from 'spine-core/store/index.js';
import { SCOPES } from '../routes/apps.js';
import { buildTestApp, loginAs } from './helpers/app.js';
import { createTestUser, giveJob, TEST_PASSWORD } from './helpers/seed.js';
import { base32Decode, hotp, stepAt } from '../identity/index.js';

/**
 * Signing in again without the window (`prompt=none`, docs/integrations.md, SECURITY.md M-61), played from a clinic app's side: a person who allowed the app
 * is answered with a code for openid and email and nothing else changes; a visitor with no session and a person who never allowed the app get the same
 * answer; what needs the device (a name, visits) goes back to the window; what is wrong with the request is said the same to everyone; an address the app
 * did not register is never gone back to. Every key, address and name is invented.
 */
const BACK = 'https://clinic-app.example/after-spine';
const b64 = (n: number) => randomBytes(n).toString('base64url');
const verifier = b64(48);
const challenge = createHash('sha256').update(verifier).digest('base64url');
const SINCE = '1970-01-01T00:00:00.000Z';

async function world(tag: string) {
  const app = await buildTestApp({ admin: { admins: () => new Set([`admin-${tag}@example.com`]), secondStep: false } });
  const emails = [`admin-${tag}@example.com`, `dev-${tag}@example.com`, `sofia-${tag}@example.com`, `ana-${tag}@example.com`, `desk-${tag}@example.com`];
  for (const e of emails) await createTestUser(e);
  await giveJob(`desk-${tag}@example.com`, { support: true }, false);
  const [dev, sofia, ana, desk] = await Promise.all([`dev-${tag}@example.com`, `sofia-${tag}@example.com`, `ana-${tag}@example.com`, `desk-${tag}@example.com`].map(e => loginAs(app, e)));
  const call = (method: 'GET' | 'POST' | 'PUT', url: string, cookie: string | null, payload?: unknown, headers: Record<string, string> = {}) =>
    app.inject({ method, url, headers: { ...(cookie ? { cookie } : {}), ...headers }, ...(payload !== undefined ? { payload: payload as Record<string, unknown> } : {}) });
  const made = (await call('POST', '/api/clinic-apps', dev, { name: 'Clinica Exemplu', contact: `dev-${tag}@example.com`, redirect_uris: [BACK], sign_key: b64(32), box_key: b64(32), confidential: true })).json();
  const appId: string = made.app.id;
  const secret: string = made.client_secret;
  await call('POST', `/api/admin/clinic-apps/${appId}/decision`, desk, { decision: 'open' });
  let n = 0;
  const inbox = () => { n++; return { id: `inbox-silent-${tag}-${String(n).padStart(4, '0')}`, profile_id: 'profile-1', public_key: b64(32), sealed_private_key: b64(60), token_hash: createHash('sha256').update(`t${tag}${n}`).digest('hex'), clinic_pin: b64(80) }; };
  // As the page does: the version of the app it showed goes with the approval.
  const shownVersion = async () => (await call('GET', `/api/oauth/apps/${appId}?redirect_uri=${encodeURIComponent(BACK)}`, sofia)).json().app?.version ?? 0;
  const consent = async (scope: string[] = ['openid', 'email', 'visits'], shown?: number) => call('POST', '/api/oauth/consent', sofia, {
    version: shown ?? await shownVersion(), client_id: appId, redirect_uri: BACK, scope, state: 'st-0', nonce: 'n-0', code_challenge: challenge, code_challenge_method: 'S256', sealed: b64(100), inbox: inbox(),
  });
  const silentBody = (over: Record<string, unknown> = {}) => ({ client_id: appId, redirect_uri: BACK, response_type: 'code', scope: 'openid email', prompt: 'none', state: 's-1', nonce: 'n-1', code_challenge: challenge, code_challenge_method: 'S256', ...over });
  const silent = (cookie: string | null, over: Record<string, unknown> = {}, headers: Record<string, string> = {}) => call('POST', '/api/oauth/silent', cookie, silentBody(over), headers);
  const exchange = (code: string) => app.inject({
    method: 'POST', url: '/api/oauth/token', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'https://clinic-app.example' },
    payload: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: appId, redirect_uri: BACK, code_verifier: verifier, client_secret: secret }).toString(),
  });
  const claimsOf = (idToken: string) => JSON.parse(Buffer.from(idToken.split('.')[1]!, 'base64url').toString());
  /** What the redirect says, as the app reads it. */
  const answer = (res: { json: () => { redirect: string } }) => new URL(res.json().redirect);
  const sofiaId = (await getAccountsStore().users.findByEmail(`sofia-${tag}@example.com`))!.id;
  return { app, call, dev, sofia, ana, desk, appId, consent, shownVersion, silent, exchange, claimsOf, answer, sofiaId, tag };
}

describe('Signing in again without the window', () => {
  let w: Awaited<ReturnType<typeof world>>;
  beforeAll(async () => { w = await world('si'); expect((await w.consent()).statusCode).toBe(200); });
  afterAll(async () => { await w.app.close(); });

  it('answers a person who allowed the app with a code for openid and email, and leaves the grant, its inbox and the person\'s log as they were', async () => {
    const s = getAccountsStore();
    const grant = (await s.apps.grantOf(w.sofiaId, w.appId))!;
    const open = (await s.inboxes.list(w.sofiaId)).filter(i => i.state === 'open').map(i => i.id);
    const allowed = (await s.apps.log(w.sofiaId, grant.id, ['allowed'], SINCE, 50)).length;
    const res = await w.silent(w.sofia);
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const back = w.answer(res);
    expect(back.origin + back.pathname).toBe(BACK);
    expect(back.searchParams.get('error')).toBeNull();
    expect(back.searchParams.get('state')).toBe('s-1');
    expect(back.searchParams.get('iss')).toMatch(/^https?:\/\//);
    const code = back.searchParams.get('code')!;
    expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // Nothing was made, ended or recorded as allowed again.
    expect((await s.apps.grantOf(w.sofiaId, w.appId))).toMatchObject({ id: grant.id, state: 'open', inbox_id: grant.inbox_id });
    expect((await s.inboxes.list(w.sofiaId)).filter(i => i.state === 'open').map(i => i.id)).toEqual(open);
    expect((await s.apps.log(w.sofiaId, grant.id, ['allowed'], SINCE, 50)).length).toBe(allowed);
    // The code is good once at the token route: an ID token with the same pairwise sub, the email, no sealed part.
    const tokens = (await w.exchange(code)).json();
    expect(tokens).toMatchObject({ token_type: 'Bearer', scope: 'openid email', spine_sealed: null });
    const claims = w.claimsOf(tokens.id_token);
    expect(claims).toMatchObject({ aud: w.appId, nonce: 'n-1', email: 'sofia-si@example.com' });
    const again = w.claimsOf((await w.exchange(new URL((await w.silent(w.sofia)).json().redirect).searchParams.get('code')!)).json().id_token);
    expect(again.sub).toBe(claims.sub);
    expect((await w.call('GET', '/api/oauth/userinfo', null, undefined, { authorization: `Bearer ${tokens.access_token}` })).json()).toMatchObject({ sub: claims.sub, email: 'sofia-si@example.com' });
    expect((await w.exchange(code)).json().error).toBe('invalid_grant');
  });

  it('says in the discovery document that prompt=none is supported', async () => {
    expect((await w.call('GET', '/.well-known/openid-configuration', null)).json().prompt_values_supported).toEqual(['none']);
  });

  it('leaves the email out when it was not asked for', async () => {
    const tokens = (await w.exchange(new URL((await w.silent(w.sofia, { scope: 'openid' })).json().redirect).searchParams.get('code')!)).json();
    expect(tokens.scope).toBe('openid');
    expect(w.claimsOf(tokens.id_token).email).toBeUndefined();
  });

  it('gives a visitor with no session and a person who never allowed the app the same answer: login_required', async () => {
    const nobody = await w.silent(null);
    const stranger = await w.silent(w.ana);
    expect(nobody.statusCode).toBe(200);
    expect(w.answer(nobody).searchParams.get('error')).toBe('login_required');
    expect(w.answer(stranger).toString()).toBe(w.answer(nobody).toString());
    // Not one word of it says whether a session exists.
    expect(nobody.json()).toEqual(stranger.json());
  });

  it('sends a request for more than was allowed, or for what the device must seal, back to the window: consent_required', async () => {
    // Her grant holds openid, email and visits: a name was never allowed, visits need an inbox the device makes, and sending files was never allowed: the first time shows the window.
    for (const scope of ['openid email profile', 'openid health', 'openid email visits', 'openid links', 'openid practice', 'openid clinic', 'openid upload', 'openid email upload']) {
      expect(w.answer(await w.silent(w.sofia, { scope })).searchParams.get('error'), scope).toBe('consent_required');
    }
    expect(w.answer(await w.silent(w.sofia, { scope: 'openid email profile' })).searchParams.get('code')).toBeNull();
  });

  it('says what is wrong with a request the same to everyone: invalid_request', async () => {
    const wrong: Array<Record<string, unknown>> = [
      { prompt: 'none consent' }, { prompt: 'consent' }, { prompt: undefined }, { response_type: 'token' }, { code_challenge: 'short' }, { code_challenge: undefined },
      { code_challenge_method: 'plain' }, { scope: 'email' }, { scope: 'openid nonsense' }, { scope: 7 }, { state: 5 }, { nonce: 'x'.repeat(201) },
    ];
    for (const over of wrong) {
      const signedIn = await w.silent(w.sofia, over);
      const signedOut = await w.silent(null, over);
      expect(w.answer(signedIn).searchParams.get('error'), JSON.stringify(over)).toBe('invalid_request');
      expect(signedOut.json()).toEqual(signedIn.json());
    }
  });

  it('never goes back to an address the app did not register, and says nothing of who is signed in', async () => {
    const other = await w.silent(w.sofia, { redirect_uri: 'https://evil.example/x' });
    expect(other.statusCode).toBe(404);
    expect(other.json().redirect).toBeUndefined();
    expect((await w.silent(null, { redirect_uri: 'https://evil.example/x' })).statusCode).toBe(404);
    expect((await w.silent(w.sofia, { client_id: 'x'.repeat(22) })).statusCode).toBe(404);
    expect((await w.silent(w.sofia, { client_id: 5 })).statusCode).toBe(404);
  });

  it('is refused when the request comes from another site: only Spine\'s own page asks', async () => {
    const res = await w.silent(w.sofia, {}, { 'sec-fetch-site': 'cross-site' });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ code: 'cross_site' });
    expect((await w.silent(w.sofia, {}, { 'sec-fetch-site': 'same-origin' })).statusCode).toBe(200);
  });

  it('answers login_required after the person ended what they allowed, as for a stranger, and a code made before is refused at the token route', async () => {
    const early = new URL((await w.silent(w.sofia)).json().redirect).searchParams.get('code')!;
    const grant = (await w.call('GET', '/api/app-grants', w.sofia)).json().grants[0];
    expect((await w.call('POST', `/api/app-grants/${grant.id}/end`, w.sofia)).statusCode).toBe(200);
    expect(w.answer(await w.silent(w.sofia)).searchParams.get('error')).toBe('login_required');
    expect((await w.exchange(early)).json().error).toBe('invalid_grant');
  });
});

describe('Signing in again without the window, an app that is not open', () => {
  let w: Awaited<ReturnType<typeof world>>;
  beforeAll(async () => { w = await world('sc'); await w.consent(); });
  afterAll(async () => { await w.app.close(); });

  /** Not gone back to at all, with a session or without: anyone can register an app, and a redirect to its address from here would be an open redirect. */
  const notGoneBackTo = async (clientId: string) => {
    for (const cookie of [w.sofia, w.ana, null]) {
      const res = await w.silent(cookie, { client_id: clientId });
      expect(res.statusCode).toBe(404);
      expect(res.json().redirect).toBeUndefined();
    }
  };

  it('answers an app that waits for review like one Spine does not know: 404 and no redirect, with or without a session', async () => {
    const pending = (await w.call('POST', '/api/clinic-apps', w.dev, { name: 'Clinica Nouă', contact: 'dev-sc@example.com', redirect_uris: [BACK], sign_key: b64(32), box_key: b64(32) })).json();
    expect(pending.app.state).toBe('review');
    await notGoneBackTo(pending.app.id);
  });

  it('answers an app the support job closed the same way, which also ended what everyone allowed it', async () => {
    expect(w.answer(await w.silent(w.sofia)).searchParams.get('code')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect((await w.call('POST', `/api/admin/clinic-apps/${w.appId}/decision`, w.desk, { decision: 'declined', note: 'closed for the test' })).statusCode).toBe(200);
    await notGoneBackTo(w.appId);
    // An open app that nobody allowed is still answered with login_required: that is where the redirect stays.
  });
});

describe('Signing in again without the window, a grant that holds less than is asked', () => {
  let w: Awaited<ReturnType<typeof world>>;
  beforeAll(async () => { w = await world('sg'); expect((await w.consent(['openid'])).statusCode).toBe(200); });
  afterAll(async () => { await w.app.close(); });

  it('answers consent_required for a request with a scope the patient did not allow, even one that needs nothing sealed, and a code for what they did', async () => {
    // She ticked no email: asking for it again is a request outside what she allowed, and the window is where she ticks it.
    expect(w.answer(await w.silent(w.sofia, { scope: 'openid email' })).searchParams.get('error')).toBe('consent_required');
    expect(w.answer(await w.silent(w.sofia, { scope: 'openid' })).searchParams.get('code')).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });
});

describe('Signing in again without the window, a code is held to what the grant holds when it is exchanged', () => {
  let w: Awaited<ReturnType<typeof world>>;
  beforeAll(async () => { w = await world('sx'); expect((await w.consent()).statusCode).toBe(200); });
  afterAll(async () => { await w.app.close(); });

  it('gives no email to a code made before the person allowed the app again with less', async () => {
    const code = new URL((await w.silent(w.sofia)).json().redirect).searchParams.get('code')!;
    // Within the two minutes the code lives, she allows it again and ticks no email.
    expect((await w.consent(['openid'])).statusCode).toBe(200);
    const tokens = (await w.exchange(code)).json();
    expect(tokens.scope).toBe('openid');
    expect(w.claimsOf(tokens.id_token).email).toBeUndefined();
  });
});

describe('Signing in again without the window, the session is only looked at', () => {
  let w: Awaited<ReturnType<typeof world>>;
  beforeAll(async () => { w = await world('ss'); expect((await w.consent()).statusCode).toBe(200); });
  afterAll(async () => { await w.app.close(); });
  const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
  const session = async () => (await getAccountsStore().sessions.list(w.sofiaId))[0]!;

  it('does not renew an idle session: a page that sends the browser through it every few minutes cannot keep it alive', async () => {
    const before = await session();
    // Idle for twenty-three of the twenty-four hours, and past the minute after which any other request would renew it.
    const aged = hoursAgo(23);
    await getAccountsStore().sessions.touch(w.sofiaId, before.id, aged);
    const res = await w.silent(w.sofia);
    expect(w.answer(res).searchParams.get('code')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect((await session()).last_seen_at).toBe(aged);
    // Any other request renews it, as before.
    expect((await w.call('GET', '/api/app-grants', w.sofia)).statusCode).toBe(200);
    expect(Date.now() - Date.parse((await session()).last_seen_at)).toBeLessThan(60_000);
  });

  it('answers a session idle past its limit as nobody: login_required', async () => {
    await getAccountsStore().sessions.touch(w.sofiaId, (await session()).id, hoursAgo(25));
    expect(w.answer(await w.silent(w.sofia)).searchParams.get('error')).toBe('login_required');
  });
});

describe('Signing in again without the window, who counts as signed in', () => {
  let w: Awaited<ReturnType<typeof world>>;
  beforeAll(async () => { w = await world('sw'); expect((await w.consent()).statusCode).toBe(200); });
  afterAll(async () => { await w.app.close(); });
  const code = async (cookie: string) => w.answer(await w.silent(cookie)).searchParams;

  it('is not a login that waits for its second step, though the password was right', async () => {
    const post = (url: string, payload: object, cookie?: string) => w.app.inject({ method: 'POST', url, payload, headers: cookie ? { cookie } : {} });
    const setup = await post('/api/auth/totp/setup', { password: TEST_PASSWORD }, w.sofia);
    const { secret } = setup.json() as { secret: string };
    expect((await post('/api/auth/totp/enable', { code: hotp(base32Decode(secret), stepAt(Date.now())) }, w.sofia)).statusCode).toBe(200);
    // The session that enrolled goes on; the password step of a new one stops at the code.
    expect((await code(w.sofia)).get('code')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const step = await post('/api/auth/login', { email: `sofia-${w.tag}@example.com`, password: TEST_PASSWORD });
    const pending = step.cookies.map(c => `${c.name}=${c.value}`).join('; ');
    expect(step.json()).toEqual({ second_factor_required: true, method: 'authenticator' });
    expect((await code(pending)).get('error')).toBe('login_required');
  });

  it('is not a person who has not agreed to the current texts, nor a session that was ended', async () => {
    const store = getAccountsStore();
    await store.users.recordConsent(w.sofiaId, { healthVersion: 'an older text', termsVersion: 'an older text' }, new Date().toISOString());
    expect((await code(w.sofia)).get('error')).toBe('login_required');
    const ended = (await store.sessions.list(w.sofiaId))[0]!;
    await store.sessions.revoke(w.sofiaId, ended.id);
    expect((await code(w.sofia)).get('error')).toBe('login_required');
  });
});

describe('Signing in again without the window, limits', () => {
  let w: Awaited<ReturnType<typeof world>>;
  beforeAll(async () => { w = await world('sl'); await w.consent(); });
  afterAll(async () => { await w.app.close(); });

  it('answers a person past thirty a minute as nobody, and an address past sixty with 429', async () => {
    for (let i = 0; i < 30; i++) expect(w.answer(await w.silent(w.sofia)).searchParams.get('code'), `call ${i + 1}`).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // The thirty-first is answered as if nobody were signed in: the limit tells an app nothing, and the page falls back to the window.
    expect(w.answer(await w.silent(w.sofia)).searchParams.get('error')).toBe('login_required');
    for (let i = 0; i < 29; i++) expect((await w.silent(null)).statusCode).toBe(200);
    expect((await w.silent(null)).statusCode).toBe(429);
  });
});

describe('Signing in again without the window, a grant that holds the scope to send files', () => {
  let w: Awaited<ReturnType<typeof world>>;
  beforeAll(async () => { w = await world('su'); expect((await w.consent(['openid', 'upload'])).statusCode).toBe(200); });
  afterAll(async () => { await w.app.close(); });
  const codeOf = async (scope: string) => w.answer(await w.silent(w.sofia, { scope })).searchParams;

  it('answers a request that asks for it with a code, since the patient allowed it: a returning patient gets a new deposit session with no window', async () => {
    const back = await codeOf('openid upload');
    expect(back.get('error')).toBeNull();
    const tokens = (await w.exchange(back.get('code')!)).json();
    expect(tokens).toMatchObject({ scope: 'openid upload', spine_sealed: null });
    expect(w.claimsOf(tokens.id_token).email).toBeUndefined();
    // The access token carries the scope, so the deposit session can be made from it (docs/clinic-backbone.md, step 9).
    const session = await w.call('POST', '/api/backbone/deposits/sessions', null, { access_token: tokens.access_token });
    expect(session.statusCode).toBe(200);
    expect(session.json().session).toMatch(/^[A-Za-z0-9_-]+$/);
    // And what was allowed before is still answered: the same grant, no new inbox.
    expect((await codeOf('openid')).get('code')).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('opens no deposit session from a token that was made for openid alone, though the patient\'s approval holds the scope to send files', async () => {
    const plain = (await w.exchange((await codeOf('openid')).get('code')!)).json();
    expect(plain.scope).toBe('openid');
    expect((await w.call('POST', '/api/backbone/deposits/sessions', null, { access_token: plain.access_token })).statusCode).toBe(401);
    const withScope = (await w.exchange((await codeOf('openid upload')).get('code')!)).json();
    expect((await w.call('POST', '/api/backbone/deposits/sessions', null, { access_token: withScope.access_token })).statusCode).toBe(200);
  });

  it('still sends a request for more than was allowed, or for what the device must seal, back to the window', async () => {
    // email was never allowed here, and visits or a name need the device even where they were allowed.
    for (const scope of ['openid email upload', 'openid email', 'openid visits upload', 'openid profile upload', 'openid health upload', 'openid links upload', 'openid practice upload', 'openid clinic upload']) {
      expect((await codeOf(scope)).get('error'), scope).toBe('consent_required');
    }
  });

  it('sends a request back to the window when the patient narrowed what they allowed, and to a stranger\'s answer once they ended the app', async () => {
    expect((await w.consent(['openid'])).statusCode).toBe(200);
    expect((await codeOf('openid upload')).get('error')).toBe('consent_required');
    expect((await w.consent(['openid', 'upload'])).statusCode).toBe(200);
    expect((await codeOf('openid upload')).get('code')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const grant = (await getAccountsStore().apps.grantOf(w.sofiaId, w.appId))!;
    expect((await w.call('POST', `/api/app-grants/${grant.id}/end`, w.sofia)).statusCode).toBe(200);
    expect((await codeOf('openid upload')).get('error')).toBe('login_required');
  });
});

describe('Signing in again without the window, a grant that holds what the device must seal beside the scope to send files', () => {
  let w: Awaited<ReturnType<typeof world>>;
  beforeAll(async () => { w = await world('sv'); expect((await w.consent(['openid', 'email', 'profile', 'visits', 'upload'])).statusCode).toBe(200); });
  afterAll(async () => { await w.app.close(); });

  it('gives a code for the part that needs nothing sealed and sends the rest to the window, though it was allowed', async () => {
    const ask = async (scope: string) => w.answer(await w.silent(w.sofia, { scope })).searchParams;
    expect((await ask('openid email upload')).get('code')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    for (const scope of ['openid profile', 'openid visits', 'openid upload visits', 'openid email upload profile']) expect((await ask(scope)).get('error'), scope).toBe('consent_required');
  });
});

describe('Signing in again without the window, a grant that holds every scope', () => {
  let w: Awaited<ReturnType<typeof world>>;
  beforeAll(async () => {
    w = await world('sa');
    // Made directly: visits and links need an inbox the device makes, which is not what is looked at here.
    await getAccountsStore().apps.allow(w.sofiaId, { id: randomUUID(), app_id: w.appId, scopes: [...SCOPES], profile_id: null, inbox_id: null }, new Date().toISOString());
  });
  afterAll(async () => { await w.app.close(); });

  it('answers a code only for openid, email and upload, whatever else was allowed: what the device must seal goes back to the window', async () => {
    const ask = async (scope: string) => w.answer(await w.silent(w.sofia, { scope })).searchParams;
    for (const scope of ['openid', 'openid email', 'openid upload', 'openid email upload']) expect((await ask(scope)).get('code'), scope).toMatch(/^[A-Za-z0-9_-]{43}$/);
    for (const other of SCOPES.filter(x => x !== 'openid' && x !== 'email' && x !== 'upload')) {
      for (const scope of [`openid ${other}`, `openid email upload ${other}`]) expect((await ask(scope)).get('error'), scope).toBe('consent_required');
    }
  });
});

describe('what a silent sign-in cannot reach (pass 25)', () => {
  let w: Awaited<ReturnType<typeof world>>;
  beforeAll(async () => { w = await world('sx'); });
  afterAll(async () => { await w.app.close(); });
  const codeOf = (res: { json: () => { redirect: string } }) => new URL(res.json().redirect).searchParams.get('code')!;
  const session = (accessToken: string) => w.call('POST', '/api/backbone/sessions', null, { access_token: accessToken });

  it('opens no clinic session from a token made for openid alone, though the person allowed the clinic scope (S-151)', async () => {
    const allowed = await w.consent(['openid', 'clinic']);
    expect(allowed.statusCode).toBe(200);
    // A token from the window, with the clinic scope, opens one.
    expect((await session((await w.exchange(codeOf(allowed))).json().access_token)).statusCode).toBe(200);
    // One from the silent route, which gives openid and no more, does not.
    const quiet = await w.silent(w.sofia, { scope: 'openid' });
    const tokens = (await w.exchange(codeOf(quiet))).json();
    expect(tokens.scope).toBe('openid');
    const refused = await session(tokens.access_token);
    expect([refused.statusCode, refused.json().code]).toEqual([401, 'token']);
  });

  it('asks the person again in the window once the app changed after they allowed it (S-152)', async () => {
    expect((await w.consent()).statusCode).toBe(200);
    expect(codeOf(await w.silent(w.sofia))).toBeTruthy();
    // Its builder changes it (a new name), it waits for review, and a person opens it again.
    expect((await w.call('PUT', `/api/clinic-apps/${w.appId}`, w.dev, { name: 'Clinica Exemplu Nouă', contact: `dev-${w.tag}@example.com`, redirect_uris: [BACK] })).statusCode).toBe(200);
    expect((await w.call('POST', `/api/admin/clinic-apps/${w.appId}/decision`, w.desk, { decision: 'open' })).statusCode).toBe(200);
    expect(w.answer(await w.silent(w.sofia)).searchParams.get('error')).toBe('consent_required');
    // Allowed again in the window, it is remembered again.
    expect((await w.consent()).statusCode).toBe(200);
    expect(codeOf(await w.silent(w.sofia))).toBeTruthy();
  });

  it('refuses an approval of the app as it was before a change made while the window was open, and keeps nothing of it', async () => {
    // The window opens and shows the app as it is.
    const shown = await w.shownVersion();
    // Meanwhile its builder changes it and it is opened again after review.
    expect((await w.call('PUT', `/api/clinic-apps/${w.appId}`, w.dev, { name: 'Clinica Exemplu Schimbată', contact: `dev-${w.tag}@example.com`, redirect_uris: [BACK] })).statusCode).toBe(200);
    expect((await w.call('POST', `/api/admin/clinic-apps/${w.appId}/decision`, w.desk, { decision: 'open' })).statusCode).toBe(200);
    const before = await getAccountsStore().apps.grantOf(w.sofiaId, w.appId);
    const inboxes = (await getAccountsStore().inboxes.list(w.sofiaId)).length;
    // Allow, pressed on the window that showed the old app: refused, and nothing is written.
    const late = await w.consent(['openid', 'email', 'visits'], shown);
    expect([late.statusCode, late.json().code]).toEqual([409, 'changed']);
    expect(await getAccountsStore().apps.grantOf(w.sofiaId, w.appId)).toEqual(before);
    expect((await getAccountsStore().inboxes.list(w.sofiaId)).length).toBe(inboxes);
    // Shown again, the app as it is now can be allowed, and that is what is remembered.
    expect(await w.shownVersion()).toBeGreaterThan(shown);
    expect((await w.consent()).statusCode).toBe(200);
    expect((await getAccountsStore().apps.grantOf(w.sofiaId, w.appId))!.approved_version).toBe(await w.shownVersion());
    // A request that names no version is the same as an old window.
    const bare = await w.call('POST', '/api/oauth/consent', w.sofia, { client_id: w.appId, redirect_uri: BACK, scope: ['openid'], code_challenge: 'x'.repeat(43), code_challenge_method: 'S256' });
    expect([bare.statusCode, bare.json().code]).toEqual([409, 'changed']);
  });

  it('ends what people allowed an app that is declined while it waits for review after a change, so opening it again brings none of it back (S-152)', async () => {
    expect((await w.consent()).statusCode).toBe(200);
    expect((await w.call('PUT', `/api/clinic-apps/${w.appId}`, w.dev, { name: 'Clinica Exemplu', contact: `dev-${w.tag}@example.com`, redirect_uris: [BACK] })).statusCode).toBe(200);
    const declined = await w.call('POST', `/api/admin/clinic-apps/${w.appId}/decision`, w.desk, { decision: 'declined', note: 'Not this way' });
    expect(declined.statusCode).toBe(200);
    expect((await getAccountsStore().apps.grantOf(w.sofiaId, w.appId))!.state).toBe('ended');
    expect((await getAccountsStore().inboxes.list(w.sofiaId)).filter(i => i.state === 'open')).toEqual([]);
    expect((await w.call('PUT', `/api/clinic-apps/${w.appId}`, w.dev, { name: 'Clinica Exemplu', contact: `dev-${w.tag}@example.com`, redirect_uris: [BACK] })).statusCode).toBe(200);
    expect((await w.call('POST', `/api/admin/clinic-apps/${w.appId}/decision`, w.desk, { decision: 'open' })).statusCode).toBe(200);
    expect(w.answer(await w.silent(w.sofia)).searchParams.get('error')).toBe('login_required');
  });
});
