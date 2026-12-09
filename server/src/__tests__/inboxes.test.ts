import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { getAccountsStore } from 'spine-core/store/index.js';
import { resetMailer, type Mailer, type MailMessage } from '../mail/index.js';
import { buildTestApp, loginAs } from './helpers/app.js';
import { createTestUser } from './helpers/seed.js';

/**
 * A clinic's software writing to an inbox a patient connected (docs/integrations.md, SECURITY.md M-60): only with the inbox's token, from any origin,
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

  it('is made by the patient’s device, and opens to a clinic only with its token', async () => {
    expect((await call('POST', '/api/inboxes', { cookie: sofia }, { id: ID, label: 'Clinica Albastră', profile_id: 'profile-1', public_key: 'pk', sealed_private_key: 'sk', token_hash: 'nothex' })).statusCode).toBe(400);
    expect((await call('POST', '/api/inboxes', { cookie: sofia }, { id: ID, label: 'Clinica Albastră', profile_id: 'profile-1', public_key: 'pk', sealed_private_key: 'sk', token_hash: HASH })).statusCode).toBe(200);
    expect((await call('GET', `/api/inbox/${ID}`, clinic())).json()).toEqual({ state: 'open', public_key: 'pk' });
    expect((await call('GET', `/api/inbox/${ID}`, clinic('x'.repeat(36)))).statusCode).toBe(404);
    expect((await call('GET', `/api/inbox/${ID}`, { origin: 'https://clinic-app.example' })).statusCode).toBe(404);
    // A page of another origin may call it: the answer says so, and its preflight is answered.
    const pre = await call('OPTIONS', `/api/inbox/${ID}/deliveries`, { origin: 'https://clinic-app.example', 'access-control-request-method': 'POST' });
    expect(pre.statusCode).toBe(204);
    expect(pre.headers['access-control-allow-origin']).toBe('*');
    expect((await call('GET', '/api/inboxes', { cookie: radu })).json().inboxes).toEqual([]);
    // Ten open at most for an account, so one cannot fill the server with inboxes.
    for (let i = 0; i < 10; i++) {
      const res = await call('POST', '/api/inboxes', { cookie: radu }, { id: `inbox-of-radu-${String(i).padStart(6, '0')}`, label: 'x', profile_id: 'p', public_key: 'pk', sealed_private_key: 'sk', token_hash: String(i).padStart(64, 'a') });
      expect(res.statusCode).toBe(200);
    }
    expect((await call('POST', '/api/inboxes', { cookie: radu }, { id: 'inbox-of-radu-eleventh', label: 'x', profile_id: 'p', public_key: 'pk', sealed_private_key: 'sk', token_hash: 'b'.repeat(64) })).json().code).toBe('too_many');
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
});
