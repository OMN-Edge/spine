import type { Database } from './driver.js';
import type { PlanStateRepository } from '../types.js';
import { countOf, marks } from './sql.js';
import { PLAN_STATE_COLUMNS as COLUMNS, asPlanState, planStateValues } from '../account-rows.js';

const SET = 'plan = excluded.plan, status = excluded.status, billing_interval = excluded.billing_interval, founding = excluded.founding, current_period_end = excluded.current_period_end, '
  + 'cancel_scheduled = excluded.cancel_scheduled, started_at = excluded.started_at, kind = excluded.kind, biller = excluded.biller, awaiting = excluded.awaiting, updated_at = excluded.updated_at';

/** Spine's copy of each account's plan (`types/plans.ts`). */
export function planStateRepository(db: Database): PlanStateRepository {
  const get = db.prepare(`SELECT ${COLUMNS} FROM plan_state WHERE user_id = ?`);
  // A word billing gave later replaces the copy; one it gave earlier (a delivery repeated or late) leaves it.
  const put = db.prepare(`INSERT INTO plan_state (${COLUMNS}) VALUES (${marks(12)}) ON CONFLICT (user_id) DO UPDATE SET ${SET} WHERE plan_state.updated_at <= excluded.updated_at`);
  const all = db.prepare(`SELECT ${COLUMNS} FROM plan_state ORDER BY updated_at DESC, user_id LIMIT ? OFFSET ?`);
  const count = db.prepare('SELECT COUNT(*) AS n FROM plan_state');
  const setWithdrawal = db.prepare('UPDATE plan_state SET withdrawal_requested_at = ? WHERE user_id = ?');
  const withdrawal = db.prepare('SELECT withdrawal_requested_at AS at FROM plan_state WHERE user_id = ?');
  return {
    async get(userId) { const r = get.get(userId) as Record<string, unknown> | undefined; return r ? asPlanState(r) : null; },
    async put(userId, state, at) { return put.run(userId, ...planStateValues(state), at).changes === 1; },
    async list(limit, offset = 0) { return (all.all(limit, offset) as Array<Record<string, unknown>>).map(asPlanState); },
    async count() { return countOf(count); },
    async setWithdrawal(userId, requestedAt) { setWithdrawal.run(requestedAt, userId); },
    async withdrawalOf(userId) { return ((withdrawal.get(userId) as { at: string | null } | undefined)?.at) ?? null; },
  };
}
