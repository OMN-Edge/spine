import { getAccountsStore } from 'spine-core/store/index.js';
import type { WithdrawalRecord } from 'spine-core/store/types.js';
import { applyProviderEvent } from 'billing-service/domain/events.js';
import { logger } from 'spine-core/logger.js';
import { plansFor } from '../plans/mapping.js';
import { loadBillingConfig } from './config.js';
import { billingProvider } from './provider.js';
import { reasonOf } from '../failure.js';
import { subscriptionEntitles } from 'spine-core/billing/plans.js';

/**
 * Ends the plan a withdrawal is from, at once: the days kept from the refund are counted to the request, so the plan stops with it and does not renew while the operator
 * pays back. True once it has ended. Only the subscription the request names is ended, never another the account has.
 */
export async function endWithdrawnPlan(request: Pick<WithdrawalRecord, 'id' | 'user_id' | 'subscription_id'>): Promise<boolean> {
  const config = loadBillingConfig();
  const sub = await getAccountsStore().billing.get(request.user_id);
  if (!config.enabled || !sub?.subscription_id || sub.subscription_id !== request.subscription_id || sub.provider !== config.provider) return false;
  if (sub.status === 'canceled') return true;
  try {
    const provider = billingProvider(config);
    const ended = await provider.endSubscription(sub.subscription_id, `withdrawal:${request.id}:end`);
    // Applied here as its message would be, so the page says so at once; the message, when it comes, says the same.
    if (ended) await applyProviderEvent(provider.id, ended, await plansFor(config));
    return true;
  } catch (err) {
    logger.warn('a plan being withdrawn from could not be ended; it is tried again', { reason: reasonOf(err) });
    return false;
  }
}

/** The hourly work: the plans of open requests that the payment provider could not end when they were asked for. */
export async function endWithdrawnPlans(): Promise<void> {
  const { billing } = getAccountsStore();
  for (const request of await billing.withdrawals('requested', await billing.withdrawalCount('requested'))) await endWithdrawnPlan(request);
}

/** The days a buyer has to withdraw from a purchase (EU consumer law, for a digital service). */
const WITHDRAWAL_DAYS = 14;

/**
 * Whether the account may ask to withdraw from its purchase: where the operator is the seller (Stripe), with a subscription that runs, no request open already, and within
 * fourteen days of the day this subscription was bought (`started_at`: a later plan has its own fourteen days, a renewal has none); for a subscription from before that day
 * was kept, of the account's first payment, where the invoices record it. The operator decides each request; this only says whether to offer the button.
 */
export async function withdrawalOf(userId: string, config: ReturnType<typeof loadBillingConfig>): Promise<{ allowed: boolean; until: string | null; requested: boolean }> {
  const store = getAccountsStore();
  const [sub, open, first] = await Promise.all([store.billing.get(userId), store.billing.openWithdrawalOf(userId), store.billing.firstPaymentAt(userId)]);
  const bought = sub?.started_at ?? first;
  const until = bought ? new Date(Date.parse(bought) + WITHDRAWAL_DAYS * 86_400_000).toISOString() : null;
  const running = config.enabled && sub?.provider === 'stripe' && !!sub.subscription_id && subscriptionEntitles(sub, new Date());
  return { allowed: !!running && !open && (until === null || Date.parse(until) > Date.now()), until, requested: !!open };
}
