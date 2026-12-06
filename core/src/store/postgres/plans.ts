import type { PlanStateRepository } from '../types.js';
import { changed, countOf, many, one, type Query } from './query.js';
import { PLAN_STATE_COLUMNS as COLUMNS, asPlanState, planStateValues } from '../account-rows.js';

const VALUES = Array.from({ length: 12 }, (_, i) => `$${i + 1}`).join(', ');
const SET = 'plan = excluded.plan, status = excluded.status, billing_interval = excluded.billing_interval, founding = excluded.founding, current_period_end = excluded.current_period_end, '
  + 'cancel_scheduled = excluded.cancel_scheduled, started_at = excluded.started_at, kind = excluded.kind, biller = excluded.biller, awaiting = excluded.awaiting, updated_at = excluded.updated_at';

/** Spine's copy of each account's plan (`types/plans.ts`). */
export function planStateRepository(q: Query): PlanStateRepository {
  return {
    async get(userId) { const r = await one(q, `SELECT ${COLUMNS} FROM plan_state WHERE user_id = $1`, [userId]); return r ? asPlanState(r) : null; },
    // A word billing gave later replaces the copy; one it gave earlier (a delivery repeated or late) leaves it.
    async put(userId, state, at) {
      return (await changed(q, `INSERT INTO plan_state (${COLUMNS}) VALUES (${VALUES}) ON CONFLICT (user_id) DO UPDATE SET ${SET} WHERE plan_state.updated_at <= excluded.updated_at`, [userId, ...planStateValues(state), at])) === 1;
    },
    async fill(userId, state, at) {
      return (await changed(q, `INSERT INTO plan_state (${COLUMNS}) VALUES (${VALUES}) ON CONFLICT (user_id) DO NOTHING`, [userId, ...planStateValues(state), at])) === 1;
    },
    async list(limit, offset = 0) { return (await many(q, `SELECT ${COLUMNS} FROM plan_state ORDER BY updated_at DESC, user_id LIMIT $1 OFFSET $2`, [limit, offset])).map(asPlanState); },
    count: () => countOf(q, 'SELECT COUNT(*) AS n FROM plan_state', []),
    async takeFounding(userId) { return (await changed(q, 'UPDATE plan_state SET founding_taken = 1 WHERE user_id = $1 AND founding_taken = 0', [userId])) === 1; },
    async foundingTaken() {
      const marked = await countOf(q, 'SELECT COUNT(*) AS n FROM plan_state WHERE founding_taken = 1 OR founding = 1', []);
      const counted = await countOf(q, `SELECT COALESCE(SUM(n), 0) AS n FROM metrics WHERE name = 'founding_taken'`, []);
      return Math.max(marked, counted);
    },
    async setWithdrawal(userId, requestedAt) { await q('UPDATE plan_state SET withdrawal_requested_at = $1 WHERE user_id = $2', [requestedAt, userId]); },
    async withdrawalOf(userId) { return (await one<{ at: string | null }>(q, 'SELECT withdrawal_requested_at AS at FROM plan_state WHERE user_id = $1', [userId]))?.at ?? null; },
  };
}
