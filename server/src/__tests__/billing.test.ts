import { monthOfKey } from 'spine-core/store/months.js';
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { getAccountsStore } from 'spine-core/store/index.js';
import { PAGE, PLANS, TRIAL_MONTHS } from 'spine-core/billing/plans.js';
import { INSTANCE, costKey, euroKey, instanceCostKey, readersEuroKey, tokenKey } from '../plans/cost.js';
import { fairUseOf } from '../plans/fair-use.js';
import { euroCeiling } from '../plans/ceiling.js';
import { standingOf } from '../plans/seat.js';
import { buildTestApp, loginAs, loginSession } from './helpers/app.js';
import { createTestUser, OWNER_ID, TEST_PASSWORD } from './helpers/seed.js';
import { forgetCustomer, forgetPrices } from '../billing/client.js';
import { createRelayGate, FAIR_USE_MESSAGE } from '../plans/gate.js';
import { accountEntitlements, liveSharesFor, vaultBytesFor } from '../plans/entitlements.js';
import { TOPUP_PAGES, topupLeft } from '../plans/addons.js';
import { fakeAuthValue, fakeVaultKeys } from 'spine-core/testing/vault.js';
import { putSubscription } from './helpers/plans.js';
import { standInBilling, tell } from './helpers/billing.js';

const LONG_AGO = '2020-01-01T00:00:00.000Z';
const DAY = 86_400_000;

