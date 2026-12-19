import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveDataDir } from 'spine-core/config.js';
import { buildTestApp, loginAs } from './helpers/app.js';
import { createTestUser, giveJob } from './helpers/seed.js';
import { createFilesystemObjects } from '../objects/filesystem.js';
import { useObjects, createObjects } from '../objects/index.js';
import { sweepStudies } from '../inbox-studies.js';

/**
 * What became of what an app sent, told by the person's device and read in the app's feed (docs/integrations.md, "What happened"; SECURITY.md M-61): a
 * visit taken in, taken in part, or refused (with a coarse reason), and a study taken in, declined or past its time. `taken` is no longer what an inbox
 * saying "removed" means for a delivery the device refused. Every key, address and name is invented.
 */
const ADMIN = 'admin-outcomes@example.com';
const BACK = 'https://clinic-app.example/after-spine';
const b64 = (n: number) => randomBytes(n).toString('base64url');
const verifier = b64(48);
const challenge = createHash('sha256').update(verifier).digest('base64url');
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
const dir = join(tmpdir(), `spine-outcomes-${Date.now()}`);
const UNIT = 256 * 1024;

const keyPair = () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return { privateKey, x: (publicKey.export({ format: 'jwk' }) as { x: string }).x };
};

describe('what became of what an app sent', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  let dev = '', sofia = '', desk = '';
  let appId = '', issuer = '';
  const keys = keyPair();
  beforeAll(async () => {
    mkdirSync(dir, { recursive: true });
    process.env.DATA_DIR = dir;
    useObjects(() => createFilesystemObjects(() => resolveDataDir()));
    app = await buildTestApp({ admin: { admins: () => new Set([ADMIN]), secondStep: false } });
    for (const e of [ADMIN, 'dev-out@example.com', 'sofia-out@example.com', 'desk-out@example.com']) await createTestUser(e);
    await giveJob('desk-out@example.com', { support: true }, false);
    [dev, sofia, desk] = await Promise.all(['dev-out@example.com', 'sofia-out@example.com', 'desk-out@example.com'].map(e => loginAs(app, e)));
    const made = (await call('POST', '/api/clinic-apps', dev, { name: 'Clinica Exemplu', contact: 'dev@example.com', redirect_uris: [BACK], sign_key: keys.x, box_key: b64(32) })).json();
    appId = made.app.id;
    expect((await call('POST', `/api/admin/clinic-apps/${appId}/decision`, desk, { decision: 'open' })).statusCode).toBe(200);
    issuer = (await call('GET', '/.well-known/openid-configuration', null)).json().issuer;
  });
  afterAll(async () => { useObjects(() => createObjects()); await app.close(); rmSync(dir, { recursive: true, force: true }); });

  const call = (method: 'GET' | 'POST' | 'DELETE', url: string, cookie: string | null, payload?: unknown, headers: Record<string, string> = {}) =>
    app.inject({ method, url, headers: { ...(cookie ? { cookie } : {}), ...headers }, ...(payload !== undefined ? { payload: payload as Record<string, unknown> } : {}) });
  const token = (n: number) => `inbox-token-${String(n).padStart(4, '0')}-${'x'.repeat(24)}`;
  const inbox = (n: number) => ({ id: `inbox-outcome-${String(n).padStart(5, '0')}`, profile_id: 'profile-1', public_key: b64(32), sealed_private_key: b64(60), token_hash: createHash('sha256').update(token(n)).digest('hex'), clinic_pin: b64(80) });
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
  const assertion = () => {
    const now = Math.floor(Date.now() / 1000);
    const body = `${Buffer.from(JSON.stringify({ alg: 'EdDSA', typ: 'JWT' })).toString('base64url')}.${Buffer.from(JSON.stringify({ iss: appId, sub: appId, aud: `${issuer}/api/apps/events`, iat: now, exp: now + 120, jti: b64(18) })).toString('base64url')}`;
    return `${body}.${sign(null, Buffer.from(body), keys.privateKey).toString('base64url')}`;
  };
  const feed = async (after?: string) => (await call('GET', `/api/apps/events${after ? `?after=${after}` : ''}`, null, undefined, { authorization: `Bearer ${assertion()}` })).json();
  /** Events younger than two seconds wait in the feed, so none written in the same instant is passed over. */
  const settled = async () => { await wait(2_100); return (await feed()).events as Array<Record<string, unknown>>; };
  const send = async (n: number) => {
    const sent = await call('POST', `/api/inbox/${inbox(n).id}/deliveries`, null, { body: b64(300) }, { authorization: `Bearer ${token(n)}` });
    expect(sent.statusCode).toBe(200);
    return sent.json().id as string;
  };
  const takeOut = (n: number, delivery: string, query = '') => call('DELETE', `/api/inboxes/${inbox(n).id}/deliveries/${delivery}${query}`, sofia);

  let sub = '';
  it('says a delivery the device refused was refused, with a coarse reason, and not that it was taken', async () => {
    sub = await signIn(sofia, 1);
    const refused = await send(1);
    expect((await takeOut(1, refused, '?outcome=refused&reason=signature')).statusCode).toBe(200);
    const events = await settled();
    expect(events).toEqual([expect.objectContaining({ kind: 'refused', sub, inbox: inbox(1).id, delivery: refused, reason: 'signature' })]);
    expect(events.some(e => e.kind === 'taken')).toBe(false);
  });

  it('says a visit taken in part was taken, with how many files were left out; one taken whole says nothing more', async () => {
    const part = await send(1);
    const whole = await send(1);
    expect((await takeOut(1, part, '?outcome=partly&skipped=2')).statusCode).toBe(200);
    expect((await takeOut(1, whole, '?outcome=taken')).statusCode).toBe(200);
    const events = (await settled()).filter(e => e.delivery === part || e.delivery === whole);
    expect(events).toEqual([
      expect.objectContaining({ kind: 'taken', delivery: part, skipped: 2 }),
      expect.objectContaining({ kind: 'taken', delivery: whole }),
    ]);
    expect(events[1]).not.toHaveProperty('skipped');
  });

  // A regression guard for a device from before outcomes existed, not a test of the change: it passes with or without it.
  it('keeps the old meaning for a device that says nothing: it took it', async () => {
    const old = await send(1);
    expect((await takeOut(1, old)).statusCode).toBe(200);
    expect((await settled()).find(e => e.delivery === old)).toMatchObject({ kind: 'taken' });
  });

  it('refuses an outcome it does not know, and the delivery stays', async () => {
    const odd = await send(1);
    for (const query of ['?outcome=lost', '?outcome=refused&reason=because', '?outcome=partly', '?outcome=partly&skipped=0', '?outcome=partly&skipped=x', '?outcome=partly&skipped=1.5']) {
      expect((await takeOut(1, odd, query)).statusCode).toBe(400);
    }
    const waiting = (await call('GET', `/api/inboxes/${inbox(1).id}/deliveries`, sofia)).json().deliveries;
    expect(waiting.map((d: { id: string }) => d.id)).toContain(odd);
    expect((await takeOut(1, odd)).statusCode).toBe(200);
    // A reason or a count that the outcome does not use is ignored, not refused: the delivery goes, as what it says it was.
    for (const query of ['?outcome=taken&reason=bogus&skipped=-3', '?reason=bogus', '?skipped=1.5']) {
      const stray = await send(1);
      expect((await takeOut(1, stray, query)).statusCode).toBe(200);
      expect((await settled()).find(e => e.delivery === stray)).toMatchObject({ kind: 'taken' });
    }
    const refusedStray = await send(1);
    expect((await takeOut(1, refusedStray, '?outcome=refused&skipped=-1')).statusCode).toBe(200);
    expect((await settled()).find(e => e.delivery === refusedStray)).toMatchObject({ kind: 'refused', reason: 'other' });
  });

  /** A study sent whole by the app (one piece), ready for the person's device. */
  const study = async (n: number) => {
    const sealed = randomBytes(UNIT);
    const started = (await app.inject({ method: 'POST', url: `/api/inbox/${inbox(n).id}/studies`, headers: { authorization: `Bearer ${token(n)}`, origin: 'https://clinic-app.example' }, payload: { size: sealed.length } })).json().study;
    const put = await app.inject({ method: 'PUT', url: new URL(started.url, 'http://x').pathname, headers: { ...started.headers, 'content-range': `bytes 0-${sealed.length - 1}/${sealed.length}`, 'content-type': 'application/octet-stream' }, payload: sealed });
    expect(put.statusCode).toBe(200);
    const done = await app.inject({ method: 'POST', url: `/api/inbox/${inbox(n).id}/studies/${started.id}/finish`, headers: { authorization: `Bearer ${token(n)}` } });
    expect(done.statusCode).toBe(200);
    return started.id as string;
  };

  it('says whether a study was taken in or declined, with its id and the visit\'s delivery id, and says nothing when the device did not say which', async () => {
    const delivery = await send(1);
    const taken = await study(1), declined = await study(1), unsaid = await study(1);
    const drop = (id: string, query: string) => call('DELETE', `/api/inboxes/${inbox(1).id}/studies/${id}${query}`, sofia);
    expect((await drop(taken, `?outcome=taken&delivery=${delivery}`)).statusCode).toBe(200);
    expect((await drop(declined, '?outcome=declined')).statusCode).toBe(200);
    expect((await drop(unsaid, '')).statusCode).toBe(200);
    expect((await drop(taken, '?outcome=taken')).statusCode).toBe(404);
    expect((await drop(await study(1), '?outcome=lost')).statusCode).toBe(400);
    expect((await drop(await study(1), '?outcome=taken&delivery=x')).statusCode).toBe(400);
    const events = (await settled()).filter(e => e.study !== undefined);
    expect(events).toEqual([
      expect.objectContaining({ kind: 'study_taken', study: taken, delivery }),
      expect.objectContaining({ kind: 'study_declined', study: declined }),
    ]);
    expect(events[1]).not.toHaveProperty('delivery');
  });

  it('says a study whose time passed is gone, with its id, so the cabinet can send it again', async () => {
    const late = await study(1);
    const before = ((await settled()).filter(e => e.kind === 'study_expired')).length;
    await sweepStudies(new Date(Date.now() + 31 * 24 * 3_600_000));
    const events = (await settled()).filter(e => e.kind === 'study_expired');
    expect(events.length).toBeGreaterThan(before);
    expect(events).toContainEqual(expect.objectContaining({ kind: 'study_expired', study: late, sub, inbox: inbox(1).id }));
  });

  it('tells a take the device could not report at its next try, and so says no study ran out; one never reported is told as past its time (study_expired for a study the device took)', async () => {
    const retried = await study(1), neverTold = await study(1);
    // The device took both in and its first call failed. The retry for the first reaches Spine within the thirty days; none comes for the second.
    expect((await call('DELETE', `/api/inboxes/${inbox(1).id}/studies/${retried}?outcome=taken`, sofia)).statusCode).toBe(200);
    await sweepStudies(new Date(Date.now() + 31 * 24 * 3_600_000));
    const events = (await settled()).filter(e => e.study === retried || e.study === neverTold);
    expect(events.map(e => [e.kind, e.study])).toEqual([['study_taken', retried], ['study_expired', neverTold]]);
  });

  it('shows the person the kinds that are theirs, and never what the app sent or its ids', async () => {
    const grant = (await call('GET', '/api/app-grants', sofia)).json().grants[0];
    const log = (await call('GET', `/api/app-grants/${grant.id}/log`, sofia)).json().entries as Array<{ kind: string }>;
    const kinds = new Set(log.map(e => e.kind));
    for (const k of ['refused', 'study_taken', 'study_declined', 'study_expired']) expect(kinds.has(k)).toBe(true);
    expect(Object.keys(log[0]).sort()).toEqual(['at', 'kind']);
  });
});
