import type { MaintenanceRepository } from '../types.js';
import { changed, countOf, many, one, type Query } from './query.js';

/**
 * Boot-time operations across all rows, run by the process itself. No acting user (the third documented exception to P12's rule).
 * The server keeps no records, so there is no upload to find or fail; and the database is backed up by whoever runs it (managed
 * Postgres keeps its own backups and point-in-time recovery, or `pg_dump` does), so there is no snapshot to make here.
 */
export function maintenanceRepository(q: Query): MaintenanceRepository {
  return {
    async snapshotTo() {
      throw new Error('a Postgres database is backed up by its host (managed backups, or pg_dump), not by a snapshot file');
    },

    async oldBilling() {
      const there = async (table: string) => (await one<{ at: string | null }>(q, 'SELECT to_regclass($1)::text AS at', [table]))?.at != null;
      // Made by that billing and by nothing since; `subscriptions` is still made in every database.
      const [invoices, withdrawals] = [await there('invoice_queue'), await there('withdrawal_requests')];
      if (!invoices && !withdrawals) return null;
      const count = async (held: boolean, query: string) => (held ? countOf(q, query) : 0);
      return {
        subscriptions: await count(true, "SELECT COUNT(*) AS n FROM subscriptions WHERE provider <> 'operator' AND status <> 'canceled'"),
        invoices: await count(invoices, "SELECT COUNT(*) AS n FROM invoice_queue WHERE state <> 'done'"),
        withdrawals: await count(withdrawals, "SELECT COUNT(*) AS n FROM withdrawal_requests WHERE state = 'requested'"),
        // A place stayed taken when its account was deleted: each was counted by the day too, with no account in it.
        founding: Math.max(await count(true, 'SELECT COUNT(*) AS n FROM subscriptions WHERE founding = 1'), await count(true, "SELECT COALESCE(SUM(n), 0) AS n FROM metrics WHERE name = 'founding_taken'")),
      };
    },

    async claimDueReminders(today, at) {
      const rows = await many<{ recipient: string; n: number }>(q, `
        WITH claimed AS (UPDATE reminder_dues SET mailed_on = $2 WHERE due_on <= $1 AND mailed_on IS NULL RETURNING user_id, profile_id)
        SELECT recipient, COUNT(*) AS n FROM (
          SELECT user_id AS recipient FROM claimed
          UNION ALL
          SELECT d.delegate_user_id AS recipient FROM claimed c JOIN delegations d ON d.owner_user_id = c.user_id AND d.profile_id = c.profile_id AND d.state = 'active' AND d.role IN ('guardian', 'self')
        ) t GROUP BY recipient`, [today, at]);
      return rows.map(r => ({ recipient: r.recipient, n: Number(r.n) }));
    },

    async releaseReminders(at) {
      return changed(q, 'UPDATE reminder_dues SET mailed_on = NULL WHERE mailed_on = $1', [at]);
    },

    async hitWindow(name, subject, windowMs, now, by = 1) {
      const rows = await many<{ hits: number }>(q, `
        INSERT INTO rate_windows (limiter, subject, started, window_ms, hits) VALUES ($1, $2, $3, $4, $5)
        ON CONFLICT (limiter, subject) DO UPDATE SET
          started = CASE WHEN rate_windows.started + rate_windows.window_ms <= EXCLUDED.started THEN EXCLUDED.started ELSE rate_windows.started END,
          hits = CASE WHEN rate_windows.started + rate_windows.window_ms <= EXCLUDED.started THEN EXCLUDED.hits ELSE rate_windows.hits + EXCLUDED.hits END,
          window_ms = EXCLUDED.window_ms
        RETURNING hits`, [name, subject, now, windowMs, by]);
      return Number(rows[0].hits);
    },

    async pruneWindows(now) {
      return changed(q, 'DELETE FROM rate_windows WHERE started + window_ms <= $1', [now]);
    },

    async claimRequest(scope, key, bodyHash, now, abandonedBefore, expiredBefore) {
      const taken = await many<{ scope: string }>(q, `
        INSERT INTO request_keys (scope, request_key, body_hash, status, answer, created_at) VALUES ($1, $2, $3, NULL, NULL, $4)
        ON CONFLICT (scope, request_key) DO UPDATE SET body_hash = EXCLUDED.body_hash, status = NULL, answer = NULL, created_at = EXCLUDED.created_at
          WHERE (request_keys.status IS NULL AND request_keys.created_at < $5) OR request_keys.created_at < $6
        RETURNING scope`, [scope, key, bodyHash, now, abandonedBefore, expiredBefore]);
      if (taken.length > 0) return { state: 'new' };
      const [row] = await many<{ body_hash: string; status: number | null; answer: string | null }>(q, 'SELECT body_hash, status, answer FROM request_keys WHERE scope = $1 AND request_key = $2', [scope, key]);
      if (!row) return { state: 'busy' };
      if (row.body_hash !== bodyHash) return { state: 'mismatch' };
      return row.status === null || row.answer === null ? { state: 'busy' } : { state: 'done', status: Number(row.status), answer: row.answer };
    },

    async answerRequest(scope, key, status, answer) {
      await q('UPDATE request_keys SET status = $1, answer = $2 WHERE scope = $3 AND request_key = $4', [status, answer, scope, key]);
    },

    async releaseRequest(scope, key) {
      await q('DELETE FROM request_keys WHERE scope = $1 AND request_key = $2 AND status IS NULL', [scope, key]);
    },

    async pruneRequests(before) {
      return changed(q, 'DELETE FROM request_keys WHERE created_at < $1', [before]);
    },

    async pruneInvites(now) {
      return changed(q, "DELETE FROM profile_invites WHERE state = 'used' OR expires_at < $1", [now]);
    },

    async pruneSeen(before) {
      return changed(q, 'DELETE FROM ai_seen WHERE at < $1', [before]);
    },

    async pruneSessions(startedBefore, idleSince, devicesFirstSeenBefore, cookiesExpiredBefore) {
      if (cookiesExpiredBefore) await q('DELETE FROM cookie_sessions WHERE expires_at < $1', [cookiesExpiredBefore]);
      // A browser's cookie lasts a year (the privacy notice says so); the hash of it is not kept longer.
      if (devicesFirstSeenBefore) await q('DELETE FROM user_devices WHERE first_seen_at < $1', [devicesFirstSeenBefore]);
      return changed(q, 'DELETE FROM user_sessions WHERE created_at < $1 OR last_seen_at < $2', [startedBefore, idleSince]);
    },

    async stalledSourceFiles() { return []; },
    async failStalledSourceFiles() { return 0; },
    async uploadsWithUnreadDocuments() { return []; },
  };
}
