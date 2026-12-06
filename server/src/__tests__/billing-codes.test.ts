import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { getAccountsStore } from 'spine-core/store/index.js';
import type { DiscountCode, ProviderCodes } from 'billing-service/plugins/payments/provider.js';
import { buildTestApp, loginSession } from './helpers/app.js';
import { FAMILY_SALE, PREMIUM_SALE, setSale } from './helpers/catalog.js';
import { checkCode, orderOf } from '../billing/codes.js';
import { renewalDay } from '../routes/billing.js';
import { readBillingConfig } from '../billing/config.js';
import { billingProvider, type Enabled } from '../billing/provider.js';

/** Discount codes: what one does to an order, when one cannot be used and what the person is told, the checkout's preview and the checkout itself, and what is asked of Stripe. */
const code = (over: Partial<DiscountCode> = {}): DiscountCode => ({
  id: 'promo_1', code: 'SPRING30', percentOff: 30, duration: 'once', months: null, productIds: null, firstTimeOnly: false, maxRedemptions: null, timesRedeemed: 0, expiresAt: null, active: true, ...over,
});

describe('what a code does to an order', () => {
  it('takes a percentage off what is paid today, rounded to the cent as Stripe rounds it', () => {
    expect(orderOf(1999, null, code())).toEqual({ priceMinor: 1999, discountMinor: 600, todayMinor: 1399, renewsMinor: null });
    expect(orderOf(4900, 'year', code())).toMatchObject({ discountMinor: 1470, todayMinor: 3430 });
    expect(orderOf(4900, 'year', code({ percentOff: 100 }))).toMatchObject({ discountMinor: 4900, todayMinor: 0 });
    expect(orderOf(4900, 'year', null)).toEqual({ priceMinor: 4900, discountMinor: 0, todayMinor: 4900, renewsMinor: 4900 });
  });

  it('keeps the discount at the next payment only where the code lasts beyond the first period', () => {
    expect(orderOf(4900, 'year', code()).renewsMinor).toBe(4900); // the first payment only
    expect(orderOf(4900, 'year', code({ duration: 'forever' })).renewsMinor).toBe(3430);
    expect(orderOf(4900, 'year', code({ duration: 'repeating', months: 12 })).renewsMinor).toBe(4900); // a year covers the twelve months
    expect(orderOf(4900, 'year', code({ duration: 'repeating', months: 24 })).renewsMinor).toBe(3430);
    expect(orderOf(499, 'month', code({ duration: 'repeating', months: 3 })).renewsMinor).toBe(349);
    expect(orderOf(499, 'month', code({ duration: 'repeating', months: 1 })).renewsMinor).toBe(499);
  });
});

describe('whether a code can be used', () => {
  const holding = (...held: DiscountCode[]): ProviderCodes => ({ create: async () => held[0]!, find: async typed => held.find(c => c.code.toLowerCase() === typed.toLowerCase()) ?? null, list: async () => held, deactivate: async () => undefined, endFor: async () => 0 });
  const now = new Date('2026-11-23T10:00:00Z');
  const buy = { productId: 'prod_premium', paidBefore: false, now };

  it('is so for a code that is on, in its time, with uses left, for this product, and says why not otherwise, in that order', async () => {
    const codes = holding(
      code(), code({ code: 'OLD', expiresAt: '2026-11-01T00:00:00Z' }), code({ code: 'GONE', maxRedemptions: 30, timesRedeemed: 30 }), code({ code: 'OFF', active: false }),
      code({ code: 'FAM', productIds: ['prod_family'] }), code({ code: 'FIRST', firstTimeOnly: true }),
    );
    expect(await checkCode(codes, 'spring30', buy)).toMatchObject({ ok: true, code: { code: 'SPRING30' } });
    expect(await checkCode(codes, 'NOPE', buy)).toEqual({ ok: false, problem: 'code_unknown' });
    expect(await checkCode(codes, 'a b', buy)).toEqual({ ok: false, problem: 'code_unknown' });
    expect(await checkCode(codes, 'OLD', buy)).toEqual({ ok: false, problem: 'code_expired' });
    expect(await checkCode(codes, 'GONE', buy)).toEqual({ ok: false, problem: 'code_used_up' });
    expect(await checkCode(codes, 'OFF', buy)).toEqual({ ok: false, problem: 'code_off' });
    expect(await checkCode(codes, 'FAM', buy)).toEqual({ ok: false, problem: 'code_other_plan' });
    expect(await checkCode(codes, 'FAM', { ...buy, productId: 'prod_family' })).toMatchObject({ ok: true });
    expect(await checkCode(codes, 'FIRST', buy)).toMatchObject({ ok: true });
    expect(await checkCode(codes, 'FIRST', { ...buy, paidBefore: true })).toEqual({ ok: false, problem: 'code_first_purchase' });
  });
});

