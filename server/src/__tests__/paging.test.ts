import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getAccountsStore } from 'spine-core/store/index.js';
import { DEFAULT_PAGE, MAX_PAGE, pagingOf } from '../routes/paging.js';
import { buildTestApp, loginAs } from './helpers/app.js';
import { createTestUser, TEST_PASSWORD } from './helpers/seed.js';
import { putSubscription } from './helpers/plans.js';
import { standInBilling } from './helpers/billing.js';

/**
 * Every list a route gives has a size (T-31): a page of the newest first, with the total, so no screen grows with the data. Each list is walked here, page by page: every row seen once,
 * in order, the last page short, and a limit above the most clamped.
 */
const ADMIN = 'admin-paging@spine.test';
const COUNT = 60;

describe('the pages of a list', () => {
  it('reads the page and the limit from the query, clamping a wrong or a large one', () => {
    expect(pagingOf(undefined)).toEqual({ page: 1, limit: DEFAULT_PAGE, offset: 0 });
    expect(pagingOf({ page: '3', limit: '10' })).toEqual({ page: 3, limit: 10, offset: 20 });
    expect(pagingOf({ limit: '5000' }).limit).toBe(MAX_PAGE);
    expect(pagingOf({ limit: '0' }).limit).toBe(1);
    expect(pagingOf({ page: '-2', limit: 'abc' })).toEqual({ page: 1, limit: DEFAULT_PAGE, offset: 0 });
    expect(pagingOf({ page: '0' }).page).toBe(1);
    expect(pagingOf({}, 20).limit).toBe(20);
  });

  describe('as the routes answer them', () => {
    let app: Awaited<ReturnType<typeof buildTestApp>>;
    let cookie: string;
    const store = () => getAccountsStore();
    beforeAll(async () => {
      app = await buildTestApp({ accounts: { registration: 'approval' }, admin: { admins: () => new Set([ADMIN]) } });
      await createTestUser(ADMIN);
      cookie = await loginAs(app, ADMIN, TEST_PASSWORD);
    });
    afterAll(async () => { await app.close(); });

    const get = async (url: string) => {
      const res = await app.inject({ method: 'GET', url, headers: { cookie } });
      expect(res.statusCode).toBe(200);
      return res.json();
    };
    /** Walks a list five at a time and returns every key in the order seen, with the totals each page said. */
    async function walk(url: string, rows: string, key: (row: Record<string, unknown>) => string) {
      const seen: string[] = [];
      const totals = new Set<number>();
      let sizes: number[] = [];
      for (let page = 1; page <= 20; page++) {
        const body = await get(`${url}${url.includes('?') ? '&' : '?'}page=${page}&limit=5`);
        const list = body[rows] as Array<Record<string, unknown>>;
        totals.add(body.total);
        expect(body.page).toBe(page);
        expect(body.limit).toBe(5);
        sizes.push(list.length);
        seen.push(...list.map(key));
        if (list.length < 5) break;
      }
      return { seen, totals: [...totals], sizes };
    }

    it('gives the accounts waiting for approval a page at a time, oldest first, and never every account', async () => {
      for (let i = 0; i < COUNT; i++) await createTestUser(`waiting-${String(i).padStart(2, '0')}@spine.test`, { approved: false, createdAt: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString() });
      const { seen, totals, sizes } = await walk('/api/admin/accounts', 'pending', r => String(r.email));
      expect(totals).toEqual([COUNT]);
      expect(seen).toHaveLength(COUNT);
      expect(new Set(seen).size).toBe(COUNT);
      expect(seen).toEqual([...seen].sort());
      expect(sizes.at(-1)).toBeLessThan(5);
      expect((await get('/api/admin/accounts?limit=5000')).pending.length).toBeLessThanOrEqual(MAX_PAGE);
      // Waiting accounts only: the administrator is approved and is not on any page.
      expect(seen).not.toContain(ADMIN);
    });

    it('gives the subscriptions a page at a time, with their emails, newest change first', async () => {
      for (let i = 0; i < COUNT; i++) {
        const user = await createTestUser(`subscriber-${String(i).padStart(2, '0')}@spine.test`);
        await putSubscription(store(), { user_id: user.id, provider: 'operator', interval: null, plan: 'premium', status: 'active', founding: false, current_period_end: null, cancel_scheduled: true, updated_at: new Date(Date.UTC(2026, 1, 1, 0, i)).toISOString() });
      }
      const { seen, totals } = await walk('/api/admin/subscriptions', 'subscriptions', r => String(r.email));
      expect(totals).toEqual([COUNT]);
      expect(seen).toHaveLength(COUNT);
      expect(new Set(seen).size).toBe(COUNT);
      expect(seen[0]).toBe('subscriber-59@spine.test');
      expect(seen.at(-1)).toBe('subscriber-00@spine.test');
    });

    it('gives the account’s own invoices a page at a time, newest first, as billing pages them', async () => {
      const own = await createTestUser('invoiced@spine.test');
      const saved = { ...process.env };
      const service = standInBilling();
      service.of(own.id).invoices = Array.from({ length: 12 }, (_, i) => ({
        ref: `inv_${i}`, number: `SPN-${String(12 - i).padStart(5, '0')}`, at: new Date(Date.UTC(2026, 3, 1, 0, 12 - i)).toISOString(), credit_note: false, what: 'Spine Premium', total_minor: 499, currency: 'EUR', pdf: Buffer.from('%PDF-'),
      }));
      try {
        const mine = await loginAs(app, 'invoiced@spine.test', TEST_PASSWORD);
        const page = async (n: number) => (await app.inject({ method: 'GET', url: `/api/billing/invoices?page=${n}&limit=5`, headers: { cookie: mine } })).json();
        const first = await page(1);
        expect(first).toMatchObject({ total: 12, page: 1, limit: 5 });
        const all = [...first.invoices, ...(await page(2)).invoices, ...(await page(3)).invoices].map((i: { number: string }) => i.number);
        expect(all).toEqual(Array.from({ length: 12 }, (_, i) => `SPN-${String(12 - i).padStart(5, '0')}`));
        expect((await page(3)).invoices).toHaveLength(2);
        expect((await page(4)).invoices).toEqual([]);
      } finally { process.env = saved; }
    });
  });
});
