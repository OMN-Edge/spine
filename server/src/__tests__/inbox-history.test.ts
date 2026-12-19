import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { getAccountsStore } from 'spine-core/store/index.js';
import { inboxLimits } from '../config.js';
import { buildTestApp } from './helpers/app.js';
import { createTestUser } from './helpers/seed.js';

/**
 * The first hours of an inbox, when a cabinet sends a patient who has just connected the whole of their history (docs/integrations.md, "Sending a
 * history"; SECURITY.md M-60): larger limits for the inbox's own first day, set by the operator, then the usual. Made small here so each bound is reached.
 */
const sealed = (n: number) => `c2VhbGVk${'A'.repeat(20)}${n}`;
const clinic = (token: string) => ({ authorization: `Bearer ${token}`, origin: 'https://clinic-app.example' });
const SETTINGS = { SPINE_INBOX_HISTORY_WAITING: '8', SPINE_INBOX_HISTORY_PER_HOUR: '5', SPINE_INBOX_HISTORY_HOURS: '24' };

describe('the history window of an inbox', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  let owner = '';
  const before: Record<string, string | undefined> = {};
  beforeAll(async () => {
    for (const [k, v] of Object.entries(SETTINGS)) { before[k] = process.env[k]; process.env[k] = v; }
    app = await buildTestApp();
    owner = (await createTestUser('sofia-hist@example.com')).id;
  });
  afterAll(async () => {
    for (const [k, v] of Object.entries(before)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    await app.close();
  });
  const open = (id: string, token: string, hoursOld: number) => getAccountsStore().inboxes.create(owner, { id, label: 'Clinica Albastră', profile_id: 'profile-1', public_key: 'pk', sealed_private_key: 'sk', token_hash: createHash('sha256').update(token).digest('hex'), created_at: new Date(Date.now() - hoursOld * 3_600_000).toISOString() });
  const send = (id: string, token: string, n: number) => app.inject({ method: 'POST', url: `/api/inbox/${id}/deliveries`, headers: clinic(token), payload: { body: sealed(n) } });

  it('counts the hour for a history at the operator’s number, then answers rate_limited', async () => {
    const id = 'inbox-of-sofia-hh01', token = 'tkp'.repeat(12);
    await open(id, token, 0);
    for (let i = 0; i < 5; i++) expect((await send(id, token, i)).statusCode).toBe(200);
    expect((await send(id, token, 6)).json()).toMatchObject({ code: 'rate_limited' });
  });

  it('holds the waiting count at the operator’s number, and an inbox past its first day at the usual thirty', async () => {
    const fresh = 'inbox-of-sofia-hh02', old = 'inbox-of-sofia-hh03';
    const [tf, to] = ['tkf'.repeat(12), 'tkg'.repeat(12)];
    await open(fresh, tf, 1);
    await open(old, to, 30);
    // The history inbox: the hour allows 5 here, so fill the 8 waiting across two sends of the same hour by sending as the store does, then ask once more.
    const store = getAccountsStore();
    for (let i = 0; i < 8; i++) expect(await store.inboxes.deliver(fresh, { id: `d-hh02-${i}`, inbox_id: fresh, body: sealed(i), size: 40, created_at: new Date().toISOString() }, inboxLimits().history.waiting, inboxLimits().history.bytes, inboxLimits().history.accountBytes)).toBe('ok');
    expect((await send(fresh, tf, 9)).json()).toMatchObject({ code: 'full' });
    // The old inbox is held to the usual limits whatever the operator set for a history.
    for (let i = 0; i < 30; i++) expect((await send(old, to, i)).statusCode).toBe(200);
    expect((await send(old, to, 31)).json()).toMatchObject({ code: 'full' });
  });
});

describe('inboxLimits', () => {
  it('is thirty waiting for a day-old inbox and 500 for a new one, with the bytes in megabytes, unless the operator says otherwise; 0 hours turns the window off', () => {
    const d = inboxLimits({});
    expect(d.normal).toEqual({ waiting: 30, bytes: 80_000_000, accountBytes: 120_000_000, perHour: 60 });
    expect(d.history).toEqual({ waiting: 500, bytes: 400_000_000, accountBytes: 800_000_000, perHour: 2000 });
    expect(d.historyMs).toBe(24 * 3_600_000);
    const set = inboxLimits({ SPINE_INBOX_HISTORY_MB: '100', SPINE_INBOX_HISTORY_ACCOUNT_MB: '300', SPINE_INBOX_HISTORY_HOURS: '48' });
    expect(set.history.bytes).toBe(100_000_000);
    expect(set.history.accountBytes).toBe(300_000_000);
    expect(set.historyMs).toBe(48 * 3_600_000);
    expect(inboxLimits({ SPINE_INBOX_HISTORY_HOURS: '0' }).historyMs).toBe(0);
  });
});
