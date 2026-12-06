import type { AccountsStore, SubscriptionRecord } from 'spine-core/store/types.js';

/**
 * Spine's copy of each account's subscription: what its plans, seats, meters and gates read (`server/src/plans/`), so a limit never waits on billing. While billing runs in this
 * process its row is this copy (the same table, written by billing, which tells `events.ts` of each change); step 2 of docs/billing-service.md keeps the copy here from the events
 * and these functions read it instead. Nothing outside `server/src/billing/` reads billing's tables.
 */
export const subscriptionOf = (store: AccountsStore, userId: string): Promise<SubscriptionRecord | null> => store.billing.get(userId);

/** Every account's subscription, a page at a time, the most recently changed first (the hourly mails). */
export async function* subscriptions(store: AccountsStore, page = 500): AsyncGenerator<SubscriptionRecord> {
  const total = await store.billing.subscriptionCount();
  for (let offset = 0; offset < total; offset += page) yield* await store.billing.subscriptions(page, offset);
}

/** Founding places taken: every account that ever had the founding price, its own mark counted once (`events.ts`), so a place once taken stays taken. */
export const foundingHeld = (store: AccountsStore): Promise<number> => store.billing.foundingHeld();

/** The account's request to withdraw from its purchase that has not been decided yet, and when it was made (Spine asks for it through the client, and is told when it is decided). */
export async function withdrawalOpen(store: AccountsStore, userId: string): Promise<{ requested_at: string } | null> {
  const open = await store.billing.openWithdrawalOf(userId);
  return open ? { requested_at: open.requested_at } : null;
}
