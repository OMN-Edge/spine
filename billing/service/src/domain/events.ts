import type { Subscription, SubscriptionChange } from 'billing-client/index.js';
import { day, eventOf, type BillingContext, type PlanMapping } from '../context.js';
import type { SubscriptionRecord } from '../store/port.js';
import type { ProviderEvent, ProviderId } from '../plugins/payments/provider.js';
import { productOfPrice } from './products.js';

/** How long a purchase counts before the provider's own subscription message arrives to say what was bought (it follows within seconds). */
const PLACEHOLDER_MS = 3 * 24 * 3600e3;
/** The placeholder is older than any message, so the subscription message that replaces it is never taken for a stale one. */
const BEFORE_ANY_MESSAGE = '1970-01-01T00:00:00.000Z';
/** Whether a row is still the one a completed purchase left: its end is the placeholder's, not a day the provider said, so no screen names it as the renewal. */
export const awaitsProvider = (record: { updated_at: string }): boolean => record.updated_at === BEFORE_ANY_MESSAGE;
/** When a row that still awaits the provider was written: its placeholder end, less the time it was given. Null for a row the provider has spoken of. */
export const awaitedSince = (record: { updated_at: string; current_period_end: string | null }): number | null =>
  awaitsProvider(record) && record.current_period_end ? Date.parse(record.current_period_end) - PLACEHOLDER_MS : null;

/** A subscription as the app is told of it (`billing-client`): nothing of the provider's ids. */
export function subscriptionView(r: SubscriptionRecord): Subscription {
  return {
    plan: r.plan, status: r.status, interval: r.interval, current_period_end: r.current_period_end, cancel_scheduled: r.cancel_scheduled, started_at: r.started_at ?? null,
    founding: r.founding, granted: r.provider === 'operator', biller: r.provider === 'operator' ? null : r.provider, awaiting: awaitsProvider(r), updated_at: r.updated_at,
  };
}

/**
 * What moved between the row before and the row after, as the event tells it. `statuses` is false for a completed purchase's message, which says nothing of a payment that failed or
 * came back (the subscription's own message does).
 */
export function changesOf(previous: SubscriptionRecord | null, next: SubscriptionRecord, statuses = true): SubscriptionChange[] {
  const out: SubscriptionChange[] = [];
  const same = !!previous && previous.subscription_id === next.subscription_id;
  if (!same && next.status !== 'canceled') out.push('started');
  if (same && previous) {
    if (previous.plan !== next.plan || previous.interval !== next.interval) out.push('plan_changed');
    if (!awaitsProvider(previous) && previous.current_period_end && next.current_period_end && next.current_period_end > previous.current_period_end) out.push('renewed');
  }
  if (!statuses) return out;
  const was = previous?.status ?? null;
  if (was === next.status) return out;
  if (next.status === 'past_due' && (was === 'active' || was === 'trialing')) out.push('payment_failed');
  if (next.status === 'paused') out.push('paused');
  if (was === 'paused' && (next.status === 'active' || next.status === 'trialing')) out.push('resumed');
  if (next.status === 'canceled') out.push('ended');
  return out;
}

export type Outcome = 'applied' | 'ignored' | 'unresolved';

type SubscriptionEvent = Extract<ProviderEvent, { kind: 'subscription' }>;

/** The app's products of a message's prices: every price the catalog has ever sent is known by its product, so one since replaced is still what it was bought as. */
export async function productsOf(ctx: Pick<BillingContext, 'store'>, provider: string, priceIds: string[]): Promise<string[]> {
  if (priceIds.length === 0) return [];
  const productOf = await productOfPrice(ctx.store, provider);
  return priceIds.map(id => productOf.get(id)).filter((p): p is string => !!p);
}

/** The customer's row after a subscription message. Fields the message lacks keep what was known. */
function afterSubscription(previous: SubscriptionRecord | null, userId: string, provider: ProviderId, event: SubscriptionEvent, products: string[], plans: PlanMapping, now: string): SubscriptionRecord {
  return {
    user_id: userId,
    provider,
    customer_id: event.customerId ?? previous?.customer_id ?? null,
    subscription_id: event.subscriptionId ?? previous?.subscription_id ?? null,
    interval: event.interval ?? previous?.interval ?? null,
    // Which plan is what the prices on the subscription say; a message that lists none keeps what was known.
    plan: event.priceIds.length > 0 || !previous ? plans.planOf(products) : previous.plan,
    status: event.status ?? previous?.status ?? 'active',
    // The capped price is a price on the subscription: it ends when the subscription moves to another. A message that names no price keeps what was known.
    founding: event.priceIds.length > 0 ? plans.capped(products) : previous?.founding === true,
    current_period_end: event.periodEnd ?? previous?.current_period_end ?? null,
    cancel_scheduled: event.cancelScheduled,
    updated_at: now,
  };
}

/**
 * A customer that already has a plan was given a different subscription (two checkouts paid, say): the new one replaces the row, and the first may go on billing with nothing to
 * say so. It is logged and counted, so the operator can refund and cancel one; nothing here decides which.
 */
