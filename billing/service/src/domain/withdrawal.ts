import type { WithdrawalStanding } from 'billing-client/index.js';
import type { WithdrawalRecord } from '../store/port.js';
import type { BillingContext } from '../context.js';
import { paymentProvider } from '../plugins/payments/index.js';
import { reasonOf } from '../reason.js';
import { applyProviderEvent } from './events.js';

/**
 * Ends the subscription a withdrawal is from, at once: the days kept from the refund are counted to the request, so the plan stops with it and does not renew while the operator
 * pays back. True once it has ended. Only the subscription the request names is ended, never another the customer has.
 */
export async function endWithdrawnPlan(ctx: BillingContext, request: Pick<WithdrawalRecord, 'id' | 'user_id' | 'subscription_id'>): Promise<boolean> {
  const settings = ctx.settings;
  const sub = await ctx.store.billing.get(request.user_id);
  if (!settings.enabled || !sub?.subscription_id || sub.subscription_id !== request.subscription_id || sub.provider !== settings.payment.provider) return false;
  if (sub.status === 'canceled') return true;
  try {
    const provider = paymentProvider(settings.payment, ctx.app.presentation);
    const ended = await provider.endSubscription(sub.subscription_id, `withdrawal:${request.id}:end`);
    // Applied here as its message would be, so the app is told at once; the message, when it comes, says the same.
    if (ended) await applyProviderEvent(ctx, provider.id, ended);
    return true;
  } catch (err) {
    ctx.log.warn('a plan being withdrawn from could not be ended; it is tried again', { reason: reasonOf(err) });
    return false;
  }
}

/** The hourly work: the subscriptions of open requests that the payment provider could not end when they were asked for. */
export async function endWithdrawnPlans(ctx: BillingContext): Promise<void> {
  const { billing } = ctx.store;
  for (const request of await billing.withdrawals('requested', await billing.withdrawalCount('requested'))) await endWithdrawnPlan(ctx, request);
}

/** The days a buyer has to withdraw from a purchase (EU consumer law, for a digital service). */
const WITHDRAWAL_DAYS = 14;

/**
 * Whether the customer may ask to withdraw from its purchase: where the company is the seller, with a subscription that runs at the payment provider, no request open already, and
 * within fourteen days of the day this subscription was bought (`started_at`: a later plan has its own fourteen days, a renewal has none); for a subscription from before that day
 * was kept, of the customer's first payment, where the invoices record it. The operator decides each request; this only says whether to offer it.
 */
export async function withdrawalOf(ctx: BillingContext, userId: string, now = new Date()): Promise<WithdrawalStanding> {
  const { billing } = ctx.store;
  const [sub, open, first] = await Promise.all([billing.get(userId), billing.openWithdrawalOf(userId), billing.firstPaymentAt(userId)]);
  const bought = sub?.started_at ?? first;
  const until = bought ? new Date(Date.parse(bought) + WITHDRAWAL_DAYS * 86_400_000).toISOString() : null;
  const settings = ctx.settings;
  const running = settings.enabled && sub?.provider === settings.payment.provider && !!sub.subscription_id && ctx.app.plans.entitles(sub, now);
  return { allowed: !!running && !open && (until === null || Date.parse(until) > now.getTime()), until, requested: !!open };
}
