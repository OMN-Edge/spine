import type { Query } from './postgres/query.js';
import { changed, countOf, many, one } from './postgres/query.js';
import { owner } from './owner.js';
import type { PracticeAskRecord, PracticeFields, PracticeGrantRecord, PracticeLinkRecord, PracticeMessageRecord, PracticeRecord, PracticeRepository } from './types.js';

/**
 * Doctors on Spine (SECURITY.md **M-60**), written once for both engines: every statement is one statement, atomic on its own in SQLite and
 * Postgres alike, so no transaction is needed and the two stores run the same text (`sqlite/practices.ts` hands it a `Query` over SQLite).
 * Every method names the acting account, as the patient or as the practice (SECURITY.md P12); `bySlug`, `ofUsers` and the review queue are
 * the exceptions listed in `types.ts`.
 */

const PRACTICE_COLUMNS = 'user_id, slug, state, title, name, practises, about, languages, hours, places, photo, register_body, register_number, register_link, register_found, register_at, review_note, reviewed_by, reviewed_at, created_at, updated_at';
const LINK_COLUMNS = 'id, user_id, practice_user_id, state, via, patient_pin, doctor_pin, created_at, ended_at, ended_by, last_at, last_from, patient_seen_at, doctor_seen_at';
const ASK_COLUMNS = 'id, user_id, practice_user_id, share_id, note, state, created_at, answered_at';
const GRANT_COLUMNS = 'g.share_id, g.user_id, g.practice_user_id, g.wrapped_key, g.ends_at, g.created_at';

const list = (v: unknown): string[] => {
  try { const parsed = JSON.parse(String(v ?? '[]')); return Array.isArray(parsed) ? parsed.filter((s): s is string => typeof s === 'string') : []; } catch { return []; }
};
const asPractice = (r: Record<string, unknown>): PracticeRecord => ({ ...(r as unknown as PracticeRecord), languages: list(r.languages), places: list(r.places) });
const asMessage = (r: Record<string, unknown>): PracticeMessageRecord => ({ ...(r as unknown as PracticeMessageRecord), seq: Number(r.seq) });
/** A grant is live while its share is: not revoked, not ended, and the grant's own end not passed. */
const LIVE = 'JOIN shared_bundles b ON b.id = g.share_id AND b.user_id = g.user_id AND b.revoked_at IS NULL AND b.expires_at > $2 AND g.ends_at > $2';

