import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { buildTestApp, loginAs } from './helpers/app.js';
import { createTestUser, giveJob } from './helpers/seed.js';

/**
 * The patient opens a window for sending their history (docs/integrations.md, "Sending a history"; SECURITY.md M-60, M-61): under Account, at the app, "Allow it to send
 * my history now" gives the inbox the larger limits for the hours the first day has, once, never while one is open or within a day of one beginning, and the app's feed
 * says when it ends. The time is moved with the clock, since a window is a matter of hours; the limits are made small so each bound is reached. Everything is invented.
 */
const ADMIN = 'admin-window@example.com';
const BACK = 'https://clinic-app.example/after-spine';
const HOUR = 3_600_000;
const b64 = (n: number) => randomBytes(n).toString('base64url');
const verifier = b64(48);
const challenge = createHash('sha256').update(verifier).digest('base64url');
const SETTINGS = { SPINE_INBOX_HISTORY_WAITING: '8', SPINE_INBOX_HISTORY_PER_HOUR: '50', SPINE_INBOX_HISTORY_HOURS: '2' };

const keyPair = () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return { privateKey, x: (publicKey.export({ format: 'jwk' }) as { x: string }).x };
};

describe('the window a patient opens for sending their history', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  let dev = '', sofia = '', ana = '', desk = '';
  let appId = '', issuer = '';
  const keys = keyPair();
  const before: Record<string, string | undefined> = {};
  const t0 = Date.now();
  beforeAll(async () => {
    for (const [k, v] of Object.entries(SETTINGS)) { before[k] = process.env[k]; process.env[k] = v; }
    app = await buildTestApp({ admin: { admins: () => new Set([ADMIN]), secondStep: false } });
    for (const e of [ADMIN, 'dev-window@example.com', 'sofia-window@example.com', 'ana-window@example.com', 'desk-window@example.com']) await createTestUser(e);
    await giveJob('desk-window@example.com', { support: true }, false);
    [dev, sofia, ana, desk] = await Promise.all(['dev-window@example.com', 'sofia-window@example.com', 'ana-window@example.com', 'desk-window@example.com'].map(e => loginAs(app, e)));
    const made = (await call('POST', '/api/clinic-apps', dev, { name: 'Clinica Exemplu', contact: 'dev@example.com', redirect_uris: [BACK], sign_key: keys.x, box_key: b64(32) })).json();
    appId = made.app.id;
    expect((await call('POST', `/api/admin/clinic-apps/${appId}/decision`, desk, { decision: 'open' })).statusCode).toBe(200);
    issuer = (await call('GET', '/.well-known/openid-configuration', null)).json().issuer;
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(t0);
  });
  afterAll(async () => {
    vi.useRealTimers();
    for (const [k, v] of Object.entries(before)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    await app.close();
  });

  const call = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, cookie: string | null, payload?: unknown, headers: Record<string, string> = {}) =>
    app.inject({ method, url, headers: { ...(cookie ? { cookie } : {}), ...headers }, ...(payload !== undefined ? { payload: payload as Record<string, unknown> } : {}) });
  const token = 'inbox-token-window-' + 'x'.repeat(24);
  const inbox = { id: 'inbox-window-00001', profile_id: 'profile-1', public_key: b64(32), sealed_private_key: b64(60), token_hash: createHash('sha256').update(token).digest('hex'), clinic_pin: b64(80) };
  const at = (hours: number) => vi.setSystemTime(t0 + hours * HOUR);
  const send = (n: number) => call('POST', `/api/inbox/${inbox.id}/deliveries`, null, { body: `c2VhbGVk${'A'.repeat(20)}${n}` }, { authorization: `Bearer ${token}` });
  const grantOf = async () => (await call('GET', '/api/app-grants', sofia)).json().grants[0];
  const press = (cookie = sofia, id?: string) => call('POST', `/api/app-grants/${id ?? ''}/history`, cookie);
  const assertion = () => {
    const now = Math.floor(Date.now() / 1000);
    const body = `${Buffer.from(JSON.stringify({ alg: 'EdDSA', typ: 'JWT' })).toString('base64url')}.${Buffer.from(JSON.stringify({ iss: appId, sub: appId, aud: `${issuer}/api/apps/events`, iat: now, exp: now + 120, jti: b64(18) })).toString('base64url')}`;
    return `${body}.${sign(null, Buffer.from(body), keys.privateKey).toString('base64url')}`;
  };

  let grantId = '';
  it('is open in the inbox\'s first hours, which the patient need not open, and says when it ends', async () => {
    await call('POST', '/api/oauth/consent', sofia, { version: 0, client_id: appId, redirect_uri: BACK, scope: ['openid', 'visits'], code_challenge: challenge, code_challenge_method: 'S256', sealed: b64(100), inbox });
    const g = await grantOf();
    grantId = g.id;
    expect(g.history).toMatchObject({ may_open: false, hours: 2, open_until: new Date(t0 + 2 * HOUR).toISOString() });
    const refused = await press(sofia, grantId);
    expect([refused.statusCode, refused.json()]).toEqual([409, expect.objectContaining({ code: 'open', open_until: new Date(t0 + 2 * HOUR).toISOString() })]);
  });

  it('is not opened again within a day of one beginning, and says when it may be', async () => {
    at(3);
    expect((await grantOf()).history).toMatchObject({ open_until: null, may_open: false, next_at: new Date(t0 + 24 * HOUR).toISOString() });
    const soon = await press(sofia, grantId);
    expect([soon.statusCode, soon.json()]).toEqual([409, expect.objectContaining({ code: 'soon', next_at: new Date(t0 + 24 * HOUR).toISOString() })]);
    // Past the window the usual limits hold: thirty may wait, nine do.
    for (let i = 0; i < 9; i++) expect((await send(i)).statusCode).toBe(200);
  });

  it('opens for the patient alone, once, and gives the inbox the larger limits for its hours and the usual ones after', async () => {
    at(25);
    expect((await grantOf()).history.may_open).toBe(true);
    // Nobody else's grant, and a grant that is not there.
    ana = await loginAs(app, 'ana-window@example.com');
    expect((await press(ana, grantId)).statusCode).toBe(404);
    expect((await press(sofia, 'no-such-grant')).statusCode).toBe(404);
    const opened = await press(sofia, grantId);
    expect([opened.statusCode, opened.json()]).toEqual([200, { ok: true, open_until: new Date(t0 + 27 * HOUR).toISOString() }]);
    expect((await press(sofia, grantId)).json()).toMatchObject({ code: 'open' });
    expect((await grantOf()).history).toMatchObject({ may_open: false, open_until: new Date(t0 + 27 * HOUR).toISOString() });
    // In the window the operator's history limits hold (eight waiting here); nine already wait.
    expect((await send(10)).json()).toMatchObject({ code: 'full' });
    at(28);
    expect((await send(11)).statusCode).toBe(200);
    expect((await grantOf()).history).toMatchObject({ open_until: null, may_open: false, next_at: new Date(t0 + 49 * HOUR).toISOString() });
  });

  it('tells the app when it was opened and until when, and the patient what they did, and nobody else', async () => {
    at(28.1);
    const feed = (await call('GET', '/api/apps/events', null, undefined, { authorization: `Bearer ${assertion()}` })).json();
    expect(feed.events.filter((e: { kind: string }) => e.kind === 'history_window')).toEqual([expect.objectContaining({ kind: 'history_window', inbox: inbox.id, until: new Date(t0 + 27 * HOUR).toISOString() })]);
    const log = (await call('GET', `/api/app-grants/${grantId}/log`, sofia)).json().entries as Array<{ kind: string }>;
    expect(log.map(e => e.kind)).toContain('history_window');
    expect(JSON.stringify(log)).not.toContain('until');
  });

  it('answers the press that lost, when two come at once, with the window the other opened', async () => {
    at(60);
    sofia = await loginAs(app, 'sofia-window@example.com');
    expect((await grantOf()).history.may_open).toBe(true);
    const both = await Promise.all([press(sofia, grantId), press(sofia, grantId)]);
    const [won] = both.filter(r => r.statusCode === 200), [lost] = both.filter(r => r.statusCode === 409);
    expect(won && lost).toBeTruthy();
    // The winner's window and when another may be opened, as the winner's press set them: read again, not what the loser would have made.
    expect(lost!.json()).toMatchObject({ code: 'open', open_until: won!.json().open_until, next_at: new Date(t0 + 84 * HOUR).toISOString() });
  });

  it('opens none for an app waiting for review after its builder changed it', async () => {
    at(100);
    sofia = await loginAs(app, 'sofia-window@example.com');
    expect((await grantOf()).history.may_open).toBe(true);
    // Changed by its builder, the app waits for a person to look at it again (its sign-ins go on, but nothing is sent to its inbox).
    dev = await loginAs(app, 'dev-window@example.com');
    expect((await call('PUT', `/api/clinic-apps/${appId}`, dev, { name: 'Clinica Exemplu', contact: 'changed@example.com', redirect_uris: [BACK] })).statusCode).toBe(200);
    const waiting = await press(sofia, grantId);
    expect([waiting.statusCode, waiting.json().code]).toEqual([409, 'app_closed']);
    expect((await grantOf()).history.open_until).toBeNull();
  });

  it('is refused for a connection with no open inbox', async () => {
    sofia = await loginAs(app, 'sofia-window@example.com');
    expect((await call('POST', `/api/app-grants/${grantId}/end`, sofia)).statusCode).toBe(200);
    const ended = await press(sofia, grantId);
    expect([ended.statusCode, ended.json().code]).toEqual([409, 'no_inbox']);
  });
});
