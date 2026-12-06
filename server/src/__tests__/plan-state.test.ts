import { describe, it, expect, beforeAll } from 'vitest';
import type { BillingClient, BillingEvent, Subscription, SubscriptionRow, WithdrawalRequest } from 'billing-client/index.js';
import { getAccountsStore } from 'spine-core/store/index.js';
import { buildTestApp } from './helpers/app.js';
import { createTestUser } from './helpers/seed.js';
import { onBillingEvent } from '../billing/events.js';
import { fillPlanCopies } from '../billing/fill.js';
import { EARLIER_FOUNDING_MARK, foundingHeld, subscriptionOf, withdrawalOpen } from '../billing/subscription.js';
import { standingOf } from '../plans/seat.js';

/**
 * Spine's own copy of each account's plan (`plan_state`, `billing/subscription.ts`): written from billing's `subscription.changed`, a later word replacing an earlier one and never
 * the other way; read by the plans, seats and gates in place of billing's tables; filled once from billing's list where an account has none; founding places counted from it; gone
 * with the account.
 */
const LONG_AGO = '2020-01-01T00:00:00.000Z';
const store = () => getAccountsStore();

const sub = (over: Partial<Subscription> = {}): Subscription => ({
  plan: 'premium', status: 'active', interval: 'year', current_period_end: '2099-01-01T00:00:00.000Z', cancel_scheduled: false, started_at: '2026-11-01T00:00:00.000Z',
  founding: false, granted: false, biller: 'payments-of-today', awaiting: false, updated_at: '2026-11-01T00:00:00.000Z', ...over,
});
let n = 0;
const changed = (customer: string, subscription: Subscription, at: string): BillingEvent =>
  ({ id: `ev-${++n}`, type: 'subscription.changed', at, data: { customer, subscription, changes: [] } });
const account = async (name: string) => createTestUser(`${name}-${++n}@spine.test`, { createdAt: LONG_AGO });

