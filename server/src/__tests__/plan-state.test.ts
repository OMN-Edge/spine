import { describe, it, expect, beforeAll } from 'vitest';
import type { BillingEvent, Subscription } from '../billing/client.js';
import { getAccountsStore } from 'spine-core/store/index.js';
import { buildTestApp } from './helpers/app.js';
import { createTestUser } from './helpers/seed.js';
import { standInBilling } from './helpers/billing.js';
import { onBillingEvent } from '../billing/events.js';
import { subscriptionOf, withdrawalOpen, withdrawalOpenNow } from '../billing/subscription.js';
import { standingOf } from '../plans/seat.js';

/**
 * Spine's own copy of each account's plan (`plan_state`, `billing/subscription.ts`): written from billing's `subscription.changed`, a later word replacing an earlier one and never
 * the other way; read by the plans, seats and gates, which never ask billing; gone with the account.
 */
const LONG_AGO = '2020-01-01T00:00:00.000Z';
const store = () => getAccountsStore();

const sub = (over: Partial<Subscription> = {}): Subscription => ({
  plan: 'premium', status: 'active', interval: 'year', current_period_end: '2099-01-01T00:00:00.000Z', cancel_scheduled: false, started_at: '2026-11-01T00:00:00.000Z',
  granted: false, biller: 'payments-of-today', awaiting: false, updated_at: '2026-11-01T00:00:00.000Z', ...over,
});
let n = 0;
const changed = (customer: string, subscription: Subscription, at: string): BillingEvent =>
  ({ id: `ev-${++n}`, type: 'subscription.changed', at, data: { customer, subscription: { ...subscription, updated_at: at }, changes: [] } });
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

  it('is what the plans and seats read, with the founding price a price of Premium', async () => {
    const told = await account('told');
    expect((await standingOf(store(), told.id, new Date()))?.entitlements.plan).toBe('free');
    await onBillingEvent(changed(told.id, sub({ plan: 'founding' }), new Date().toISOString()));
    expect((await standingOf(store(), told.id, new Date()))?.entitlements.plan).toBe('premium');
    expect(await subscriptionOf(store(), told.id)).toMatchObject({ plan: 'premium', founding: true });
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
    await onBillingEvent({ id: `ev-${++n}`, type: 'withdrawal.decided', at: new Date().toISOString(), data: { customer: user.id, payment: null, bought: null, name: 'Spine Premium', refunded_minor: 100, currency: 'EUR', reason: null } });
    expect(await withdrawalOpen(store(), user.id)).toBeNull();
  });

  it('goes by what billing says now before a purchase: a mark it no longer holds open goes, one it does stays, and one never heard of is noted', async () => {
    const user = await account('withdrawal-lost');
    const service = standInBilling();
    service.hold(user.id);
    await onBillingEvent(changed(user.id, sub(), new Date().toISOString()));
    await store().plans.setWithdrawal(user.id, '2026-12-03T08:00:00.000Z');
    service.of(user.id).withdrawal = true;
    expect(await withdrawalOpenNow(store(), user.id)).toBe(true);
    expect(await withdrawalOpen(store(), user.id)).toEqual({ requested_at: '2026-12-03T08:00:00.000Z' });
    service.of(user.id).withdrawal = false;
    expect(await withdrawalOpenNow(store(), user.id)).toBe(false);
    expect(await withdrawalOpen(store(), user.id)).toBeNull();
    service.of(user.id).withdrawal = true;
    expect(await withdrawalOpenNow(store(), user.id)).toBe(true);
    expect(await withdrawalOpen(store(), user.id)).not.toBeNull();
  });
});