describe('what is asked of Stripe', () => {
  const KEY = ['sk', 'test', 'codes'].join('_');
  const config = (() => { const problems: string[] = []; const c = readBillingConfig({ SPINE_BILLING: 'on', SPINE_PAYMENT_PROVIDER: 'stripe', STRIPE_SECRET_KEY: KEY, STRIPE_WEBHOOK_SECRET: 'whsec_codes' }, 'public', problems); return c as Enabled; })();
  const provider = billingProvider(config);
  afterEach(() => { vi.unstubAllGlobals(); });
  const promo = { id: 'promo_9', code: 'SPRING30', active: true, max_redemptions: 30, times_redeemed: 2, expires_at: Math.floor(Date.parse('2027-03-31T00:00:00Z') / 1000), restrictions: { first_time_transaction: true },
    promotion: { type: 'coupon', coupon: { id: 'co_1', percent_off: 30, duration: 'repeating', duration_in_months: 6, valid: true, applies_to: { products: ['prod_premium'] } } } };

  it('makes a coupon and then the promotion code people type, each once for the code, with its limits', async () => {
    const calls: Array<{ url: string; form: URLSearchParams; key: string | undefined }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: { body?: string; headers?: Record<string, string> }) => {
      calls.push({ url: String(url), form: new URLSearchParams(init.body ?? ''), key: init.headers?.['idempotency-key'] });
      return new Response(JSON.stringify(String(url).endsWith('/v1/coupons') ? { id: 'co_1' } : promo));
    }));
    const made = await provider.codes!.create({ code: 'SPRING30', percentOff: 30, duration: 'repeating', months: 6, productIds: ['prod_premium'], firstTimeOnly: true, maxRedemptions: 30, expiresAt: '2027-03-31T00:00:00Z' });
    expect(made).toEqual({ id: 'promo_9', code: 'SPRING30', percentOff: 30, duration: 'repeating', months: 6, productIds: ['prod_premium'], firstTimeOnly: true, maxRedemptions: 30, timesRedeemed: 2, expiresAt: '2027-03-31T00:00:00.000Z', active: true });
    expect(calls[0]!.url).toBe('https://api.stripe.com/v1/coupons');
    expect(Object.fromEntries(calls[0]!.form)).toMatchObject({ percent_off: '30', duration: 'repeating', duration_in_months: '6', 'applies_to[products][0]': 'prod_premium' });
    expect(calls[0]!.key).toBe('code:SPRING30:coupon');
    expect(calls[1]!.url).toBe('https://api.stripe.com/v1/promotion_codes');
    expect(Object.fromEntries(calls[1]!.form)).toMatchObject({ code: 'SPRING30', 'promotion[type]': 'coupon', 'promotion[coupon]': 'co_1', max_redemptions: '30', 'restrictions[first_time_transaction]': 'true' });
    expect(calls[1]!.form.get('expires_at')).toBe(String(Math.floor(Date.parse('2027-03-31T00:00:00Z') / 1000)));
  });

  it('finds a typed code with its coupon, the one that is on before an older one of the same words, and passes a checked one to the checkout', async () => {
    const urls: string[] = [];
    const forms: URLSearchParams[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: { body?: string }) => {
      urls.push(String(url)); forms.push(new URLSearchParams(init?.body ?? ''));
      if (String(url).includes('/v1/checkout/sessions')) return new Response(JSON.stringify({ url: 'https://checkout.stripe.com/c/pay/cs_test_9' }));
      return new Response(JSON.stringify({ data: [{ ...promo, id: 'promo_old', active: false }, promo] }));
    }));
    expect(await provider.codes!.find('spring30')).toMatchObject({ id: 'promo_9', active: true });
    expect(urls[0]).toContain('code=spring30');
    expect(urls[0]).toContain('expand%5B0%5D=data.promotion.coupon.applies_to');
    await provider.createCheckout('pri_year', 'user-1', undefined, { customerId: 'cus_1', email: 'a@b.test', language: 'en', hasDetails: true }, { id: 'promo_9' });
    expect(forms.at(-1)!.get('discounts[0][promotion_code]')).toBe('promo_9');
    // A free first payment renews, so a card is asked for; a plan free for as long as it runs has nothing to charge one for.
    expect(forms.at(-1)!.get('payment_method_collection')).toBeNull();
    await provider.createCheckout('pri_year', 'user-1', undefined, undefined, { id: 'promo_9', alwaysFree: true });
    expect(forms.at(-1)!.get('payment_method_collection')).toBe('if_required');
    expect(forms.at(-1)!.get('allow_promotion_codes')).toBeNull();
  });

  it('ends what was bought with a code, on every page of the subscriptions, and no one else’s', async () => {
    const calls: string[] = [];
    const sub = (id: string, promo: string | null, paid = 0) => ({ id, discounts: promo ? [{ promotion_code: promo }] : [], latest_invoice: { amount_paid: paid } });
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: { method?: string }) => {
      calls.push(`${init.method} ${String(url).replace('https://api.stripe.com', '').split('?')[0]}`);
      if (init.method === 'DELETE') return new Response('{}');
      return new Response(JSON.stringify(String(url).includes('starting_after=sub_2')
        ? { data: [sub('sub_3', 'promo_9')], has_more: false } : { data: [sub('sub_1', 'promo_9'), sub('sub_paying', 'promo_9', 4900), sub('sub_2', 'promo_other')], has_more: true }));
    }));
    expect(await provider.codes!.endFor('promo_9')).toBe(2);
    expect(calls.filter(c => c.startsWith('DELETE'))).toEqual(['DELETE /v1/subscriptions/sub_1', 'DELETE /v1/subscriptions/sub_3']);
  });

  it('leaves out a code that is not a percentage off (one made by hand in Stripe for an amount)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ data: [{ ...promo, promotion: { type: 'coupon', coupon: { id: 'co_2', amount_off: 500, duration: 'once', valid: true } } }] }))));
    expect(await provider.codes!.list()).toEqual([]);
  });
});