export function practiceRepository(q: Query): PracticeRepository {
  const link = async (userId: string, linkId: string) => {
    const r = await one(q, `SELECT ${LINK_COLUMNS} FROM practice_links WHERE id = $1 AND (user_id = $2 OR practice_user_id = $2)`, [linkId, owner(userId)]);
    return (r as PracticeLinkRecord | null) ?? null;
  };
  return {
    async mine(userId) {
      const r = await one(q, `SELECT ${PRACTICE_COLUMNS} FROM practices WHERE user_id = $1`, [owner(userId)]);
      return r ? asPractice(r) : null;
    },
    async save(userId, f: PracticeFields, slug, now) {
      const id = owner(userId);
      await q(`INSERT INTO practices (user_id, slug, title, name, practises, about, languages, hours, places, photo, created_at, updated_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $11)
        ON CONFLICT (user_id) DO UPDATE SET title = excluded.title, name = excluded.name, practises = excluded.practises, about = excluded.about,
          languages = excluded.languages, hours = excluded.hours, places = excluded.places, photo = excluded.photo, updated_at = excluded.updated_at`,
      [id, slug, f.title, f.name, f.practises, f.about, JSON.stringify(f.languages), f.hours, JSON.stringify(f.places), f.photo, now]);
      return asPractice((await one(q, `SELECT ${PRACTICE_COLUMNS} FROM practices WHERE user_id = $1`, [id]))!);
    },
    async setRegister(userId, e, state, now) {
      // A declined practice can try again with another entry; an open one keeps its state when only its number is written again.
      await q(`UPDATE practices SET register_body = $2, register_number = $3, register_link = $4, register_found = $5, register_at = $6, updated_at = $6,
        state = CASE WHEN state = 'open' AND $7 = 'open' THEN 'open' ELSE $7 END, review_note = NULL WHERE user_id = $1`,
      [owner(userId), e.body, e.number, e.link, e.found, now, state]);
    },

    async bySlug(slug) {
      const r = await one(q, `SELECT ${PRACTICE_COLUMNS} FROM practices WHERE slug = $1`, [slug]);
      return r ? asPractice(r) : null;
    },
    async ofUsers(userIds) {
      if (userIds.length === 0) return [];
      const marks = userIds.map((_, i) => `$${i + 1}`).join(', ');
      return (await many(q, `SELECT ${PRACTICE_COLUMNS} FROM practices WHERE user_id IN (${marks})`, userIds)).map(asPractice);
    },

    async waiting() {
      return (await many(q, `SELECT ${PRACTICE_COLUMNS} FROM practices WHERE state = 'review' ORDER BY register_at, user_id`)).map(asPractice);
    },
    async decide(practiceUserId, state, note, reviewerId, now) {
      return (await changed(q, "UPDATE practices SET state = $2, review_note = $3, reviewed_by = $4, reviewed_at = $5, updated_at = $5 WHERE user_id = $1 AND state = 'review'",
        [practiceUserId, state, note, owner(reviewerId), now])) === 1;
    },

    async connect(userId, practiceUserId, via, id, now) {
      const patient = owner(userId);
      await q(`INSERT INTO practice_links (id, user_id, practice_user_id, via, created_at) VALUES ($1, $2, $3, $4, $5)
        ON CONFLICT (user_id, practice_user_id) DO UPDATE SET state = 'open', ended_at = NULL, ended_by = NULL,
          via = CASE WHEN practice_links.state = 'open' THEN practice_links.via ELSE excluded.via END`,
      [id, patient, practiceUserId, via, now]);
      return (await one(q, `SELECT ${LINK_COLUMNS} FROM practice_links WHERE user_id = $1 AND practice_user_id = $2`, [patient, practiceUserId])) as unknown as PracticeLinkRecord;
    },
    async linksOf(userId) {
      return many<PracticeLinkRecord>(q, `SELECT ${LINK_COLUMNS} FROM practice_links WHERE user_id = $1 ORDER BY COALESCE(last_at, created_at) DESC`, [owner(userId)]);
    },
    async patientsOf(practiceUserId) {
      return many<PracticeLinkRecord>(q, `SELECT ${LINK_COLUMNS} FROM practice_links WHERE practice_user_id = $1 ORDER BY COALESCE(last_at, created_at) DESC`, [owner(practiceUserId)]);
    },
    link,
    async end(userId, linkId, now) {
      const id = owner(userId);
      return (await changed(q, "UPDATE practice_links SET state = 'ended', ended_at = $3, ended_by = $2 WHERE id = $1 AND (user_id = $2 OR practice_user_id = $2) AND state = 'open'", [linkId, id, now])) === 1;
    },
    async pin(userId, linkId, pin) {
      const id = owner(userId);
      return (await changed(q, `UPDATE practice_links SET patient_pin = CASE WHEN user_id = $2 THEN $3 ELSE patient_pin END,
        doctor_pin = CASE WHEN practice_user_id = $2 THEN $3 ELSE doctor_pin END WHERE id = $1 AND (user_id = $2 OR practice_user_id = $2)`, [linkId, id, pin])) === 1;
    },
    async seen(userId, linkId, now) {
      const id = owner(userId);
      await q(`UPDATE practice_links SET patient_seen_at = CASE WHEN user_id = $2 THEN $3 ELSE patient_seen_at END,
        doctor_seen_at = CASE WHEN practice_user_id = $2 THEN $3 ELSE doctor_seen_at END WHERE id = $1 AND (user_id = $2 OR practice_user_id = $2)`, [linkId, id, now]);
    },

    async ask(practiceUserId, ownerId, shareId, note, id, now) {
      const doctor = owner(practiceUserId);
      // One ask for each link; an account the patient said never to hear from again is stored as asked and told the same.
      const never = await countOf(q, "SELECT COUNT(*) AS n FROM practice_asks WHERE practice_user_id = $1 AND user_id = $2 AND state = 'never'", [doctor, ownerId]);
      const n = await changed(q, `INSERT INTO practice_asks (id, user_id, practice_user_id, share_id, note, state, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7)
        ON CONFLICT (practice_user_id, share_id) DO NOTHING`, [id, ownerId, doctor, shareId, note, never > 0 ? 'never' : 'waiting', now]);
      return n === 1 ? 'ok' : 'asked';
    },
    async asksTo(userId) {
      return many<PracticeAskRecord>(q, `SELECT ${ASK_COLUMNS} FROM practice_asks WHERE user_id = $1 AND state = 'waiting' ORDER BY created_at`, [owner(userId)]);
    },
    async asksBy(practiceUserId) {
      return many<PracticeAskRecord>(q, `SELECT ${ASK_COLUMNS} FROM practice_asks WHERE practice_user_id = $1 ORDER BY created_at DESC`, [owner(practiceUserId)]);
    },
    async answer(userId, askId, answer, now) {
      const id = owner(userId);
      const n = await changed(q, "UPDATE practice_asks SET state = $3, answered_at = $4 WHERE id = $1 AND user_id = $2 AND state = 'waiting'", [askId, id, answer, now]);
      if (n !== 1) return null;
      if (answer === 'never') {
        const r = await one<{ practice_user_id: string }>(q, 'SELECT practice_user_id FROM practice_asks WHERE id = $1 AND user_id = $2', [askId, id]);
        if (r) await q("UPDATE practice_asks SET state = 'never' WHERE user_id = $1 AND practice_user_id = $2 AND state = 'waiting'", [id, r.practice_user_id]);
      }
      return one<PracticeAskRecord>(q, `SELECT ${ASK_COLUMNS} FROM practice_asks WHERE id = $1 AND user_id = $2`, [askId, id]);
    },

    async grant(userId, g) {
      const id = owner(userId);
      // Only a share the account itself holds can be addressed, and only to a practice it is connected with.
      return (await changed(q, `INSERT INTO practice_grants (share_id, user_id, practice_user_id, wrapped_key, ends_at, created_at)
        SELECT $1, $2, $3, $4, $5, $6 WHERE EXISTS (SELECT 1 FROM shared_bundles WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL)
          AND EXISTS (SELECT 1 FROM practice_links WHERE user_id = $2 AND practice_user_id = $3 AND state = 'open')
        ON CONFLICT (share_id) DO UPDATE SET wrapped_key = excluded.wrapped_key, ends_at = excluded.ends_at WHERE practice_grants.user_id = excluded.user_id AND practice_grants.practice_user_id = excluded.practice_user_id`,
      [g.share_id, id, g.practice_user_id, g.wrapped_key, g.ends_at, g.created_at])) === 1;
    },
    async grantsTo(practiceUserId, now) {
      return many<PracticeGrantRecord>(q, `SELECT ${GRANT_COLUMNS} FROM practice_grants g ${LIVE}
        JOIN practice_links l ON l.user_id = g.user_id AND l.practice_user_id = g.practice_user_id AND l.state = 'open'
        WHERE g.practice_user_id = $1 ORDER BY g.created_at DESC`, [owner(practiceUserId), now]);
    },
    async grantsBy(userId, now) {
      return many<PracticeGrantRecord>(q, `SELECT ${GRANT_COLUMNS} FROM practice_grants g ${LIVE} WHERE g.user_id = $1 ORDER BY g.created_at DESC`, [owner(userId), now]);
    },
    async dropGrant(userId, shareId) {
      await q('DELETE FROM practice_grants WHERE user_id = $1 AND share_id = $2', [owner(userId), shareId]);
    },

    async post(userId, linkId, body, now, maxPerDay) {
      const id = owner(userId);
      const l = await link(id, linkId);
      if (!l || l.state !== 'open') return null;
      const day = now.slice(0, 10);
      const today = await countOf(q, 'SELECT COUNT(*) AS n FROM practice_messages WHERE link_id = $1 AND user_id = $2 AND created_at >= $3', [linkId, id, day]);
      if (today >= maxPerDay) return 'too_many';
      const r = await one<{ seq: number | string }>(q, `INSERT INTO practice_messages (link_id, seq, user_id, body, created_at)
        SELECT $1, COALESCE(MAX(seq), 0) + 1, $2, $3, $4 FROM practice_messages WHERE link_id = $1 RETURNING seq`, [linkId, id, body, now]);
      if (!r) return null;
      await q('UPDATE practice_links SET last_at = $2, last_from = $3 WHERE id = $1', [linkId, now, id]);
      return Number(r.seq);
    },
    async messages(userId, linkId, after) {
      if (!(await link(userId, linkId))) return [];
      return (await many(q, 'SELECT link_id, seq, user_id, body, created_at FROM practice_messages WHERE link_id = $1 AND seq > $2 ORDER BY seq LIMIT 200', [linkId, after])).map(asMessage);
    },
  };
}
