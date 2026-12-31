import { logger } from 'spine-core/logger.js';
import type { AccountsStore, PlanState, PlanStateInput } from 'spine-core/store/types.js';
import { billing, customerNow, forgetCustomer, type Customer, type Subscription } from './client.js';

/**
 * Spine's copy of each account's plan (`store.plans`, the `plan_state` table): what its plans, seats, meters and gates read (`server/src/plans/`), so a limit never waits on billing
 * and holds while billing does not answer. Written from every `subscription.changed` (`events.ts`) and from what billing answers when an account's page asks how it stands, so an
 * event that never arrived is made up for the next time the person looks. Each word is kept by the time billing last changed the subscription (`updated_at`): a later one replaces an
 * earlier one and never the other way. An open withdrawal is Spine's own request, kept until billing says it is decided.
 */
export const subscriptionOf = (store: AccountsStore, userId: string): Promise<PlanState | null> => store.plans.get(userId);

/** Every account's copy, a page at a time, the most recently told first (the hourly mails). */
export async function* subscriptions(store: AccountsStore, page = 500): AsyncGenerator<PlanState> {
  const total = await store.plans.count();
  for (let offset = 0; offset < total; offset += page) yield* await store.plans.list(page, offset);
}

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

/** The products that are plans, by their ids at billing, and the plan each gives: the founding price is a price of Premium. */
const PLAN_OF: Record<string, PlanState['plan']> = { essential: 'essential', premium: 'premium', family: 'family', founding: 'premium' };

/** What Spine keeps of a subscription billing told it of; null where it is to a product Spine has no plan for. */
export function planStateOf(sub: Subscription): PlanStateInput | null {
  const plan = Object.hasOwn(PLAN_OF, sub.plan) ? PLAN_OF[sub.plan]! : null;
  if (!plan) return null;
  return {
    plan, status: sub.status, interval: sub.interval, founding: sub.plan === 'founding', current_period_end: sub.current_period_end, cancel_scheduled: sub.cancel_scheduled,
    started_at: sub.started_at, kind: sub.granted ? 'granted' : 'paid', biller: sub.granted ? null : (sub.biller ?? null), awaiting: sub.awaiting,
  };
}

/** Writes the account's copy; false where the copy holds a later word already (a delivery repeated or late), or where the product is none of Spine's plans. */
export async function keepPlan(store: AccountsStore, userId: string, sub: Subscription): Promise<boolean> {
  const state = planStateOf(sub);
  if (!state) { logger.error('billing has a subscription to a product Spine has no plan for: nothing is given for it', { account: userId, product: sub.plan }); return false; }
  return store.plans.put(userId, state, new Date(sub.updated_at).toISOString());
}

/**
 * How the account stands at billing, with Spine's copy brought up to it; null where billing does not answer, or not for this account: the copy then stands alone. An account billing
 * has no subscription for keeps the copy it has (a plan from before the service, until its end).
 */
export async function customerInStep(store: AccountsStore, userId: string, options: { refresh?: boolean } = {}): Promise<Customer | null> {
  try {
    const customer = await customerNow(userId, options);
    if (customer.subscription) await keepPlan(store, userId, customer.subscription);
    return customer;
  } catch (err) {
    logger.warn('billing did not say how an account stands; Spine’s own copy is shown', { account: userId, reason: err instanceof Error ? err.message : String(err) });
    return null;
  }
}

/** After a change Spine asked for and billing answered with the subscription as it is then: kept at once, without waiting for the event that says the same. */
export async function keepAnswer(store: AccountsStore, userId: string, sub: Subscription): Promise<void> {
  forgetCustomer(userId);
  await keepPlan(store, userId, sub);
}

/** Ends a plan the operator gave that billing knows nothing of (from before the service): the copy is all there is of it. */
export async function endGrantedCopy(store: AccountsStore, userId: string, now = new Date()): Promise<boolean> {
  const held = await store.plans.get(userId);
  if (!held || held.kind !== 'granted' || held.status === 'canceled') return false;
  const { user_id: _account, updated_at: _told, ...state } = held;
  return store.plans.put(userId, { ...state, status: 'canceled', current_period_end: now.toISOString() }, now.toISOString());
}

/** Who bills the plan, as the account's page and the operator's are told it: `operator` for a plan the operator gave, otherwise billing's name for its payment connection. */
export const billerOf = (sub: PlanState): string | null => (sub.kind === 'granted' ? 'operator' : sub.biller);
