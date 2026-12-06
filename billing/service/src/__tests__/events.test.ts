import { describe, expect, it } from 'vitest';
import type { BillingEvent } from 'billing-client/index.js';
import type { BillingContext } from '../context.js';
import { changesOf, subscriptionView, tellSubscription } from '../domain/events.js';
import type { SubscriptionRecord } from '../store/port.js';

const row = (over: Partial<SubscriptionRecord> = {}): SubscriptionRecord => ({
  user_id: 'cust-1', provider: 'pay', customer_id: 'c1', subscription_id: 's1', interval: 'year', plan: 'gold', status: 'active', founding: false,
  current_period_end: '2027-03-01T00:00:00.000Z', cancel_scheduled: false, updated_at: '2026-12-01T00:00:00.000Z', ...over,
});

describe('what the app is told of a subscription', () => {
  it('says what moved: started, renewed, a plan changed, a payment failed, paused, resumed, ended', () => {
    expect(changesOf(null, row())).toEqual(['started']);
    expect(changesOf(row(), row({ subscription_id: 's2' }))).toEqual(['started']);
    expect(changesOf(row(), row({ current_period_end: '2028-03-01T00:00:00.000Z' }))).toEqual(['renewed']);
    expect(changesOf(row(), row({ plan: 'platinum' }))).toEqual(['plan_changed']);
    expect(changesOf(row(), row({ status: 'past_due' }))).toEqual(['payment_failed']);
    expect(changesOf(row({ status: 'past_due' }), row({ status: 'paused' }))).toEqual(['paused']);
    expect(changesOf(row({ status: 'paused' }), row({ status: 'active' }))).toEqual(['resumed']);
    expect(changesOf(row(), row({ status: 'canceled' }))).toEqual(['ended']);
    expect(changesOf(row(), row({ cancel_scheduled: true }))).toEqual([]);
  });

  it('tells no failed payment, pause or return for a completed purchase’s message, which says nothing of them', () => {
    expect(changesOf(row({ status: 'paused', subscription_id: 'old' }), row({ status: 'active' }), false)).toEqual(['started']);
  });

  it('a renewal is not said of a purchase that still awaits the provider’s word (its end was a placeholder)', () => {
    expect(changesOf(row({ updated_at: '1970-01-01T00:00:00.000Z' }), row({ current_period_end: '2028-03-01T00:00:00.000Z' }))).toEqual([]);
  });

  it('gives the app no provider id, and says whether the operator gave the plan or who bills it', () => {
    const view = subscriptionView(row({ provider: 'operator', started_at: '2026-11-01T00:00:00.000Z' }));
    expect(view).toEqual({ plan: 'gold', status: 'active', interval: 'year', current_period_end: '2027-03-01T00:00:00.000Z', cancel_scheduled: false, started_at: '2026-11-01T00:00:00.000Z', founding: false, granted: true, biller: null, awaiting: false, updated_at: '2026-12-01T00:00:00.000Z' });
    // The provider's ids stay in billing; who bills it is said by name, for the app to show.
    expect(JSON.stringify(subscriptionView(row()))).not.toMatch(/c1|s1/);
    expect(subscriptionView(row()).biller).toBe('pay');
  });

  it('tells the subscription as the store keeps it, at the moment billing changed it, so an app keeping a copy orders words by billing’s time and not the provider’s', async () => {
    const sent: BillingEvent[] = [];
    // The store keeps the day it was bought, which the row given to it did not carry.
    const kept = row({ started_at: '2026-11-01T00:00:00.000Z', updated_at: '1970-01-01T00:00:00.000Z' });
    const ctx = { store: { billing: { get: async () => kept } }, emit: async (e: BillingEvent) => { sent.push(e); } } as unknown as BillingContext;
    const before = Date.now();
    await tellSubscription(ctx, 'cust-1', ['started'], row({ updated_at: '1970-01-01T00:00:00.000Z' }));
    expect(sent).toHaveLength(1);
    const event = sent[0]!;
    expect(event.type).toBe('subscription.changed');
    expect(event.type === 'subscription.changed' && event.data.subscription.started_at).toBe('2026-11-01T00:00:00.000Z');
    expect(event.type === 'subscription.changed' && event.data.subscription.awaiting).toBe(true);
    expect(Date.parse(event.at)).toBeGreaterThanOrEqual(before);
  });
});
