import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { getAccountsStore } from 'spine-core/store/index.js';
import { buildTestApp, loginAs } from './helpers/app.js';
import { createTestUser, giveJob } from './helpers/seed.js';
import { forgetChecks, type Checklist } from '../admin-checklist.js';
import { standInBilling } from './helpers/billing.js';
import { forgetPrices } from '../billing/client.js';
import { STAND_IN_ENV } from './helpers/billing.js';

/** The admin Overview's checklist: each setup step ticked from what its own page keeps, the issues shown only while they are there, one failed check said without hiding the rest, and who may read it. */
describe('the admin checklist', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  const dir = mkdtempSync(path.join(tmpdir(), 'spine-admin-checklist-'));
  const ADMIN = 'admin-checklist@spine.test';
  const READER = 'reader-checklist@spine.test';
  const saved = { ...process.env };
  let service: ReturnType<typeof standInBilling>;
  let admin = '';
  beforeAll(async () => {
    process.env.DATA_DIR = dir;
    service = standInBilling();
    app = await buildTestApp({ admin: { admins: () => new Set([ADMIN]), secondStep: false } });
    await createTestUser(ADMIN);
    await createTestUser(READER);
    await giveJob(READER, { marketing: 'look' }, false);
    admin = await loginAs(app, ADMIN);
  });
  afterAll(async () => {
    process.env = saved;
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });
  beforeEach(() => {
    forgetChecks();
    forgetPrices();
    service.first = null;
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 404 })));
  });
  afterEach(() => { vi.unstubAllGlobals(); });
  const read = async (cookie = admin) => {
    const res = await app.inject({ method: 'GET', url: '/api/admin/checklist', headers: { cookie } });
    expect(res.statusCode).toBe(200);
    return res.json() as Checklist & { can_act: boolean };
  };
  const step = (c: Checklist, id: string) => c.steps.find(s => s.id === id);

  it('says whether the billing service answers and sells Premium, with why where it does not', async () => {
    service.onSale.delete('premium');
    let c = await read();
    expect(c.steps.map(s => [s.id, s.done])).toEqual([['billing', false], ['mail', false], ['ai', false]]);
    expect(step(c, 'ai')!.detail).toBe('the relay did not answer');
    expect(c.issues).toEqual([]);
    expect(c.can_act).toBe(true);
    forgetPrices();
    service.first = () => ({ status: 401, json: { error: 'no such key' } });
    expect(step(await read(), 'billing')).toEqual({ id: 'billing', done: false, detail: 'no such key' });
    service.first = null;
    service.onSale.add('premium');
    forgetPrices();
    c = await read();
    expect(step(c, 'billing')).toEqual({ id: 'billing', done: true, detail: null });
  });

  it('asks the model again after seconds where it did not answer, and shows the rest of the list without waiting for a slow one', async () => {
    const relay = { SPINE_RELAY_URL: 'https://relay.spine.test', SPINE_RELAY_SECRET: 'checklist-relay-secret-checklist-relay' };
    const before = Object.fromEntries(Object.keys(relay).map(k => [k, process.env[k]]));
    Object.assign(process.env, relay);
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      let reached = false;
      let slow: Promise<void> | null = null;
      let release = () => {};
      const others = globalThis.fetch;
      vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
        if (!String(url).startsWith(relay.SPINE_RELAY_URL)) return others(url, init);
        if (String(init?.body) === '{}') return new Response(JSON.stringify({ provider: 'vertex', model: 'm-1' }));
        if (slow) await slow;
        return new Response(JSON.stringify({ configured: true, reached, note: reached ? null : 'the provider did not answer in 30 seconds' }));
      }));
      expect(step(await read(), 'ai')).toEqual({ id: 'ai', done: false, detail: 'the provider did not answer in 30 seconds' });
      reached = true;
      expect(step(await read(), 'ai')!.done).toBe(false); // the same answer, for some seconds
      vi.setSystemTime(Date.now() + 16_000);
      expect(step(await read(), 'ai')!.done).toBe(true);

      forgetChecks('ai');
      slow = new Promise(resolve => { release = resolve; });
      const c = await read();
      expect(step(c, 'ai')).toEqual({ id: 'ai', done: false, checking: true });
      expect(step(c, 'billing')!.done).toBe(true);
      release();
      await vi.waitFor(async () => expect(step(await read(), 'ai')!.done).toBe(true));
    } finally {
      vi.useRealTimers();
      for (const [k, v] of Object.entries(before)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }
  }, 20_000);

  it('lists an account waiting to be approved', async () => {
    await createTestUser('waiting-checklist@spine.test', { approved: false });
    expect((await read()).issues).toContainEqual({ id: 'approvals', count: 1 });
  });

  it('lists a clinic app and a practice waiting for review, which nothing else on the page said', async () => {
    const apps = vi.spyOn(getAccountsStore().apps, 'waiting').mockResolvedValue([{} as never]);
    const practices = vi.spyOn(getAccountsStore().practices, 'waiting').mockResolvedValue([{} as never, {} as never]);
    try {
      const c = await read();
      expect(c.issues).toEqual(expect.arrayContaining([{ id: 'apps_waiting', count: 1 }, { id: 'practices_waiting', count: 2 }]));
    } finally { apps.mockRestore(); practices.mockRestore(); }
  });

  it('says a check that failed as an item of its own and still gives the rest', async () => {
    const counts = vi.spyOn(getAccountsStore().users, 'countWaiting').mockRejectedValueOnce(new Error('the database is busy'));
    const c = await read();
    expect(c.issues).toContainEqual({ id: 'check_failed', detail: 'the accounts: the database is busy' });
    expect(step(c, 'billing')!.done).toBe(true);
    counts.mockRestore();
  });

  it('is read by the marketing role, which cannot act on it, and by no one else', async () => {
    expect((await read(await loginAs(app, READER))).can_act).toBe(false);
    await createTestUser('nobody-checklist@spine.test');
    const res = await app.inject({ method: 'GET', url: '/api/admin/checklist', headers: { cookie: await loginAs(app, 'nobody-checklist@spine.test') } });
    expect(res.statusCode).toBe(403);
  });
});