describe('Spine’s copy of each account’s plan', () => {
  beforeAll(async () => { await buildTestApp(); });

  it('is written from billing’s subscription.changed, and a word told earlier (repeated or late) does not replace a later one', async () => {
    const user = await account('copy');
    expect(await subscriptionOf(store(), user.id)).toBeNull();
    await onBillingEvent(changed(user.id, sub({ plan: 'family', interval: 'month' }), '2026-12-02T10:00:00.000Z'));
    expect(await subscriptionOf(store(), user.id)).toMatchObject({ plan: 'family', interval: 'month', status: 'active', kind: 'paid', biller: 'payments-of-today', started_at: '2026-11-01T00:00:00.000Z', updated_at: '2026-12-02T10:00:00.000Z' });
    // A late delivery of an older word.
    await onBillingEvent(changed(user.id, sub({ plan: 'essential' }), '2026-12-02T09:00:00.000Z'));
    expect((await subscriptionOf(store(), user.id))?.plan).toBe('family');
    // The same word again, and a later one.
    await onBillingEvent(changed(user.id, sub({ plan: 'family', interval: 'month' }), '2026-12-02T10:00:00.000Z'));
    await onBillingEvent(changed(user.id, sub({ status: 'past_due', plan: 'family', interval: 'month' }), '2026-12-02T11:00:00.000Z'));
    expect(await subscriptionOf(store(), user.id)).toMatchObject({ plan: 'family', status: 'past_due' });
    // A plan the operator gave is kept as such, with nobody billing it.
    await onBillingEvent(changed(user.id, sub({ granted: true, biller: null, cancel_scheduled: true }), '2026-12-02T12:00:00.000Z'));
    expect(await subscriptionOf(store(), user.id)).toMatchObject({ kind: 'granted', biller: null, cancel_scheduled: true });
  });

  it('is what the plans and seats read, not billing’s tables', async () => {
    const onlyBilling = await account('only-billing');
    // A row in billing's own table that Spine was never told of gives nothing.
    await store().billing.put({ user_id: onlyBilling.id, provider: 'operator', customer_id: null, subscription_id: null, interval: 'year', plan: 'premium', status: 'active', founding: false, current_period_end: '2099-01-01T00:00:00.000Z', cancel_scheduled: false, updated_at: LONG_AGO });
    expect((await standingOf(store(), onlyBilling.id, new Date()))?.entitlements.plan).toBe('free');
    // Told, it is Premium, whatever billing's table holds.
    const told = await account('told');
    await onBillingEvent(changed(told.id, sub(), new Date().toISOString()));
    expect((await standingOf(store(), told.id, new Date()))?.entitlements.plan).toBe('premium');
    expect(await store().billing.get(told.id)).toBeNull();
  });

  it('counts a founding place once, keeps it when the plan ends and when the account is deleted, and does not count again one marked before the copy', async () => {
    const before = await foundingHeld(store());
    const founder = await account('founder');
    await onBillingEvent(changed(founder.id, sub({ founding: true }), '2026-12-02T10:00:00.000Z'));
    await onBillingEvent(changed(founder.id, sub({ founding: true }), '2026-12-02T10:05:00.000Z'));
    expect(await foundingHeld(store())).toBe(before + 1);
    await onBillingEvent(changed(founder.id, sub({ founding: false, status: 'canceled' }), '2026-12-02T11:00:00.000Z'));
    expect(await foundingHeld(store())).toBe(before + 1);
    await store().users.delete(founder.id);
    expect(await foundingHeld(store())).toBe(before + 1);
    // An account that took its place before the copy (its mark in the usage counters, and the day's count): marked now, not counted twice.
    const earlier = await account('earlier-founder');
    await store().usage.aiAdd(earlier.id, EARLIER_FOUNDING_MARK, 1);
    await store().metrics.bump('founding_taken', '2026-10-01');
    await onBillingEvent(changed(earlier.id, sub({ founding: true }), '2026-12-02T10:00:00.000Z'));
    expect(await foundingHeld(store())).toBe(before + 2);
  });

  it('goes with the account', async () => {
    const user = await account('leaving');
    await onBillingEvent(changed(user.id, sub(), new Date().toISOString()));
    expect(await store().plans.get(user.id)).not.toBeNull();
    await store().users.delete(user.id);
    expect(await store().plans.get(user.id)).toBeNull();
    expect(await store().plans.withdrawalOf(user.id)).toBeNull();
  });

  it('keeps the account’s open withdrawal until billing says it is decided', async () => {
    const user = await account('withdrawing');
    await onBillingEvent(changed(user.id, sub(), new Date().toISOString()));
    await store().plans.setWithdrawal(user.id, '2026-12-03T08:00:00.000Z');
    expect(await withdrawalOpen(store(), user.id)).toEqual({ requested_at: '2026-12-03T08:00:00.000Z' });
    // A new word of the subscription leaves the request as it is.
    await onBillingEvent(changed(user.id, sub({ status: 'canceled' }), new Date().toISOString()));
    expect(await withdrawalOpen(store(), user.id)).not.toBeNull();
    await onBillingEvent({ id: `ev-${++n}`, type: 'withdrawal.decided', at: new Date().toISOString(), data: { customer: user.id, refunded_minor: 100, currency: 'EUR' } });
    expect(await withdrawalOpen(store(), user.id)).toBeNull();
  });

  it('clears a mark billing no longer holds open when a purchase would be refused on it, and keeps one it does', async () => {
    const user = await account('withdrawal-lost');
    await onBillingEvent(changed(user.id, sub(), new Date().toISOString()));
    await store().plans.setWithdrawal(user.id, '2026-12-03T08:00:00.000Z');
    const asked: string[] = [];
    // Billing still has it: the mark stays and the purchase is refused.
    expect(await withdrawalOpen(store(), user.id, { confirm: async id => { asked.push(id); return true; } })).toEqual({ requested_at: '2026-12-03T08:00:00.000Z' });
    // Its decision never reached Spine: the mark goes, and the account may buy again.
    expect(await withdrawalOpen(store(), user.id, { confirm: async id => { asked.push(id); return false; } })).toBeNull();
    expect(await store().plans.withdrawalOf(user.id)).toBeNull();
    // With no mark, billing is not asked at all.
    expect(await withdrawalOpen(store(), user.id, { confirm: async id => { asked.push(id); return false; } })).toBeNull();
    expect(asked).toEqual([user.id, user.id]);
  });
});

