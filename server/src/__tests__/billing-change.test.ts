import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAccountsStore } from 'spine-core/store/index.js';
import { buildTestApp, loginAs, loginSession } from './helpers/app.js';
import { OWNER_ID, createTestUser } from './helpers/seed.js';
import { resetPrices as resetCatalog } from 'billing-service/domain/prices.js';
import { resetRenewals } from 'billing-service/domain/renewal.js';
import { setSale, PREMIUM_SALE, FAMILY_SALE, ESSENTIAL_SALE } from './helpers/catalog.js';
import { putSubscription, askWithdrawal, decideWithdrawal } from './helpers/plans.js';

/**
 * A change of plan made now (`POST /api/billing/change`, with its preview): Premium to Family on the same interval, or monthly to yearly, priced by
 * Stripe for what is left of the period, charged at once, and the plan the new one as soon as the change answers. Moving down, a member of
 * someone's plan, an account with no subscription and a preview too old to hold are refused, and nothing is charged.
 */
const KEY = ['sk', 'test', 'change'].join('_');
const BILLING = { SPINE_BILLING: 'on', STRIPE_SECRET_KEY: KEY, STRIPE_WEBHOOK_SECRET: 'whsec_change' };
const PRICES: Record<string, { amount: number; interval: 'month' | 'year' }> = {
  pri_year: { amount: 4900, interval: 'year' }, pri_month: { amount: 499, interval: 'month' }, pri_founding: { amount: 3900, interval: 'year' },
  pri_family_year: { amount: 8900, interval: 'year' }, pri_family_month: { amount: 899, interval: 'month' },
  pri_essential_year: { amount: 2490, interval: 'year' }, pri_essential_month: { amount: 249, interval: 'month' },
};
const END = Math.floor(Date.now() / 1000) + 20 * 86400;
const reply = (json: unknown, status = 200) => new Response(JSON.stringify(json), { status });

/** Stripe as the change asks it: the subscription (one item, on `held`), prices, the preview and the change itself; `declined` leaves the change pending on a payment. */
function stripe(held: string, opts: { declined?: boolean; status?: string; takes?: number } = {}) {
  const calls: Array<{ method: string; path: string; form: URLSearchParams }> = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: { method?: string; body?: string } = {}) => {
    const path = new URL(String(url)).pathname;
    const method = init.method ?? 'GET';
    const form = new URLSearchParams(init.body ?? '');
    calls.push({ method, path, form });
    const item = (price: string) => ({ id: 'si_1', price: { id: price, recurring: { interval: PRICES[price]!.interval } }, current_period_end: END });
    const price = /^\/v1\/prices\/(.+)$/.exec(path);
    if (price) { const p = PRICES[price[1]!]!; return reply({ id: price[1], active: true, unit_amount: p.amount, currency: 'eur', recurring: { interval: p.interval } }); }
    if (path === '/v1/subscriptions/sub_1' && method === 'GET') return reply({ id: 'sub_1', status: opts.status ?? 'active', customer: 'cus_1', metadata: { user_id: OWNER_ID }, items: { data: [item(held)] } });
    if (path === '/v1/invoices/create_preview') return reply({ amount_due: 267, currency: 'eur' });
    if (path === '/v1/subscriptions/sub_1' && method === 'POST') {
      if (opts.declined) return reply({ id: 'sub_1', status: 'active', customer: 'cus_1', items: { data: [item(held)] }, pending_update: { subscription_items: [] }, latest_invoice: { hosted_invoice_url: 'https://invoice.stripe.com/i/x' } });
      if (opts.takes) await new Promise(r => setTimeout(r, opts.takes));
      held = form.get('items[0][price]')!;
      return reply({ id: 'sub_1', status: 'active', customer: 'cus_1', metadata: { user_id: OWNER_ID }, items: { data: [item(held)] }, pending_update: null });
    }
    return reply({ error: { code: 'resource_missing' } }, 404);
  }));
  return calls;
}