/** What an account's plan gives and what it is shown of it, what may be bought and how a purchase starts, what the relay asks, and the things bought once. */
describe('plans and payment', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  let cookie: string;
  let service: ReturnType<typeof standInBilling>;
  const saved = { ...process.env };
  const on = () => { service = standInBilling(); };

  beforeAll(async () => {
    app = await buildTestApp();
    cookie = await loginSession(app);
  });
  afterEach(() => { process.env = { ...saved }; });

  const get = (url: string, headers: Record<string, string> = { cookie }) => app.inject({ method: 'GET', url, headers });
  let asks = 0;
  /** From an address of its own each time: buying is limited by address, and these tests ask more than a person does. */
  const post = (url: string, payload: Record<string, unknown>, who = cookie) => app.inject({ method: 'POST', url, headers: { cookie: who }, payload, remoteAddress: `10.77.${asks >> 8}.${asks++ & 255}` });
  /** An account past its trial, signed in. */
  const account = async (name: string, plan?: 'essential' | 'premium' | 'family') => {
    const user = await createTestUser(`${name}@spine.test`, { createdAt: LONG_AGO });
    if (plan) await putSubscription(getAccountsStore(), { user_id: user.id, provider: 'operator', interval: 'year', plan, status: 'active', current_period_end: null });
    return { ...user, cookie: await loginAs(app, user.email, user.password) };
  };

  describe('the account’s view', () => {
    it('says there are no plans when billing is off, and limits nothing', async () => {
      expect((await get('/api/billing')).json()).toEqual({ enabled: false });
      expect((await get('/api/pricing', {})).json()).toEqual({ enabled: false });
      expect(await accountEntitlements(OWNER_ID)).toBeNull();
      for (const url of ['/api/billing/checkout', '/api/billing/withdrawal/page', '/api/billing/retry', '/api/billing/portal']) expect((await post(url, { interval: 'year' })).statusCode, url).toBe(404);
      expect((await app.inject({ method: 'PUT', url: '/api/billing/renewal', headers: { cookie }, payload: { renews: true } })).statusCode).toBe(404);
      expect((await app.inject({ method: 'POST', url: '/api/billing/events', headers: { 'content-type': 'application/json' }, payload: '{}' })).statusCode).toBe(404);
    });

    it('is for the signed-in only, and starts a new account on the trial', async () => {
      on();
      expect((await get('/api/billing', {})).statusCode).toBe(401);
      const body = (await get('/api/billing')).json();
      expect(body).toMatchObject({ enabled: true, plan: 'trial', subscription: null, can_manage: false, can_renew: false, ai: { period: 'trial', reading: { used: 0, allowance: 100 }, chat: { used: 0, allowance: 50 }, translation: { used: 0, allowance: 30 } }, links: { views: { used: 0, allowance: null }, bytes: { used: 0, allowance: null } }, founding: { places: { left: 500, total: 500 } } });
      expect(body.trial_ends_at).toBeTruthy();
    });

    it('is drawn from Spine’s own copy where billing does not answer, with nothing to change and no amount', async () => {
      on();
      const user = await account('view-down');
      await putSubscription(getAccountsStore(), { user_id: user.id, interval: 'year', plan: 'family', status: 'active', current_period_end: '2099-01-01T00:00:00.000Z' });
      service.first = () => 'down';
      const view = await get('/api/billing', { cookie: user.cookie });
      expect(view.statusCode).toBe(200);
      expect(view.json()).toMatchObject({ plan: 'family', people: { limit: 6 }, subscription: { status: 'active', renews_at: '2099-01-01T00:00:00.000Z', renews_minor: null }, can_manage: false, can_renew: false, prices: null, withdrawal: { allowed: false, requested: false } });
      service.first = null;
    });

    it('brings the copy up to billing when the page is opened, so an event that never came is made up for', async () => {
      on();
      const user = await account('view-behind');
      service.hold(user.id, { plan: 'essential', interval: 'month' });
      expect((await get('/api/billing', { cookie: user.cookie })).json()).toMatchObject({ plan: 'essential', can_manage: true, can_renew: true, subscription: { interval: 'month', renews_minor: 249, currency: 'EUR', provider: 'standin' }, withdrawal: { allowed: true } });
      expect((await getAccountsStore().plans.get(user.id))?.plan).toBe('essential');
    });

    it('names no renewal day while billing awaits the provider’s word of it', async () => {
      on();
      const user = await account('view-awaiting');
      service.hold(user.id, { awaiting: true });
      expect((await get('/api/billing', { cookie: user.cookie })).json().subscription).toMatchObject({ status: 'active', renews_at: null });
    });

    it('asks billing once for many screens, and again, at the payment provider, for a buyer just back from paying', async () => {
      on();
      const user = await account('view-asks');
      const asked = () => service.calls.filter(c => c.path === `/v1/customers/${user.id}` && c.method === 'GET').map(c => c.query.get('refresh'));
      for (let i = 0; i < 3; i++) await get('/api/billing', { cookie: user.cookie });
      expect(asked()).toEqual([null]);
      for (let i = 0; i < 3; i++) await get('/api/billing?paid=1', { cookie: user.cookie });
      expect(asked()).toEqual([null, 'true']);
    });

    it('counts the three months of an account that waited for approval from the day it was approved', async () => {
      on();
      const DAY = 86_400_000;
      const asked = new Date(Date.now() - 100 * DAY).toISOString();
      const approvedOn = new Date(Date.now() - 20 * DAY).toISOString();
      const store = getAccountsStore();
      // Two accounts asked for on the same day, a hundred days ago: one waited eighty of them, the other was never made to wait.
      const waited = await createTestUser('waited@spine.test', { approved: false, createdAt: asked, password: TEST_PASSWORD });
      const never = await createTestUser('never-waited@spine.test', { createdAt: asked });
      expect(await store.users.approve(waited.id, approvedOn)).toBe(true);
      expect((await store.users.findById(waited.id))?.approved_at).toBe(approvedOn);
      expect((await store.users.findById(never.id))?.approved_at ?? null).toBeNull();
      expect((await accountEntitlements(waited.id))?.plan).toBe('trial');
      expect((await accountEntitlements(never.id))?.plan).toBe('free');
      // The account page is told the same date: three months after the approval.
      const body = (await app.inject({ method: 'GET', url: '/api/billing', headers: { cookie: await loginAs(app, 'waited@spine.test', TEST_PASSWORD) } })).json();
      const end = new Date(approvedOn);
      end.setUTCMonth(end.getUTCMonth() + TRIAL_MONTHS);
      expect(body).toMatchObject({ plan: 'trial', trial_ends_at: end.toISOString() });
    });

    it('puts an account past its trial on the free plan, with the free plan’s limits', async () => {
      on();
      const old = await createTestUser('old@spine.test', { createdAt: LONG_AGO });
      expect(await accountEntitlements(old.id)).toMatchObject({ plan: 'free', translation: false, chat: false, approvalMode: false });
      expect(await vaultBytesFor(old.id)).toBe(1024 ** 3);
      expect(await liveSharesFor(old.id)).toBe(1);
      expect(await vaultBytesFor(OWNER_ID)).toBeGreaterThan(1024 ** 3);
      const cookieOld = await loginAs(app, old.email, old.password);
      expect((await get('/api/billing', { cookie: cookieOld })).json()).toMatchObject({ plan: 'free', ai: { period: 'month', reading: { allowance: 3, monthly: 3 }, chat: { allowance: 0 }, translation: { allowance: 0 } }, shares: { limit: 1 }, features: { translation: false } });
    });
  });

  describe('the pricing page', () => {
    it('shows the amounts billing gives, the founding places it wants shown, and who sells', async () => {
      on();
      service.seller = { name: 'Exemplu Software SRL', cif: '12345678' } as never;
      const shown = (await get('/api/pricing', {})).json();
      expect(shown).toEqual({
        enabled: true, on_sale: true, essential: true, family: true, founding: { places: { left: 500, total: 500 } }, clinics: null, seller: 'operator', seller_name: 'Exemplu Software SRL',
        prices: { currency: 'EUR', premium: { year: 49, month: 4.99 }, founding: { year: 39 }, essential: { year: 24, month: 2.49 }, family: { year: 89, month: 8.99 }, addons: { page_topup: 19.99 } },
      });
      service.byUse = true;
      forgetPrices();
      expect((await get('/api/pricing', {})).json().clinics).toEqual({ currency: 'EUR', prices: { small: 1900, medium: 4900, large: 9900, storage: 1500 } });
      service.founding!.shown = false;
      forgetPrices();
      expect((await get('/api/pricing', {})).json().founding).toEqual({ places: null });
    });

    it('has no founding price once its places are gone, and offers a plan only with both its prices', async () => {
      on();
      service.founding!.left = 0;
      service.onSale.delete('essential');
      const shown = (await get('/api/pricing', {})).json();
      expect(shown).toMatchObject({ founding: null, essential: false, family: true });
      expect(shown.prices.founding).toBeUndefined();
      expect(shown.prices.essential).toBeUndefined();
    });

    it('says nothing is on sale without Premium, and shows no amount', async () => {
      on();
      service.onSale.delete('premium');
      expect((await get('/api/pricing', {})).json()).toMatchObject({ enabled: true, on_sale: false, prices: null });
    });

    it('shows no price at all when billing does not answer, never one of its own, and is not kept by the browser', async () => {
      on();
      service.first = () => 'down';
      const res = await get('/api/pricing', {});
      expect(res.json()).toMatchObject({ enabled: true, on_sale: true, prices: null });
      expect(res.body).not.toMatch(/\d+\.\d\d/);
      expect(res.headers['cache-control']).toBe('no-store');
    });

    it('asks billing once for all who arrive at once, and keeps the last prices while it is out', async () => {
      on();
      await Promise.all(Array.from({ length: 5 }, () => get('/api/pricing', {})));
      expect(service.calls.filter(c => c.path === '/v1/prices')).toHaveLength(1);
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        service.first = () => 'down';
        vi.setSystemTime(Date.now() + 5 * 60_000);
        expect((await get('/api/pricing', {})).json().prices.premium.year).toBe(49);
        vi.setSystemTime(Date.now() + 2 * 3600_000);
        expect((await get('/api/pricing', {})).json().prices).toBeNull();
      } finally { vi.useRealTimers(); }
    });
  });

  describe('pages of a top-up left on the free plan', () => {
    it('lift the limit on pages kept while any are left, are read once the month’s are used, and the limit holds again once they are used up', async () => {
      on();
      const gate = () => createRelayGate(() => getAccountsStore());
      const old = await createTestUser('topped@spine.test', { createdAt: LONG_AGO });
      const cookie = await loginAs(app, old.email, old.password);
      const limits = async () => (await get('/api/billing', { cookie })).json().limits;
      expect(await limits()).toMatchObject({ pages: 50, topup_left: 0 });
      // Bought on a plan that has since ended: the pages are still the account's.
      await getAccountsStore().usage.aiAdd(old.id, 'once:topup:granted', 100);
      expect(await limits()).toMatchObject({ pages: null, topup_left: 100 });
      const month = new Date().toISOString().slice(0, 7);
      await getAccountsStore().usage.aiAdd(old.id, `${month}:pages`, 3); // the free plan's month is used
      expect(await gate().admit(old.id, 'extraction')).toBeNull();
      await getAccountsStore().usage.aiAdd(old.id, 'once:topup:used', 100);
      expect(await limits()).toMatchObject({ pages: 50, topup_left: 0 });
      expect(await gate().admit(old.id, 'extraction')).toMatchObject({ code: 'allowance_used' });
    });
  });

  describe('buying', () => {
    it('gives the payment page the account’s name to start the invoice’s form with, where it has one', async () => {
      on();
      const user = await account('buys-named');
      await post('/api/billing/checkout', { plan: 'essential', interval: 'month' }, user.cookie);
      expect(service.checkouts.at(-1)).not.toHaveProperty('name');
      await getAccountsStore().users.setDisplayName(user.id, ' Ana Exemplu ');
      await post('/api/billing/checkout', { plan: 'premium', interval: 'month' }, user.cookie);
      expect(service.checkouts.at(-1)!.name).toBe('Ana Exemplu');
    });

    it('opens billing’s payment page for the plan, naming the account by its id, with its address and language, and gives nothing yet', async () => {
      on();
      const user = await account('buys');
      const started = await post('/api/billing/checkout', { plan: 'family', interval: 'month' }, user.cookie);
      expect(started.statusCode).toBe(200);
      expect(started.json().url).toMatch(/^https:\/\/billing\.test\/pay\//);
      expect(service.checkouts).toEqual([expect.objectContaining({ ref: user.id, price: 'price_family_month', addon: null, email: user.email, language: 'en', top: true })]);
      expect((await accountEntitlements(user.id))?.plan).toBe('free');
      for (const event of service.pay(user.id)) expect((await tell(app, service, event)).statusCode).toBe(200);
      expect(await accountEntitlements(user.id)).toMatchObject({ plan: 'family', profiles: 6 });
      expect((await get('/api/billing', { cookie: user.cookie })).json()).toMatchObject({ plan: 'family', people: { limit: 6 }, features: { delegation: true } });
      // A second plan is not sold beside the first.
      expect((await post('/api/billing/checkout', { plan: 'premium', interval: 'year' }, user.cookie)).json()).toMatchObject({ code: 'already_subscribed' });
      expect(service.checkouts).toHaveLength(1);
    });

    it('sells the yearly Premium at the founding price while there are places, and the monthly one as it is', async () => {
      on();
      const user = await account('founder');
      await post('/api/billing/checkout', { interval: 'month' }, user.cookie);
      await post('/api/billing/checkout', { interval: 'year', founding: true }, user.cookie);
      expect(service.checkouts.map(c => c.price)).toEqual(['price_premium_month', 'price_founding_year']);
      for (const event of service.pay(user.id)) await tell(app, service, event);
      expect(await getAccountsStore().plans.get(user.id)).toMatchObject({ plan: 'premium', founding: true });
      expect((await get('/api/pricing', {})).json().founding.places).toEqual({ left: 499, total: 500 });
    });

    it('tells a person who was shown the founding price and is too late, and opens no dearer page; one shown the usual price buys at it', async () => {
      on();
      const user = await account('late');
      await get('/api/pricing', {});
      // The last place goes after the prices were shown: billing refuses, and the prices are asked for again.
      service.founding!.left = 0;
      const late = await post('/api/billing/checkout', { interval: 'year', founding: true }, user.cookie);
      expect([late.statusCode, late.json().code]).toEqual([409, 'founding_gone']);
      expect((await get('/api/pricing', {})).json().founding).toBeNull();
      expect((await post('/api/billing/checkout', { interval: 'year', founding: true }, user.cookie)).json().code).toBe('founding_gone');
      expect(service.checkouts).toEqual([]);
      expect((await post('/api/billing/checkout', { interval: 'year' }, user.cookie)).statusCode).toBe(200);
      expect(service.checkouts.at(-1)!.price).toBe('price_premium_year');
    });

    it('refuses what is not sold, a nonsense interval, a plan owed for and one being paid back', async () => {
      on();
      service.onSale = new Set(['premium']);
      const user = await account('refused');
      const ask = (body: Record<string, unknown>) => post('/api/billing/checkout', body, user.cookie);
      expect((await ask({ interval: 'week' })).statusCode).toBe(400);
      expect((await ask({ plan: 'family', interval: 'year' })).json().code).toBe('plan_not_offered');
      expect((await ask({ plan: 'essential', interval: 'year' })).json().code).toBe('plan_not_offered');
      service.hold(user.id, { status: 'past_due', current_period_end: LONG_AGO });
      await get('/api/billing', { cookie: user.cookie });
      expect((await ask({ interval: 'year' })).json().code).toBe('payment_owed');
      service.of(user.id).subscription = null;
      await putSubscription(getAccountsStore(), { user_id: user.id, interval: 'year', plan: 'premium', status: 'canceled', current_period_end: LONG_AGO });
      await getAccountsStore().plans.setWithdrawal(user.id, new Date().toISOString());
      service.of(user.id).withdrawal = true;
      expect((await ask({ interval: 'year' })).json().code).toBe('withdrawal_open');
      expect(service.checkouts).toEqual([]);
      // Billing says it is decided, though its event never came: the account may buy again.
      service.of(user.id).withdrawal = false;
      expect((await ask({ interval: 'year' })).statusCode).toBe(200);
    });

    it('passes on why billing refuses, and says so when it does not answer or does not know the key', async () => {
      on();
      const user = await account('told-why');
      const ask = async () => { const r = await post('/api/billing/checkout', { interval: 'month' }, user.cookie); return [r.statusCode, r.json().code, r.body] as const; };
      const refusing = (answer: { status: number; json?: unknown } | 'down') => { service.first = c => (c.path.endsWith('/checkout') ? answer : undefined); };
      refusing({ status: 409, json: { error: 'just bought', code: 'plan_just_paid' } });
      expect((await ask()).slice(0, 2)).toEqual([409, 'plan_just_paid']);
      for (const answer of ['down', { status: 401, json: { error: 'no such key' } }, { status: 503, json: { error: 'busy' } }] as const) {
        refusing(answer);
        const [status, code, body] = await ask();
        expect([status, code]).toEqual([502, 'billing_unreachable']);
        expect(body).not.toContain('key');
      }
    });
  });

  describe('the plan that runs', () => {
    const renew = (renews: unknown, who: string) => app.inject({ method: 'PUT', url: '/api/billing/renewal', headers: { cookie: who }, payload: { renews } });

    it('is stopped and set to renew again by the person, and Spine knows at once', async () => {
      on();
      const user = await account('stops');
      service.hold(user.id);
      await get('/api/billing', { cookie: user.cookie });
      const stopped = await renew(false, user.cookie);
      const end = service.of(user.id).subscription!.current_period_end;
      expect(stopped.json()).toEqual({ renews: false, ends_at: end });
      expect((await getAccountsStore().plans.get(user.id))?.cancel_scheduled).toBe(true);
      expect((await get('/api/billing', { cookie: user.cookie })).json()).toMatchObject({ plan: 'premium', can_renew: true, subscription: { ends_at: end, renews_at: null } });
      expect((await renew(true, user.cookie)).json()).toEqual({ renews: true, ends_at: null });
      expect((await getAccountsStore().plans.get(user.id))?.cancel_scheduled).toBe(false);
      expect((await renew('yes', user.cookie)).statusCode).toBe(400);
      const other = await account('stops-nothing');
      expect((await renew(false, other.cookie)).json().code).toBe('no_subscription');
    });

    it('opens the page where the card is changed, and nothing for an account that pays nothing', async () => {
      on();
      const user = await account('card');
      expect((await post('/api/billing/portal', {}, user.cookie)).statusCode).toBe(404);
      service.hold(user.id);
      expect((await post('/api/billing/portal', {}, user.cookie)).json().url).toBe(`https://billing.test/card/${user.id}`);
      expect(service.calls.at(-1)!.body).toEqual({ action: 'payment_method' });
    });

    it('charges a failing payment again when the person asks, says the day the plan stops, and says when nothing is owed', async () => {
      on();
      const user = await account('owes');
      const ended = new Date(Date.now() - DAY).toISOString();
      service.hold(user.id, { status: 'past_due', current_period_end: ended });
      const view = (await get('/api/billing', { cookie: user.cookie })).json();
      expect(view.subscription).toMatchObject({ status: 'past_due', renews_at: null });
      expect(Date.parse(view.subscription.stops_at)).toBeGreaterThan(Date.now());
      expect((await post('/api/billing/retry', {}, user.cookie)).json()).toEqual({ status: 'paid' });
      expect((await getAccountsStore().plans.get(user.id))?.status).toBe('active');
      expect((await post('/api/billing/retry', {}, user.cookie)).json()).toEqual({ status: 'nothing' });
      expect((await post('/api/billing/retry', {}, (await account('owes-nothing')).cookie)).json().code).toBe('nothing_owed');
    });

    it('sends the browser only to an https address, whichever call billing answers with one', async () => {
      on();
      const user = await account('sent-on');
      const buyer = await account('sent-to-pay');
      service.hold(user.id, { plan: 'essential' });
      await get('/api/billing', { cookie: user.cookie });
      const at = () => Math.floor(Date.now() / 1000);
      const calls: Array<[path: string, answer: (url: string) => unknown, ask: () => ReturnType<typeof post>, field: string]> = [
        ['/checkout', url => ({ url }), () => post('/api/billing/checkout', { interval: 'year' }, buyer.cookie), 'url'],
        ['/portal', url => ({ url }), () => post('/api/billing/portal', {}, user.cookie), 'url'],
        ['/retry', url => ({ status: 'confirm', url }), () => post('/api/billing/retry', {}, user.cookie), 'url'],
        ['/change', url => ({ changed: false, confirm_url: url }), () => post('/api/billing/change', { plan: 'premium', interval: 'year', at: at() }, user.cookie), 'confirm_url'],
      ];
      for (const [path, answer, ask, field] of calls) {
        const answering = (url: string) => { service.first = c => (c.path.endsWith(path) ? { status: 200, json: answer(url) } : undefined); };
        for (const bad of ['javascript:alert(1)', 'http://pay.example.com/x', 'https://a:b@pay.example.com/x', '/pay/1', '']) {
          answering(bad);
          const refused = await ask();
          expect([refused.statusCode, refused.json().code], `${path} ${bad}`).toEqual([502, 'billing_unreachable']);
        }
        // The payment provider's own page is another host than the service's.
        for (const good of ['https://pay.example.com/x?y=1', 'http://localhost:4100/pay/1']) { answering(good); expect((await ask()).json()[field], `${path} ${good}`).toBe(good); }
      }
    });
  });

  describe('invoices', () => {
    it('are listed, and the PDF of one is given to the account it is of, signed in, at a link its own request made', async () => {
      on();
      const user = await account('invoiced');
      const other = await account('not-invoiced');
      service.checkouts.push({ id: 'i1', ref: user.id, price: 'price_premium_year', addon: null, email: user.email, language: null, top: false });
      service.pay(user.id);
      const listed = (await get('/api/billing/invoices', { cookie: user.cookie })).json();
      expect(listed).toMatchObject({ total: 1, invoices: [{ ref: 'inv_i1', number: 'TST-0001', total_minor: 4900 }] });
      expect((await get('/api/billing/invoices', { cookie: other.cookie })).json()).toMatchObject({ total: 0, invoices: [] });
      expect((await post('/api/billing/invoices/pdf', { ref: 'inv_i1' }, other.cookie)).statusCode).toBe(404);
      const { url } = (await post('/api/billing/invoices/pdf', { ref: 'inv_i1' }, user.cookie)).json();
      const pdf = await get(url, { cookie: user.cookie });
      expect([pdf.statusCode, pdf.headers['content-type'], pdf.body.slice(0, 5)]).toEqual([200, 'application/pdf', '%PDF-']);
      expect((await get(url, { cookie: other.cookie })).statusCode).toBe(404);
      expect((await get(url, {})).statusCode).toBe(401);
      expect((await get(url.replace(/t=.*/, 't=0.bad'), { cookie: user.cookie })).statusCode).toBe(404);
      service.first = () => 'down';
      expect((await get('/api/billing/invoices', { cookie: user.cookie })).json().code).toBe('billing_unreachable');
    });
  });

  describe('what the relay asks before and after a call', () => {
    const gate = () => createRelayGate(() => getAccountsStore());
    /** An account on a paid plan (granted by the operator): the plan whose questions and translation have no allowance. */
    /** What the account's AI use may cost this month before the gate refuses it (`plans/ceiling.ts`), in millionths of a euro. */
    const ceilingOf = async (id: string) => { const now = new Date(); const st = (await standingOf(getAccountsStore(), id, now))!; return (await euroCeiling(getAccountsStore(), st, id, fairUseOf(st.entitlements.plan), now)).account; };
    const paidAccount = async (email: string, plan: 'essential' | 'premium' | 'family' = 'premium') => {
      const user = await createTestUser(email, { createdAt: LONG_AGO });
      await putSubscription(getAccountsStore(), { user_id: user.id, provider: 'operator', interval: 'year', plan, status: 'active', founding: false, current_period_end: null, cancel_scheduled: false, updated_at: LONG_AGO });
      return user;
    };

    it('refuses an account its store does not hold, so a relay on a database of its own runs no call for free (S-64)', async () => {
      for (const task of ['extraction', 'translation', 'chat'] as const) expect(await gate().admit('no-such-account', task), task).toMatchObject({ status: 402, code: 'plan_required' });
    });

    it('lets a trial run everything, and counts what a call cost, in euros from the provider’s own count of tokens', async () => {
      const user = await createTestUser('gate-trial@spine.test');
      expect(await gate().admit(user.id, 'translation')).toBeNull();
      const month = new Date().toISOString().slice(0, 7);
      // The default price: 1.51 a million tokens in and 9.03 out. A page image is a thousand or two tokens, whatever its bytes: the count is the provider's, not a guess from the size.
      await gate().settle(user.id, 'extraction', 10 * 1024, { usage: { inputTokens: 4000, outputTokens: 1000 }, model: 'gemini-3.5-flash' });
      expect(await getAccountsStore().usage.aiUsed(user.id, costKey('reading', month))).toBe(Math.round(4000 * 1.51 + 1000 * 9.03));
      expect(await getAccountsStore().usage.aiUsed(user.id, tokenKey('reading', month))).toBe(5000);
      // With no count from the provider, the bytes are estimated as tokens (a quarter each).
      await gate().settle(user.id, 'embed', 4000, { outBytes: 200 });
      expect(await getAccountsStore().usage.aiUsed(user.id, tokenKey('reading', month))).toBe(5000 + 1000);
    });

    it('keeps the free plan to reading, up to its allowance', async () => {
      const user = await createTestUser('gate-free@spine.test', { createdAt: LONG_AGO });
      for (const task of ['translation', 'titles', 'chat', 'agent', 'linking', 'embed'] as const) expect(await gate().admit(user.id, task), task).toMatchObject({ status: 402, code: 'plan_required' });
      expect(await gate().admit(user.id, 'extraction')).toBeNull();
      const month = new Date().toISOString().slice(0, 7);
      await getAccountsStore().usage.aiAdd(user.id, `${month}:pages`, 10);
      expect(await gate().admit(user.id, 'extraction')).toMatchObject({ status: 402, code: 'allowance_used' });
    });

    it('stops adding pages when the trial’s 100 are used, and does not stop the small calls or what the trial has left of questions and translation', async () => {
      const user = await createTestUser('gate-cap@spine.test');
      await getAccountsStore().usage.aiAdd(user.id, 'trial:pages', 99);
      expect(await gate().admit(user.id, 'page')).toBeNull();
      await getAccountsStore().usage.aiAdd(user.id, 'trial:pages', 1);
      for (const task of ['page', 'extraction'] as const) expect(await gate().admit(user.id, task), task).toMatchObject({ code: 'allowance_used' });
      // What is not a page is not counted as one: summaries, links and embeddings are not stopped by the pages, and using what is kept is not stopped.
      for (const task of ['embed', 'linking', 'continuation', 'grouping', 'summary', 'stamps', 'translation', 'chat', 'agent'] as const) expect(await gate().admit(user.id, task), task).toBeNull();
    });

    it('stops the next question at the trial’s 50 and the next translation at its 30, and tells the account page, with no hidden ceiling in the way', async () => {
      const user = await createTestUser('gate-trial-totals@spine.test');
      const store = getAccountsStore();
      await store.usage.aiAdd(user.id, 'trial:messages', 49);
      await store.usage.aiAdd(user.id, 'trial:translated', 29);
      expect(await gate().admit(user.id, 'agent', { work: 'question-trial-0001' })).toBeNull();
      expect(await gate().admit(user.id, 'translation', { work: 'translation-trial-1', pages: 1 })).toBeNull();
      await gate().settle(user.id, 'agent', 4096, { work: 'question-trial-0001' });
      await gate().settle(user.id, 'translation', 2048, { work: 'translation-trial-1', pages: 1 });
      expect([await store.usage.aiUsed(user.id, 'trial:messages'), await store.usage.aiUsed(user.id, 'trial:translated')]).toEqual([50, 30]);
      // The question already begun is finished; a new one, and a new translation, are not let in.
      expect(await gate().admit(user.id, 'agent', { work: 'question-trial-0001' })).toBeNull();
      expect(await gate().admit(user.id, 'agent', { work: 'question-trial-0002' })).toMatchObject({ status: 402, code: 'allowance_used' });
      expect(await gate().admit(user.id, 'chat')).toMatchObject({ code: 'allowance_used' });
      expect(await gate().admit(user.id, 'translation', { work: 'translation-trial-2', pages: 1 })).toMatchObject({ status: 402, code: 'allowance_used' });
      // A list's titles and summaries are not translated pages: let in past the 30, and counted in euros only.
      expect(await gate().admit(user.id, 'titles', { work: 'titles-trial-1', pages: 12 })).toBeNull();
      await gate().settle(user.id, 'titles', 2048, { work: 'titles-trial-1', pages: 12 });
      expect(await store.usage.aiUsed(user.id, 'trial:translated')).toBe(30);
      // A share's translation is the owner's, so it stops too; what is not a question or a translation does not.
      await store.shared.put(user.id, { id: 'share-trial-totals', expiresAt: '2999-01-01T00:00:00.000Z', requireApproval: false, size: 1, blobs: 0, blobBytes: 0 }, LONG_AGO);
      expect(await gate().admit('share:share-trial-totals', 'translation')).toMatchObject({ code: 'allowance_used' });
      expect(await gate().admit(user.id, 'extraction')).toBeNull();
      expect(await gate().admit(user.id, 'embed')).toBeNull();
    });

    it('raises the ceiling in euros by the pages there were to read, not by those a device names, however many calls at once (S-123)', async () => {
      for (const user of [await createTestUser('ceiling-claims@spine.test'), await paidAccount('ceiling-claims-paid@spine.test')]) {
        const before = await ceilingOf(user.id);
        await Promise.all(Array.from({ length: 20 }, (_, i) => gate().settle(user.id, 'extraction', 2000, i % 2 ? { pages: 1000 } : { reads: { upload: `upload-${i}-aaaa`, pages: Array.from({ length: 60 }, (_x, n) => n + 1) } })));
        await gate().settle(user.id, 'extraction', 2000, { pages: 1000 });
        expect(await ceilingOf(user.id)).toBe(before);
      }
    });

    it('holds what the readers of an account’s links cost to a ceiling of its own, over all of them, and never stops the owner for it (S-124)', async () => {
      const store = getAccountsStore();
      const month = new Date().toISOString().slice(0, 7);
      const owner = await paidAccount('readers@spine.test');
      const link = async (id: string) => { await store.shared.put(owner.id, { id, expiresAt: '2999-01-01T00:00:00.000Z', requireApproval: false, size: 1, blobs: 0, blobBytes: 0 }, LONG_AGO); return `share:${id}`; };
      const first = await link('readers-link-1');
      const instance = await store.usage.aiUsed(INSTANCE, instanceCostKey(month));
      let calls = 0;
      while (!(await gate().admit(first, 'agent')) && calls < 200) { await gate().settle(first, 'agent', 500_000, { usage: { inputTokens: 200_000, outputTokens: 60_000 } }); calls++; }
      expect(calls).toBe(15); // twelve euros at 84 cents a call
      expect(await gate().admit(first, 'translation')).toEqual({ status: 402, error: FAIR_USE_MESSAGE, code: 'fair_use' });
      // Another link has no new one, and a link that has ended runs nothing more; a call in flight when it ended is still counted.
      expect(await gate().admit(await link('readers-link-2'), 'agent')).toMatchObject({ code: 'fair_use' });
      await store.shared.revoke(owner.id, 'readers-link-1', new Date().toISOString());
      expect(await gate().admit(first, 'agent')).toMatchObject({ code: 'plan_required' });
      const counted = await store.usage.aiUsed(owner.id, readersEuroKey(month));
      await gate().settle(first, 'agent', 500_000, { owner: owner.id, usage: { inputTokens: 1000, outputTokens: 0 } });
      expect(await store.usage.aiUsed(owner.id, readersEuroKey(month))).toBe(counted + 1510);
      // It is in what the instance and the account cost, which the operator is told by, and not in what stops the owner.
      expect(await store.usage.aiUsed(INSTANCE, instanceCostKey(month))).toBe(instance + counted + 1510);
      expect(await store.usage.aiUsed(owner.id, costKey('chat', month))).toBe(counted + 1510);
      expect(await store.usage.aiUsed(owner.id, euroKey(month))).toBe(0);
      for (const task of ['extraction', 'translation', 'agent'] as const) expect(await gate().admit(owner.id, task), task).toBeNull();
    });

    it('does not let a link’s reader name the owner’s translated pages away (S-124)', async () => {
      const store = getAccountsStore();
      const owner = await paidAccount('readers-pages@spine.test');
      await store.shared.put(owner.id, { id: 'readers-pages', expiresAt: '2999-01-01T00:00:00.000Z', requireApproval: false, size: 1, blobs: 0, blobBytes: 0 }, LONG_AGO);
      for (let i = 0; i < 4; i++) await gate().settle('share:readers-pages', 'translation', 2048, { pages: 1000 });
      expect(await gate().admit(owner.id, 'translation')).toBeNull();
      const trial = await createTestUser('readers-trial@spine.test');
      await store.shared.put(trial.id, { id: 'readers-trial', expiresAt: '2999-01-01T00:00:00.000Z', requireApproval: false, size: 1, blobs: 0, blobBytes: 0 }, LONG_AGO);
      await gate().settle('share:readers-trial', 'translation', 2048, { pages: 1000 });
      expect(await store.usage.aiUsed(trial.id, 'trial:translated')).toBe(1);
    });

    it('lets Essential ask questions and translate its lists but not a document, and counts its pages ten a month', async () => {
      const user = await paidAccount('gate-essential@spine.test', 'essential');
      expect(await gate().admit(user.id, 'agent', { work: 'question-ess-0001' })).toBeNull();
      expect(await gate().admit(user.id, 'linking')).toBeNull();
      expect(await gate().admit(user.id, 'translation')).toMatchObject({ status: 402, code: 'plan_required' });
      // Its lists are in the reader's language: the titles and summaries, not a whole document.
      expect(await gate().admit(user.id, 'titles', { work: 'titles-ess-0001', pages: 3 })).toBeNull();
      await getAccountsStore().usage.aiAdd(user.id, `${new Date().toISOString().slice(0, 7)}:pages`, PLANS.essential.allowance.pages * 3);
      // Its yearly plan gives 150 pages once, used after the month's with nothing to tick.
      expect(await gate().admit(user.id, 'extraction')).toBeNull();
      await getAccountsStore().usage.aiAdd(user.id, 'once:import', PLANS.essential.allowance.import);
      expect(await gate().admit(user.id, 'extraction')).toMatchObject({ code: 'allowance_used' });
    });

    it('charges a page once for an upload, however many times it is read again: a scan read as an image and then as text, a file started over; a read asked for again is charged', async () => {
      const user = await paidAccount('gate-once@spine.test');
      const month = new Date().toISOString().slice(0, 7);
      const store = getAccountsStore();
      const pages = () => store.usage.aiUsed(user.id, `${month}:pages`);
      // A scan of two pages: each read as an image, then the document's text read for its details. Two pages in all, not four.
      await gate().settle(user.id, 'page', 0, { reads: { upload: 'upload-0001', pages: [1] } });
      await gate().settle(user.id, 'page', 0, { reads: { upload: 'upload-0001', pages: [2] } });
      await gate().settle(user.id, 'extraction', 9000, { pages: 2, reads: { upload: 'upload-0001', pages: [1, 2] } });
      expect(await pages()).toBe(2);
      // The tab was ended and the file started over: the same pages again add nothing, though the model was asked again.
      await gate().settle(user.id, 'page', 0, { reads: { upload: 'upload-0001', pages: [1] } });
      await gate().settle(user.id, 'extraction', 9000, { pages: 2, reads: { upload: 'upload-0001', pages: [1, 2] } });
      expect(await pages()).toBe(2);
      // Another upload of the file, or a read the owner asked for again (a new key): charged.
      await gate().settle(user.id, 'page', 0, { reads: { upload: 'upload-0002', pages: [1] } });
      await gate().settle(user.id, 'extraction', 9000, { pages: 2, reads: { upload: 'upload-0001-rm1abc', pages: [1, 2] } });
      expect(await pages()).toBe(2 + 1 + 2);
      // A document of three pages, one of them already charged: two are added. A call that names no pages is counted by its size, as it was.
      await gate().settle(user.id, 'extraction', 0, { reads: { upload: 'upload-0002', pages: [1, 2, 3] } });
      expect(await pages()).toBe(5 + 2);
      await gate().settle(user.id, 'extraction', 9001);
      expect(await pages()).toBe(7 + 4);
    });

    it('charges a call that failed after the provider worked on it what it cost, and no page (S-73)', async () => {
      const user = await paidAccount('gate-failed@spine.test');
      const month = new Date().toISOString().slice(0, 7);
      const store = getAccountsStore();
      await gate().settle(user.id, 'extraction', 9000, { failed: true, usage: { inputTokens: 200_000, outputTokens: 256 }, reads: { upload: 'upload-0009', pages: [1] } });
      expect(await store.usage.aiUsed(user.id, `${month}:pages`)).toBe(0);
      expect(await store.usage.aiUsed(user.id, euroKey(month))).toBeGreaterThan(0);
      // The page was not charged, so a later read of it that succeeds is.
      await gate().settle(user.id, 'extraction', 9000, { reads: { upload: 'upload-0009', pages: [1] } });
      expect(await store.usage.aiUsed(user.id, `${month}:pages`)).toBe(1);
    });

    it('lets a read of pages already charged through when the plan’s pages are used up, and turns away one that adds a page', async () => {
      const store = getAccountsStore();
      const free = await createTestUser('gate-once-free@spine.test', { createdAt: LONG_AGO });
      await gate().settle(free.id, 'extraction', 0, { reads: { upload: 'upload-0003', pages: [1, 2, 3] } });
      expect(await store.usage.aiUsed(free.id, `${new Date().toISOString().slice(0, 7)}:pages`)).toBe(3);
      // The three pages of the plan are used. The same upload started over is let through; another upload, one more page of it, and a call that names none are not.
      expect(await gate().admit(free.id, 'extraction', { reads: { upload: 'upload-0003', pages: [1, 2, 3] } })).toBeNull();
      expect(await gate().admit(free.id, 'page', { reads: { upload: 'upload-0003', pages: [2] } })).toBeNull();
      expect(await gate().admit(free.id, 'extraction', { reads: { upload: 'upload-0003', pages: [3, 4] } })).toMatchObject({ code: 'allowance_used' });
      expect(await gate().admit(free.id, 'extraction', { reads: { upload: 'upload-0004', pages: [1] } })).toMatchObject({ code: 'allowance_used' });
      expect(await gate().admit(free.id, 'extraction')).toMatchObject({ code: 'allowance_used' });
    });

    it('holds an account to one ceiling in euros of what its AI use cost this month, whatever it was spent on, and the plans each have their own', async () => {
      const store = getAccountsStore();
      const month = new Date().toISOString().slice(0, 7);
      const euros = (n: number) => Math.round(n * 1e6);
      // Premium: its base and its pages. Spent on reading, it stops reading, questions and translation alike, in the same neutral words with no number.
      const premium = await paidAccount('gate-euros-premium@spine.test');
      await store.usage.aiAdd(premium.id, euroKey(month), (await ceilingOf(premium.id)) - euros(0.5));
      for (const task of ['extraction', 'chat', 'agent', 'translation'] as const) expect(await gate().admit(premium.id, task)).toBeNull();
      await store.usage.aiAdd(premium.id, euroKey(month), euros(0.5));
      for (const task of ['extraction', 'embed', 'chat', 'agent', 'translation'] as const) expect(await gate().admit(premium.id, task)).toMatchObject({ code: 'fair_use', error: 'This account has reached its fair-use limit, contact support' });
      // Essential, the trial and the free plan each have their own.
      const essential = await paidAccount('gate-euros-ess@spine.test', 'essential');
      await store.usage.aiAdd(essential.id, euroKey(month), await ceilingOf(essential.id));
      expect(await gate().admit(essential.id, 'extraction', { pages: 1 })).toMatchObject({ code: 'fair_use' });
      const trial = await createTestUser('gate-euros-trial@spine.test');
      await store.usage.aiAdd(trial.id, euroKey(month), (await ceilingOf(trial.id)) - euros(0.01));
      expect(await gate().admit(trial.id, 'embed')).toBeNull();
      await store.usage.aiAdd(trial.id, euroKey(month), euros(0.01));
      expect(await gate().admit(trial.id, 'embed')).toMatchObject({ code: 'fair_use' });
      const free = await createTestUser('gate-euros-free@spine.test', { createdAt: LONG_AGO });
      await store.usage.aiAdd(free.id, euroKey(month), await ceilingOf(free.id));
      // The estimates the months before were kept as (by the size of a request: a page image counted a hundred times too many tokens) do not count towards it.
      const old = await paidAccount('gate-euros-old@spine.test');
      await store.usage.aiAdd(old.id, costKey('reading', month), euros(500));
      expect(await gate().admit(old.id, 'extraction', { pages: 1 })).toBeNull();
      expect(await gate().admit(free.id, 'continuation')).toMatchObject({ code: 'fair_use' });
      // The next month starts again.
      const later = new Date(); later.setUTCDate(15); later.setUTCMonth(later.getUTCMonth() + 1);
      expect(await createRelayGate(() => store, () => later).admit(premium.id, 'extraction', { pages: 1 })).toBeNull();
    });

    it('counts what is read, asked and translated apart, and what is not a page is not counted as one', async () => {
      const user = await paidAccount('gate-meters@spine.test');
      const month = new Date().toISOString().slice(0, 7);
      const store = getAccountsStore();
      const gate_ = gate();
      // A page of a scan is one page; a document’s text is the pages the device says; summaries and the rest are no pages.
      await gate_.settle(user.id, 'page', 0);
      await gate_.settle(user.id, 'extraction', 10 * 1024, { pages: 3 });
      await gate_.settle(user.id, 'embed', 100);
      await gate_.settle(user.id, 'linking', 100);
      await gate_.settle(user.id, 'continuation', 100);
      expect(await store.usage.aiUsed(user.id, `${month}:pages`)).toBe(4);
      // With no word from the device, the pages are guessed from the size of the text, at least one.
      await gate_.settle(user.id, 'extraction', 9001);
      expect(await store.usage.aiUsed(user.id, `${month}:pages`)).toBe(4 + 4);
      // What each kind of call cost is kept by the kind of work, in millionths of a euro.
      expect(await store.usage.aiUsed(user.id, costKey('reading', month))).toBeGreaterThan(0);
      await gate_.settle(user.id, 'agent', 8 * 1024);
      expect(await store.usage.aiUsed(user.id, costKey('chat', month))).toBeGreaterThan(0);
      await gate_.settle(user.id, 'translation', 2048);
      expect(await store.usage.aiUsed(user.id, costKey('translation', month))).toBeGreaterThan(0);
      expect(await store.usage.aiUsed(user.id, tokenKey('chat', month))).toBeGreaterThan(0);
    });

    it('counts a chat question once however many calls it takes, and never refuses a question for want of an allowance', async () => {
      const user = await paidAccount('gate-messages@spine.test');
      const store = getAccountsStore();
      const month = new Date().toISOString().slice(0, 7);
      // Five calls of one question are one message; a call with no id is a message of its own.
      for (let i = 0; i < 5; i++) { expect(await gate().admit(user.id, 'agent', { work: 'question-aaaa-0001' })).toBeNull(); await gate().settle(user.id, 'agent', 4096, { work: 'question-aaaa-0001' }); }
      expect(await store.usage.aiUsed(user.id, `${month}:messages`)).toBe(1);
      await gate().settle(user.id, 'chat', 1000);
      await gate().settle(user.id, 'chat', 1000);
      expect(await store.usage.aiUsed(user.id, `${month}:messages`)).toBe(3);
      // However many have been asked, the next is let through: using what has been added is counted and not limited.
      await store.usage.aiAdd(user.id, `${month}:messages`, 1_000);
      expect(await gate().admit(user.id, 'agent', { work: 'question-bbbb-0002' })).toBeNull();
      expect(await gate().admit(user.id, 'chat')).toBeNull();
    });

    it('counts a document’s translation once, its pages as the device says, and never refuses it for want of an allowance', async () => {
      const user = await paidAccount('gate-translated@spine.test');
      const store = getAccountsStore();
      const month = new Date().toISOString().slice(0, 7);
      // Three calls of one translation of a four-page document are four pages; another language is another translation.
      for (let i = 0; i < 3; i++) await gate().settle(user.id, 'translation', 2048, { work: 'translation-aaaa-1', pages: 4 });
      expect(await store.usage.aiUsed(user.id, `${month}:translated`)).toBe(4);
      await gate().settle(user.id, 'translation', 2048, { work: 'translation-bbbb-2', pages: 4 });
      expect(await store.usage.aiUsed(user.id, `${month}:translated`)).toBe(8);
      await store.usage.aiAdd(user.id, `${month}:translated`, 1_000);
      expect(await gate().admit(user.id, 'translation', { work: 'translation-cccc-3', pages: 400 })).toBeNull();
    });

    it('holds a device that never tells the truth about what it sends to the ceiling in euros behind the counts', async () => {
      const user = await paidAccount('gate-backstop@spine.test');
      const month = new Date().toISOString().slice(0, 7);
      await getAccountsStore().usage.aiAdd(user.id, euroKey(month), await ceilingOf(user.id));
      expect(await gate().admit(user.id, 'agent', { work: 'question-cccc-0003' })).toMatchObject({ code: 'fair_use' });
    });

    it('draws pages from the month’s, then from the yearly plan’s one-off allowance, and a monthly or free plan has none', async () => {
      const store = getAccountsStore();
      const month = new Date().toISOString().slice(0, 7);
      const paid = await createTestUser('gate-import@spine.test', { createdAt: LONG_AGO });
      await putSubscription(store, { user_id: paid.id, provider: 'operator', interval: 'year', plan: 'premium', status: 'active', founding: false, current_period_end: null, cancel_scheduled: false, updated_at: LONG_AGO });
      // The month's pages come first, and are not touched by the allowance.
      await gate().settle(paid.id, 'extraction', 10 * 1024, { pages: 3 });
      expect(await store.usage.aiUsed(paid.id, `${month}:pages`)).toBe(3);
      expect(await store.usage.aiUsed(paid.id, 'once:import')).toBe(0);
      // Chat is never pages.
      await gate().settle(paid.id, 'agent', 0);
      expect(await store.usage.aiUsed(paid.id, 'once:import')).toBe(0);
      // The month's pages used up, the allowance reads, with nothing said, and is charged what is read.
      await store.usage.aiAdd(paid.id, `${month}:pages`, PLANS.premium.allowance.pages);
      expect(await gate().admit(paid.id, 'extraction')).toBeNull();
      await gate().settle(paid.id, 'extraction', 0, { pages: 4 });
      expect(await store.usage.aiUsed(paid.id, 'once:import')).toBe(4);
      // The allowance used up, nothing is left to add.
      await store.usage.aiAdd(paid.id, 'once:import', PLANS.premium.allowance.import);
      expect(await gate().admit(paid.id, 'extraction')).toMatchObject({ code: 'allowance_used' });
      // The free plan and the trial have none.
      const free = await createTestUser('gate-import-free@spine.test', { createdAt: LONG_AGO });
      await gate().settle(free.id, 'extraction', 0, { pages: 1 });
      expect(await store.usage.aiUsed(free.id, 'once:import')).toBe(0);
      expect(await store.usage.aiUsed(free.id, `${month}:pages`)).toBe(1);
    });

    it('forgets last month’s counts of every meter, and keeps this month’s and the trial’s', async () => {
      const user = await createTestUser('gate-forget@spine.test');
      const store = getAccountsStore();
      await store.usage.aiAdd(user.id, 'trial', 5);
      await store.usage.aiAdd(user.id, '2020-01', 7);
      await store.usage.aiAdd(user.id, '2020-01:chat', 7);
      await store.usage.aiAdd(user.id, 'pool:2020-01:translation', 7);
      const month = new Date().toISOString().slice(0, 7);
      await store.usage.aiAdd(user.id, `${month}:chat`, 3);
      await store.usage.aiAdd(user.id, month, 4);
      expect([await store.usage.aiUsed(user.id, '2020-01'), await store.usage.aiUsed(user.id, '2020-01:chat'), await store.usage.aiUsed(user.id, 'pool:2020-01:translation')]).toEqual([0, 0, 0]);
      expect([await store.usage.aiUsed(user.id, 'trial'), await store.usage.aiUsed(user.id, `${month}:chat`), await store.usage.aiUsed(user.id, month)]).toEqual([5, 3, 4]);
    });

    it('asks a share’s recipient nothing but the owner’s plan, and lets the demo through to its own counts', async () => {
      const free = await createTestUser('gate-share@spine.test', { createdAt: LONG_AGO });
      await getAccountsStore().shared.put(free.id, { id: 'share-gate', expiresAt: '2999-01-01T00:00:00.000Z', requireApproval: false, size: 1, blobs: 0, blobBytes: 0 }, LONG_AGO);
      expect(await gate().admit('share:share-gate', 'translation')).toMatchObject({ code: 'plan_required' });
      expect(await gate().admit('share:share-gate', 'extraction')).toBeNull();
      expect(await gate().admit('demo:abc', 'extraction')).toBeNull();
      await gate().settle('share:share-gate', 'translation', 5000);
      await gate().settle('share:share-gate', 'chat', 5000);
      await gate().settle('demo:abc', 'extraction', 5000);
      expect(await getAccountsStore().usage.aiUsed(free.id, new Date().toISOString().slice(0, 7))).toBe(0);
    });
  });

  describe('sharing', () => {
    const put = (id: string, headers: Record<string, string>, who = cookie) => app.inject({
      method: 'PUT', url: `/api/shared/${id}`, payload: Buffer.from('sealed'),
      headers: { cookie: who, 'content-type': 'application/octet-stream', 'x-spine-pass-check': 'c'.repeat(43), 'x-spine-expires': new Date(Date.now() + 86400e3).toISOString(), ...headers },
    });

    it('keeps visitor approval and a second live share to the paid plans', async () => {
      on();
      const free = await createTestUser('share-free@spine.test', { createdAt: LONG_AGO });
      const who = await loginAs(app, free.email, free.password);
      const approval = await put('aaaaaaaaaaaaaaaaaaaaaaaa', { 'x-spine-approval': '1' }, who);
      expect(approval.statusCode).toBe(402);
      expect(approval.json().code).toBe('plan_required');
      expect((await put('bbbbbbbbbbbbbbbbbbbbbbbb', {}, who)).statusCode).toBe(201);
      const second = await put('cccccccccccccccccccccccc', {}, who);
      expect(second.statusCode).toBe(402);
      expect(second.json().code).toBe('plan_required');
      // …and the trial has them.
      expect((await put('dddddddddddddddddddddddd', { 'x-spine-approval': '1' })).statusCode).toBe(201);
    });
  });

  describe('people', () => {
    const profileHeaders = { 'content-type': 'application/octet-stream', 'x-spine-kind': 'profile', 'x-spine-profile': 'profile-0001', 'x-spine-wrapped-key': 'k'.repeat(100), 'x-spine-base-seq': '0' };
    const addPerson = (who: string, id: string) => app.inject({ method: 'PUT', url: `/api/vault/objects/${id}`, headers: { cookie: who, ...profileHeaders }, payload: Buffer.from('sealed profile') });

    it('keeps one person to the free plan and six to the trial, and a replaced profile is not a new person', async () => {
      on();
      const free = await createTestUser('people-free@spine.test', { createdAt: LONG_AGO });
      const who = await loginAs(app, free.email, free.password);
      await app.inject({ method: 'PUT', url: '/api/vault/keys', headers: { cookie: who }, payload: { auth_value: fakeAuthValue(), keys: fakeVaultKeys() } });
      const cookieFree = who; // setting the keys keeps this sign-in and ends the others
      expect((await addPerson(cookieFree, 'profile-aaaa-0001')).statusCode).toBe(200);
      const second = await addPerson(cookieFree, 'profile-bbbb-0002');
      expect(second.statusCode).toBe(402);
      expect(second.json().code).toBe('plan_required');
      expect(second.json().error).toMatch(/another person is not part of the account.s plan/);

      expect((await accountEntitlements(OWNER_ID))?.profiles).toBe(6);
      expect((await accountEntitlements(free.id))?.profiles).toBe(1);
    });

    it('is not asked of an instance with no plans', async () => {
      const who = await createTestUser('people-off@spine.test');
      const cookiePeople = await loginAs(app, who.email, who.password);
      await app.inject({ method: 'PUT', url: '/api/vault/keys', headers: { cookie: cookiePeople }, payload: { auth_value: fakeAuthValue(), keys: fakeVaultKeys() } });
      for (const n of ['profile-cccc-0001', 'profile-dddd-0002', 'profile-eeee-0003']) expect((await addPerson(cookiePeople, n)).statusCode).toBe(200);
    });
  });

  describe('what is bought once', () => {
    beforeEach(() => { on(); });
    const gate = () => createRelayGate(() => getAccountsStore());
    const store = () => getAccountsStore();
    const bought = (user: string, payment: string) => tell(app, service, service.event('payment.succeeded', { customer: user, payment, bought: { kind: 'addon', addon: 'page_topup', quantity: 1 } }));

    it('is shown and sold only for the plans that add by the month, and only where it is on sale', async () => {
      const free = await account('addon-free');
      const premium = await account('addon-premium', 'premium');
      const buyable = async (who: string) => (await get('/api/billing', { cookie: who })).json().addons.page_topup.buyable;
      expect([await buyable(free.cookie), await buyable(premium.cookie)]).toEqual([false, true]);
      expect((await post('/api/billing/checkout', { addon: 'page_topup' }, free.cookie)).statusCode).toBe(409);
      expect((await post('/api/billing/checkout', { addon: 'translation_pack' }, premium.cookie)).statusCode).toBe(400);
      expect((await post('/api/billing/checkout', { addon: 'page_topup' }, premium.cookie)).statusCode).toBe(200);
      expect(service.checkouts).toEqual([expect.objectContaining({ price: 'price_page_topup_once', addon: 'page_topup', top: false })]);
      service.onSale.delete('page_topup');
      forgetPrices();
      forgetCustomer(premium.id);
      expect(await buyable(premium.cookie)).toBe(false);
      expect((await post('/api/billing/checkout', { addon: 'page_topup' }, premium.cookie)).statusCode).toBe(400);
    });

    it('adds 100 pages once per payment, used once the month’s are, and they last past the month', async () => {
      const user = await account('addon-topup', 'essential');
      const month = new Date().toISOString().slice(0, 7);
      await store().usage.aiAdd(user.id, `${month}:pages`, 15);
      // The yearly plan's one-off allowance is used first; this is about what is bought.
      await store().usage.aiAdd(user.id, 'once:import', PLANS.essential.allowance.import);
      expect(await gate().admit(user.id, 'extraction', { pages: 1 })).toMatchObject({ code: 'allowance_used' });
      // The payment told of again, in an event of its own.
      await bought(user.id, 'pay_1');
      await bought(user.id, 'pay_1');
      expect(await topupLeft(store(), user.id)).toBe(TOPUP_PAGES);
      expect(await gate().admit(user.id, 'extraction', { pages: 1 })).toBeNull();
      await gate().settle(user.id, 'extraction', 4096, { pages: 10 });
      expect(await topupLeft(store(), user.id)).toBe(TOPUP_PAGES - 10);
      expect(await store().usage.aiUsed(user.id, `${month}:pages`)).toBe(15);
      await gate().settle(user.id, 'extraction', 4096, { pages: TOPUP_PAGES - 10 });
      expect(await gate().admit(user.id, 'extraction', { pages: 1 })).toMatchObject({ code: 'allowance_used' });
      await bought(user.id, 'pay_2');
      expect(await topupLeft(store(), user.id)).toBe(TOPUP_PAGES);
    });

    it('takes the pages back when it is paid back: the part refunded, once however often it is told, and never more than are left (S-135)', async () => {
      const user = await account('addon-refund', 'premium');
      await bought(user.id, 'pay_a');
      await bought(user.id, 'pay_b');
      const refund = (payment: string, minor: number, id?: string) => tell(app, service, service.event('payment.refunded', { customer: user.id, payments: [payment], amount_minor: minor, paid_minor: 1000, currency: 'EUR' } as never, id ? { id } : {}));
      expect((await refund('pay_a', 400, 'evt_part')).statusCode).toBe(200);
      expect(await topupLeft(store(), user.id)).toBe(160);
      expect((await refund('pay_a', 400, 'evt_part')).json()).toEqual({ ok: true, repeated: true });
      expect(await topupLeft(store(), user.id)).toBe(160);
      // Each refund carries what was paid back that time: the rest, then more than there was.
      await refund('pay_a', 600);
      expect(await topupLeft(store(), user.id)).toBe(TOPUP_PAGES);
      await refund('pay_a', 600);
      expect(await topupLeft(store(), user.id)).toBe(TOPUP_PAGES);
      // Used but for ten, and paid back whole all the same: the ten go, and the next one bought is whole.
      await store().usage.aiAdd(user.id, 'once:topup:used', 90);
      await refund('pay_b', 1000);
      expect(await topupLeft(store(), user.id)).toBe(0);
      await bought(user.id, 'pay_c');
      expect(await topupLeft(store(), user.id)).toBe(TOPUP_PAGES);
      // A payment that was no top-up takes nothing.
      await refund('pay_of_a_plan', 1000);
      expect(await topupLeft(store(), user.id)).toBe(TOPUP_PAGES);
    });

    it('takes back what was paid back before the purchase was told of, in part or whole, once the purchase is, and the rest when it follows', async () => {
      const user = await account('addon-refund-first', 'premium');
      const refund = (payment: string, minor: number) => tell(app, service, service.event('payment.refunded', { customer: user.id, payments: [payment], amount_minor: minor, paid_minor: 1000, currency: 'EUR' } as never));
      expect((await refund('pay_early', 1000)).statusCode).toBe(200);
      expect(await topupLeft(store(), user.id)).toBe(0);
      await bought(user.id, 'pay_early');
      expect(await topupLeft(store(), user.id)).toBe(0);
      await refund('pay_part', 250);
      await bought(user.id, 'pay_part');
      expect(await topupLeft(store(), user.id)).toBe(75);
      await refund('pay_part', 250);
      expect(await topupLeft(store(), user.id)).toBe(50);
      await bought(user.id, 'pay_part');
      expect(await topupLeft(store(), user.id)).toBe(50);
    });

    it('is said to have arrived when the one whose payment page was opened last is paid, not while pages of an earlier one are left', async () => {
      const user = await account('addon-arrives', 'premium');
      const arrived = async () => (await get('/api/billing', { cookie: user.cookie })).json().addons.page_topup;
      await bought(user.id, 'pay_before');
      expect((await post('/api/billing/checkout', { addon: 'page_topup' }, user.cookie)).statusCode).toBe(200);
      expect(await arrived()).toMatchObject({ pages_left: 100, arrived: false });
      for (const event of service.pay(user.id)) await tell(app, service, event);
      expect(await arrived()).toMatchObject({ pages_left: 200, arrived: true });
      await post('/api/billing/checkout', { addon: 'page_topup' }, user.cookie);
      expect((await arrived()).arrived).toBe(false);
    });

    it('takes the pages back whatever the ids look like: one that holds what reads as a month is no date, and forgets no count', async () => {
      const user = await account('addon-refund-ids', 'premium');
      expect(monthOfKey('addon:pay_7c1e-2460-42')).toBeNull();
      expect(monthOfKey('addon-refund:evt_eaf7603f-2460-4268-8802-c17a74080c87:pay_a')).toBeNull();
      expect(['2026-12:done:pages', 'pool:2026-12:cost:all', 'support:2026-12-31', 'w:job:2026-12-31'].map(monthOfKey)).toEqual(['2026-12', '2026-12', '2026-12', '2026-12']);
      await bought(user.id, 'pay_7c1e-2460-42');
      expect(await topupLeft(store(), user.id)).toBe(TOPUP_PAGES);
      await store().usage.aiAdd(user.id, '2026-12:done:pages', 7);
      const refund = service.event('payment.refunded', { customer: user.id, payments: ['pay_7c1e-2460-42'], amount_minor: 1000, paid_minor: 1000, currency: 'EUR' } as never, { id: 'evt_eaf7603f-2460-4268-8802-c17a74080c87' });
      expect((await tell(app, service, refund)).statusCode).toBe(200);
      expect(await topupLeft(store(), user.id)).toBe(0);
      expect(await store().usage.aiUsed(user.id, '2026-12:done:pages')).toBe(7);
    });
  });

  it('counts a trial of three months', () => {
    expect(TRIAL_MONTHS).toBe(3);
  });
});
