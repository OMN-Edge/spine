import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { getAccountsStore } from 'spine-core/store/index.js';
import { resetMailer, type Mailer, type MailMessage } from '../mail/index.js';
import { buildTestApp, loginAs } from './helpers/app.js';
import { createTestUser } from './helpers/seed.js';

/**
 * A clinic's software writing to an inbox a patient allowed (docs/integrations.md, SECURITY.md M-60, M-61): only with the inbox's token, from any origin,
 * with no cookie; sealed bytes within bounds; the patient mailed once with nothing of who; the patient's device takes them and answers; an ended
 * inbox, an unknown one and a wrong token are one 404. The keys and the token are invented.
 */
const TOKEN = 'tok'.repeat(12);
const HASH = createHash('sha256').update(TOKEN).digest('hex');
const sealed = (n: number) => `c2VhbGVk${'A'.repeat(20)}${n}`;

describe('a clinic’s inbox', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  let sent: MailMessage[] = [];
  const mailer: Mailer = { get enabled() { return true; }, async send(m) { sent.push(m); } };
  let sofia: string, radu: string;
  beforeAll(async () => {
    app = await buildTestApp();
    await createTestUser('sofia-in@example.com');
    await createTestUser('radu-in@example.com');
    [sofia, radu] = await Promise.all(['sofia-in@example.com', 'radu-in@example.com'].map(e => loginAs(app, e)));
  });
  afterAll(async () => { resetMailer(null); await app.close(); });
  beforeEach(() => { sent = []; resetMailer(mailer); });
  const call = (method: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'OPTIONS', url: string, headers: Record<string, string>, payload?: unknown) =>
    app.inject({ method, url, headers, ...(payload ? { payload: payload as Record<string, unknown> } : {}) });
  const ID = 'inbox-of-sofia-0001';
  const clinic = (token = TOKEN) => ({ authorization: `Bearer ${token}`, origin: 'https://clinic-app.example' });

  it('opens to a clinic only with its token', async () => {
    // Made by the patient's device when they allow a clinic's app (apps.test.ts); here, straight in the store.
    const sofiaId = (await getAccountsStore().users.findByEmail('sofia-in@example.com'))!.id;
    await getAccountsStore().inboxes.create(sofiaId, { id: ID, label: 'Clinica Albastră', profile_id: 'profile-1', public_key: 'pk', sealed_private_key: 'sk', token_hash: HASH, created_at: new Date().toISOString() });
    expect((await call('GET', `/api/inbox/${ID}`, clinic())).json()).toEqual({ state: 'open', public_key: 'pk' });
    expect((await call('GET', `/api/inbox/${ID}`, clinic('x'.repeat(36)))).statusCode).toBe(404);
    expect((await call('GET', `/api/inbox/${ID}`, { origin: 'https://clinic-app.example' })).statusCode).toBe(404);
    // A page of another origin may call it: the answer says so, and its preflight is answered.
    const pre = await call('OPTIONS', `/api/inbox/${ID}/deliveries`, { origin: 'https://clinic-app.example', 'access-control-request-method': 'POST' });
    expect(pre.statusCode).toBe(204);
    expect(pre.headers['access-control-allow-origin']).toBe('*');
    expect((await call('GET', '/api/inboxes', { cookie: radu })).json().inboxes).toEqual([]);
  });

  it('keeps sealed deliveries from another origin, mails the patient once with nothing of who, and lets only the patient take them', async () => {
    const d1 = await call('POST', `/api/inbox/${ID}/deliveries`, clinic(), { body: sealed(1) });
    expect(d1.statusCode).toBe(200);
    expect(d1.headers['access-control-allow-origin']).toBe('*');
    expect((await call('POST', `/api/inbox/${ID}/deliveries`, clinic(), { body: sealed(2) })).statusCode).toBe(200);
    expect((await call('POST', `/api/inbox/${ID}/deliveries`, clinic(), { body: 'not base64!' })).statusCode).toBe(400);
    expect(sent.map(m => m.subject)).toEqual(['Something arrived in your Spine']);
    expect(JSON.stringify(sent)).not.toContain('Albastră');
    expect((await call('GET', '/api/inboxes', { cookie: sofia })).json().inboxes[0]).toMatchObject({ id: ID, label: 'Clinica Albastră', waiting: 2 });
    expect((await call('GET', `/api/inboxes/${ID}/deliveries`, { cookie: radu })).json().deliveries).toEqual([]);
    const ds = (await call('GET', `/api/inboxes/${ID}/deliveries`, { cookie: sofia })).json().deliveries;
    expect(ds.map((d: { body: string }) => d.body)).toEqual([sealed(1), sealed(2)]);
    for (const d of ds) await call('DELETE', `/api/inboxes/${ID}/deliveries/${d.id}`, { cookie: sofia });
    expect((await call('GET', '/api/inboxes', { cookie: sofia })).json().inboxes[0].waiting).toBe(0);
  });

  it('pins the clinic once, carries the patient’s reply to the clinic once, and stops everything when the patient ends it', async () => {
    expect((await call('PUT', `/api/inboxes/${ID}/pin`, { cookie: sofia }, { pin: sealed(3) })).statusCode).toBe(200);
    expect((await call('PUT', `/api/inboxes/${ID}/pin`, { cookie: sofia }, { pin: sealed(4) })).json().code).toBe('pinned');
    expect((await call('POST', `/api/inboxes/${ID}/replies`, { cookie: radu }, { body: sealed(5) })).statusCode).toBe(404);
    expect((await call('POST', `/api/inboxes/${ID}/replies`, { cookie: sofia }, { body: sealed(5) })).statusCode).toBe(200);
    expect((await call('GET', `/api/inbox/${ID}/replies`, clinic())).json().replies.map((r: { body: string }) => r.body)).toEqual([sealed(5)]);
    expect((await call('GET', `/api/inbox/${ID}/replies`, clinic())).json().replies).toEqual([]);
    expect((await call('POST', `/api/inboxes/${ID}/end`, { cookie: sofia })).statusCode).toBe(200);
    expect((await call('GET', `/api/inbox/${ID}`, clinic())).statusCode).toBe(404);
    expect((await call('POST', `/api/inbox/${ID}/deliveries`, clinic(), { body: sealed(6) })).statusCode).toBe(404);
    expect(await getAccountsStore().inboxes.byToken(ID, HASH)).toMatchObject({ state: 'ended' });
  });

  // Last: it spends this address's count of refused calls, which the tests above do not expect spent.
  it('counts calls without a good token for the address, before the body is read, and calls with one for the inbox, never for the address', async () => {
    const sofiaId = (await getAccountsStore().users.findByEmail('sofia-in@example.com'))!.id;
    const open = async (id: string, token: string) => getAccountsStore().inboxes.create(sofiaId, { id, label: 'Clinica Albastră', profile_id: 'profile-1', public_key: 'pk', sealed_private_key: 'sk', token_hash: createHash('sha256').update(token).digest('hex'), created_at: new Date().toISOString() });
    const [A, B, VICTIM] = ['inbox-of-sofia-000a', 'inbox-of-sofia-000b', 'inbox-of-sofia-000v'];
    const [tA, tB, tV] = ['tka'.repeat(12), 'tkb'.repeat(12), 'tkv'.repeat(12)];
    await open(A, tA); await open(B, tB); await open(VICTIM, tV);

    // With good tokens, each inbox has its own count: 120 looks a minute at A, and B, from the same address, is still answered.
    for (let i = 0; i < 120; i++) expect((await call('GET', `/api/inbox/${A}`, clinic(tA))).statusCode).toBe(200);
    expect((await call('GET', `/api/inbox/${A}`, clinic(tA))).json()).toMatchObject({ code: 'rate_limited' });
    expect((await call('GET', `/api/inbox/${B}`, clinic(tB))).statusCode).toBe(200);

    // Made-up inboxes and tokens from one address: refused, then 429 past sixty, and no body is read for them.
    const codes: number[] = [];
    for (let i = 0; i < 61; i++) codes.push((await call('POST', `/api/inbox/inbox-made-up-${String(i).padStart(4, '0')}/deliveries`, clinic('bad'.repeat(12)), { body: sealed(i) })).statusCode);
    // (The tests above spent a few of this address's refusals already.)
    expect(codes.every(c => c === 404 || c === 429)).toBe(true);
    expect(codes[60]).toBe(429);
    // Someone who knows the victim's inbox id, with bad tokens, does not use up its count: the clinic's delivery with the good token goes.
    for (let i = 0; i < 61; i++) await call('POST', `/api/inbox/${VICTIM}/deliveries`, clinic('bad'.repeat(12)), { body: sealed(i) });
    expect((await call('POST', `/api/inbox/${VICTIM}/deliveries`, clinic(tV), { body: sealed(1) })).statusCode).toBe(200);
  });
  it('takes a patient’s whole history in the first day of an inbox, then the usual limits, and each new inbox has a window of its own', async () => {
    const sofiaId = (await getAccountsStore().users.findByEmail('sofia-in@example.com'))!.id;
    const open = (id: string, token: string, createdAt: string) => getAccountsStore().inboxes.create(sofiaId, { id, label: 'Clinica Albastră', profile_id: 'profile-1', public_key: 'pk', sealed_private_key: 'sk', token_hash: createHash('sha256').update(token).digest('hex'), created_at: createdAt });
    const [NEW, OLD, NEWER] = ['inbox-of-sofia-h001', 'inbox-of-sofia-h002', 'inbox-of-sofia-h003'];
    const [tN, tO, tE] = ['tkn'.repeat(12), 'tko'.repeat(12), 'tke'.repeat(12)];
    await open(NEW, tN, new Date().toISOString());
    await open(OLD, tO, new Date(Date.now() - 25 * 3_600_000).toISOString());
    const send = (id: string, token: string, n: number) => call('POST', `/api/inbox/${id}/deliveries`, clinic(token), { body: sealed(n) });

    // An inbox of the usual age takes thirty to wait and says it is full at the thirty-first.
    for (let i = 0; i < 30; i++) expect((await send(OLD, tO, i)).statusCode).toBe(200);
    expect((await send(OLD, tO, 31)).json()).toMatchObject({ code: 'full' });

    // One made a moment ago takes a history: far more than thirty waiting, and more than sixty in the hour.
    for (let i = 0; i < 70; i++) expect((await send(NEW, tN, i)).statusCode).toBe(200);
    const waiting = (await getAccountsStore().inboxes.list(sofiaId)).find(i => i.id === NEW)!.waiting;
    expect(waiting).toBe(70);

    // The window is the inbox's own: another made now, for the same patient (they allowed the app again), has one too.
    await open(NEWER, tE, new Date().toISOString());
    expect((await send(NEWER, tE, 1)).statusCode).toBe(200);
  });

  it('keeps a history inside its bounds: the waiting count and the bytes of one inbox and of the account', async () => {
    const sofiaId = (await getAccountsStore().users.findByEmail('sofia-in@example.com'))!.id;
    const id = 'inbox-of-sofia-h004', token = 'tkh'.repeat(12);
    await getAccountsStore().inboxes.create(sofiaId, { id, label: 'Clinica Albastră', profile_id: 'profile-1', public_key: 'pk', sealed_private_key: 'sk', token_hash: createHash('sha256').update(token).digest('hex'), created_at: new Date().toISOString() });
    // Seven and a half megabytes a time: 400 MB for the inbox is reached after fifty-three, and the fifty-fourth is refused as full.
    const big = `c2VhbGVk${'A'.repeat(7_500_000)}`;
    let taken = 0;
    for (let i = 0; i < 60; i++) {
      const r = await call('POST', `/api/inbox/${id}/deliveries`, clinic(token), { body: big });
      if (r.statusCode === 200) taken++; else { expect(r.json()).toMatchObject({ code: 'full' }); break; }
    }
    expect(taken).toBeGreaterThan(0);
    expect(taken).toBeLessThanOrEqual(Math.floor(400_000_000 / big.length));
    expect(taken).toBeGreaterThanOrEqual(Math.floor(400_000_000 / big.length) - 1);
  }, 90_000); // 400 MB through the store: five seconds here on Postgres in WebAssembly, over fifteen on CI's machines
});
