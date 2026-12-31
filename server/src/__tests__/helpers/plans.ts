import type { AccountsStore, PlanState } from 'spine-core/store/types.js';
import { keepPlan, noteWithdrawal } from '../../billing/subscription.js';

/** A plan as a test sets it up: `provider: 'operator'` is one the operator gave, any other name the biller of a paid one. */
export interface TestPlan {
  user_id: string; provider?: string | null; plan: string; interval: 'month' | 'year' | null; status: string; founding?: boolean; current_period_end: string | null; cancel_scheduled?: boolean;
  started_at?: string | null; updated_at?: string; kind?: PlanState['kind']; biller?: string | null; awaiting?: boolean;
}

let last = 0;
/** A subscription as billing's `subscription.changed` would leave it: Spine's copy, told now (each word later than the one before it, or it would not replace it). */
export async function putSubscription(store: AccountsStore, plan: TestPlan): Promise<void> {
  last = Math.max(last + 1, Date.now());
  const granted = plan.kind ? plan.kind === 'granted' : plan.provider === 'operator';
  await keepPlan(store, plan.user_id, {
    plan: plan.founding ? 'founding' : plan.plan, status: plan.status as PlanState['status'], interval: plan.interval, current_period_end: plan.current_period_end, cancel_scheduled: plan.cancel_scheduled ?? false,
    started_at: plan.started_at ?? plan.updated_at ?? new Date(last).toISOString(), granted, biller: granted ? null : plan.biller ?? plan.provider ?? 'standin', awaiting: plan.awaiting ?? false, updated_at: new Date(last).toISOString(),
  });
}

/** A request to withdraw, noted as Spine's route notes it once billing has taken it. */
export const askWithdrawal = (store: AccountsStore, userId: string, at: string): Promise<void> => noteWithdrawal(store, userId, at);
/** The request decided: what billing's `withdrawal.decided` does to Spine's note. */
export const decideWithdrawal = (store: AccountsStore, userId: string): Promise<void> => noteWithdrawal(store, userId, null);
