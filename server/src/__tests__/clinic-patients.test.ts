import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import { getAccountsStore } from 'spine-core/store/index.js';
import { appKeys, assertionOf } from './helpers/app-keys.js';
import { buildTestApp, loginAs } from './helpers/app.js';
import { createTestUser, giveJob } from './helpers/seed.js';
import { patientSession } from '../routes/clinic-patients.js';

/**
 * A patient of a clinic's app opens their copies with a passkey or a password and no Spine account (docs/clinic-backbone.md, step 10; SECURITY.md M-62), played as the app's server and its
 * page. The sealed values are made up: Spine opens none. With spine-client and real ones it is `spine-client.test.ts`'s.
 */
const b64 = (n: number) => randomBytes(n).toString('base64url');
const KDF = { alg: 'argon2id13', ops: 3, memKiB: 65536 };

describe('a patient without a Spine account', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  let appId = '', otherId = '', issuer = '';
  const keys = { main: appKeys(), other: appKeys() };
  beforeAll(async () => {
    app = await buildTestApp({ admin: { admins: () => new Set(['admin-pt@example.com']), secondStep: false } });
    for (const who of ['dev', 'desk']) await createTestUser(`${who}-pt@example.com`);
    await giveJob('desk-pt@example.com', { support: true }, false);
    const dev = await loginAs(app, 'dev-pt@example.com'), desk = await loginAs(app, 'desk-pt@example.com');
    const register = async (name: string, k: ReturnType<typeof appKeys>) => {
      const id = (await app.inject({ method: 'POST', url: '/api/clinic-apps', headers: { cookie: dev }, payload: { name, redirect_uris: [`https://${name.toLowerCase()}.example/back`], sign_key: k.x, box_key: b64(32) } })).json().app.id as string;
      await app.inject({ method: 'POST', url: `/api/admin/clinic-apps/${id}/decision`, headers: { cookie: desk }, payload: { decision: 'open' } });
      return id;
    };
    appId = await register('Salcie', keys.main); otherId = await register('Arin', keys.other);
    issuer = (await app.inject({ method: 'GET', url: '/.well-known/openid-configuration' })).json().issuer;
  });
  afterAll(async () => { vi.useRealTimers(); await app.close(); });

  const P = '/api/backbone/patients';
  const asApp = (method: 'POST' | 'DELETE', path: string, body?: unknown, who: 'main' | 'other' = 'main') => {
    return app.inject({ method, url: path, headers: { authorization: `Bearer ${assertionOf(keys[who].privateKey, who === 'main' ? appId : otherId, issuer, path)}` }, ...(body === undefined ? {} : { payload: body as Record<string, unknown> }) });
  };
  const open = async (patient?: string, who: 'main' | 'other' = 'main') => asApp('POST', `${P}/sessions`, patient ? { patient } : {}, who);
  const page = (session: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', path = '', payload?: Record<string, unknown>) => app.inject({ method, url: `${P}/me${path}`, headers: { authorization: `Bearer ${session}` }, ...(payload ? { payload } : {}) });
  const passkey = (id = b64(32)) => ({ kind: 'passkey', id, transports: ['internal', 'made-up'], wrapped: b64(72) });
  const password = (auth = b64(32)) => ({ kind: 'password', auth, kdf_salt: b64(16), kdf_params: KDF, wrapped: b64(72) });

  it('is begun by the app’s server with its own key, and made by the patient’s page, and Spine keeps an id and no word of who they are', async () => {
    const first = (await open()).json();
    expect(first).toMatchObject({ patient: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/), version: 0 });
    // Nothing is kept until the page has made a secret.
    expect(await getAccountsStore().clinicPatients.byId(first.patient)).toBeNull();
    expect((await page(first.session, 'GET')).json()).toEqual({ version: 0, ways: [] });
    const way = passkey();
    const made = await page(first.session, 'PUT', '', { replaces: 0, way });
    expect(made.json()).toEqual({ version: 1, ways: [{ id: way.id, kind: 'passkey', transports: ['internal'], wrapped: way.wrapped, created_at: expect.any(String), last_used_at: null }] });
    expect(made.headers['access-control-allow-origin']).toBe('*');
    expect(Object.keys((await getAccountsStore().clinicPatients.byId(first.patient))!).sort()).toEqual(['app_id', 'created_at', 'id', 'version']);
    // Another day, another device of theirs with the same passkey.
    const later = (await open(first.patient)).json();
    expect([later.patient, later.version, (await page(later.session, 'GET')).json().ways[0].wrapped]).toEqual([first.patient, 1, way.wrapped]);
  });

  it('opens to the app that made it alone, and to no session that is made up, changed or old', async () => {
    const { patient, session } = (await open()).json();
    await page(session, 'PUT', '', { replaces: 0, way: passkey() });
    expect((await open(patient, 'other')).statusCode).toBe(404);
    expect((await asApp('DELETE', `${P}/${patient}`, undefined, 'other')).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: `${P}/sessions`, payload: {} })).json().code).toBe('invalid_client');
    const until = Date.now() + 60_000;
    const [a, , v, u, mac] = session.split('.');
    for (const bad of ['', 'x', session.slice(0, -2) + 'AA', `${a}.${b64(32)}.${v}.${u}.${mac}`, `${otherId}.${patient}.${v}.${u}.${mac}`, `${a}.${patient}.7.${u}.${mac}`, patientSession(appId, patient, 1, Date.now() - 1)]) expect((await page(bad, 'GET')).statusCode, bad).toBe(401);
    expect((await page(patientSession(appId, patient, 1, until), 'GET')).statusCode).toBe(200);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 2 * 3_600_000 + 1000 });
    try { expect((await page(session, 'GET')).statusCode).toBe(401); } finally { vi.useRealTimers(); }
  });

  it('gives what a password seals for the right value alone, a few tries at a time', async () => {
    const { session } = (await open()).json();
    const way = password();
    const made = (await page(session, 'PUT', '', { replaces: 0, way })).json();
    // The page is told how to make the value, and not what it would open: the app's server could try passwords at it at home.
    expect(made.ways).toEqual([{ id: expect.any(String), kind: 'password', kdf_salt: way.kdf_salt, kdf_params: KDF, created_at: expect.any(String), last_used_at: null }]);
    expect((await page(session, 'POST', '/open', { auth: way.auth })).json()).toEqual({ wrapped: way.wrapped });
    for (let i = 0; i < 9; i++) expect((await page(session, 'POST', '/open', { auth: b64(32) })).json().code).toBe('password');
    expect((await page(session, 'POST', '/open', { auth: way.auth })).statusCode).toBe(429);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 16 * 60_000 });
    try { expect((await page(session, 'POST', '/open', { auth: way.auth })).statusCode).toBe(200); } finally { vi.useRealTimers(); }
  });

  it('stops a patient’s password being tried more than fifty times in a day, however slowly', async () => {
    // Later than any time the tests before went to: the limits' windows are kept in the order they began.
    const from = Date.now() + 4 * 3_600_000, codes: number[] = [];
    vi.useFakeTimers({ toFake: ['Date'], now: from });
    try {
      const { patient } = (await open()).json(), way = password();
      await page((await open(patient)).json().session, 'PUT', '', { replaces: 0, way });
      for (let quarter = 0; quarter < 6; quarter++) {
        vi.setSystemTime(from + quarter * 16 * 60_000);
        const { session } = (await open(patient)).json();
        for (let i = 0; i < 10; i++) codes.push((await page(session, 'POST', '/open', { auth: b64(32) })).statusCode);
      }
      expect(codes).toEqual([...Array(50).fill(401), ...Array(10).fill(429)]);
      // The right one waits too, and opens the day after.
      expect((await page((await open(patient)).json().session, 'POST', '/open', { auth: way.auth })).statusCode).toBe(429);
      vi.setSystemTime(from + 25 * 3_600_000);
      expect((await page((await open(patient)).json().session, 'POST', '/open', { auth: way.auth })).statusCode).toBe(200);
    } finally { vi.useRealTimers(); }
  });

  it('adds and takes off ways of the same secret, never the last, and starts another only from the one there', async () => {
    const { patient, session } = (await open()).json();
    const k1 = passkey();
    await page(session, 'PUT', '', { replaces: 0, way: k1 });
    expect((await page(session, 'PUT', '', { replaces: 0, way: passkey() })).json()).toMatchObject({ code: 'changed', version: 1 });
    expect((await page(session, 'DELETE', `/ways/${k1.id}`)).json().code).toBe('last');
    expect((await page(session, 'POST', '/ways', { version: 2, way: passkey() })).json()).toMatchObject({ code: 'changed', version: 1 });
    expect((await page(session, 'POST', '/ways', { version: 1, way: password() })).json().ways).toHaveLength(2);
    for (const way of [{ ...passkey(), wrapped: 'short' }, { ...password(), kdf_params: { ...KDF, memKiB: 8 } }, { kind: 'mail' }, { kind: 'passkey', wrapped: b64(72) }]) expect((await page(session, 'POST', '/ways', { version: 1, way })).statusCode).toBe(400);
    expect((await page(session, 'DELETE', `/ways/${k1.id}`)).json().ways).toHaveLength(1);
    expect((await page(session, 'DELETE', '/ways/not-a-way-of-theirs')).statusCode).toBe(404);
    const again = passkey();
    expect((await page(session, 'PUT', '', { replaces: 1, way: again })).json()).toMatchObject({ version: 2, ways: [{ id: again.id }] });
    expect((await open(patient)).json().version).toBe(2);
    // Ten ways at most, the password among them, in whichever order they come; a new password in place of the old is no more.
    for (let i = 0; i < 9; i++) expect((await page(session, 'POST', '/ways', { version: 2, way: passkey() })).statusCode).toBe(200);
    expect((await page(session, 'POST', '/ways', { version: 2, way: password() })).json().code).toBe('too_many');
    const long = { ...passkey(), id: b64(1000) };
    expect((await page(session, 'DELETE', `/ways/${again.id}`)).statusCode).toBe(200);
    expect((await page(session, 'POST', '/ways', { version: 2, way: long })).statusCode).toBe(200);
    expect((await page(session, 'DELETE', `/ways/${long.id}`)).json().ways).toHaveLength(9);
    // Forgotten by the app: a page still open, whose session was opened when there was a key, does not bring the patient back.
    const open2 = (await open(patient)).json().session;
    expect((await asApp('DELETE', `${P}/${patient}`)).json()).toEqual({ ok: true });
    expect((await page(session, 'GET')).json()).toEqual({ version: 0, ways: [] });
    expect((await page(open2, 'PUT', '', { replaces: 0, way: passkey() })).json()).toMatchObject({ code: 'changed', version: 0 });
  });
});
