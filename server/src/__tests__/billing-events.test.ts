import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAccountsStore } from 'spine-core/store/index.js';
import { buildTestApp, loginAs } from './helpers/app.js';
import { createTestUser } from './helpers/seed.js';
import { standInBilling, tell } from './helpers/billing.js';
import { MailRefusedError, resetMailer, type MailMessage } from '../mail/index.js';
import { accountEntitlements } from '../plans/entitlements.js';
import { REWARD_PAGES, rewardDue, rewardsOnTheWay } from '../plans/invitations.js';
import { topupLeft } from '../plans/addons.js';
import { forgetOldEvents } from '../billing/receive.js';
import type { SubscriptionChange } from '../billing/client.js';

const LONG_AGO = '2020-01-01T00:00:00.000Z';

/** What billing tells Spine (`POST /api/billing/events`): who may, what is done once, what is asked for again, and what each event changes. */
describe('billing’s events', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  let service: ReturnType<typeof standInBilling>;
  let sent: MailMessage[];
  const saved = { ...process.env };
  const store = () => getAccountsStore();
  beforeAll(async () => { app = await buildTestApp(); });
  beforeEach(() => { service = standInBilling(); sent = []; resetMailer({ enabled: true, async send(m) { sent.push(m); } }); });
  afterEach(() => { process.env = { ...saved }; resetMailer(null); vi.restoreAllMocks(); });
  const account = (name: string, language?: string) => createTestUser(`${name}@spine.test`, { createdAt: LONG_AGO, ...(language ? { language } : {}) });
  const changed = (user: string, changes: SubscriptionChange[] = []) => tell(app, service, service.changed(user, changes));
  const topup = (user: string, id?: string) => service.event('payment.succeeded', { customer: user, payment: `pay_${id ?? user}`, bought: { kind: 'addon', addon: 'page_topup', quantity: 1 } }, id ? { id } : {});

  it('are refused unless signed with the app’s secret, in time, over the exact body, and change nothing then', async () => {
    const user = await account('ev-signed');
    service.hold(user.id);
    const event = service.changed(user.id, ['started']);
    const { body, headers } = service.posted(event);
    const post = (h: Record<string, string>, payload = body) => app.inject({ method: 'POST', url: '/api/billing/events', headers: { 'content-type': 'application/json', ...h }, payload });
    expect((await post({})).statusCode).toBe(400);
    expect((await tell(app, service, event, { secret: 'another-secret' })).statusCode).toBe(400);
    expect((await tell(app, service, event, { at: Date.now() - 6 * 60_000 })).statusCode).toBe(400);
    expect((await post(headers, body.replace('premium', 'family'))).statusCode).toBe(400);
    expect((await post(headers, ` ${body}`)).statusCode).toBe(400);
    expect(await store().plans.get(user.id)).toBeNull();
    expect((await post(headers)).json()).toEqual({ ok: true });
    expect((await store().plans.get(user.id))?.plan).toBe('premium');
  });

  it('need no session and no origin: the signature is what says who sends them', async () => {
    const user = await account('ev-origin');
    service.hold(user.id);
    const { body, headers } = service.posted(service.changed(user.id, []));
    expect((await app.inject({ method: 'POST', url: '/api/billing/events', headers: { ...headers, origin: 'https://elsewhere.example', 'sec-fetch-site': 'cross-site' }, payload: body })).statusCode).toBe(200);
  });

  it('are applied once: one told again says so, and two deliveries at once give one purchase', async () => {
    const user = await account('ev-once');
    const event = topup(user.id, 'evt_once');
    const answers = await Promise.all([tell(app, service, event), tell(app, service, event), tell(app, service, event)]);
    // One applies it; the others find it applied, or being applied, and come again.
    for (const a of answers) expect([200, 503]).toContain(a.statusCode);
    expect(answers.filter(a => a.statusCode === 200 && !a.json().repeated)).toHaveLength(1);
    expect((await tell(app, service, event)).json()).toEqual({ ok: true, repeated: true });
    expect(await topupLeft(store(), user.id)).toBe(100);
  });

  it('are asked for again when they could not be applied, and applied then', async () => {
    const user = await account('ev-again');
    const event = topup(user.id, 'evt_again');
    const failing = vi.spyOn(store().metrics, 'bump').mockRejectedValueOnce(new Error('the database is busy'));
    expect((await tell(app, service, event)).statusCode).toBe(500);
    expect(failing).toHaveBeenCalled();
    expect((await tell(app, service, event)).json()).toEqual({ ok: true });
    expect(await topupLeft(store(), user.id)).toBe(100);
  });

  it('count a payment for the operator’s numbers, a plan’s and a top-up’s, once each, and the payment page opened before it', async () => {
    const counts = async (): Promise<Record<string, number>> => Object.fromEntries((await store().metrics.totals('2000-01-01')).map(r => [r.name, r.total]));
    const before = await counts();
    const user = await account('ev-counted');
    const cookie = await loginAs(app, user.email, user.password);
    expect((await app.inject({ method: 'POST', url: '/api/billing/checkout', headers: { cookie }, remoteAddress: '198.51.100.77', payload: { plan: 'premium', interval: 'year' } })).statusCode).toBe(200);
    const events = service.pay(user.id);
    for (const event of [...events, ...events]) await tell(app, service, event);
    await tell(app, service, topup(user.id, 'evt_counted'));
    const after = await counts();
    expect((after.checkout_started ?? 0) - (before.checkout_started ?? 0)).toBe(1);
    expect((after.paid_event ?? 0) - (before.paid_event ?? 0)).toBe(2);
    expect((after.addon_page_topup ?? 0) - (before.addon_page_topup ?? 0)).toBe(1);
  });

  it('of a kind Spine has no use for, or about an account that is gone, are taken and change nothing', async () => {
    expect((await tell(app, service, { id: 'evt_link', type: 'link.paid', at: new Date().toISOString(), data: { link: 'lnk_1' } } as never)).statusCode).toBe(200);
    service.hold('gone-account');
    expect((await changed('gone-account', ['started'])).statusCode).toBe(200);
    expect(await store().plans.get('gone-account')).toBeNull();
    expect((await tell(app, service, topup('gone-account'))).statusCode).toBe(200);
    expect(await store().usage.aiUsed('gone-account', 'once:topup:granted')).toBe(0);
  });

  it('forget their ids after ninety days', async () => {
    const user = await account('ev-old');
    await tell(app, service, topup(user.id, 'evt_old'));
    await forgetOldEvents(Date.now() + 89 * 86_400_000);
    expect(await store().billingEvents.seen('evt_old')).toBe(true);
    await forgetOldEvents(Date.now() + 91 * 86_400_000);
    expect(await store().billingEvents.seen('evt_old')).toBe(false);
  });

  it('give the account its plan, keep it to the end of what was paid when it is stopped, and take it when it ends', async () => {
    const user = await account('ev-plan');
    service.hold(user.id, { plan: 'family', interval: 'month' });
    await changed(user.id, ['started']);
    expect(await accountEntitlements(user.id)).toMatchObject({ plan: 'family', profiles: 6, delegation: true });
    service.hold(user.id, { plan: 'family', interval: 'month', cancel_scheduled: true, updated_at: new Date(Date.now() + 1000).toISOString() });
    await changed(user.id, []);
    expect((await accountEntitlements(user.id))?.plan).toBe('family');
    // An older word that comes late does not undo it.
    service.hold(user.id, { plan: 'essential', updated_at: new Date(Date.now() - 60_000).toISOString() });
    await changed(user.id, []);
    expect(await store().plans.get(user.id)).toMatchObject({ plan: 'family', cancel_scheduled: true });
    service.hold(user.id, { plan: 'family', status: 'canceled', current_period_end: new Date().toISOString(), updated_at: new Date(Date.now() + 2000).toISOString() });
    await changed(user.id, ['ended'] as never);
    expect((await accountEntitlements(user.id))?.plan).toBe('free');
  });

  it('that say how an account stood before are followed by nothing: no mail and no reward, whatever order they come in', async () => {
    const inviter = await account('late-inviter');
    const user = await account('late-word');
    await store().invitations.record(user.id, inviter.id, new Date().toISOString());
    const at = (ms: number) => new Date(Date.now() + ms).toISOString();
    service.hold(user.id, { updated_at: at(-60_000) });
    const started = service.changed(user.id, ['started']);
    service.hold(user.id, { status: 'paused', updated_at: at(-30_000) });
    const paused = service.changed(user.id, ['paused']);
    service.hold(user.id, { status: 'canceled', current_period_end: at(-1_000), updated_at: at(0) });
    const ended = service.changed(user.id, ['ended'] as never);
    for (const event of [ended, paused, started]) expect((await tell(app, service, event)).statusCode).toBe(200);
    expect(sent).toEqual([]);
    expect(await store().plans.get(user.id)).toMatchObject({ status: 'canceled' });
    expect(await rewardsOnTheWay(store(), inviter.id)).toEqual([]);
  });

  it('that failed half way finish when they are sent again, though the copy was written the first time', async () => {
    const user = await account('half-way');
    service.hold(user.id, { status: 'paused' });
    const event = service.changed(user.id, ['paused']);
    // The copy is kept, and the step after it fails: the person is looked for a second time, for the mail.
    const find = store().users.findById.bind(store().users);
    let looked = 0;
    const broken = vi.spyOn(store().users, 'findById').mockImplementation(async id => { if (id === user.id && ++looked === 2) throw new Error('the database went away'); return find(id); });
    expect((await tell(app, service, event)).statusCode).toBe(500);
    broken.mockRestore();
    expect(await store().plans.get(user.id)).toMatchObject({ status: 'paused' });
    expect(sent).toEqual([]);
    expect((await tell(app, service, event)).json()).toEqual({ ok: true });
    expect(sent).toHaveLength(1);
  });

  it('about an invoice are taken when its mail is refused for good, and come again when it only could not go now', async () => {
    const user = await account('ev-refused');
    const made = () => service.event('invoice.made', { customer: user.id, number: 'TST-8', credit: false, reason: 'renewal', what: 'Spine Premium', total_minor: 4900, currency: 'EUR', next_payment: null, after_withdrawal: false });
    resetMailer({ enabled: true, async send() { throw new MailRefusedError('Brevo refused the message (invalid_parameter)'); } });
    expect((await tell(app, service, made())).statusCode).toBe(200);
    resetMailer({ enabled: true, async send() { throw new Error('Brevo rejected the message with status 503'); } });
    expect((await tell(app, service, made())).statusCode).toBe(500);
  });

  it('give nothing for a product Spine has no plan for', async () => {
    const user = await account('ev-unknown');
    service.hold(user.id, { plan: 'toString' });
    expect((await changed(user.id, ['started'])).statusCode).toBe(200);
    expect((await accountEntitlements(user.id))?.plan).toBe('free');
  });

  it('mail one message for one payment: the invoice in the person’s language, a paused plan, and nothing for what billing’s own reminders say', async () => {
    const user = await account('ev-mail', 'ro');
    service.checkouts.push({ id: 'm1', ref: user.id, price: service.priceId('premium', 'year'), addon: null, email: user.email, language: 'ro', top: false });
    for (const event of service.pay(user.id)) await tell(app, service, event);
    expect(sent.filter(m => m.to === user.email)).toHaveLength(1);
    expect(sent[0]!.text).toContain('49,00');
    sent = [];
    for (const change of ['payment_failed', 'resumed', 'renewed'] as never[]) await changed(user.id, [change]);
    expect(sent).toEqual([]);
    await changed(user.id, ['paused']);
    expect(sent).toHaveLength(1);
    // Off for the invoices: the operator has billing mail them.
    sent = [];
    process.env.SPINE_INVOICING_MAIL = 'off';
    const made = { customer: user.id, number: 'TST-9', credit: false, reason: 'renewal' as const, what: 'Spine Premium', total_minor: 4900, currency: 'EUR', next_payment: null, after_withdrawal: false };
    await tell(app, service, service.event('invoice.made', made));
    expect(sent).toEqual([]);
    delete process.env.SPINE_INVOICING_MAIL;
    // A withdrawal paid back is told by its own mail, and its credit note by none.
    await store().plans.setWithdrawal(user.id, new Date().toISOString());
    await tell(app, service, service.event('withdrawal.decided', { customer: user.id, refunded_minor: 4900, currency: 'EUR' }));
    await tell(app, service, service.event('invoice.made', { ...made, credit: true, after_withdrawal: true }));
    expect(sent).toHaveLength(1);
    expect(await store().plans.withdrawalOf(user.id)).toBeNull();
  });

  it('reward whoever invited an account two weeks after it first has a plan, if it still has it, once, and not for a top-up or a plan it was given', async () => {
    const inviter = await account('reward-inviter');
    const buyer = await account('reward-buyer');
    await store().invitations.record(buyer.id, inviter.id, new Date().toISOString());
    const waiting = async (u: { email: string; password: string }) => (await app.inject({ method: 'GET', url: '/api/billing', headers: { cookie: await loginAs(app, u.email, u.password) } })).json().invite;
    await tell(app, service, topup(buyer.id));
    service.hold(buyer.id, { granted: true, biller: null });
    await changed(buyer.id, ['started']);
    expect((await waiting(inviter)).on_the_way).toEqual([]);
    service.hold(buyer.id, { updated_at: new Date(Date.now() + 1000).toISOString() });
    await changed(buyer.id, ['started']);
    // Not at once: a purchase can be withdrawn in its fourteen days (S-79). The inviter is told the day it arrives, and nothing of who bought.
    expect(await topupLeft(store(), inviter.id)).toBe(0);
    const told = await waiting(inviter);
    expect(told.on_the_way).toHaveLength(1);
    expect(Math.abs(new Date(told.on_the_way[0]).getTime() - (Date.now() + 14 * 86_400_000))).toBeLessThan(60_000);
    expect(JSON.stringify(told)).not.toContain(buyer.id);
    expect(await rewardDue(store(), new Date(Date.now() + 13 * 86_400_000))).toBe(0);
    expect(await rewardDue(store(), new Date(Date.now() + 15 * 86_400_000))).toBe(1);
    expect(await topupLeft(store(), inviter.id)).toBe(REWARD_PAGES);
    await changed(buyer.id, ['renewed'] as never);
    expect(await rewardDue(store(), new Date(Date.now() + 30 * 86_400_000))).toBe(0);
    // A purchase withdrawn in its fourteen days rewards nobody.
    const other = await account('reward-inviter-2');
    const withdrawn = await account('reward-withdrawn');
    await store().invitations.record(withdrawn.id, other.id, new Date().toISOString());
    service.hold(withdrawn.id);
    await changed(withdrawn.id, ['started']);
    service.hold(withdrawn.id, { status: 'canceled', updated_at: new Date(Date.now() + 1000).toISOString() });
    await changed(withdrawn.id, []);
    expect((await waiting(other)).on_the_way).toEqual([]);
    expect(await rewardDue(store(), new Date(Date.now() + 15 * 86_400_000))).toBe(0);
    expect(await topupLeft(store(), other.id)).toBe(0);
  });
});
