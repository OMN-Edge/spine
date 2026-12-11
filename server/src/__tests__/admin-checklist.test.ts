import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { getAccountsStore } from 'spine-core/store/index.js';
import { buildTestApp, loginAs } from './helpers/app.js';
import { createTestUser, giveJob } from './helpers/seed.js';
import { PREMIUM_SALE, setSale } from './helpers/catalog.js';
import { changeSeller } from 'billing-service/domain/invoices/seller.js';
import { changeVat } from 'billing-service/domain/invoices/vat.js';
import { forgetChecks, type Checklist } from '../admin-checklist.js';
import { forgetChecks as forgetBillingChecks } from 'billing-service/domain/checklist.js';
import { askWithdrawal } from './helpers/plans.js';

/** The admin Overview's checklist: each setup step ticked from what its own page keeps, the issues shown only while they are there, one failed check said without hiding the rest, and who may read it. */
const SELLER = {
  name: 'Exemplu Software SRL', cif: 'RO 12345678', registerNo: 'J40/1234/2020', street: 'Strada Exemplului 1', city: 'Cluj-Napoca', county: 'cj', postalCode: '400000',
  email: 'billing@example.com', phone: '+40 700 000 000', accounts: [{ iban: 'RO12BBBB1B31007593840001', bank: 'Banca Exemplu', bic: 'EXMPRO22', currency: 'EUR' }],
};

describe('the admin checklist', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  const dir = mkdtempSync(path.join(tmpdir(), 'spine-admin-checklist-'));
  const ADMIN = 'admin-checklist@spine.test';
  const READER = 'reader-checklist@spine.test';
  const ENV = { SPINE_BILLING: 'on', SPINE_PAYMENT_PROVIDER: 'stripe', STRIPE_SECRET_KEY: ['sk', 'test', 'checklist'].join('_'), STRIPE_WEBHOOK_SECRET: 'whsec_checklist', SPINE_INVOICING_PROVIDER: 'billyou', BILLYOU_API_KEY: 'k', BILLYOU_SERIES_ID: 's' };
  const saved: Record<string, string | undefined> = {};
  let admin = '';
  /** Stripe's word on each price: the amount it holds for it, or missing (another account's id). */
  let atStripe: (id: string) => number | null = () => 1000;
  let priceReads = 0;
  beforeAll(async () => {
    process.env.DATA_DIR = dir;
    for (const k of Object.keys(ENV)) saved[k] = process.env[k];
    Object.assign(process.env, ENV);
    app = await buildTestApp({ admin: { admins: () => new Set([ADMIN]), secondStep: false } });
    await createTestUser(ADMIN);
    await createTestUser(READER);
    await giveJob(READER, { marketing: 'look' }, false);
    admin = await loginAs(app, ADMIN);
  });
  afterAll(async () => {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });
  beforeEach(() => {
    forgetChecks();
    forgetBillingChecks();
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const id = /\/v1\/prices\/([^/?]+)/.exec(String(url))?.[1];
      if (id) {
        priceReads++;
        const amount = atStripe(id);
        return amount === null
          ? new Response(JSON.stringify({ error: { message: `No such price: '${id}'` } }), { status: 404 })
          : new Response(JSON.stringify({ id, unit_amount: amount, currency: 'eur', product: 'prod_x', recurring: { interval: 'year' } }));
      }
      return new Response('{}', { status: 404 });
    }));
  });
  afterEach(() => { vi.unstubAllGlobals(); });
  const read = async (cookie = admin) => {
    const res = await app.inject({ method: 'GET', url: '/api/admin/checklist', headers: { cookie } });
    expect(res.statusCode).toBe(200);
    return res.json() as Checklist & { can_act: boolean };
  };
  const step = (c: Checklist, id: string) => c.steps.find(s => s.id === id);

  it('starts with every setup step to do and nothing waiting', async () => {
    const c = await read();
    expect(c.steps.map(s => [s.id, s.done])).toEqual([['seller', false], ['vat', false], ['catalog', false], ['live_payments', false], ['mail', false], ['ai', false]]);
    expect(step(c, 'ai')!.detail).toBe('the relay did not answer');
    expect(c.issues).toEqual([]);
    expect(c.can_act).toBe(true);
  });

  it('ticks the seller, the VAT and the products once they are saved and sent', async () => {
    const at = new Date().toISOString();
    expect(await changeSeller(getAccountsStore(), SELLER, at)).toBeNull();
    expect(await changeVat(getAccountsStore(), { registered: false }, at)).toBeNull();
    await setSale(PREMIUM_SALE);
    const c = await read();
    for (const id of ['seller', 'vat', 'catalog']) expect(step(c, id)!.done, id).toBe(true);
    expect(c.issues).toEqual([]);
  });

  it('says how many prices Stripe does not hold as the catalog does, and asks Stripe again only after ten minutes or a publish', async () => {
    atStripe = id => (id === 'pri_year' ? 1000 : null);
    priceReads = 0;
    expect((await read()).issues).toEqual([{ id: 'prices_differ', count: 2 }]);
    const reads = priceReads;
    await read();
    expect(priceReads).toBe(reads);
    // A publish forgets billing's kept answer about the prices (`catalogPublish`); this stands for it.
    forgetBillingChecks('prices');
    atStripe = () => 1000;
    expect((await read()).issues).toEqual([]);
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
      const stripe = globalThis.fetch;
      vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
        if (!String(url).startsWith(relay.SPINE_RELAY_URL)) return stripe(url, init);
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
      expect(step(c, 'seller')!.done).toBe(true);
      release();
      await vi.waitFor(async () => expect(step(await read(), 'ai')!.done).toBe(true));
    } finally {
      vi.useRealTimers();
      for (const [k, v] of Object.entries(before)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }
  }, 20_000);

  it('lists what waits for the operator: a withdrawal and an account to approve', async () => {
    const buyer = await createTestUser('buyer-checklist@spine.test');
    await askWithdrawal(getAccountsStore(), 'w-checklist', buyer.id, new Date().toISOString());
    await createTestUser('waiting-checklist@spine.test', { approved: false });
    const c = await read();
    expect(c.issues).toEqual(expect.arrayContaining([{ id: 'withdrawals', count: 1 }, { id: 'approvals', count: 1 }]));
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
    expect(step(c, 'seller')!.done).toBe(true);
    counts.mockRestore();
  });

  it('is read by the marketing role, which cannot act on it, and by no one else', async () => {
    expect((await read(await loginAs(app, READER))).can_act).toBe(false);
    await createTestUser('nobody-checklist@spine.test');
    const res = await app.inject({ method: 'GET', url: '/api/admin/checklist', headers: { cookie: await loginAs(app, 'nobody-checklist@spine.test') } });
    expect(res.statusCode).toBe(403);
  });
});
