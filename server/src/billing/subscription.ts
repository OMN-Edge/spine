import { subscriptionOpen } from 'spine-core/billing/plans.js';
import { logger } from 'spine-core/logger.js';
import type { AccountsStore, PlanState, PlanStateInput } from 'spine-core/store/types.js';
import { reasonOf } from '../failure.js';
import { billing, customerNow, forgetCustomer, type Customer, type Subscription } from './client.js';
import { withdrawalsInStep } from './withdrawal.js';

/**
 * Spine's copy of each account's plan (`store.plans`, the `plan_state` table): what its plans, seats, meters and gates read (`server/src/plans/`), so a limit never waits on billing
 * and holds while billing does not answer. Written from every `subscription.changed` (`events.ts`) and from what billing answers when an account's page asks how it stands, so an
 * event that never arrived is made up for the next time the person looks. Each word is kept by the time billing last changed the subscription (`updated_at`): a later one replaces an
 * earlier one and never the other way. An open withdrawal from the plan is noted when billing tells of it (`withdrawal.requested`, or its answer), and kept until it says it is decided.
 */
export const subscriptionOf = (store: AccountsStore, userId: string): Promise<PlanState | null> => store.plans.get(userId);

/** Every account's copy, a page at a time, the most recently told first (the hourly mails). */
export async function* subscriptions(store: AccountsStore, page = 500): AsyncGenerator<PlanState> {
  const total = await store.plans.count();
  for (let offset = 0; offset < total; offset += page) yield* await store.plans.list(page, offset);
}

/** The account's request to withdraw from its plan that is not decided yet, and when it was made, as Spine has noted it (`withdrawal.requested` and `withdrawal.decided`, `events.ts`). */
export async function withdrawalOpen(store: AccountsStore, userId: string): Promise<{ requested_at: string } | null> {
  const at = await store.plans.withdrawalOf(userId);
  return at ? { requested_at: at } : null;
}

/**
 * The same as billing says it now, with Spine's note brought up to it: asked before a plan is bought or changed, since either word may not have reached Spine. A request it did not hear
 * of would let another plan be bought over one being paid back, and a decision it did not hear of would refuse the account for good.
 */
export async function withdrawalOpenNow(store: AccountsStore, userId: string): Promise<boolean> {
  const { requested, requested_at: at } = await billing().withdrawal(userId);
  const noted = await store.plans.withdrawalOf(userId);
  if (requested && !noted) await noteWithdrawal(store, userId, at ?? new Date().toISOString());
  if (!requested && noted) await noteWithdrawal(store, userId, null);
  return requested;
}

/** Notes the account's request to withdraw from its plan (when billing took it), or that billing decided it (null). */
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
 * has no subscription for has its copy closed (`closeOldPlan`): a plan from before the service gives what was paid for until its end, and does not renew.
 */
export async function customerInStep(store: AccountsStore, userId: string, options: { refresh?: boolean } = {}): Promise<Customer | null> {
  try {
    const customer = await customerNow(userId, options);
    if (customer.subscription) await keepPlan(store, userId, customer.subscription);
    else await closeOldPlan(store, userId);
    await withdrawalsInStep(store, userId, customer);
    return customer;
  } catch (err) {
    logger.warn('billing did not say how an account stands; Spine’s own copy is shown', { account: userId, reason: reasonOf(err) });
    return null;
  }
}

/** Whether billing, asked now, says that it has no subscription for the account. No answer, or a refusal of any kind, is no such answer. One it has is kept in Spine's copy. */
async function noneAtBilling(store: AccountsStore, userId: string): Promise<boolean> {
  try {
    forgetCustomer(userId);
    const { subscription } = await customerNow(userId);
    if (subscription) await keepPlan(store, userId, subscription);
    return subscription === null;
  } catch (err) {
    logger.warn('billing did not say whether an account has a plan; Spine’s own copy stands', { account: userId, reason: reasonOf(err) });
    return false;
  }
}

/**
 * Closes the copy of a paid plan that billing says it has no subscription for: one bought before the service, which nothing here can cancel, renew or charge. A plan paid up to a day
 * still ahead is kept to that day and marked as ending then; one whose payment was owed, or with no end, is over. Asked of billing anew (`noneAtBilling`). A
 * plan the operator gave is never closed here. True where the copy was closed.
 */
export async function closeOldPlan(store: AccountsStore, userId: string, now = new Date()): Promise<boolean> {
  // Read before billing is asked: a plan bought in between has a later word in the copy, which the write below then leaves.
  const held = await store.plans.get(userId);
  if (!held || held.kind !== 'paid' || held.cancel_scheduled || !subscriptionOpen(held, now)) return false;
  if (!(await noneAtBilling(store, userId))) return false;
  const { user_id: _account, updated_at: told, ...state } = held;
  const runs = held.status !== 'past_due' && held.current_period_end !== null;
  const closed = await store.plans.put(userId, runs ? { ...state, cancel_scheduled: true } : { ...state, status: 'canceled', cancel_scheduled: true }, told);
  if (closed) logger.info('a plan billing does not know was closed', { account: userId, ends: runs ? held.current_period_end : 'now' });
  return closed;
}

/** The plan that keeps the account from buying another: one that runs, or whose payment is still owed. One billing says it knows nothing of is closed and does not. */
export async function planInTheWay(store: AccountsStore, userId: string, now = new Date()): Promise<PlanState | null> {
  const sub = await store.plans.get(userId);
  if (!sub || !subscriptionOpen(sub, now)) return null;
  if (sub.kind === 'paid' && (await (sub.cancel_scheduled ? noneAtBilling(store, userId) : closeOldPlan(store, userId, now)))) return null;
  return store.plans.get(userId);
}

/** Whether the account pays for a plan that would go on being charged were the account deleted: its own copy says so, and billing does not say that it has none for it. */
export async function stillRenews(store: AccountsStore, userId: string, now = new Date()): Promise<boolean> {
  const renews = async () => { const sub = await store.plans.get(userId); return !!sub && sub.kind !== 'granted' && !sub.cancel_scheduled && subscriptionOpen(sub, now); };
  if (!(await renews())) return false;
  await closeOldPlan(store, userId, now);
  return renews();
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