describe('changing the plan now', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  let cookie: string;
  const saved = { ...process.env };
  beforeAll(async () => { app = await buildTestApp(); cookie = await loginSession(app); });
  beforeEach(async () => {
    Object.assign(process.env, BILLING);
    resetCatalog();
    await setSale({ ...PREMIUM_SALE, ...FAMILY_SALE, ...ESSENTIAL_SALE });
  });
  // What the next payment will be is kept ten minutes by subscription and stamp: forgotten after each test, so one test's answer is never another's.
  afterEach(() => { process.env = { ...saved }; vi.unstubAllGlobals(); resetCatalog(); resetRenewals(); });

  const holds = (plan: 'premium' | 'family' | 'essential', interval: 'month' | 'year', extra: Record<string, unknown> = {}) => putSubscription(getAccountsStore(), {
    user_id: OWNER_ID, provider: 'stripe', customer_id: 'cus_1', subscription_id: 'sub_1', interval, plan, status: 'active', founding: false,
    current_period_end: new Date(END * 1000).toISOString(), cancel_scheduled: false, updated_at: '2020-01-01T00:00:00.000Z', ...extra,
  } as never);
  const preview = (plan: string, interval: string, c = cookie) => app.inject({ method: 'GET', url: `/api/billing/change?plan=${plan}&interval=${interval}`, headers: { cookie: c } });
  const change = (body: Record<string, unknown>, c = cookie) => app.inject({ method: 'POST', url: '/api/billing/change', headers: { cookie: c }, payload: body });

  it('prices Premium to Family for what is left of the month, then makes it, and the account has Family at once', async () => {
    await holds('premium', 'month');
    const calls = stripe('pri_month');
    const shown = await preview('family', 'month');
    expect(shown.statusCode).toBe(200);
    const p = shown.json();
    expect(p).toMatchObject({ plan: 'family', interval: 'month', due_now: { minor: 267, currency: 'EUR' }, renews: { minor: 899, currency: 'EUR' }, founding_lost: false });
    const made = await change({ plan: 'family', interval: 'month', at: p.at });
    expect(made.json()).toEqual({ changed: true, plan: 'family', interval: 'month' });
    const posted = calls.find(c => c.method === 'POST' && c.path === '/v1/subscriptions/sub_1')!;
    expect(posted.form.get('items[0][price]')).toBe('pri_family_month');
    expect(posted.form.get('proration_date')).toBe(String(p.at));
    expect((await getAccountsStore().billing.get(OWNER_ID))?.plan).toBe('family');
    expect((await app.inject({ method: 'GET', url: '/api/billing', headers: { cookie } })).json()).toMatchObject({ plan: 'family', people: { limit: 6 } });
  });

  it('moves a monthly plan to yearly, and says a founding price would be left', async () => {
    await holds('premium', 'month');
    stripe('pri_month');
    expect((await preview('premium', 'year')).statusCode).toBe(200);
    await holds('premium', 'year', { founding: true });
    stripe('pri_founding');
    expect((await preview('family', 'year')).json()).toMatchObject({ founding_lost: true });
  });

  it('changes nothing when the bank asks or the card is declined, and gives the page where the payment is made', async () => {
    await holds('premium', 'month');
    stripe('pri_month', { declined: true });
    const at = (await preview('family', 'month')).json().at;
    expect((await change({ plan: 'family', interval: 'month', at })).json()).toEqual({ changed: false, confirm_url: 'https://invoice.stripe.com/i/x' });
    expect((await getAccountsStore().billing.get(OWNER_ID))?.plan).toBe('premium');
  });

  it('refuses moving down, yearly to monthly, a preview too old to hold, and an account with no subscription, and asks Stripe nothing', async () => {
    await holds('family', 'month');
    const calls = stripe('pri_family_month');
    expect((await preview('premium', 'month')).json()).toMatchObject({ code: 'not_an_upgrade' });
    await holds('premium', 'year');
    expect((await preview('family', 'month')).json()).toMatchObject({ code: 'not_an_upgrade' });
    expect((await change({ plan: 'family', interval: 'year', at: Math.floor(Date.now() / 1000) - 3600 })).json()).toMatchObject({ code: 'preview_expired' });
    await holds('premium', 'year', { status: 'canceled' });
    expect((await preview('family', 'year')).json()).toMatchObject({ code: 'no_subscription' });
    expect(calls.filter(c => c.method === 'POST')).toEqual([]);
    expect((await preview('family', 'week')).statusCode).toBe(400);
  });

  const now = () => Math.floor(Date.now() / 1000);

  it('makes one change at a time, and checks it against the plan Stripe holds, so two at once do not move down (S-134)', async () => {
    await holds('essential', 'month');
    const calls = stripe('pri_essential_month', { takes: 100 });
    const changed = () => calls.filter(c => c.method === 'POST' && c.path === '/v1/subscriptions/sub_1').map(c => c.form.get('items[0][price]'));
    const first = change({ plan: 'family', interval: 'year', at: now() });
    await new Promise(r => setTimeout(r, 40));
    const second = await change({ plan: 'premium', interval: 'month', at: now() });
    expect(second.json()).toMatchObject({ code: 'change_running' });
    expect((await first).json()).toMatchObject({ changed: true });
    expect(changed()).toEqual(['pri_family_year']);
    // Before the last change's message has come, the stored plan is the old one: Stripe's is asked.
    await holds('essential', 'month');
    expect((await change({ plan: 'premium', interval: 'month', at: now() })).json()).toMatchObject({ code: 'not_an_upgrade' });
    expect(changed()).toEqual(['pri_family_year']);
  });

  it('changes no plan whose last payment is owed, as stored or as Stripe holds it, nor one being withdrawn from (S-134)', async () => {
    await holds('premium', 'year', { status: 'past_due' });
    const calls = stripe('pri_year');
    expect((await preview('family', 'year')).json()).toMatchObject({ code: 'payment_owed' });
    expect((await change({ plan: 'family', interval: 'year', at: now() })).json()).toMatchObject({ code: 'payment_owed' });
    await holds('premium', 'year');
    await askWithdrawal(getAccountsStore(), 'w-change', OWNER_ID, new Date().toISOString(), 'sub_1');
    expect((await change({ plan: 'family', interval: 'year', at: now() })).json()).toMatchObject({ code: 'withdrawal_open' });
    await decideWithdrawal(getAccountsStore(), 'w-change', { state: 'refunded', refundedMinor: 1, note: null }, new Date().toISOString());
    expect(calls).toEqual([]);
    const late = stripe('pri_year', { status: 'past_due' });
    expect((await change({ plan: 'family', interval: 'year', at: now() })).statusCode).toBe(409);
    // No change reaches Stripe. Refreshing the account may ask what the next payment will be (a preview, a POST that makes nothing), depending on
    // whether that answer is still cached: that is not a change.
    expect(late.filter(c => c.method === 'POST' && c.path.startsWith('/v1/subscriptions'))).toEqual([]);
  });

  it('is the account that pays: a member of a family plan is told to ask it', async () => {
    await holds('family', 'year');
    stripe('pri_family_year');
    const member = await createTestUser('member@spine.test');
    const now = new Date().toISOString();
    await getAccountsStore().family.invite(OWNER_ID, { id: 'inv-1', secretHash: 'h', now, expiresAt: new Date(Date.now() + 86400e3).toISOString() });
    expect(await getAccountsStore().family.join(member.id, 'inv-1', 'h', now, { seats: 6, cooldownDays: 30 })).toEqual({ organizer_id: OWNER_ID });
    const theirs = await loginAs(app, 'member@spine.test');
    expect((await preview('family', 'year', theirs)).json()).toMatchObject({ code: 'not_the_payer' });
  });
});