describe('filling the copy from billing at start-up', () => {
  beforeAll(async () => { await buildTestApp(); });

  /** Billing as its client gives it: its list of subscriptions, a page at a time, and its open withdrawals; with the pages asked for counted. */
  const billingWith = (rows: SubscriptionRow[], requests: WithdrawalRequest[] = []) => {
    const asked: Array<{ limit: number; offset: number }> = [];
    const client = {
      admin: {
        subscriptions: async (page: { limit: number; offset: number }) => { asked.push(page); return { total: rows.length, subscriptions: rows.slice(page.offset, page.offset + page.limit) }; },
        withdrawals: async (page: { limit: number; offset: number }) => ({ total: requests.length, requests: requests.slice(page.offset, page.offset + page.limit) }),
      },
    } as unknown as BillingClient;
    return { client, asked };
  };
  const row = (customer: string, subscription: Subscription): SubscriptionRow =>
    ({ customer, plan: subscription.plan, interval: subscription.interval, provider: subscription.biller ?? 'operator', status: subscription.status, founding: subscription.founding, until: subscription.current_period_end, ends: subscription.cancel_scheduled, subscription });

  it('fills every account billing has a subscription for and Spine has none of, once, page by page, and leaves a copy that exists', async () => {
    const [a, b, c, d] = await Promise.all(['fill-a', 'fill-b', 'fill-c', 'fill-d'].map(account));
    // `c` was told already, of something later than billing's list says: it stays.
    await onBillingEvent(changed(c!.id, sub({ plan: 'family' }), new Date(Date.now() + 60_000).toISOString()));
    const { client, asked } = billingWith([
      row(a!.id, sub({ plan: 'essential', interval: 'month' })), row(b!.id, sub({ granted: true, biller: null, founding: false })), row(c!.id, sub({ plan: 'essential' })),
      row('gone-account', sub()), row(d!.id, sub({ founding: true })),
    ], [{ id: 'w1', customer: a!.id, plan: 'essential', interval: 'month', requested_at: '2026-12-01T09:00:00.000Z', first_payment: null, suggested: null, earlier_refunds: 0 }]);
    const before = await foundingHeld(store());
    const counted = async () => (await store().metrics.totals('2000-01-01')).find(t => t.name === 'founding_taken')?.total ?? 0;
    const countedBefore = await counted();

    expect(await fillPlanCopies(store(), client, 2)).toBe(3);
    expect(asked).toEqual([{ limit: 2, offset: 0 }, { limit: 2, offset: 2 }, { limit: 2, offset: 4 }]);
    expect(await subscriptionOf(store(), a!.id)).toMatchObject({ plan: 'essential', interval: 'month', kind: 'paid' });
    expect(await subscriptionOf(store(), b!.id)).toMatchObject({ kind: 'granted' });
    expect((await subscriptionOf(store(), c!.id))?.plan).toBe('family');
    expect(await store().plans.get('gone-account')).toBeNull();
    expect(await withdrawalOpen(store(), a!.id)).toEqual({ requested_at: '2026-12-01T09:00:00.000Z' });
    // A founding place filled was counted when it was taken: marked, not counted again (and held either way).
    expect(await foundingHeld(store())).toBe(before + 1);
    expect(await counted()).toBe(countedBefore);

    // Again (another instance, the next start): nothing to do, and nothing changed.
    expect(await fillPlanCopies(store(), client, 2)).toBe(0);
    expect((await subscriptionOf(store(), c!.id))?.plan).toBe('family');
    // A word billing gives after the fill replaces what was filled.
    await onBillingEvent(changed(a!.id, sub({ plan: 'premium' }), new Date(Date.now() + 1000).toISOString()));
    expect((await subscriptionOf(store(), a!.id))?.plan).toBe('premium');
  });

  it('reaches billing only through its client, and fills from the client in this process too', async () => {
    const user = await account('fill-local');
    // Billing's own row, as a database from before the copy holds it; asked through the client billing runs in this process.
    await store().billing.put({ user_id: user.id, provider: 'operator', customer_id: null, subscription_id: null, interval: 'year', plan: 'family', status: 'active', founding: false, current_period_end: '2099-01-01T00:00:00.000Z', cancel_scheduled: true, updated_at: LONG_AGO });
    expect((await standingOf(store(), user.id, new Date()))?.entitlements.plan).toBe('free');
    expect(await fillPlanCopies()).toBeGreaterThanOrEqual(1);
    expect(await subscriptionOf(store(), user.id)).toMatchObject({ plan: 'family', kind: 'granted', cancel_scheduled: true });
    expect((await standingOf(store(), user.id, new Date()))?.entitlements.plan).toBe('family');
    expect(await fillPlanCopies()).toBe(0);
  });
});
