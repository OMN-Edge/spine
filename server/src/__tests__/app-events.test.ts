import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { getAccountsStore } from 'spine-core/store/index.js';
import { buildTestApp, loginAs } from './helpers/app.js';
import { createTestUser, giveJob } from './helpers/seed.js';
import { deleteAccount } from '../identity/index.js';

/**
 * What happened between a person and a clinic's app (docs/integrations.md, "What happened"; SECURITY.md M-61), played from both sides: the app sends a
 * visit and later reads in its feed that the person's device took it in, then that the person ended it, then that another person's account was deleted;
 * it proves itself with an assertion signed by its own key, each good once; the person reads what the app did under Account, and never what it sent.
 * Every key, address and name is invented.
 */
const ADMIN = 'admin-events@example.com';
const BACK = 'https://clinic-app.example/after-spine';
const b64 = (n: number) => randomBytes(n).toString('base64url');
const verifier = b64(48);
const challenge = createHash('sha256').update(verifier).digest('base64url');
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));

/** An app's own signing key pair, as its builder's browser makes it. */
const keyPair = () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return { privateKey, x: (publicKey.export({ format: 'jwk' }) as { x: string }).x };
};

describe('what happened between a person and an app', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  let dev: string, sofia: string, ana: string, desk: string;
  let appId = '';
  let issuer = '';
  const keys = keyPair();
  beforeAll(async () => {
    app = await buildTestApp({ admin: { admins: () => new Set([ADMIN]), secondStep: false } });
    for (const e of [ADMIN, 'dev-ev@example.com', 'sofia-ev@example.com', 'ana-ev@example.com', 'mihai-ev@example.com', 'desk-ev@example.com']) await createTestUser(e);
    await giveJob('desk-ev@example.com', { support: true }, false);
    [dev, sofia, ana, desk] = await Promise.all(['dev-ev@example.com', 'sofia-ev@example.com', 'ana-ev@example.com', 'desk-ev@example.com'].map(e => loginAs(app, e)));
    const made = (await call('POST', '/api/clinic-apps', dev, { name: 'Clinica Exemplu', contact: 'dev@example.com', redirect_uris: [BACK], sign_key: keys.x, box_key: b64(32) })).json();
    appId = made.app.id;
    expect((await call('POST', `/api/admin/clinic-apps/${appId}/decision`, desk, { decision: 'open' })).statusCode).toBe(200);
    issuer = (await call('GET', '/.well-known/openid-configuration', null)).json().issuer;
  });
  afterAll(async () => { await app.close(); });

  const call = (method: 'GET' | 'POST' | 'DELETE', url: string, cookie: string | null, payload?: unknown, headers: Record<string, string> = {}) =>
    app.inject({ method, url, headers: { ...(cookie ? { cookie } : {}), ...headers }, ...(payload !== undefined ? { payload: payload as Record<string, unknown> } : {}) });
  const token = (n: number) => `inbox-token-${String(n).padStart(4, '0')}-${'x'.repeat(24)}`;
  const inbox = (n: number) => ({ id: `inbox-events-${String(n).padStart(6, '0')}`, profile_id: 'profile-1', public_key: b64(32), sealed_private_key: b64(60), token_hash: createHash('sha256').update(token(n)).digest('hex'), clinic_pin: b64(80) });
  /** The person allows the app and the app exchanges the code: what it learns is the person's `sub`. */
  const signIn = async (cookie: string, n: number): Promise<string> => {
    const back = new URL((await call('POST', '/api/oauth/consent', cookie, {
      version: 0, client_id: appId, redirect_uri: BACK, scope: ['openid', 'visits'], code_challenge: challenge, code_challenge_method: 'S256', sealed: b64(100), inbox: inbox(n),
    })).json().redirect);
    const res = await app.inject({
      method: 'POST', url: '/api/oauth/token', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({ grant_type: 'authorization_code', code: back.searchParams.get('code')!, client_id: appId, redirect_uri: BACK, code_verifier: verifier }).toString(),
    });
    return JSON.parse(Buffer.from(res.json().id_token.split('.')[1], 'base64url').toString()).sub;
  };
  /** An assertion as the app makes it: its own key, its id, this route, a few minutes, an id of its own. */
  const assertion = (over: Record<string, unknown> = {}, header: Record<string, unknown> = { alg: 'EdDSA', typ: 'JWT' }, key = keys.privateKey) => {
    const now = Math.floor(Date.now() / 1000);
    const body = `${Buffer.from(JSON.stringify(header)).toString('base64url')}.${Buffer.from(JSON.stringify({ iss: appId, sub: appId, aud: `${issuer}/api/apps/events`, iat: now, exp: now + 120, jti: b64(18), ...over })).toString('base64url')}`;
    return `${body}.${sign(null, Buffer.from(body), key).toString('base64url')}`;
  };
  const feed = (proof = assertion(), after?: string) => call('GET', `/api/apps/events${after ? `?after=${after}` : ''}`, null, undefined, { authorization: `Bearer ${proof}` });

  let sofiaSub = '';
  let next: string | null = null;

  it('tells the app its visit was taken in, by the id it was given and the person\'s sub, and tells the person what the app did', async () => {
    sofiaSub = await signIn(sofia, 1);
    const sent = await call('POST', `/api/inbox/${inbox(1).id}/deliveries`, null, { body: b64(300) }, { authorization: `Bearer ${token(1)}` });
    expect(sent.statusCode).toBe(200);
    const delivery = sent.json().id;
    expect(delivery).toMatch(/^[0-9a-f-]{36}$/);
    // The person's device takes it in.
    expect((await call('DELETE', `/api/inboxes/${inbox(1).id}/deliveries/${delivery}`, sofia)).statusCode).toBe(200);
    // Events younger than two seconds wait, so none written in the same instant is passed over.
    expect((await feed()).json().events).toEqual([]);
    await wait(2_100);
    const res = await feed();
    expect(res.statusCode).toBe(200);
    expect(res.headers['access-control-allow-origin']).toBe('*');
    const body = res.json();
    expect(body.events).toEqual([expect.objectContaining({ kind: 'taken', sub: sofiaSub, inbox: inbox(1).id, delivery })]);
    expect(body.more).toBe(false);
    next = body.next;
    // From where it read, nothing new.
    expect((await feed(assertion(), next!)).json().events).toEqual([]);
    // The person reads what the app did: kinds and times, newest first, and nothing it sent.
    const grant = (await call('GET', '/api/app-grants', sofia)).json().grants[0];
    const log = (await call('GET', `/api/app-grants/${grant.id}/log`, sofia)).json().entries;
    expect(log.map((e: { kind: string }) => e.kind)).toEqual(['sent', 'signed_in', 'allowed']);
    expect(JSON.stringify(log)).not.toContain(delivery);
    // Nobody else reads it.
    expect((await call('GET', `/api/app-grants/${grant.id}/log`, ana)).statusCode).toBe(404);
  });

  it('takes an assertion only from the app\'s own key, for this route, for a few minutes, and only once', async () => {
    const once = assertion();
    expect((await feed(once)).statusCode).toBe(200);
    expect((await feed(once)).statusCode).toBe(401);
    expect((await feed(assertion({}, undefined, keyPair().privateKey))).statusCode).toBe(401);
    expect((await feed(assertion({ aud: `${issuer}/api/oauth/token` }))).statusCode).toBe(401);
    expect((await feed(assertion({ exp: Math.floor(Date.now() / 1000) + 3600 }))).statusCode).toBe(401);
    expect((await feed(assertion({ exp: Math.floor(Date.now() / 1000) - 10 }))).statusCode).toBe(401);
    expect((await feed(assertion({ jti: 'short' }))).statusCode).toBe(401);
    expect((await feed(assertion({}, { alg: 'none', typ: 'JWT' }))).statusCode).toBe(401);
    expect((await feed(assertion({ sub: 'another-app-id-xxxxxx' }))).statusCode).toBe(401);
    expect((await call('GET', '/api/apps/events', null)).statusCode).toBe(401);
    expect((await feed(assertion(), 'not-a-cursor')).statusCode).toBe(400);
  });

  it('tells the app when the person disconnects the inbox, then ends all of it', async () => {
    const grant = (await call('GET', '/api/app-grants', sofia)).json().grants[0];
    expect((await call('POST', `/api/inboxes/${inbox(1).id}/end`, sofia)).statusCode).toBe(200);
    expect((await call('POST', `/api/app-grants/${grant.id}/end`, sofia)).statusCode).toBe(200);
    await wait(2_100);
    const body = (await feed(assertion(), next!)).json();
    expect(body.events.map((e: { kind: string; sub: string }) => [e.kind, e.sub])).toEqual([['inbox_ended', sofiaSub], ['ended', sofiaSub]]);
    next = body.next;
    const log = (await call('GET', `/api/app-grants/${grant.id}/log`, sofia)).json().entries;
    expect(log.map((e: { kind: string }) => e.kind).slice(0, 2)).toEqual(['ended', 'inbox_ended']);
  });

  it('tells the app when an account it was allowed by is deleted, and keeps nothing else of that account', async () => {
    const anaSub = await signIn(ana, 2);
    const anaId = (await getAccountsStore().users.findByEmail('ana-ev@example.com'))!.id;
    await deleteAccount(anaId);
    await wait(2_100);
    const body = (await feed(assertion(), next!)).json();
    expect(body.events).toEqual([expect.objectContaining({ kind: 'ended', sub: anaSub })]);
    next = body.next;
    // Her own log went with her account: what is kept for the app names no account.
    expect(await getAccountsStore().apps.log(anaId, body.events[0].id, ['allowed', 'signed_in', 'ended'], '2000-01-01', 50)).toEqual([]);
  });

  it('names the inbox an event is about, even one the person replaced by allowing the app again', async () => {
    const mihaiCookie = await loginAs(app, 'mihai-ev@example.com');
    await signIn(mihaiCookie, 3);
    const sent = (await call('POST', `/api/inbox/${inbox(3).id}/deliveries`, null, { body: b64(300) }, { authorization: `Bearer ${token(3)}` })).json().id;
    // Allowed again with a new inbox: the old one ends, and what waited in it with it; the app is told, by the inbox it knows.
    await signIn(mihaiCookie, 4);
    expect((await call('DELETE', `/api/inboxes/${inbox(3).id}/deliveries/${sent}`, mihaiCookie)).statusCode).toBe(200);
    const mihaiId = (await getAccountsStore().users.findByEmail('mihai-ev@example.com'))!.id;
    await getAccountsStore().inboxes.create(mihaiId, { ...inbox(5), app_id: appId, label: 'x', created_at: new Date().toISOString() });
    expect((await call('POST', `/api/inboxes/${inbox(5).id}/end`, mihaiCookie)).statusCode).toBe(200);
    await wait(2_100);
    const body = (await feed(assertion(), next!)).json();
    expect(body.events.map((e: { kind: string; inbox: string }) => [e.kind, e.inbox])).toEqual([['inbox_ended', inbox(3).id], ['inbox_ended', inbox(5).id]]);
    expect(body.events.map((e: { reason?: string }) => e.reason ?? null)).toEqual(['replaced', null]);
    // The person's own log says they allowed it again, and that they stopped visits only where they did.
    const [grant] = (await call('GET', '/api/app-grants', mihaiCookie)).json().grants;
    const log = (await call('GET', `/api/app-grants/${grant.id}/log`, mihaiCookie)).json().entries;
    expect(log.filter((e: { kind: string }) => e.kind === 'inbox_ended')).toHaveLength(1);
    next = body.next;
  });

  it('tells an app once that an account is gone, however often the deletion is run', async () => {
    // Ana's row, kept from her deletion above, and this one written twice: two rows, not three.
    const row = { id: '0190a0a0-0000-7000-8000-000000000001', app_id: appId, grant_id: 'grant-x', sub: 's', inbox_id: null, kind: 'ended' as const, ref: null, at: new Date(Date.now() - 10_000).toISOString() };
    const someone = (await getAccountsStore().users.findByEmail('dev-ev@example.com'))!.id;
    await getAccountsStore().apps.recordGone(someone, [row]);
    await getAccountsStore().apps.recordGone(someone, [row]);
    const later = new Date(Date.now() + 60_000).toISOString();
    expect(await getAccountsStore().apps.pruneEvents('2000-01-01', later)).toBe(2);
  });

  it('removes what is older than a year, and what was kept without an account after thirty days', async () => {
    const later = new Date(Date.now() + 60_000).toISOString();
    expect(await getAccountsStore().apps.pruneEvents('2000-01-01', later)).toBe(0);
    expect(await getAccountsStore().apps.pruneEvents(later, later)).toBeGreaterThan(3);
    expect((await feed()).json().events).toEqual([]);
  });

  it('answers nothing to an app the support job closed', async () => {
    expect((await call('POST', `/api/admin/clinic-apps/${appId}/decision`, desk, { decision: 'declined', note: 'Closed for the test.' })).statusCode).toBe(200);
    expect((await feed()).statusCode).toBe(401);
  });
});
