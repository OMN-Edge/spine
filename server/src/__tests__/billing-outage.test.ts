import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildTestApp, loginAs } from './helpers/app.js';
import { createTestUser } from './helpers/seed.js';
import { putSubscription } from './helpers/plans.js';
import { standInBilling } from './helpers/billing.js';
import { sellerNow } from '../billing/client.js';
import { getAccountsStore } from 'spine-core/store/index.js';

/** What a page does while the billing service takes a call and never answers it: the call is given up after four seconds, and as few pages as can be wait for that. */
describe('a billing service that hangs', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  let service: ReturnType<typeof standInBilling>;
  const saved = { ...process.env };
  beforeAll(async () => { app = await buildTestApp(); });
  beforeEach(() => { service = standInBilling(); service.seller = { name: 'Exemplu Software SRL', cif: '12345678' } as never; });
  afterEach(() => { process.env = { ...saved }; vi.useRealTimers(); });
  const get = async (url: string, cookie?: string) => {
    const from = performance.now();
    const res = await app.inject({ method: 'GET', url, ...(cookie ? { headers: { cookie } } : {}) });
    return { res, ms: performance.now() - from };
  };
  const asked = (path: string) => service.calls.filter(c => c.path === path).length;

  it('holds up the pricing page once, for both its questions together, and is remembered: the next is answered at once', async () => {
    service.first = () => 'hang';
    const first = await get('/api/pricing');
    expect(first.res.json()).toMatchObject({ enabled: true, prices: null, seller_name: null });
    expect(first.ms).toBeGreaterThan(3_500);
    expect(first.ms).toBeLessThan(6_000);
    const next = await get('/api/pricing');
    expect(next.res.json().prices).toBeNull();
    expect(next.ms).toBeLessThan(1_000);
    expect([asked('/v1/prices'), asked('/v1/seller')]).toEqual([1, 1]);
    // The legal pages name the company, and wait no longer for it either.
    expect((await get('/api/legal/terms')).ms).toBeLessThan(1_000);
    // It is asked again after some seconds, and what it says then is shown.
    service.first = null;
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 20_000);
    expect((await get('/api/pricing')).res.json()).toMatchObject({ prices: { premium: { year: 49 } }, seller_name: 'Exemplu Software SRL' });
  }, 15_000);

  it('never holds up the sign-in page, which names the company once it is known', async () => {
    service.first = () => 'hang';
    const { res, ms } = await get('/api/auth/options');
    expect([res.statusCode, res.json().operator?.name ?? null]).toEqual([200, null]);
    expect(ms).toBeLessThan(1_000);
    service = standInBilling();
    service.seller = { name: 'Exemplu Software SRL', cif: '12345678' } as never;
    await sellerNow();
    expect((await get('/api/auth/options')).res.json().operator.name).toBe('Exemplu Software SRL');
  });

  it('leaves a page the answer it had, given at once and asked for again behind it, by one call for all who come meanwhile', async () => {
    await get('/api/pricing');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 15 * 60_000);
    service.first = () => 'hang';
    const pages = await Promise.all(Array.from({ length: 5 }, () => get('/api/pricing')));
    for (const { res, ms } of pages) {
      expect(res.json()).toMatchObject({ prices: { premium: { year: 49 } }, seller_name: 'Exemplu Software SRL' });
      expect(ms).toBeLessThan(1_000);
    }
    expect([asked('/v1/prices'), asked('/v1/seller')]).toEqual([2, 2]);
  });

  it('has the account page drawn from Spine’s own copy when it is given up, and closes nothing', async () => {
    const user = await createTestUser('hangs@spine.test', { createdAt: '2020-01-01T00:00:00.000Z' });
    await putSubscription(getAccountsStore(), { user_id: user.id, plan: 'premium', interval: 'year', status: 'active', current_period_end: '2099-01-01T00:00:00.000Z' });
    const cookie = await loginAs(app, user.email, user.password);
    service.first = () => 'hang';
    const { res, ms } = await get('/api/billing', cookie);
    expect(res.json()).toMatchObject({ plan: 'premium', can_manage: false, subscription: { renews_at: '2099-01-01T00:00:00.000Z', ends_at: null } });
    expect(ms).toBeLessThan(6_000);
  }, 15_000);
});
