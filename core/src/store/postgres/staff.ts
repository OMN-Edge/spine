import type { JobLevel, OperatorLogRecord, StaffRecord, StaffRepository, SupportHolderRecord, SupportKeyRecord } from '../types.js';
import { changed, many, one, type Begin, type Query } from './query.js';

const STAFF_COLUMNS = 'user_id, support, billing, marketing, given_by, given_at, notice_days, notice_from, notice_to, notice_mode, read_languages, morning_on, last_notice_at';
const LOG_COLUMNS = 'id, at, actor_id, subject_id, kind, detail';
const KEY_COLUMNS = 'id, public_key, made_by, made_at, retired_at';
const HOLDER_COLUMNS = 'key_id, user_id, sealed, boxed, given_by, given_at';

const asStaff = (r: Record<string, unknown>): StaffRecord => ({
  ...(r as unknown as StaffRecord), support: Number(r.support) === 1, billing: r.billing as JobLevel, marketing: r.marketing as JobLevel,
  notice_from: Number(r.notice_from), notice_to: Number(r.notice_to),
});

/** The operator's side (store/types.ts, exception 10): reached only by routes that checked the job first. */
export function staffRepository(q: Query, begin: Begin): StaffRepository {
  return {
    async get(userId) { const r = await one(q, `SELECT ${STAFF_COLUMNS} FROM staff_roles WHERE user_id = $1`, [userId]); return r ? asStaff(r) : null; },
    async list() { return (await many(q, `SELECT ${STAFF_COLUMNS} FROM staff_roles ORDER BY given_at`)).map(asStaff); },
    async put(userId, jobs, by, at) {
      await q(`INSERT INTO staff_roles (user_id, support, billing, marketing, given_by, given_at) VALUES ($1, $2, $3, $4, $5, $6)
        ON CONFLICT (user_id) DO UPDATE SET support = excluded.support, billing = excluded.billing, marketing = excluded.marketing, given_by = excluded.given_by, given_at = excluded.given_at`,
      [userId, jobs.support ? 1 : 0, jobs.billing, jobs.marketing, by, at]);
    },
    async remove(userId) { await q('DELETE FROM staff_roles WHERE user_id = $1', [userId]); },
    async setNotices(userId, n, at) {
      await q(`INSERT INTO staff_roles (user_id, given_at, notice_days, notice_from, notice_to, notice_mode, read_languages) VALUES ($1, $2, $3, $4, $5, $6, $7)
        ON CONFLICT (user_id) DO UPDATE SET notice_days = excluded.notice_days, notice_from = excluded.notice_from, notice_to = excluded.notice_to, notice_mode = excluded.notice_mode, read_languages = excluded.read_languages`,
      [userId, at, n.days, n.from, n.to, n.mode, n.languages ?? '']);
    },
    async claimMorning(userId, day) { return (await changed(q, 'UPDATE staff_roles SET morning_on = $1 WHERE user_id = $2 AND (morning_on IS NULL OR morning_on <> $1)', [day, userId])) > 0; },
    async claimNotice(userId, at, notBefore) { return (await changed(q, 'UPDATE staff_roles SET last_notice_at = $1 WHERE user_id = $2 AND (last_notice_at IS NULL OR last_notice_at < $3)', [at, userId, notBefore])) > 0; },
    async log(e) { await q('INSERT INTO operator_log (at, actor_id, subject_id, kind, detail) VALUES ($1, $2, $3, $4, $5)', [e.at, e.actor_id, e.subject_id, e.kind, e.detail]); },
    async logPage(limit, offset = 0) { return (await many<OperatorLogRecord>(q, `SELECT ${LOG_COLUMNS} FROM operator_log ORDER BY at DESC, id DESC LIMIT $1 OFFSET $2`, [limit, offset])).map(r => ({ ...r, id: Number(r.id) })); },
    async logCount() { return Number((await one<{ n: number }>(q, 'SELECT COUNT(*) AS n FROM operator_log'))!.n); },
    async pruneLog(before) { return changed(q, 'DELETE FROM operator_log WHERE at < $1', [before]); },
    async supportKey() { return one<SupportKeyRecord>(q, `SELECT ${KEY_COLUMNS} FROM support_keys WHERE retired_at IS NULL ORDER BY made_at DESC LIMIT 1`); },
    async supportKeys() { return many<SupportKeyRecord>(q, `SELECT ${KEY_COLUMNS} FROM support_keys ORDER BY made_at`); },
    async makeSupportKey(k, replacing) {
      return begin(async run => {
        // One key is made at a time: the table is locked so two administrators pressing at once make one.
        await run('LOCK TABLE support_keys IN EXCLUSIVE MODE');
        const now = await one<SupportKeyRecord>(run, `SELECT ${KEY_COLUMNS} FROM support_keys WHERE retired_at IS NULL ORDER BY made_at DESC LIMIT 1`);
        if ((now?.id ?? null) !== replacing) return false;
        if (now) await run('UPDATE support_keys SET retired_at = $1 WHERE id = $2 AND retired_at IS NULL', [k.made_at, now.id]);
        await run('INSERT INTO support_keys (id, public_key, made_by, made_at) VALUES ($1, $2, $3, $4)', [k.id, k.public_key, k.made_by, k.made_at]);
        return true;
      });
    },
    async holders(keyId) { return many<SupportHolderRecord>(q, `SELECT ${HOLDER_COLUMNS} FROM support_holders WHERE key_id = $1 ORDER BY given_at`, [keyId]); },
    async heldBy(userId) { return many<SupportHolderRecord>(q, `SELECT ${HOLDER_COLUMNS} FROM support_holders WHERE user_id = $1 ORDER BY given_at`, [userId]); },
    async putHolder(h) {
      await q(`INSERT INTO support_holders (key_id, user_id, sealed, boxed, given_by, given_at) VALUES ($1, $2, $3, $4, $5, $6)
        ON CONFLICT (key_id, user_id) DO UPDATE SET sealed = excluded.sealed, boxed = excluded.boxed, given_by = excluded.given_by, given_at = excluded.given_at`,
      [h.key_id, h.user_id, h.sealed, h.boxed, h.given_by, h.given_at]);
    },
    async removeHolder(userId) { await q('DELETE FROM support_holders WHERE user_id = $1', [userId]); },
  };
}
