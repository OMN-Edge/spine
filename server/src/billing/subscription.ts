import type { Subscription } from 'billing-client/index.js';
import { billing } from './client.js';
import type { AccountsStore, PlanState, PlanStateInput } from 'spine-core/store/types.js';

/**
 * Spine's copy of each account's plan (`store.plans`, the `plan_state` table): what its plans, seats, meters and gates read (`server/src/plans/`), so a limit never waits on billing
 * and nothing of Spine reads billing's tables. `events.ts` writes it from every `subscription.changed`, a later word replacing an earlier one and never the other way; `fill.ts` fills
 * it once from billing's list for an account that has none (a database from before the copy). An open withdrawal is Spine's own request, kept until billing says it is decided.
 */
export const subscriptionOf = (store: AccountsStore, userId: string): Promise<PlanState | null> => store.plans.get(userId);

/** Every account's copy, a page at a time, the most recently told first (the hourly mails). */
export async function* subscriptions(store: AccountsStore, page = 500): AsyncGenerator<PlanState> {
  const total = await store.plans.count();
  for (let offset = 0; offset < total; offset += page) yield* await store.plans.list(page, offset);
}

/** Founding places taken: every account that ever had the founding price, marked once (`events.ts`), and the places of deleted accounts, counted by the day, so a place once taken stays taken. */
export const foundingHeld = (store: AccountsStore): Promise<number> => store.plans.foundingTaken();

/**
 * The account's mark from before the copy that it took a founding place (a count under the account in the usage counters): a place it marked then was counted then, so it is not
 * counted again when the copy marks it.
 */
export const EARLIER_FOUNDING_MARK = 'founding:counted';

/** The account's request to withdraw from its purchase that billing has not decided yet, and when it was made: noted when Spine asks (`routes/billing.ts`), cleared by `withdrawal.decided`. */
export async function withdrawalOpen(store: AccountsStore, userId: string, { confirm }: { confirm?: (userId: string) => Promise<boolean> } = {}): Promise<{ requested_at: string } | null> {
  const at = await store.plans.withdrawalOf(userId);
  if (!at) return null;
  // Where a purchase is refused on it, billing is asked whether the request is still open: a decision whose word never reached Spine would otherwise refuse the account for good.
  // It is asked only when the mark is there, which is rare, so a purchase does not wait on billing otherwise.
  if (confirm && !(await confirm(userId))) { await store.plans.setWithdrawal(userId, null); return null; }
  return { requested_at: at };
}

/** Whether billing still has the account's withdrawal open (what `withdrawalOpen` confirms its mark with before a purchase is refused on it). */
export const stillRequested = async (userId: string): Promise<boolean> => (await billing().withdrawal(userId)).requested;

/** Notes the account's request to withdraw (when billing took it), or that billing decided it (null). */
export const noteWithdrawal = (store: AccountsStore, userId: string, requestedAt: string | null): Promise<void> => store.plans.setWithdrawal(userId, requestedAt);

/** A plan name as billing gives it (the app's own names, from its products), as Spine keeps it. */
const planName = (plan: string): PlanState['plan'] => (plan === 'family' ? 'family' : plan === 'essential' ? 'essential' : 'premium');

/** What Spine keeps of a subscription billing told it of. */
export function planStateOf(sub: Subscription): PlanStateInput {
  return {
    plan: planName(sub.plan), status: sub.status, interval: sub.interval, founding: sub.founding, current_period_end: sub.current_period_end, cancel_scheduled: sub.cancel_scheduled,
    started_at: sub.started_at, kind: sub.granted ? 'granted' : 'paid', biller: sub.granted ? null : (sub.biller ?? null), awaiting: sub.awaiting,
  };
}

/** Writes the account's copy from what billing told at `at`; false where the copy holds a later word already (a delivery repeated or late). */
export const keepPlan = (store: AccountsStore, userId: string, sub: Subscription, at: string): Promise<boolean> => store.plans.put(userId, planStateOf(sub), at);

/** Who bills the plan, as the account's page and the operator's are told it: `operator` for a plan the operator gave, otherwise billing's name for its payment connection. */
export const billerOf = (sub: PlanState): string | null => (sub.kind === 'granted' ? 'operator' : sub.biller);