async function noteSecondSubscription(ctx: BillingContext, previous: SubscriptionRecord | null, provider: ProviderId, subscriptionId: string | null, now: string): Promise<void> {
  if (!previous || !previous.subscription_id || !subscriptionId || previous.subscription_id === subscriptionId) return;
  if (previous.provider !== provider || !ctx.app.plans.entitles(previous, new Date(now))) return;
  ctx.log.warn('a customer that has a plan was given a second subscription', { provider, first: previous.subscription_id, second: subscriptionId });
  await ctx.store.metrics.bump('second_subscription', day());
}

/**
 * Writes the row and tells the app what its subscription is now: the row as the store keeps it (the day it was bought is the store's to keep), at the moment it was written, so an
 * app that keeps a copy takes the latest word billing gave and not the provider's own time, which a purchase's placeholder and a late message do not follow.
 */
async function keep(ctx: BillingContext, previous: SubscriptionRecord | null, next: SubscriptionRecord, statuses: boolean): Promise<void> {
  await ctx.store.billing.put(next);
  await tellSubscription(ctx, next.user_id, changesOf(previous, next, statuses), next);
}

/** Tells the app of the customer's subscription as the store now holds it (`next` where it cannot be read back). */
export async function tellSubscription(ctx: BillingContext, customer: string, changes: SubscriptionChange[], next: SubscriptionRecord): Promise<void> {
  const stored = (await ctx.store.billing.get(customer)) ?? next;
  await ctx.emit(eventOf('subscription.changed', { customer, subscription: subscriptionView(stored), changes }));
}

/**
 * Applies what a provider said to the customer it is about: who it is for, whether it is news, and the row it leaves; the app is told by `subscription.changed` (and, for a purchase
 * completed, `payment.succeeded`). What a payment bought once is not applied here (`api/webhook.ts` tells the app of it).
 */
export async function applyProviderEvent(ctx: BillingContext, provider: ProviderId, event: ProviderEvent): Promise<Outcome> {
  // A refund changes no plan (the invoices are reversed by the queue, `queue.ts`).
  if (event.kind === 'ignored' || event.kind === 'refund' || event.kind === 'dispute') return 'ignored';
  const isSubscription = event.kind === 'subscription';
  const { store, app: { plans } } = ctx;
  // Who it is for: the customer the app put in the purchase, or the one this subscription or provider's customer was already linked to.
  let userId = event.userId;
  if (!userId && event.subscriptionId) userId = (await store.billing.findBySubscription(event.subscriptionId))?.user_id ?? null;
  if (!userId && event.customerId) userId = (await store.billing.findByCustomer(event.customerId))?.user_id ?? null;
  if (!userId) return isSubscription ? 'unresolved' : 'ignored';
  if (!(await store.customers.exists(userId))) {
    // The customer is gone. One that goes on charging has nobody left who could cancel it.
    if (isSubscription && !event.cancelScheduled && event.status !== 'canceled' && event.status !== 'paused') {
      await ctx.alert('a subscription of a deleted account goes on', [`Subscription ${event.subscriptionId} names the account ${userId}, which is gone, and it still renews.`, 'Cancel it at the payment provider, and pay back what was charged after the account was deleted.']);
    }
    return 'ignored';
  }

  const previous = await store.billing.get(userId);
  const at = event.at ?? new Date().toISOString();
  // A message older than what is known (they can arrive out of order) says nothing new.
  if (previous && previous.updated_at > at) return 'ignored';
  const products = await productsOf(ctx, provider, event.priceIds);

  if (event.kind === 'subscription') {
    const next = afterSubscription(previous, userId, provider, event, products, plans, at);
    // An earlier subscription that ended or gives nothing, told after the customer has moved to another, says nothing about the one it has now, and must not take its plan away.
    if (previous?.subscription_id && event.subscriptionId && previous.subscription_id !== event.subscriptionId
      && (event.status === 'canceled' || (plans.entitles(previous, new Date(at)) && !plans.entitles(next, new Date(at))))) return 'ignored';
    await noteSecondSubscription(ctx, previous, provider, event.subscriptionId, at);
    await keep(ctx, previous, next, true);
    return 'applied';
  }
  // A purchase completed: link the customer to the provider's customer and subscription at once, with a short placeholder end that the subscription message replaces, so a
  // message that is lost cannot leave a plan with no end.
  const subscriptionId = event.subscriptionId;
  if (!subscriptionId) return 'ignored';
  const next: SubscriptionRecord = previous && previous.subscription_id === subscriptionId
    ? { ...previous, customer_id: previous.customer_id ?? event.customerId ?? null } // a renewal says nothing the subscription messages do not
    : {
        user_id: userId, provider, customer_id: event.customerId ?? null, subscription_id: subscriptionId, interval: previous?.interval ?? null, plan: plans.planOf(products),
        status: 'active', founding: plans.capped(products), current_period_end: new Date(Date.parse(at) + PLACEHOLDER_MS).toISOString(),
        cancel_scheduled: false, updated_at: BEFORE_ANY_MESSAGE, started_at: at,
      };
  await noteSecondSubscription(ctx, previous, provider, subscriptionId, at);
  await keep(ctx, previous, next, false);
  await ctx.emit(eventOf('payment.succeeded', { customer: userId, payment: event.saleRef ?? event.transactionId ?? event.id, bought: { kind: 'plan', plan: next.plan } }, at));
  return 'applied';
}
