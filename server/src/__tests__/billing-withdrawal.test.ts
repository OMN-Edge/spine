import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getAccountsStore } from 'spine-core/store/index.js';
import { buildTestApp, loginAs } from './helpers/app.js';
import { createTestUser } from './helpers/seed.js';
import { standInBilling, tell } from './helpers/billing.js';
import { resetMailer, type MailMessage } from '../mail/index.js';
import { accountEntitlements } from '../plans/entitlements.js';
import { TOPUP_PAGES, addExtraPages, closeTopup, takeBack, topupLeft, useTopup } from '../plans/addons.js';
import type { BillingEvent } from '../billing/client.js';

/** Withdrawing from a purchase within its fourteen days: on billing's page, which confirms it and ends a plan; Spine says how much of a top-up was used and takes back the rest. */
describe('withdrawing from a purchase', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  let service: ReturnType<typeof standInBilling>;
  let sent: MailMessage[];
  const saved = { ...process.env };
  const store = () => getAccountsStore();
  beforeAll(async () => { app = await buildTestApp(); });
  beforeEach(() => { service = standInBilling(); sent = []; resetMailer({ enabled: true, async send(m) { sent.push(m); } }); });
  afterEach(() => { process.env = { ...saved }; resetMailer(null); });
  /** From an address of its own each time: asking is limited by address, and these tests ask more than a person does. */
  let asks = 0;
  const post = (cookie: string, url: string, payload: Record<string, unknown> = {}) => app.inject({ method: 'POST', url, headers: { cookie }, remoteAddress: `10.78.0.${++asks}`, payload });
  const hear = async (events: BillingEvent[]) => { for (const e of events) expect((await tell(app, service, e)).statusCode).toBe(200); };
  const buyer = async (name: string, language = 'en') => {
    const user = await createTestUser(`${name}@spine.test`, { createdAt: '2020-01-01T00:00:00.000Z', language });
    service.hold(user.id);
    const cookie = await loginAs(app, user.email, user.password);
    const view = async () => (await app.inject({ method: 'GET', url: '/api/billing', headers: { cookie } })).json();
    await view();
    return {
      ...user, view,
      /** The account page as it is read when the billing service's page is closed: the service is asked anew. */
      fresh: async () => (await app.inject({ method: 'GET', url: '/api/billing?paid=1', headers: { cookie } })).json(),
      page: () => post(cookie, '/api/billing/withdrawal/page'),
      buy: () => post(cookie, '/api/billing/checkout', { interval: 'year' }),
      /** Buys 100 pages, and answers the payment. */
      topup: async () => { await post(cookie, '/api/billing/checkout', { addon: 'page_topup' }); await hear(service.pay(user.id)); return service.of(user.id).once[0]!.payment; },
      left: () => topupLeft(store(), user.id), use: (pages: number) => useTopup(store(), user.id, pages),
      mails: () => sent.filter(m => m.to === user.email),
    };
  };
  const saidOnPage = () => service.calls.filter(c => c.path.endsWith('/withdrawal/page')).at(-1)!.body;

  it('opens billing’s page in the buyer’s language, and once it is told of the withdrawal the plan has ended and no other is sold until it is paid back', async () => {
    const user = await buyer('wd-asks', 'ro');
    expect((await user.view()).withdrawal).toMatchObject({ allowed: true, requested: false });
    expect((await user.page()).json().url).toBe(`${service.origin}/withdraw/${user.id}`);
    expect(saidOnPage()).toEqual({ used: [], language: 'ro' });
    // The page being open changes nothing.
    expect((await accountEntitlements(user.id))?.plan).toBe('premium');
    await hear(service.withdraw(user.id));
    expect((await accountEntitlements(user.id))?.plan).toBe('free');
    expect(await store().plans.withdrawalOf(user.id)).not.toBeNull();
    expect((await user.view()).withdrawal).toMatchObject({ allowed: false, requested: true });
    expect((await user.buy()).json().code).toBe('withdrawal_open');
    // The confirmation is billing's mail: Spine sends none of its own.
    expect(user.mails()).toEqual([]);
    await hear([service.decided(user.id)]);
    expect(user.mails()).toHaveLength(1);
    expect(user.mails()[0]!.html).toContain('<html lang="ro">');
    expect((await user.buy()).statusCode).toBe(200);
  });

  it('has nothing to open after the fourteen days', async () => {
    const user = await buyer('wd-late');
    service.of(user.id).paidAt = new Date(Date.now() - 15 * 86_400_000).toISOString();
    expect((await user.page()).json().code).toBe('withdrawal_not_allowed');
    expect(service.calls.filter(c => c.path.endsWith('/withdrawal/page'))).toEqual([]);
  });

  it('says so when billing does not answer', async () => {
    const user = await buyer('wd-down');
    service.first = () => 'down';
    expect((await user.page()).json().code).toBe('billing_unreachable');
  });

  it('says how many pages of a top-up were used, and takes back the others once, though it is told twice and paid back after', async () => {
    const user = await buyer('wd-pages');
    const payment = await user.topup();
    expect((await user.view()).addons.page_topup.withdraw_until).toBe(service.customer(user.id).purchases[0]!.withdrawal.until);
    await user.use(40);
    expect((await user.page()).statusCode).toBe(200);
    expect(saidOnPage().used).toEqual([{ payment, used: 40, total: TOPUP_PAGES }]);
    const [asked] = service.withdraw(user.id, payment);
    await hear([asked!, { ...asked!, id: 'evt_again' }]);
    expect(await user.left()).toBe(0);
    // The plan is not what was withdrawn from.
    expect((await accountEntitlements(user.id))?.plan).toBe('premium');
    expect(await store().plans.withdrawalOf(user.id)).toBeNull();
    expect((await user.view()).addons.page_topup.withdraw_until).toBeNull();
    // Bought since, whole: paying the first back takes nothing of it.
    await user.topup();
    await hear([service.event('payment.refunded', { customer: user.id, payments: [payment], amount_minor: 1999, paid_minor: 1999, currency: 'EUR' }), service.decided(user.id, { payment, name: '100 more pages', refunded_minor: 1199 })]);
    expect(await user.left()).toBe(TOPUP_PAGES);
    expect(user.mails().at(-1)!.text).toContain('100 more pages');
    expect(user.mails().at(-1)!.text).not.toContain('Your plan has ended');
  });

  it('takes the pages used to be the oldest purchase’s, and a gift’s before any, and offers none that is used whole', async () => {
    const user = await buyer('wd-two');
    await addExtraPages(store(), user.id, 10);
    const first = await user.topup();
    const second = await user.topup();
    await user.use(30);
    await user.page();
    expect(saidOnPage().used).toEqual([{ payment: second, used: 0, total: TOPUP_PAGES }, { payment: first, used: 20, total: TOPUP_PAGES }]);
    await hear(service.withdraw(user.id, first));
    expect(await user.left()).toBe(TOPUP_PAGES);
    await user.use(TOPUP_PAGES);
    expect((await user.view()).addons.page_topup.withdraw_until).toBeNull();
  });

  it('tells billing what was used where the buyer withdrew without Spine’s page, and is told again where billing could not be reached', async () => {
    const user = await buyer('wd-elsewhere');
    const payment = await user.topup();
    await user.use(25);
    const [asked] = service.withdraw(user.id, payment);
    service.first = c => (c.path.endsWith('/used') ? 'down' : undefined);
    expect((await tell(app, service, asked!)).statusCode).toBe(500);
    expect(await user.left()).toBe(75);
    service.first = null;
    await hear([asked!]);
    expect(service.of(user.id).once[0]!.used).toEqual({ used: 25, total: TOPUP_PAGES });
    expect(await user.left()).toBe(0);
  });

  it('keeps to what the buyer was shown when more pages were read since, and tells the operator', async () => {
    process.env.SPINE_ALERT_EMAIL = 'desk@spine.test';
    const user = await buyer('wd-read-on');
    const payment = await user.topup();
    await user.page();
    await user.use(60);
    await hear(service.withdraw(user.id, payment));
    expect(service.of(user.id).once[0]!.used).toEqual({ used: 0, total: TOPUP_PAGES });
    expect(await user.left()).toBe(0);
    expect(sent.find(m => m.to === 'desk@spine.test')!.text).toContain('60 of its 100 pages are used, and the sum to pay back was shown for 0');
  });

  it('says a top-up used whole too, so that a lower use said before does not stand', async () => {
    const user = await buyer('wd-whole');
    const payment = await user.topup();
    await user.use(40);
    await user.page();
    await user.use(60);
    // The plan is still in its days, so the page opens: for the plan alone.
    expect((await user.page()).statusCode).toBe(200);
    expect(saidOnPage().used).toEqual([{ payment, used: TOPUP_PAGES, total: TOPUP_PAGES }]);
    expect(service.customer(user.id).purchases[0]!.withdrawal.allowed).toBe(false);
    // With no plan to withdraw from, no page opens and the use is said all the same.
    const other = await buyer('wd-whole-alone');
    const own = await other.topup();
    service.of(other.id).paidAt = new Date(Date.now() - 15 * 86_400_000).toISOString();
    await other.use(TOPUP_PAGES);
    expect((await other.page()).json().code).toBe('withdrawal_not_allowed');
    expect(service.of(other.id).once[0]).toMatchObject({ payment: own, used: { used: TOPUP_PAGES, total: TOPUP_PAGES } });
  });

  it('makes up for a withdrawal it was never told of: no other plan is sold, and the account page takes the pages back', async () => {
    const user = await buyer('wd-untold');
    const payment = await user.topup();
    service.withdraw(user.id, payment);
    service.withdraw(user.id);
    await store().plans.put(user.id, { ...(await store().plans.get(user.id))!, status: 'canceled', current_period_end: new Date().toISOString() }, new Date(Date.now() + 1000).toISOString());
    expect((await user.buy()).json().code).toBe('withdrawal_open');
    expect(await store().plans.withdrawalOf(user.id)).not.toBeNull();
    expect(await user.left()).toBe(TOPUP_PAGES);
    expect((await user.fresh()).addons.page_topup.pages_left).toBe(0);
    expect(service.of(user.id).once[0]!.used).toEqual({ used: 0, total: TOPUP_PAGES });
  });

  it('keeps no request open that was decided before Spine was told it was made', async () => {
    const user = await buyer('wd-order');
    const asked = service.withdraw(user.id);
    await hear([service.decided(user.id)]);
    await hear(asked);
    expect(await store().plans.withdrawalOf(user.id)).toBeNull();
  });

  it('takes nothing of another purchase when a refund of the one withdrawn from comes first, and does not take pages paid back for pages read', async () => {
    process.env.SPINE_ALERT_EMAIL = 'desk@spine.test';
    const user = await buyer('wd-refund-first');
    const first = await user.topup();
    await user.use(40);
    await user.page();
    const asked = service.withdraw(user.id, first);
    await hear([service.event('payment.refunded', { customer: user.id, payments: [first], amount_minor: 1199, paid_minor: 1999, currency: 'EUR' })]);
    const second = await user.topup();
    await hear(asked);
    expect(await user.left()).toBe(TOPUP_PAGES);
    expect(sent.filter(m => m.to === 'desk@spine.test')).toEqual([]);
    // The count is made where the pages are taken: a refund told just before leaves nothing of it to take.
    const third = await user.topup();
    await takeBack(store(), user.id, second, 'r-1', 1999, 1999);
    expect(await closeTopup(store(), user.id, second, [third, second, first])).toBe(true);
    expect(await user.left()).toBe(TOPUP_PAGES);
  });

  it('gives nothing for a top-up withdrawn from before Spine was told it was paid', async () => {
    const user = await buyer('wd-first');
    await user.topup();
    const before = await user.left();
    await post(await loginAs(app, user.email, user.password), '/api/billing/checkout', { addon: 'page_topup' });
    const paid = service.pay(user.id);
    await hear(service.withdraw(user.id, service.of(user.id).once[0]!.payment));
    await hear(paid);
    expect(await user.left()).toBe(before);
  });

  it('mails what was paid back, or that it was, or that nothing was left', async () => {
    const user = await buyer('wd-says');
    const last = async (over: Parameters<typeof service.decided>[1]) => { await hear([service.decided(user.id, over)]); return user.mails().at(-1)!.text; };
    expect(await last({ refunded_minor: 4886 })).toContain('€48.86');
    const unknown = await last({ refunded_minor: null, currency: null });
    expect(unknown).toContain('We refunded you to the card');
    expect(unknown).not.toMatch(/null|NaN|€/);
    expect(await last({ refunded_minor: 0, reason: 'given' })).toContain('Nothing was left to pay back');
  });
});
