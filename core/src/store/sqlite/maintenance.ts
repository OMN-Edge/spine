import type { Database } from './driver.js';
import type { MaintenanceRepository } from '../types.js';
import { NOT_SET_ASIDE, UPLOAD_CONFIRMED } from './visibility.js';
import { countOf, marks } from './sql.js';

/**
 * Boot-time operations across all rows, run by the process itself. No acting
 * user, which is the third and last documented exception to P12's rule.
 */
export function maintenanceRepository(db: Database): MaintenanceRepository {

  return {
    /**
     * `VACUUM INTO` rather than a file copy: in WAL mode the `-wal` sidecar
     * holds committed pages the main file does not, so copying under load can
     * produce a torn snapshot. Parameters are not allowed in VACUUM INTO, so
     * the path is interpolated — it comes from configuration, never a request,
     * and single quotes are doubled for SQL string syntax.
     */
    async snapshotTo(destination) {
      db.exec(`VACUUM INTO '${destination.replace(/'/g, "''")}'`);
    },

    async oldBilling() {
      const there = (table: string) => db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) !== undefined;
      // Made by that billing and by nothing since; `subscriptions` is still made in every database.
      const [invoices, withdrawals] = [there('invoice_queue'), there('withdrawal_requests')];
      if (!invoices && !withdrawals) return null;
      const count = (held: boolean, query: string) => (held ? countOf(db.prepare(query)) : 0);
      return {
        subscriptions: count(true, "SELECT COUNT(*) AS n FROM subscriptions WHERE provider <> 'operator' AND status <> 'canceled'"),
        invoices: count(invoices, "SELECT COUNT(*) AS n FROM invoice_queue WHERE state <> 'done'"),
        withdrawals: count(withdrawals, "SELECT COUNT(*) AS n FROM withdrawal_requests WHERE state = 'requested'"),
        // A place stayed taken when its account was deleted: each was counted by the day too, with no account in it.
        founding: Math.max(count(true, 'SELECT COUNT(*) AS n FROM subscriptions WHERE founding = 1'), count(true, "SELECT COALESCE(SUM(n), 0) AS n FROM metrics WHERE name = 'founding_taken'")),
      };
    },

    async claimDueReminders(today, at) {
      // As the Postgres adapter's one statement: the account and whoever looks after the profile with it, a count each; then the dues are marked.
      const run = db.transaction((): Array<{ recipient: string; n: number }> => {
        const counts = db.prepare(`
          WITH claimed AS (SELECT user_id, profile_id FROM reminder_dues WHERE due_on <= ? AND mailed_on IS NULL)
          SELECT recipient, COUNT(*) AS n FROM (
            SELECT user_id AS recipient FROM claimed
            UNION ALL
            SELECT d.delegate_user_id AS recipient FROM claimed c JOIN delegations d ON d.owner_user_id = c.user_id AND d.profile_id = c.profile_id AND d.state = 'active' AND d.role IN ('guardian', 'self')
          ) GROUP BY recipient`).all(today) as Array<{ recipient: string; n: number }>;
        if (counts.length === 0) return [];
        db.prepare('UPDATE reminder_dues SET mailed_on = ? WHERE due_on <= ? AND mailed_on IS NULL').run(at, today);
        return counts.map(r => ({ recipient: r.recipient, n: Number(r.n) }));
      });
      return run();
    },

    async releaseReminders(at) {
      return db.prepare('UPDATE reminder_dues SET mailed_on = NULL WHERE mailed_on = ?').run(at).changes;
    },

    async hitWindow(name, subject, windowMs, now, by = 1) {
      const row = db.prepare(`
        INSERT INTO rate_windows (limiter, subject, started, window_ms, hits) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT (limiter, subject) DO UPDATE SET
          started = CASE WHEN started + window_ms <= excluded.started THEN excluded.started ELSE started END,
          hits = CASE WHEN started + window_ms <= excluded.started THEN excluded.hits ELSE hits + excluded.hits END,
          window_ms = excluded.window_ms
        RETURNING hits`).get(name, subject, now, windowMs, by) as { hits: number };
      return row.hits;
    },

    async pruneWindows(now) {
      return db.prepare('DELETE FROM rate_windows WHERE started + window_ms <= ?').run(now).changes;
    },

    async claimRequest(scope, key, bodyHash, now, abandonedBefore, expiredBefore) {
      const taken = db.prepare(`
        INSERT INTO request_keys (scope, request_key, body_hash, status, answer, created_at) VALUES (?, ?, ?, NULL, NULL, ?)
        ON CONFLICT (scope, request_key) DO UPDATE SET body_hash = excluded.body_hash, status = NULL, answer = NULL, created_at = excluded.created_at
          WHERE (request_keys.status IS NULL AND request_keys.created_at < ?) OR request_keys.created_at < ?
        RETURNING scope`).get(scope, key, bodyHash, now, abandonedBefore, expiredBefore);
      if (taken) return { state: 'new' };
      const row = db.prepare('SELECT body_hash, status, answer FROM request_keys WHERE scope = ? AND request_key = ?').get(scope, key) as { body_hash: string; status: number | null; answer: string | null } | undefined;
      if (!row) return { state: 'busy' };
      if (row.body_hash !== bodyHash) return { state: 'mismatch' };
      return row.status === null || row.answer === null ? { state: 'busy' } : { state: 'done', status: Number(row.status), answer: row.answer };
    },

    async answerRequest(scope, key, status, answer) {
      db.prepare('UPDATE request_keys SET status = ?, answer = ? WHERE scope = ? AND request_key = ?').run(status, answer, scope, key);
    },

    async releaseRequest(scope, key) {
      db.prepare('DELETE FROM request_keys WHERE scope = ? AND request_key = ? AND status IS NULL').run(scope, key);
    },

    async pruneRequests(before) {
      return db.prepare('DELETE FROM request_keys WHERE created_at < ?').run(before).changes;
    },

    async pruneInvites(now) {
      return db.prepare("DELETE FROM profile_invites WHERE state = 'used' OR expires_at < ?").run(now).changes;
    },

    async pruneSeen(before) {
      return db.prepare('DELETE FROM ai_seen WHERE at < ?').run(before).changes;
    },

    async pruneSessions(startedBefore, idleSince, devicesFirstSeenBefore, cookiesExpiredBefore) {
      if (cookiesExpiredBefore) db.prepare('DELETE FROM cookie_sessions WHERE expires_at < ?').run(cookiesExpiredBefore);
      // A browser's cookie lasts a year (the privacy notice says so); the hash of it is not kept longer.
      if (devicesFirstSeenBefore) db.prepare('DELETE FROM user_devices WHERE first_seen_at < ?').run(devicesFirstSeenBefore);
      return db.prepare('DELETE FROM user_sessions WHERE created_at < ? OR last_seen_at < ?').run(startedBefore, idleSince).changes;
    },

    async stalledSourceFiles() {
      const rows = db.prepare(`SELECT id, user_id, file_path, from_export FROM source_files WHERE status IN ('pending', 'processing')`).all() as Array<{ id: string; user_id: string; file_path: string; from_export: number }>;
      return rows.map(row => ({ ...row, from_export: row.from_export === 1 }));
    },

    async uploadsWithUnreadDocuments() {
      // Prepared here, as below: only the device's core has `documents`.
      return db.prepare(`
        SELECT DISTINCT d.source_file_id AS id, d.user_id
        FROM documents d
        JOIN source_files s ON s.id = d.source_file_id AND s.user_id = d.user_id
        WHERE d.needs_reading = 1 AND d.read_failure IS NULL AND s.status = 'done' AND ${NOT_SET_ASIDE} AND ${UPLOAD_CONFIRMED}
      `).all() as Array<{ id: string; user_id: string }>;
    },

    async failStalledSourceFiles(keep = []) {
      // Prepared here and not when the repository is built: the server's database has no `source_files` (SECURITY.md M-37), and only the
      // device's core, which has, asks for this.
      return db.prepare(`
        UPDATE source_files
        SET status = 'error',
            error_message = COALESCE(error_message, 'interrupted — the page was closed or reloaded during processing')
        WHERE status IN ('pending', 'processing')${keep.length > 0 ? ` AND id NOT IN (${marks(keep.length)})` : ''}
      `).run(...keep).changes;
    },
  };
}
