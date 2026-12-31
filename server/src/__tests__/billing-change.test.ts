import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getAccountsStore } from 'spine-core/store/index.js';
import { buildTestApp, loginAs } from './helpers/app.js';
import { createTestUser } from './helpers/seed.js';
import { standInBilling } from './helpers/billing.js';
import { forgetCustomer, type Subscription } from '../billing/client.js';

/**
 * A change of plan made now (`POST /api/billing/change`, with its preview): Premium to Family on the same interval, or monthly to yearly, priced by billing for what is left of the
 * period, charged at once, and the plan the new one as soon as the change answers. Moving down, a member of someone's plan, an account with no subscription and a preview too old to
 * hold are refused, and nothing is charged.
 */
describe('changing the plan now', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  let service: ReturnType<typeof standInBilling>;
  let user: Awaited<ReturnType<typeof createTestUser>>;
  let cookie: string;
  let n = 0;
  const saved = { ...process.env };
  beforeAll(async () => { app = await buildTestApp(); });
  beforeEach(async () => {
    service = standInBilling();
    user = await createTestUser(`changes-${++n}@spine.test`);
    cookie = await loginAs(app, user.email);
  });
  afterEach(() => { process.env = { ...saved }; });

  const view = async () => (await app.inject({ method: 'GET', url: '/api/billing', headers: { cookie } })).json();
  let stamp = Date.now();
  /** The plan the account pays for, at billing and in Spine's copy. */
  const holds = async (plan: string, interval: 'month' | 'year', over: Partial<Subscription> = {}) => {
    service.hold(user.id, { plan, interval, updated_at: new Date(++stamp).toISOString(), ...over });
    forgetCustomer(user.id);
    await view();
  };
  const preview = (plan: string, interval: string, c = cookie) => app.inject({ method: 'GET', url: `/api/billing/change?plan=${plan}&interval=${interval}`, headers: { cookie: c } });
  const change = (body: Record<string, unknown>, c = cookie) => app.inject({ method: 'POST', url: '/api/billing/change', headers: { cookie: c }, payload: body });
  const made = () => service.calls.filter(c => c.path.endsWith('/change')).map(c => c.body);
  const now = () => Math.floor(Date.now() / 1000);

  it('prices Premium to Family for what is left of the month, then makes it from the same moment, and the account has Family at once', async () => {
    await holds('premium', 'month');
    const p = (await preview('family', 'month')).json();
    expect(p).toMatchObject({ plan: 'family', interval: 'month', from: { plan: 'premium', interval: 'month' }, due_now: { minor: 400, currency: 'EUR' }, renews: { minor: 899, currency: 'EUR' }, founding_lost: false });
    expect((await change({ plan: 'family', interval: 'month', at: p.at })).json()).toEqual({ changed: true, plan: 'family', interval: 'month' });
    expect(made()).toEqual([{ price: 'price_family_month', at: p.at }]);
    expect((await getAccountsStore().plans.get(user.id))?.plan).toBe('family');
    expect(await view()).toMatchObject({ plan: 'family', people: { limit: 6 } });
  });

  it('moves a monthly plan to yearly, and says a founding price would be left', async () => {
    await holds('premium', 'month');
    expect((await preview('premium', 'year')).json()).toMatchObject({ founding_lost: false });
    await holds('founding', 'year');
    expect((await preview('family', 'year')).json()).toMatchObject({ from: { plan: 'premium' }, founding_lost: true });
  });

  it('changes nothing when the bank asks or the card is declined, and gives the page where the payment is made', async () => {
    await holds('premium', 'month');
    service.first = c => (c.path.endsWith('/change') ? { status: 200, json: { changed: false, confirm_url: 'https://billing.test/confirm/x' } } : undefined);
    expect((await change({ plan: 'family', interval: 'month', at: now() })).json()).toEqual({ changed: false, confirm_url: 'https://billing.test/confirm/x' });
    expect((await getAccountsStore().plans.get(user.id))?.plan).toBe('premium');
  });

  it('refuses moving down, yearly to monthly, a preview too old to hold, and an account with no subscription, and asks billing for no change', async () => {
    await holds('family', 'month');
    expect((await preview('premium', 'month')).json()).toMatchObject({ code: 'not_an_upgrade' });
    await holds('premium', 'year');
    expect((await preview('family', 'month')).json()).toMatchObject({ code: 'not_an_upgrade' });
    expect((await change({ plan: 'family', interval: 'year', at: now() - 3600 })).json()).toMatchObject({ code: 'preview_expired' });
    expect((await preview('family', 'week')).statusCode).toBe(400);
    await holds('premium', 'year', { status: 'canceled' });
    expect((await preview('family', 'year')).json()).toMatchObject({ code: 'no_subscription' });
    await holds('premium', 'year', { granted: true, biller: null });
    expect((await preview('family', 'year')).json()).toMatchObject({ code: 'no_subscription' });
    expect(made()).toEqual([]);
  });

  it('makes one change at a time, and checks it against the plan billing holds, so two at once do not move down (S-134)', async () => {
    await holds('essential', 'month');
    const answered = service.fetch;
    let release = () => {};
    const waiting = new Promise<void>(resolve => { release = resolve; });
    let reached = () => {};
    const started = new Promise<void>(resolve => { reached = resolve; });
    const { useBillingFetch } = await import('../billing/client.js');
    useBillingFetch(async (url, init) => { if (String(url).endsWith('/change')) { reached(); await waiting; } return answered(url, init); });
    const first = change({ plan: 'family', interval: 'year', at: now() });
    await started;
    expect((await change({ plan: 'premium', interval: 'month', at: now() })).json()).toMatchObject({ code: 'change_running' });
    release();
    expect((await first).json()).toMatchObject({ changed: true });
    // Spine's copy behind billing's (the last change's event has not come): billing's is asked before anything is charged.
    await holds('essential', 'month');
    service.hold(user.id, { plan: 'family', interval: 'year', updated_at: new Date(++stamp).toISOString() });
    expect((await change({ plan: 'premium', interval: 'month', at: now() })).json()).toMatchObject({ code: 'not_an_upgrade' });
    expect(made().map(b => b.price)).toEqual(['price_family_year']);
  });

  it('changes no plan whose last payment is owed, as kept or as billing holds it, nor one being withdrawn from, nor while billing does not answer (S-134)', async () => {
    await holds('premium', 'year', { status: 'past_due' });
    expect((await preview('family', 'year')).json()).toMatchObject({ code: 'payment_owed' });
    expect((await change({ plan: 'family', interval: 'year', at: now() })).json()).toMatchObject({ code: 'payment_owed' });
    await holds('premium', 'year');
    await getAccountsStore().plans.setWithdrawal(user.id, new Date().toISOString());
    service.of(user.id).withdrawal = true;
    expect((await change({ plan: 'family', interval: 'year', at: now() })).json()).toMatchObject({ code: 'withdrawal_open' });
    await getAccountsStore().plans.setWithdrawal(user.id, null);
    service.of(user.id).withdrawal = false;
    service.hold(user.id, { status: 'past_due', updated_at: new Date(++stamp).toISOString() });
    expect((await change({ plan: 'family', interval: 'year', at: now() })).json()).toMatchObject({ code: 'payment_owed' });
    await holds('premium', 'year');
    service.first = c => (c.method === 'GET' && c.path.includes('/customers/') ? 'down' : undefined);
    expect((await change({ plan: 'family', interval: 'year', at: now() })).json()).toMatchObject({ code: 'billing_unreachable' });
    expect(made()).toEqual([]);
  });

  it('is the account that pays: a member of a family plan is told to ask it', async () => {
    await holds('family', 'year');
    const member = await createTestUser('changes-member@spine.test');
    const at = new Date().toISOString();
    await getAccountsStore().family.invite(user.id, { id: 'inv-1', secretHash: 'h', now: at, expiresAt: new Date(Date.now() + 86400e3).toISOString() });
    expect(await getAccountsStore().family.join(member.id, 'inv-1', 'h', at, { seats: 6, cooldownDays: 30 })).toEqual({ organizer_id: user.id });
    expect((await preview('family', 'year', await loginAs(app, member.email))).json()).toMatchObject({ code: 'not_the_payer' });
  });
});