describe('the checkout, with a code', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  let cookie: string;
  const dir = mkdtempSync(path.join(tmpdir(), 'spine-codes-'));
  const ENV = { SPINE_BILLING: 'on', SPINE_PAYMENT_PROVIDER: 'stripe', STRIPE_SECRET_KEY: 'sk_test_codes', STRIPE_WEBHOOK_SECRET: 'whsec_codes' };
  const saved: Record<string, string | undefined> = {};
  const promos: Record<string, unknown>[] = [];
  const sessions: URLSearchParams[] = [];
  const coupon = (pct: number, over: Record<string, unknown> = {}) => ({ id: `co_${pct}`, percent_off: pct, duration: 'once', valid: true, ...over });
  beforeAll(async () => {
    process.env.DATA_DIR = dir;
    for (const k of Object.keys(ENV)) saved[k] = process.env[k];
    Object.assign(process.env, ENV);
    app = await buildTestApp();
    await setSale({ ...PREMIUM_SALE, ...FAMILY_SALE });
    cookie = await loginSession(app);
  });
  afterAll(async () => {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });
  afterEach(() => { vi.unstubAllGlobals(); });
  /** Stripe: the prices (Premium 49,00 a year, of the product prod_premium), the codes, the customer that holds the billing details, and the checkout. */
  const stripe = () => vi.stubGlobal('fetch', vi.fn(async (url: string, init: { method?: string; body?: string }) => {
    const u = String(url);
    if (u.includes('/v1/prices/')) return new Response(JSON.stringify({ id: 'pri', unit_amount: u.includes('family') ? 8900 : 4900, currency: 'eur', product: u.includes('family') ? 'prod_family' : 'prod_premium', recurring: { interval: 'year' } }));
    if (u.includes('/v1/promotion_codes')) { const typed = new URL(u).searchParams.get('code')?.toLowerCase(); return new Response(JSON.stringify({ data: promos.filter(p => String(p.code).toLowerCase() === typed) })); }
    if (u.includes('/v1/checkout/sessions')) { sessions.push(new URLSearchParams(init?.body ?? '')); return new Response(JSON.stringify({ url: 'https://checkout.stripe.com/c/pay/cs_test_c' })); }
    return new Response(JSON.stringify({ id: 'cus_codes', name: 'Ana Test', email: 'a@spine.test', address: { country: 'RO', state: 'CJ', city: 'Cluj-Napoca', line1: 'Str. Test 1' }, metadata: {} }));
  }));
  const preview = (query: string) => app.inject({ method: 'GET', url: `/api/billing/checkout?${query}`, headers: { cookie } });
  const buy = (payload: Record<string, unknown>) => app.inject({ method: 'POST', url: '/api/billing/checkout', headers: { cookie }, payload });

  it('shows the price, what is paid today, when and at what it renews, and the billing details held', async () => {
    stripe();
    await getAccountsStore().billing.setCustomer('user-owner', 'cus_codes', new Date().toISOString());
    const shown = await preview('plan=family&interval=year');
    expect(shown.statusCode).toBe(200);
    expect(shown.json()).toMatchObject({ plan: 'family', interval: 'year', addon: null, currency: 'EUR', price_minor: 8900, discount_minor: 0, today_minor: 8900, renews_minor: 8900, code: null, code_problem: null });
    expect(shown.json().renews_on).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    // The same day of the next month or year, as the provider counts it, and the month's last day where there is none: not thirty days on.
    expect(renewalDay(new Date('2027-01-31T10:00:00Z'), 'month')).toBe('2027-02-28');
    expect(renewalDay(new Date('2027-03-15T10:00:00Z'), 'month')).toBe('2027-04-15');
    expect(renewalDay(new Date('2027-12-20T10:00:00Z'), 'month')).toBe('2028-01-20');
    expect(renewalDay(new Date('2028-02-29T10:00:00Z'), 'year')).toBe('2029-02-28');
  });

  it('says the price as the provider counts it, in a currency of no cents too', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (String(url).includes('/v1/prices/')) return new Response(JSON.stringify({ id: 'pri', unit_amount: 8900, currency: 'jpy', product: 'prod_family', recurring: { interval: 'year' } }));
      return new Response(JSON.stringify({ id: 'cus_codes', name: 'Ana Test', email: 'a@spine.test', address: { country: 'RO', state: 'CJ', city: 'Cluj-Napoca', line1: 'Str. Test 1' }, metadata: {} }));
    }));
    // ¥8,900 is 8900 of the smallest unit: it was taken for 89.00 and made 890000 again.
    expect((await preview('plan=family&interval=year')).json()).toMatchObject({ currency: 'JPY', price_minor: 8900, today_minor: 8900 });
  });

  it('takes a code off today’s payment and names it, and says in its own words why a code cannot be used, without failing the preview', async () => {
    stripe();
    promos.push({ id: 'promo_s', code: 'SPRING30', active: true, times_redeemed: 0, promotion: { type: 'coupon', coupon: coupon(30) } });
    promos.push({ id: 'promo_f', code: 'FAMONLY', active: true, times_redeemed: 0, promotion: { type: 'coupon', coupon: coupon(20, { applies_to: { products: ['prod_family'] } }) } });
    const with30 = (await preview('plan=family&interval=year&code=spring30')).json();
    expect(with30).toMatchObject({ discount_minor: 2670, today_minor: 6230, renews_minor: 8900, code: { code: 'SPRING30', percent_off: 30, duration: 'once' }, code_problem: null });
    const unknown = (await preview('plan=family&interval=year&code=NOPE')).json();
    expect(unknown).toMatchObject({ today_minor: 8900, code: null, code_problem: { code: 'code_unknown', error: 'there is no such code' } });
    expect((await preview('plan=family&interval=year&code=FAMONLY')).json()).toMatchObject({ discount_minor: 1780, code: { code: 'FAMONLY' } });
  });

  it('refuses a code for a first purchase to an account that has paid before', async () => {
    stripe();
    promos.push({ id: 'promo_w', code: 'WELCOME', active: true, times_redeemed: 0, restrictions: { first_time_transaction: true }, promotion: { type: 'coupon', coupon: coupon(50) } });
    expect((await preview('plan=family&interval=year&code=WELCOME')).json()).toMatchObject({ code: { code: 'WELCOME' } });
    await getAccountsStore().billing.queueInvoice('cs_paid_before', 'user-owner', '2026-01-02T00:00:00.000Z');
    expect((await preview('plan=family&interval=year&code=WELCOME')).json()).toMatchObject({ code: null, code_problem: { code: 'code_first_purchase' } });
  });

  it('starts the checkout with a checked code applied, and refuses one that cannot be used before Stripe is asked to charge', async () => {
    stripe();
    sessions.length = 0;
    const done = await buy({ plan: 'family', interval: 'year', code: 'SPRING30' });
    expect(done.statusCode, done.body).toBe(200);
    expect(sessions[0]!.get('discounts[0][promotion_code]')).toBe('promo_s');
    const refused = await buy({ plan: 'family', interval: 'year', code: 'NOPE' });
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toEqual({ error: 'there is no such code', code: 'code_unknown' });
    expect(sessions).toHaveLength(1);
    await buy({ plan: 'family', interval: 'year' });
    expect(sessions[1]!.get('discounts[0][promotion_code]')).toBeNull();
    // Free for as long as the plan runs, for everything sold or for the highest plan: nothing is ever charged, so no card. For another plan a move up is charged, and needs one.
    const free = (id: string, code: string, products?: string[]) => promos.push({ id, code, active: true, times_redeemed: 0, promotion: { type: 'coupon', coupon: coupon(100, { duration: 'forever', ...(products ? { applies_to: { products } } : {}) }) } });
    free('promo_all', 'FREEALL'); free('promo_fam', 'FREEFAM', ['prod_family']); free('promo_prem', 'FREEPREM', ['prod_premium']);
    for (const [plan, typed, card] of [['premium', 'FREEALL', 'if_required'], ['family', 'FREEFAM', 'if_required'], ['premium', 'FREEPREM', null]] as const) {
      expect((await buy({ plan, interval: 'year', code: typed })).statusCode, typed).toBe(200);
      expect(sessions.at(-1)!.get('payment_method_collection'), typed).toBe(card);
    }
  });
});
