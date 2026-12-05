import type { Database } from './driver.js';
import type { MaintenanceRepository } from '../types.js';
import { NOT_SET_ASIDE, UPLOAD_CONFIRMED } from './visibility.js';
import { marks } from './sql.js';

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

    async hitWindow(name, subject, windowMs, now) {
      const row = db.prepare(`
        INSERT INTO rate_windows (limiter, subject, started, window_ms, hits) VALUES (?, ?, ?, ?, 1)
        ON CONFLICT (limiter, subject) DO UPDATE SET
          started = CASE WHEN started + window_ms <= excluded.started THEN excluded.started ELSE started END,
          hits = CASE WHEN started + window_ms <= excluded.started THEN 1 ELSE hits + 1 END,
          window_ms = excluded.window_ms
        RETURNING hits`).get(name, subject, now, windowMs) as { hits: number };
      return row.hits;
    },

    async pruneWindows(now) {
      return db.prepare('DELETE FROM rate_windows WHERE started + window_ms <= ?').run(now).changes;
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
