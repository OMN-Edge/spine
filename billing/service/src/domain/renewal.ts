import type { SubscriptionRecord } from '../store/port.js';
import type { BillingContext, Enabled } from '../context.js';
import { paymentProvider } from '../plugins/payments/index.js';
import { reasonOf } from '../reason.js';

/**
 * What a subscription's next payment will be, for the app's page (`Customer.next_payment`): **asked of the payment provider, never worked out from the price list**, because a
 * subscription keeps the price it was bought at when the list changes, and a code can take something off more than the first payment. What the provider said is kept ten
 * minutes for a subscription as it stands (its row's `updated_at`: a change of plan, or a renewal, asks again). Where it cannot say, the answer is null and the screens name
 * the day alone rather than a guess.
 */
export interface Renewal { minor: number; currency: string }

const FRESH_MS = 10 * 60 * 1000;
/** A provider that failed is not asked again for the same subscription for a little while. */
const RETRY_MS = 30_000;
const MAX_KEPT = 5000;
const kept = new Map<string, { at: number; stamp: string; renewal: (Renewal & { at: string | null }) | null; failed: boolean }>();
/** Tests: forget what was read. */
export const resetRenewals = (): void => kept.clear();

export async function renewalOf(ctx: BillingContext, config: Enabled, sub: SubscriptionRecord | null, now = Date.now()): Promise<(Renewal & { at: string | null }) | null> {
  // Only a subscription of the active provider that goes on: one that is ending, or that the operator granted, has no payment to come.
  if (!sub?.subscription_id || sub.provider !== config.payment.provider || sub.cancel_scheduled) return null;
  const had = kept.get(sub.subscription_id);
  if (had && had.stamp === sub.updated_at && now - had.at < (had.failed ? RETRY_MS : FRESH_MS)) return had.renewal;
  let renewal: (Renewal & { at: string | null }) | null = null;
  let failed = false;
  try {
    const next = await paymentProvider(config.payment, ctx.app.presentation).nextPayment(sub.subscription_id);
    renewal = next ? { minor: next.amountMinor, currency: next.currency, at: next.at } : null;
  } catch (err) {
    failed = true;
    ctx.log.warn('a subscription’s next payment could not be read', { reason: reasonOf(err) });
  }
  if (kept.size >= MAX_KEPT) kept.clear();
  kept.set(sub.subscription_id, { at: now, stamp: sub.updated_at, renewal, failed });
  return renewal;
}
