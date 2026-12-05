import type { Database } from './driver.js';
import type { JobLevel, OperatorLogRecord, StaffRecord, StaffRepository, SupportHolderRecord, SupportKeyRecord } from '../types.js';
import { countOf } from './sql.js';

const STAFF_COLUMNS = 'user_id, support, billing, marketing, given_by, given_at, notice_days, notice_from, notice_to, notice_mode, read_languages, morning_on, last_notice_at';
const LOG_COLUMNS = 'id, at, actor_id, subject_id, kind, detail';
const KEY_COLUMNS = 'id, public_key, made_by, made_at, retired_at';
const HOLDER_COLUMNS = 'key_id, user_id, sealed, boxed, given_by, given_at';

const asStaff = (r: Record<string, unknown>): StaffRecord => ({ ...(r as unknown as StaffRecord), support: r.support === 1, billing: r.billing as JobLevel, marketing: r.marketing as JobLevel });

/** The operator's side (store/types.ts, exception 10): reached only by routes that checked the job first. */
export function staffRepository(db: Database): StaffRepository {
  const get = db.prepare(`SELECT ${STAFF_COLUMNS} FROM staff_roles WHERE user_id = ?`);
  const list = db.prepare(`SELECT ${STAFF_COLUMNS} FROM staff_roles ORDER BY given_at`);
  const put = db.prepare(`INSERT INTO staff_roles (user_id, support, billing, marketing, given_by, given_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (user_id) DO UPDATE SET support = excluded.support, billing = excluded.billing, marketing = excluded.marketing, given_by = excluded.given_by, given_at = excluded.given_at`);
  const remove = db.prepare('DELETE FROM staff_roles WHERE user_id = ?');
  const notices = db.prepare(`INSERT INTO staff_roles (user_id, given_at, notice_days, notice_from, notice_to, notice_mode, read_languages) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (user_id) DO UPDATE SET notice_days = excluded.notice_days, notice_from = excluded.notice_from, notice_to = excluded.notice_to, notice_mode = excluded.notice_mode, read_languages = excluded.read_languages`);
  const morning = db.prepare('UPDATE staff_roles SET morning_on = ? WHERE user_id = ? AND (morning_on IS NULL OR morning_on <> ?)');
  const notice = db.prepare('UPDATE staff_roles SET last_notice_at = ? WHERE user_id = ? AND (last_notice_at IS NULL OR last_notice_at < ?)');
  const log = db.prepare('INSERT INTO operator_log (at, actor_id, subject_id, kind, detail) VALUES (?, ?, ?, ?, ?)');
  const logPage = db.prepare(`SELECT ${LOG_COLUMNS} FROM operator_log ORDER BY at DESC, id DESC LIMIT ? OFFSET ?`);
  const logCount = db.prepare('SELECT COUNT(*) AS n FROM operator_log');
  const pruneLog = db.prepare('DELETE FROM operator_log WHERE at < ?');
  const current = db.prepare(`SELECT ${KEY_COLUMNS} FROM support_keys WHERE retired_at IS NULL ORDER BY made_at DESC LIMIT 1`);
  const keys = db.prepare(`SELECT ${KEY_COLUMNS} FROM support_keys ORDER BY made_at`);
  const addKey = db.prepare('INSERT INTO support_keys (id, public_key, made_by, made_at) VALUES (?, ?, ?, ?)');
  const retire = db.prepare('UPDATE support_keys SET retired_at = ? WHERE id = ? AND retired_at IS NULL');
  const holders = db.prepare(`SELECT ${HOLDER_COLUMNS} FROM support_holders WHERE key_id = ? ORDER BY given_at`);
  const heldBy = db.prepare(`SELECT ${HOLDER_COLUMNS} FROM support_holders WHERE user_id = ? ORDER BY given_at`);
  const putHolder = db.prepare(`INSERT INTO support_holders (key_id, user_id, sealed, boxed, given_by, given_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (key_id, user_id) DO UPDATE SET sealed = excluded.sealed, boxed = excluded.boxed, given_by = excluded.given_by, given_at = excluded.given_at`);
  const removeHolder = db.prepare('DELETE FROM support_holders WHERE user_id = ?');
  const makeKey = db.transaction((k: Omit<SupportKeyRecord, 'retired_at'>, replacing: string | null): boolean => {
    const now = current.get() as SupportKeyRecord | undefined;
    if ((now?.id ?? null) !== replacing) return false;
    if (now) retire.run(k.made_at, now.id);
    addKey.run(k.id, k.public_key, k.made_by, k.made_at);
    return true;
  });
  return {
    async get(userId) { const r = get.get(userId) as Record<string, unknown> | undefined; return r ? asStaff(r) : null; },
    async list() { return (list.all() as Array<Record<string, unknown>>).map(asStaff); },
    async put(userId, jobs, by, at) { put.run(userId, jobs.support ? 1 : 0, jobs.billing, jobs.marketing, by, at); },
    async remove(userId) { remove.run(userId); },
    async setNotices(userId, n, at) { notices.run(userId, at, n.days, n.from, n.to, n.mode, n.languages ?? ''); },
    async claimMorning(userId, day) { return morning.run(day, userId, day).changes > 0; },
    async claimNotice(userId, at, notBefore) { return notice.run(at, userId, notBefore).changes > 0; },
    async log(e) { log.run(e.at, e.actor_id, e.subject_id, e.kind, e.detail); },
    async logPage(limit, offset = 0) { return logPage.all(limit, offset) as OperatorLogRecord[]; },
    async logCount() { return countOf(logCount); },
    async pruneLog(before) { return pruneLog.run(before).changes; },
    async supportKey() { return (current.get() as SupportKeyRecord | undefined) ?? null; },
    async supportKeys() { return keys.all() as SupportKeyRecord[]; },
    async makeSupportKey(k, replacing) { return makeKey(k, replacing); },
    async holders(keyId) { return holders.all(keyId) as SupportHolderRecord[]; },
    async heldBy(userId) { return heldBy.all(userId) as SupportHolderRecord[]; },
    async putHolder(h) { putHolder.run(h.key_id, h.user_id, h.sealed, h.boxed, h.given_by, h.given_at); },
    async removeHolder(userId) { removeHolder.run(userId); },
  };
}
