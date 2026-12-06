import { subscriptionView } from 'billing-service/domain/events.js';
import type { AccountsStore, SubscriptionRecord } from 'spine-core/store/types.js';
import { keepPlan, noteWithdrawal } from '../../billing/subscription.js';

/**
 * A subscription set up for a test as billing would leave it: billing's row (which billing's own calls read), and Spine's copy of it told now, as billing's `subscription.changed`
 * would tell it (which Spine's plans, seats and gates read). A test that writes only one of the two sets up a state that cannot happen.
 */
export async function putSubscription(store: AccountsStore, record: SubscriptionRecord): Promise<void> {
  await store.billing.put(record);
  const stored = (await store.billing.get(record.user_id)) ?? record;
  await keepPlan(store, record.user_id, subscriptionView(stored), new Date().toISOString());
}

/** A request to withdraw set up as Spine's route leaves it: billing's request, and Spine's note of it. */
export async function askWithdrawal(store: AccountsStore, id: string, userId: string, at: string, subscriptionId?: string | null): Promise<boolean> {
  const asked = await store.billing.requestWithdrawal(id, userId, at, subscriptionId);
  if (asked) await noteWithdrawal(store, userId, at);
  return asked;
}

/** A request decided as billing decides it: its row, and Spine told (`withdrawal.decided` clears Spine's note). */
export async function decideWithdrawal(store: AccountsStore, id: string, decision: { state: 'refunded' | 'declined'; refundedMinor: number | null; note: string | null }, at: string): Promise<void> {
  await store.billing.decideWithdrawal(id, decision, at);
  const request = await store.billing.withdrawal(id);
  if (request) await noteWithdrawal(store, request.user_id, null);
}
