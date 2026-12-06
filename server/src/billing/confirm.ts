import type { AccountsStore, SubscriptionRecord } from 'spine-core/store/types.js';
import { logger } from 'spine-core/logger.js';
import { applyProviderEvent, awaitedSince, type Outcome } from 'billing-service/domain/events.js';
import { plansFor } from '../plans/mapping.js';
import { billingProvider, type Enabled } from './provider.js';
import { alertOperator } from './invoicing/alert.js';
import { reasonOf } from '../failure.js';

/**
 * A subscription whose provider's message has not come, asked of the provider instead. The provider tells the server by signed messages and sends one again for some
 * three days when it is not taken; one that never comes would leave a paid plan on the end a purchase was given for the meantime (three days), or a renewed one on the
 * period that has passed, and either ends the plan though it was paid. So the server asks for the subscription as the provider holds it and applies the answer as the
 * message (`readSubscription`, dated when it was read, so a message older than it that comes later is ignored):
 *
 * - after a purchase, half a minute on, while the page after paying or the account page asks for the plan (`routes/billing.ts`), so the renewal's day appears there;
 * - every hour (`jobs.ts`), for a purchase still waiting and for a subscription whose period ended an hour ago with no word of the next.
 *
 * A subscription is asked about at most once a minute. A purchase still waiting after a day is told to the operator, once: its account and subscription, never a buyer.
 */
export const ASK_AFTER_MS = 30_000;
const EVERY_MS = 60_000;
const LATE_MS = 3600e3;
const ALERT_AFTER_MS = 24 * 3600e3;
const MAX_KEPT = 5000;
const asked = new Map<string, number>();
/** Tests: forget when each subscription was asked about. */
export const resetConfirmations = (): void => asked.clear();

/** Why a subscription needs the provider's word now: a purchase it has not confirmed, or a period that ended with no word of the next. */
export function awaitingWord(config: Enabled, sub: SubscriptionRecord, now: number): 'purchase' | 'period' | null {
  if (!sub.subscription_id || sub.provider !== config.provider || sub.status === 'canceled') return null;
  const since = awaitedSince(sub);
  if (since !== null) return now - since >= ASK_AFTER_MS ? 'purchase' : null;
  const end = sub.current_period_end ? Date.parse(sub.current_period_end) : NaN;
  return now - end >= LATE_MS ? 'period' : null;
}

/** Asks the provider for the subscription and applies what it says. Null where it was not asked (asked a moment ago) or could not answer. */
export async function confirmSubscription(config: Enabled, sub: SubscriptionRecord, now = Date.now()): Promise<Outcome | null> {
  const id = sub.subscription_id;
  if (!id || now - (asked.get(id) ?? -Infinity) < EVERY_MS) return null;
  if (asked.size >= MAX_KEPT) asked.clear();
  asked.set(id, now);
  try {
    const provider = billingProvider(config);
    const event = await provider.readSubscription(id);
    if (!event) { logger.warn('the payment provider has no such subscription', { account: sub.user_id }); return null; }
    return await applyProviderEvent(provider.id, event, await plansFor(config));
  } catch (err) {
    logger.warn('a subscription could not be read from the payment provider', { account: sub.user_id, reason: reasonOf(err) });
    return null;
  }
}

/** The hourly pass: every subscription that awaits the provider's word is asked about; a purchase still unconfirmed after a day is told to the operator. Answers how many changed. */
export async function confirmWaiting(store: AccountsStore, config: Enabled, now = Date.now()): Promise<number> {
  let changed = 0;
  const total = await store.billing.subscriptionCount();
  for (let offset = 0; offset < total; offset += 500) {
    for (const sub of await store.billing.subscriptions(500, offset)) {
      if (!awaitingWord(config, sub, now)) continue;
      if ((await confirmSubscription(config, sub, now)) === 'applied') { changed++; continue; }
      const since = awaitedSince((await store.billing.get(sub.user_id)) ?? sub);
      const mark = `alerted:unconfirmed:${sub.subscription_id}`;
      if (since !== null && now - since >= ALERT_AFTER_MS && (await store.usage.aiUsed(sub.user_id, mark)) === 0 && (await store.usage.aiAdd(sub.user_id, mark, 1)) === 1) {
        await alertOperator('a paid subscription is not confirmed', [
          `Account ${sub.user_id} paid for a plan on ${new Date(since).toISOString().slice(0, 16).replace('T', ' ')} UTC, and the payment provider has not confirmed its subscription (${sub.subscription_id}).`,
          'Its plan ends when the time given for the meantime does. Look at the subscription at the provider and at the webhook’s deliveries.',
        ]);
      }
    }
  }
  return changed;
}
