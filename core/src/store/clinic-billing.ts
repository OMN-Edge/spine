import type { Query } from './postgres/query.js';
import { changed, many, one } from './postgres/query.js';
import type { AppBilling, ClinicBillingRepository } from './types.js';

/** What an app's clinics cost and how it stands with paying (docs/billing.md, "Clinics"), written once for both engines as `practices.ts` is: every statement is atomic on its own. */
const COLUMNS = 'app_id, free_until, payer, status, current_period_end, cancel_scheduled, told_at, subscribed, over_since, unpaid_since, month_unpaid, mailed';

const mails = (v: unknown): Record<string, string> => {
  try { const read: unknown = JSON.parse(String(v)); return read && typeof read === 'object' ? read as Record<string, string> : {}; } catch { return {}; }
};
const asBilling = (r: Record<string, unknown>): AppBilling => ({
  ...(r as unknown as AppBilling), payer: Number(r.payer), cancel_scheduled: Number(r.cancel_scheduled) === 1, subscribed: Number(r.subscribed) === 1, month_unpaid: Number(r.month_unpaid) === 1, mailed: mails(r.mailed),
});

export function clinicBillingRepository(q: Query): ClinicBillingRepository {
  return {
    async get(appId) {
      const r = await one(q, `SELECT ${COLUMNS} FROM app_billing WHERE app_id = $1`, [appId]);
      return r ? asBilling(r) : null;
    },
    async start(appId, freeUntil) {
      return (await changed(q, 'INSERT INTO app_billing (app_id, free_until) VALUES ($1, $2) ON CONFLICT (app_id) DO NOTHING', [appId, freeUntil])) === 1;
    },
    async keep(appId, payer, sub, toldAt) {
      return (await changed(q, `UPDATE app_billing SET status = $3, current_period_end = $4, cancel_scheduled = $5, told_at = $6, subscribed = 1,
          month_unpaid = CASE WHEN $3 = 'canceled' AND (status IN ('past_due', 'paused') OR over_since IS NOT NULL) THEN 1 ELSE month_unpaid END
        WHERE app_id = $1 AND payer = $2 AND (told_at IS NULL OR told_at <= $6)`, [appId, payer, sub.status, sub.current_period_end, sub.cancel_scheduled ? 1 : 0, toldAt])) === 1;
    },
    async setOver(appId, since) {
      if (since === null) await q('UPDATE app_billing SET over_since = NULL WHERE app_id = $1', [appId]);
      else await q('UPDATE app_billing SET over_since = $2 WHERE app_id = $1 AND over_since IS NULL', [appId, since]);
    },
    async setUnpaid(appId, since) {
      if (since === null) await q('UPDATE app_billing SET unpaid_since = NULL WHERE app_id = $1', [appId]);
      else await q('UPDATE app_billing SET unpaid_since = $2 WHERE app_id = $1 AND unpaid_since IS NULL', [appId, since]);
    },
    async settled(appId) {
      await q('UPDATE app_billing SET over_since = NULL, month_unpaid = 0 WHERE app_id = $1', [appId]);
    },
    async payerLeft(appId, payer) {
      await q('UPDATE app_billing SET payer = payer + 1, status = NULL, current_period_end = NULL, cancel_scheduled = 0, told_at = NULL, over_since = NULL, unpaid_since = NULL, month_unpaid = 0, subscribed = 0 WHERE app_id = $1 AND payer = $2', [appId, payer]);
    },
    async claimMail(appId, kind, what) {
      // Written only over what was read: of two at once, one finds it changed and looks again.
      for (let tries = 0; tries < 5; tries++) {
        const r = await one(q, 'SELECT mailed FROM app_billing WHERE app_id = $1', [appId]);
        if (!r) return false;
        const before = String(r.mailed), sent = mails(before);
        if (sent[kind] === what) return false;
        if ((await changed(q, 'UPDATE app_billing SET mailed = $3 WHERE app_id = $1 AND mailed = $2', [appId, before, JSON.stringify({ ...sent, [kind]: what })])) === 1) return true;
      }
      return false;
    },
    async apps() {
      return (await many(q, `SELECT a.id, a.name, a.state, a.user_id FROM clinic_apps a LEFT JOIN app_billing b ON b.app_id = a.id
        WHERE a.state = 'open' OR b.app_id IS NOT NULL ORDER BY a.created_at, a.id`)) as Array<{ id: string; name: string; state: string; user_id: string | null }>;
    },
    async use(appId, from, to) {
      const rows = await many(q, `SELECT c.id, c.name, c.bytes,
          (SELECT COUNT(*) FROM backbone_files f WHERE f.clinic_id = c.id AND f.kind = 'care') AS patients,
          (SELECT COUNT(*) FROM backbone_files f WHERE f.clinic_id = c.id AND f.kind = 'care'
            AND EXISTS (SELECT 1 FROM backbone_records r WHERE r.clinic_id = f.clinic_id AND r.file_id = f.file_id AND r.created_at >= $2 AND r.created_at < $3)) AS treated,
          (SELECT COALESCE(SUM(d.bytes), 0) FROM clinic_reads d WHERE d.clinic_id = c.id AND d.day >= $4 AND d.day < $5) AS read_bytes
        FROM backbone_clinics c WHERE c.app_id = $1 ORDER BY c.created_at, c.id`, [appId, from, to, from.slice(0, 10), to.slice(0, 10)]);
      return rows.map(r => ({ id: String(r.id), name: String(r.name), patients: Number(r.patients), treated: Number(r.treated), stored_bytes: Number(r.bytes), read_bytes: Number(r.read_bytes) }));
    },
    async countRead(clinicId, day, bytes) {
      await q(`INSERT INTO clinic_reads (clinic_id, day, bytes) VALUES ($1, $2, CAST($3 AS BIGINT))
        ON CONFLICT (clinic_id, day) DO UPDATE SET bytes = clinic_reads.bytes + excluded.bytes`, [clinicId, day, bytes]);
    },
    async pruneReads(beforeDay) {
      return changed(q, 'DELETE FROM clinic_reads WHERE day < $1', [beforeDay]);
    },
  };
}
