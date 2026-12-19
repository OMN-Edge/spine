import type { Database } from './driver.js';
import { owner } from '../owner.js';
import type { ImportItem, ImportReport, ImportReportRepository } from '../types.js';

const COLUMNS = 'id, filename, kind, summary, items, created_at, seen_at';

const asReport = (r: Record<string, unknown>): ImportReport => ({
  id: String(r.id),
  filename: r.filename === null ? null : String(r.filename),
  kind: r.kind as ImportReport['kind'],
  summary: JSON.parse(String(r.summary)) as Record<string, unknown>,
  items: JSON.parse(String(r.items)) as ImportItem[],
  created_at: String(r.created_at),
  seen_at: r.seen_at === null ? null : String(r.seen_at),
});

/** Every statement filters by `user_id` (SECURITY.md P12). */
export function importReportRepository(db: Database): ImportReportRepository {
  const insert = db.prepare(`INSERT INTO import_reports (id, user_id, filename, kind, summary, items, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`);
  const unseen = db.prepare(`SELECT ${COLUMNS} FROM import_reports WHERE user_id = ? AND seen_at IS NULL ORDER BY created_at DESC, id`);
  const one = db.prepare(`SELECT ${COLUMNS} FROM import_reports WHERE id = ? AND user_id = ?`);
  const seen = db.prepare('UPDATE import_reports SET seen_at = COALESCE(seen_at, ?) WHERE id = ? AND user_id = ?');
  const rewrite = db.prepare('UPDATE import_reports SET summary = ?, items = ? WHERE id = ? AND user_id = ?');
  return {
    async create(userId, r) {
      insert.run(r.id, owner(userId), r.filename, r.kind, JSON.stringify(r.summary), JSON.stringify(r.items), r.created_at);
    },
    async unseen(userId) {
      return (unseen.all(owner(userId)) as Array<Record<string, unknown>>).map(asReport);
    },
    async seen(userId, id, at) {
      return seen.run(at, id, owner(userId)).changes > 0;
    },
    async fileFailed(userId, id, at) {
      const row = one.get(id, owner(userId)) as Record<string, unknown> | undefined;
      if (!row) return;
      const report = asReport(row);
      let failed = 0;
      const items = report.items.map(i => {
        if (i.at !== at || i.outcome !== 'restored') return i;
        failed += i.documents ?? 0;
        return { ...i, outcome: 'failed' as const };
      });
      if (items.every((i, n) => i === report.items[n])) return;
      const summary = { ...report.summary, restored: Number(report.summary.restored ?? 0) - failed, failed: Number(report.summary.failed ?? 0) + failed };
      rewrite.run(JSON.stringify(summary), JSON.stringify(items), id, owner(userId));
    },
    async fileRestored(userId, id, at) {
      const row = one.get(id, owner(userId)) as Record<string, unknown> | undefined;
      if (!row) return;
      const report = asReport(row);
      let restored = 0;
      const items = report.items.map(i => {
        if (i.at !== at || i.outcome !== 'failed') return i;
        restored += i.documents ?? 0;
        return { ...i, outcome: 'restored' as const };
      });
      if (items.every((i, n) => i === report.items[n])) return;
      const summary = { ...report.summary, restored: Number(report.summary.restored ?? 0) + restored, failed: Math.max(0, Number(report.summary.failed ?? 0) - restored) };
      rewrite.run(JSON.stringify(summary), JSON.stringify(items), id, owner(userId));
    },
  };
}
