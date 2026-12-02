import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getAccountsStore } from 'spine-core/store/index.js';
import { resetMailer, type Mailer, type MailMessage } from '../mail/index.js';
import { buildTestApp, loginAs } from './helpers/app.js';
import { createTestUser, giveJob } from './helpers/seed.js';

/**
 * A person's requests for help and the desk (SECURITY.md M-58), as the server carries them: sealed bytes it does not read, one open request an account,
 * the person's own requests only, the desk for the support job only, a closed request opened again by the person's next words, and a delete that leaves
 * one line in the operator's log. The sealing itself is tested where it is done (web/src/crypto/support.test.ts).
 */
const ADMIN = 'admin-support@example.com';
const sealed = (n: number) => `c2VhbGVk${'A'.repeat(20)}${n}`;
describe('requests for help', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  let sent: MailMessage[] = [];
  const mailer: Mailer = { get enabled() { return true; }, async send(m) { sent.push(m); } };
  let admin: string, ana: string, maria: string, ion: string, mkt: string;
  let mariaId: string;
  beforeAll(async () => {
    app = await buildTestApp({ admin: { admins: () => new Set([ADMIN]), secondStep: false } });
    await createTestUser(ADMIN);
    for (const e of ['ana-support@example.com', 'maria-support@example.com', 'ion-support@example.com', 'mkt-support@example.com']) await createTestUser(e);
    await giveJob('ana-support@example.com', { support: true }, false);
    await giveJob('mkt-support@example.com', { marketing: 'change' }, false);
    [admin, ana, maria, ion, mkt] = await Promise.all([ADMIN, 'ana-support@example.com', 'maria-support@example.com', 'ion-support@example.com', 'mkt-support@example.com'].map(e => loginAs(app, e)));
    mariaId = (await getAccountsStore().users.findByEmail('maria-support@example.com'))!.id;
    await getAccountsStore().users.setDisplayName(mariaId, 'Maria Exemplu');
  });
  afterAll(async () => { resetMailer(null); await app.close(); });
  beforeEach(() => { sent = []; resetMailer(mailer); });
  const call = (method: 'GET' | 'POST' | 'DELETE', url: string, cookie: string, payload?: unknown) => app.inject({ method, url, headers: { cookie }, ...(payload ? { payload: payload as Record<string, unknown> } : {}) });
  const request = (id: string, keyId: string) => ({ id, key_id: keyId, wrapped_user: sealed(1), wrapped_support: sealed(2), context: sealed(3), body: sealed(4) });

  it('makes the support key on an administrator’s device, and gives it to a person who answers by a box', async () => {
    expect((await call('GET', '/api/support/key', maria)).json().key).toBeNull();
    // Only an administrator makes it.
    expect((await call('POST', '/api/desk/key', ana, { id: 'key-one-0001', public_key: sealed(5), sealed: sealed(6) })).statusCode).toBe(403);
    expect((await call('POST', '/api/desk/key', admin, { id: 'key-one-0001', public_key: sealed(5), sealed: sealed(6) })).statusCode).toBe(200);
    expect((await call('POST', '/api/desk/key', admin, { id: 'key-two-0002', public_key: sealed(7), sealed: sealed(8) })).statusCode).toBe(409);
    expect((await call('GET', '/api/support/key', maria)).json().key).toEqual({ id: 'key-one-0001', public_key: sealed(5) });
    const anaId = (await getAccountsStore().users.findByEmail('ana-support@example.com'))!.id;
    expect((await call('POST', '/api/desk/key/holders', admin, { user_id: anaId, key_id: 'key-one-0001', boxed: sealed(9) })).statusCode).toBe(200);
    const mine = (await call('GET', '/api/desk/key', ana)).json();
    expect(mine.mine).toEqual([{ key_id: 'key-one-0001', sealed: null, boxed: sealed(9), giver_public_key: null }]);
    expect((await call('POST', '/api/desk/key/sealed', ana, { key_id: 'key-one-0001', sealed: sealed(10) })).statusCode).toBe(200);
    expect((await call('GET', '/api/desk/key', ana)).json().mine[0]).toMatchObject({ sealed: sealed(10), boxed: null });
    // Marketing has no desk.
    expect((await call('GET', '/api/desk/key', mkt)).statusCode).toBe(403);
    const log = (await call('GET', '/api/admin/log', admin)).json().lines.map((l: { kind: string }) => l.kind);
    expect(log).toEqual(expect.arrayContaining(['support_key_made', 'support_key_given']));
  });

  it('carries a person’s request to the desk and the answer back, one open request at a time, and tells the person an answer waits', async () => {
    expect((await call('POST', '/api/support/requests', maria, request('req-maria-01', 'key-other-01'))).statusCode).toBe(409);
    expect((await call('POST', '/api/support/requests', maria, request('req-maria-01', 'key-one-0001'))).statusCode).toBe(200);
    expect((await call('POST', '/api/support/requests', maria, request('req-maria-02', 'key-one-0001'))).json().code).toBe('open_exists');
    const waiting = (await call('GET', '/api/desk/requests?state=waiting', ana)).json();
    expect(waiting.counts.waiting).toBe(1);
    expect(waiting.requests[0]).toMatchObject({ id: 'req-maria-01', email: 'maria-support@example.com', first: sealed(4), wrapped_support: sealed(2) });
    expect((await call('POST', '/api/desk/requests/req-maria-01/messages', ana, { kind: 'text', body: sealed(11) })).statusCode).toBe(200);
    expect(sent.map(m => [m.to, m.subject])).toEqual([['maria-support@example.com', 'An answer waits for you in Spine']]);
    expect(sent[0]!.text).not.toContain(sealed(11));
    const mine = (await call('GET', '/api/support/requests', maria)).json().requests;
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ id: 'req-maria-01', state: 'answered', wrapped_user: sealed(1) });
    expect(mine[0].messages.map((m: { author: string; body: string }) => [m.author, m.body])).toEqual([['person', sealed(4)], ['support', sealed(11)]]);
    // Another account sees none of it, and cannot write in it or delete it.
    expect((await call('GET', '/api/support/requests', ion)).json().requests).toEqual([]);
    expect((await call('POST', '/api/support/requests/req-maria-01/messages', ion, { kind: 'text', body: sealed(12) })).statusCode).toBe(404);
    expect((await call('DELETE', '/api/support/requests/req-maria-01', ion)).statusCode).toBe(404);
    // Nor does someone without the support job reach the desk.
    expect((await call('GET', '/api/desk/requests', mkt)).statusCode).toBe(403);
    expect((await call('GET', `/api/desk/people/${mariaId}`, ion)).statusCode).toBe(403);
  });

  it('closes on the desk, opens again by the person’s words or the desk’s Open again, and keeps the whole thread for the desk', async () => {
    expect((await call('POST', '/api/desk/requests/req-maria-01/close', ana)).statusCode).toBe(200);
    expect((await call('POST', '/api/desk/requests/req-maria-01/messages', ana, { kind: 'text', body: sealed(13) })).statusCode).toBe(409);
    expect((await call('POST', '/api/desk/requests/req-maria-01/reopen', ana)).statusCode).toBe(200);
    expect((await call('POST', '/api/desk/requests/req-maria-01/close', ana)).statusCode).toBe(200);
    expect((await call('POST', '/api/support/requests/req-maria-01/messages', maria, { kind: 'text', body: sealed(14) })).statusCode).toBe(200);
    const thread = (await call('GET', `/api/desk/people/${mariaId}`, ana)).json();
    expect(thread.requests.map((r: { id: string; state: string }) => [r.id, r.state])).toEqual([['req-maria-01', 'waiting']]);
    expect(thread.requests[0].messages).toHaveLength(3);
    expect(thread.requests[0].context).toBe(sealed(3));
  });

  it('lets the person delete a request for both sides, leaving one line in the operator’s log and nothing on the desk', async () => {
    expect((await call('DELETE', '/api/support/requests/req-maria-01', maria)).statusCode).toBe(200);
    expect((await call('GET', '/api/support/requests', maria)).json().requests).toEqual([]);
    expect((await call('GET', `/api/desk/people/${mariaId}`, ana)).json().requests).toEqual([]);
    expect(await getAccountsStore().support.messages(mariaId, 'req-maria-01')).toEqual([]);
    const line = (await call('GET', '/api/admin/log', admin)).json().lines[0];
    expect(line).toMatchObject({ kind: 'support_deleted', actor: expect.any(String), detail: { opened_at: expect.any(String) } });
    expect(JSON.stringify(line)).not.toContain(sealed(4));
  });

  it('lets the person record the share of their records opened to support unless it is switched off, and only for their own share, and ends it with the request (T-174)', async () => {
    const store = getAccountsStore();
    const maria2 = await createTestUser('maria2-support@example.com');
    const cookie = await loginAs(app, maria2.email);
    expect((await call('POST', '/api/support/requests', cookie, request('req-maria2-1', 'key-one-0001'))).statusCode).toBe(200);
    const link = 'L'.repeat(22);
    const now = new Date().toISOString();
    await store.shared.put(maria2.id, { id: link, expiresAt: new Date(Date.now() + 86_400_000).toISOString(), requireApproval: false, size: 10, blobs: 0, blobBytes: 0 }, now);
    const until = new Date(Date.now() + 86_400_000).toISOString();
    // Switched off: neither the ask nor the record of it.
    process.env.SPINE_SUPPORT_RECORDS = 'off';
    expect((await call('POST', '/api/support/requests/req-maria2-1/access', cookie, { link, until, by: 'Ana' })).statusCode).toBe(404);
    expect((await call('POST', '/api/desk/requests/req-maria2-1/messages', ana, { kind: 'records_ask', body: sealed(60) })).json().code).toBe('records_off');
    delete process.env.SPINE_SUPPORT_RECORDS;
    try {
      expect((await call('POST', '/api/desk/requests/req-maria2-1/messages', ana, { kind: 'records_ask', body: sealed(61) })).statusCode).toBe(200);
      // Someone else's share is refused.
      const other = 'M'.repeat(22);
      await store.shared.put(mariaId, { id: other, expiresAt: until, requireApproval: false, size: 10, blobs: 0, blobBytes: 0 }, now);
      expect((await call('POST', '/api/support/requests/req-maria2-1/access', cookie, { link: other, until, by: 'Ana' })).statusCode).toBe(404);
      expect((await call('POST', '/api/support/requests/req-maria2-1/access', cookie, { link, until, by: 'Ana' })).statusCode).toBe(200);
      expect((await call('GET', `/api/desk/people/${maria2.id}`, ana)).json().requests[0].access).toEqual({ link, until, by: 'Ana' });
      // Closed on the desk: the share is ended at once, its sealed copy removed.
      expect((await call('POST', '/api/desk/requests/req-maria2-1/close', ana)).statusCode).toBe(200);
      await new Promise(r => setTimeout(r, 50));
      expect((await store.shared.get(link))?.revokedAt).toBeTruthy();
      expect((await store.support.get(maria2.id, 'req-maria2-1'))?.access).toBeNull();
    } finally { delete process.env.SPINE_SUPPORT_RECORDS; }
  });

  it('takes at most twenty messages a day from one account', async () => {
    const store = getAccountsStore();
    const at = new Date().toISOString();
    expect((await call('POST', '/api/support/requests', ion, request('req-ion-0001', 'key-one-0001'))).statusCode).toBe(200);
    const ionId = (await store.users.findByEmail('ion-support@example.com'))!.id;
    const today = `support:${at.slice(0, 10)}`;
    await store.usage.aiAdd(ionId, today, 19 - (await store.usage.aiUsed(ionId, today))); // nineteen written today, the request's first message among them
    expect((await call('POST', '/api/support/requests/req-ion-0001/messages', ion, { kind: 'text', body: sealed(49) })).statusCode).toBe(200);
    expect((await call('POST', '/api/support/requests/req-ion-0001/messages', ion, { kind: 'text', body: sealed(50) })).json().code).toBe('day_limit');
    // Deleting the request deletes what was said, and not the day's count: opening another is refused too (S-77).
    expect((await call('DELETE', '/api/support/requests/req-ion-0001', ion)).statusCode).toBe(200);
    expect((await call('POST', '/api/support/requests', ion, request('req-ion-0002', 'key-one-0001'))).json().code).toBe('day_limit');
  });
});
