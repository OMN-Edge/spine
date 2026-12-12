import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { getAccountsStore } from 'spine-core/store/index.js';
import { buildTestApp } from './helpers/app.js';
import { createTestUser } from './helpers/seed.js';

/**
 * What may wait for patients' devices in the database all together, and for one app (docs/integrations.md, "Sending a history"; SECURITY.md M-61): the
 * bodies of deliveries are kept there, so one patient's limit is not the whole bound. Small numbers, so each is reached.
 */
const sealed = (n: number, bytes: number) => `c2VhbGVk${'A'.repeat(bytes)}${n}`;
const hash = (t: string) => createHash('sha256').update(t).digest('hex');
const d = (id: string, inbox: string, size: number) => ({ id, inbox_id: inbox, body: 'x'.repeat(size), size, created_at: new Date().toISOString() });

describe('what waits in the database all together', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  const before = process.env.SPINE_INBOX_WAITING_TOTAL_MB;
  const ids: string[] = [];
  beforeAll(async () => {
    process.env.SPINE_INBOX_WAITING_TOTAL_MB = '1';
    app = await buildTestApp();
    for (const who of ['ana', 'bogdan']) ids.push((await createTestUser(`${who}-caps@example.com`)).id);
  });
  afterAll(async () => { if (before === undefined) delete process.env.SPINE_INBOX_WAITING_TOTAL_MB; else process.env.SPINE_INBOX_WAITING_TOTAL_MB = before; await app.close(); });

  it('refuses a delivery that would pass the total for every account at once, as full, whoever it is for', async () => {
    const tokens = ['tka'.repeat(12), 'tkb'.repeat(12)];
    for (let i = 0; i < 2; i++) await getAccountsStore().inboxes.create(ids[i], { id: `inbox-caps-0000000${i}`, label: 'Clinica', profile_id: 'profile-1', public_key: 'pk', sealed_private_key: 'sk', token_hash: hash(tokens[i]), created_at: new Date().toISOString() });
    const send = (i: number, n: number) => app.inject({ method: 'POST', url: `/api/inbox/inbox-caps-0000000${i}/deliveries`, headers: { authorization: `Bearer ${tokens[i]}` }, payload: { body: sealed(n, 700_000) } });
    expect((await send(0, 1)).statusCode).toBe(200);
    const second = await send(1, 2);
    expect(second.statusCode).toBe(429);
    expect(second.json()).toMatchObject({ code: 'full' });
  });
});

describe('what waits for one app', () => {
  const s = () => getAccountsStore();
  it('refuses the delivery that would pass what one app may have waiting across its patients, and leaves a delivery with no app alone', async () => {
    const users: string[] = [];
    for (const who of ['carol', 'dan', 'eva']) users.push((await createTestUser(`${who}-appcap@example.com`)).id);
    for (let i = 0; i < 3; i++) await s().inboxes.create(users[i], { id: `inbox-appcap-0000000${i}`, label: 'Clinica', profile_id: 'profile-1', public_key: 'pk', sealed_private_key: 'sk', token_hash: hash(`t${i}`), created_at: new Date().toISOString(), app_id: 'app-one-0123456789ab' });
    await s().inboxes.create(users[0], { id: 'inbox-appcap-noapp0000', label: 'Other', profile_id: 'profile-1', public_key: 'pk', sealed_private_key: 'sk', token_hash: hash('t9'), created_at: new Date().toISOString() });
    const cap = { appBytes: 1_000_000 };
    expect(await s().inboxes.deliver('inbox-appcap-00000000', d('a1', 'inbox-appcap-00000000', 400_000), 9, 1e9, 1e9, cap)).toBe('ok');
    expect(await s().inboxes.deliver('inbox-appcap-00000001', d('a2', 'inbox-appcap-00000001', 400_000), 9, 1e9, 1e9, cap)).toBe('ok');
    // The third patient of the same app: refused, though their own limits are far away.
    expect(await s().inboxes.deliver('inbox-appcap-00000002', d('a3', 'inbox-appcap-00000002', 400_000), 9, 1e9, 1e9, cap)).toBe('full');
    expect(await s().inboxes.deliver('inbox-appcap-noapp0000', d('a4', 'inbox-appcap-noapp0000', 400_000), 9, 1e9, 1e9, cap)).toBe('ok');
  });

  it('refuses a study that would pass what one app may have waiting as studies', async () => {
    const users: string[] = [];
    for (const who of ['fay', 'gus']) users.push((await createTestUser(`${who}-studycap@example.com`)).id);
    for (let i = 0; i < 2; i++) await s().inboxes.create(users[i], { id: `inbox-stcap-0000000${i}`, label: 'Clinica', profile_id: 'profile-1', public_key: 'pk', sealed_private_key: 'sk', token_hash: hash(`s${i}`), created_at: new Date().toISOString(), app_id: 'app-two-0123456789ab' });
    const study = (i: number, size: number) => ({ id: `study-cap-0123456789ab${i}`, inbox_id: `inbox-stcap-0000000${i}`, user_id: users[i], size, session: null, token_hash: null, state: 'sending' as const, created_at: new Date().toISOString(), expires_at: new Date(Date.now() + 86_400_000).toISOString() });
    expect(await s().inboxes.startStudy(study(0, 600), 5, 1e12, 1000)).toBe(true);
    expect(await s().inboxes.startStudy(study(1, 600), 5, 1e12, 1000)).toBe(false);
    expect(await s().inboxes.startStudy(study(1, 400), 5, 1e12, 1000)).toBe(true);
  });
});
