import type { Query } from './postgres/query.js';
import { changed, countOf, many, one } from './postgres/query.js';
import { owner } from './owner.js';
import { PRACTICE_END_SHARES } from './practice-schema.js';
import { APP_METRICS } from './types.js';
import type { AppEventKind, AppEventRecord, AppGrantRecord, AppMetric, AppRepository, AppUsageMonth, ClinicAppRecord, OAuthCodeRecord, InboxDeliveryRecord, InboxRecord, InboxReplyRecord, InboxRepository, InboxStudyRecord, PracticeAskRecord, PracticeCertificateRecord, PracticeFields, PracticeGrantRecord, PracticeLinkRecord, PracticeMessageRecord, PracticeRecord, PracticeRepository, PracticeTrailRecord } from './types.js';

/**
 * Doctors on Spine (SECURITY.md **M-60**), written once for both engines: every statement is one statement, atomic on its own in SQLite and
 * Postgres alike, so no transaction is needed and the two stores run the same text (`sqlite/practices.ts` hands it a `Query` over SQLite).
 * Every method names the acting account, as the patient or as the practice (SECURITY.md P12); `bySlug`, `ofUsers` and the review queue are
 * the exceptions listed in `types.ts`.
 */

const PRACTICE_COLUMNS = 'user_id, slug, state, title, name, practises, about, languages, hours, places, photo, register_body, register_number, register_link, register_found, register_at, review_note, reviewed_by, reviewed_at, created_at, updated_at';
const LINK_COLUMNS = 'id, user_id, practice_user_id, state, via, patient_pin, doctor_pin, created_at, ended_at, ended_by, last_at, last_from, patient_seen_at, doctor_seen_at';
const ASK_COLUMNS = 'id, user_id, practice_user_id, share_id, note, state, created_at, answered_at';
const CERTIFICATE_COLUMNS = 'user_id, object_key, content_type, size, fingerprint, uploaded_at';
const TRAIL_COLUMNS = 'id, user_id, register_body, register_number, name, fingerprint, fraud, fraud_of, fraud_note, email, profile, certificate_key, certificate_type, account_gone, created_at, updated_at';
const GRANT_COLUMNS = 'g.share_id, g.user_id, g.practice_user_id, g.wrapped_key, g.ends_at, g.created_at';

const list = (v: unknown): string[] => {
  try { const parsed = JSON.parse(String(v ?? '[]')); return Array.isArray(parsed) ? parsed.filter((s): s is string => typeof s === 'string') : []; } catch { return []; }
};
const asPractice = (r: Record<string, unknown>): PracticeRecord => ({ ...(r as unknown as PracticeRecord), languages: list(r.languages), places: list(r.places) });
const asTrail = (r: Record<string, unknown>): PracticeTrailRecord => ({ ...(r as unknown as PracticeTrailRecord), fingerprint: (r.fingerprint as string) || null, fraud: Number(r.fraud) === 1, account_gone: Number(r.account_gone) === 1 });
/** A register number as compared and kept in the trail: case, spaces, dots, dashes and slashes folded, so "40 172 236" and "40172236" are one. */
export const foldNumber = (n: string) => n.toLowerCase().replace(/[\s.\-/]/g, '');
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
    async setRegister(userId, e, now) {
      // Every practice waits for a person after its register entry (docs/doctors.md): what the dentists' register said is for that person to read.
      await q(`UPDATE practices SET register_body = $2, register_number = $3, register_link = $4, register_found = $5, register_at = $6, updated_at = $6,
        state = 'review', review_note = CASE WHEN state = 'declined' THEN review_note ELSE NULL END
        WHERE user_id = $1 AND NOT EXISTS (SELECT 1 FROM practice_trail WHERE fraud_of = $1)`,
      [owner(userId), e.body, e.number, e.link, e.found, now]);
    },
    async toReview(userId, now) {
      await q("UPDATE practices SET state = 'review', updated_at = $2 WHERE user_id = $1 AND state IN ('open', 'review')", [owner(userId), now]);
    },
    async declinedAsFraud(userId) {
      return (await countOf(q, 'SELECT COUNT(*) AS n FROM practice_trail WHERE fraud_of = $1', [owner(userId)])) > 0;
    },

    async certificate(userId) {
      const r = await one(q, `SELECT ${CERTIFICATE_COLUMNS} FROM practice_certificates WHERE user_id = $1`, [owner(userId)]);
      return r ? ({ ...(r as unknown as PracticeCertificateRecord), size: Number(r.size) }) : null;
    },
    async setCertificate(userId, c) {
      const id = owner(userId);
      const before = await one<{ object_key: string }>(q, 'SELECT object_key FROM practice_certificates WHERE user_id = $1', [id]);
      await q(`INSERT INTO practice_certificates (user_id, object_key, content_type, size, fingerprint, uploaded_at) VALUES ($1, $2, $3, CAST($4 AS INTEGER), $5, $6)
        ON CONFLICT (user_id) DO UPDATE SET object_key = excluded.object_key, content_type = excluded.content_type, size = excluded.size,
          fingerprint = excluded.fingerprint, uploaded_at = excluded.uploaded_at`, [id, c.object_key, c.content_type, c.size, c.fingerprint, c.uploaded_at]);
      return before && before.object_key !== c.object_key ? before.object_key : null;
    },
    async certificateHeld(objectKey) {
      return (await countOf(q, 'SELECT COUNT(*) AS n FROM practice_trail WHERE certificate_key = $1', [objectKey])) > 0;
    },
    async remember(userId, e, id, now) {
      await q(`INSERT INTO practice_trail (id, user_id, register_body, register_number, name, fingerprint, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $7)
        ON CONFLICT (user_id, register_body, register_number, fingerprint) DO UPDATE SET name = excluded.name, updated_at = excluded.updated_at`,
      [id, owner(userId), e.body, foldNumber(e.number), e.name, e.fingerprint ?? '', now]);
    },
    async seenBefore(userId, e) {
      const number = foldNumber(e.number);
      // A number matches only when there is one (a physician may give none); a certificate matches by its fingerprint. Frauds come first, so a run of
      // throwaway entries cannot push one out of the twenty; the account's own rows only when they were a fraud's.
      return (await many(q, `SELECT ${TRAIL_COLUMNS} FROM practice_trail WHERE (user_id IS NULL OR user_id <> $1 OR fraud = 1)
        AND ((register_body = $2 AND register_number = $3 AND $3 <> '') OR (fingerprint <> '' AND fingerprint = $4) OR fraud_of = $1)
        ORDER BY fraud DESC, updated_at DESC LIMIT 20`, [owner(userId), e.body, number, e.fingerprint ?? ''])).map(asTrail);
    },
    async declineAsFraud(practiceUserId, k, reviewerId, now) {
      const id = owner(practiceUserId);
      const n = await changed(q, "UPDATE practices SET state = 'declined', review_note = $2, reviewed_by = $3, reviewed_at = $4, updated_at = $4 WHERE user_id = $1",
        [id, k.note, owner(reviewerId), now]);
      if (n !== 1) return false;
      // Nobody stays connected with it, nothing addressed to it opens, and no patient can connect again on their own (ended by the practice).
      await q("UPDATE practice_links SET state = 'ended', ended_at = $2, ended_by = practice_user_id WHERE practice_user_id = $1 AND state = 'open'", [id, now]);
      // The links patients shared with it end here, before their grants go: a patient's device ends only the links it is still shown.
      for (const text of PRACTICE_END_SHARES) await q(text, [id, now]);
      await q('DELETE FROM practice_grants WHERE practice_user_id = $1', [id]);
      // A practice that never gave a register entry has no row yet: one is made, so what is kept is kept.
      const p = await one<{ name: string; register_body: string | null; register_number: string | null }>(q, 'SELECT name, register_body, register_number FROM practices WHERE user_id = $1', [id]);
      await q(`INSERT INTO practice_trail (id, user_id, register_body, register_number, name, fingerprint, created_at, updated_at)
        SELECT $2, $1, $3, $4, $5, '', $6, $6 WHERE NOT EXISTS (SELECT 1 FROM practice_trail WHERE user_id = $1)`,
      [id, `fraud-${id}`, p?.register_body ?? 'other', foldNumber(p?.register_number ?? ''), p?.name ?? '', now]);
      await q(`UPDATE practice_trail SET fraud = 1, fraud_of = $1, fraud_note = $2, email = $3, profile = $4, certificate_key = COALESCE($5, certificate_key),
        certificate_type = COALESCE($6, certificate_type), updated_at = $7 WHERE user_id = $1`, [id, k.note, k.email, k.profile, k.certificateKey, k.certificateType, now]);
      return true;
    },
    async frauds() {
      // One for each account declined: its newest row stands for the rest.
      return (await many(q, `SELECT ${TRAIL_COLUMNS} FROM practice_trail t WHERE fraud = 1
        AND NOT EXISTS (SELECT 1 FROM practice_trail n WHERE n.fraud_of = t.fraud_of AND (n.updated_at > t.updated_at OR (n.updated_at = t.updated_at AND n.id > t.id)))
        ORDER BY updated_at DESC LIMIT 200`)).map(asTrail);
    },
    async forgetFraud(trailId) {
      const r = await one(q, `SELECT ${TRAIL_COLUMNS} FROM practice_trail WHERE id = $1 AND fraud = 1`, [trailId]);
      if (!r) return null;
      // Every row of that account goes, with the email, the profile and the certificate they all hold.
      await q('DELETE FROM practice_trail WHERE fraud_of = $1', [r.fraud_of]);
      return asTrail(r);
    },
    async trail(trailId) {
      const r = await one(q, `SELECT ${TRAIL_COLUMNS} FROM practice_trail WHERE id = $1`, [trailId]);
      return r ? asTrail(r) : null;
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
          via = CASE WHEN practice_links.state = 'open' THEN practice_links.via ELSE excluded.via END
        WHERE practice_links.state = 'open' OR practice_links.ended_by IS NULL OR practice_links.ended_by <> practice_links.practice_user_id`,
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
      // Two messages at once can take the same next number on Postgres (each reads the highest before the other writes): the second tries again.
      let r: { seq: number | string } | null = null;
      for (let attempt = 0; attempt < 5 && !r; attempt++) {
        try {
          r = await one<{ seq: number | string }>(q, `INSERT INTO practice_messages (link_id, seq, user_id, body, created_at)
            SELECT $1, COALESCE(MAX(seq), 0) + 1, $2, $3, $4 FROM practice_messages WHERE link_id = $1 RETURNING seq`, [linkId, id, body, now]);
        } catch (err) {
          if (!/unique|duplicate|23505/i.test(`${(err as { code?: string }).code ?? ''} ${(err as Error).message}`) || attempt === 4) throw err;
        }
      }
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

const INBOX_COLUMNS = 'id, user_id, label, profile_id, public_key, sealed_private_key, token_hash, clinic_pin, app_id, state, created_at, ended_at, last_at, history_until';

/** A clinic's inbox (docs/integrations.md): every statement names the acting account, except the clinic's three, which name the inbox and its token's hash. */
export function inboxRepository(q: Query): InboxRepository {
  const own = (userId: string, inboxId: string) => one<InboxRecord>(q, `SELECT ${INBOX_COLUMNS} FROM clinic_inboxes WHERE id = $1 AND user_id = $2`, [inboxId, owner(userId)]);
  return {
    async create(userId, i) {
      await q('INSERT INTO clinic_inboxes (id, user_id, label, profile_id, public_key, sealed_private_key, token_hash, created_at, app_id, clinic_pin) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)',
        [i.id, owner(userId), i.label, i.profile_id, i.public_key, i.sealed_private_key, i.token_hash, i.created_at, i.app_id ?? null, i.clinic_pin ?? null]);
    },
    async openHistory(userId, inboxId, until, from) {
      return (await changed(q, "UPDATE clinic_inboxes SET history_until = $3 WHERE id = $1 AND user_id = $2 AND state = 'open' AND COALESCE(history_until, '') = $4", [inboxId, owner(userId), until, from ?? ''])) > 0;
    },
    async list(userId) {
      const rows = await many(q, `SELECT ${INBOX_COLUMNS.split(', ').map(c => `i.${c}`).join(', ')}, (SELECT COUNT(*) FROM clinic_deliveries d WHERE d.inbox_id = i.id) AS waiting
        FROM clinic_inboxes i WHERE i.user_id = $1 ORDER BY i.created_at DESC`, [owner(userId)]);
      return rows.map(r => ({ ...(r as unknown as InboxRecord), waiting: Number(r.waiting) }));
    },
    async end(userId, inboxId, now) {
      const id = owner(userId);
      // What waits goes with it: an ended inbox takes nothing more in, and the clinic is told nothing more.
      await q('DELETE FROM inbox_studies WHERE inbox_id = $1 AND user_id = $2', [inboxId, id]);
      await q('DELETE FROM clinic_deliveries WHERE inbox_id = $1 AND user_id = $2', [inboxId, id]);
      await q('DELETE FROM clinic_replies WHERE inbox_id = $1 AND user_id = $2', [inboxId, id]);
      return (await changed(q, "UPDATE clinic_inboxes SET state = 'ended', ended_at = $3 WHERE id = $1 AND user_id = $2 AND state = 'open'", [inboxId, id, now])) === 1;
    },
    async pin(userId, inboxId, pin) {
      return (await changed(q, 'UPDATE clinic_inboxes SET clinic_pin = $3 WHERE id = $1 AND user_id = $2 AND clinic_pin IS NULL', [inboxId, owner(userId), pin])) === 1;
    },
    async deliveries(userId, inboxId) {
      return many<InboxDeliveryRecord>(q, 'SELECT id, inbox_id, body, size, created_at FROM clinic_deliveries WHERE inbox_id = $1 AND user_id = $2 ORDER BY created_at, id', [inboxId, owner(userId)]);
    },
    async take(userId, inboxId, deliveryId) {
      return (await changed(q, 'DELETE FROM clinic_deliveries WHERE id = $1 AND inbox_id = $2 AND user_id = $3', [deliveryId, inboxId, owner(userId)])) === 1;
    },
    async reply(userId, inboxId, r) {
      const id = owner(userId);
      if ((await own(id, inboxId))?.state !== 'open') return false;
      await q('INSERT INTO clinic_replies (id, inbox_id, user_id, body, created_at) VALUES ($1, $2, $3, $4, $5)', [r.id, inboxId, id, r.body, r.created_at]);
      return true;
    },

    async byToken(inboxId, tokenHash) {
      return one<InboxRecord>(q, `SELECT ${INBOX_COLUMNS} FROM clinic_inboxes WHERE id = $1 AND token_hash = $2`, [inboxId, tokenHash]);
    },
    async deliver(inboxId, d, maxWaiting, maxBytes, maxAccountBytes, caps) {
      // One statement: the count and the bytes waiting are read where the row is written, so many sent at once cannot all pass. Beside the inbox and the
      // account, what waits in every inbox at once, and in the inboxes of one app, is bounded: the bodies are in this database.
      const n = await changed(q, `INSERT INTO clinic_deliveries (id, inbox_id, user_id, body, size, created_at)
        SELECT $1, i.id, i.user_id, $3, CAST($4 AS INTEGER), $5 FROM clinic_inboxes i WHERE i.id = $2 AND i.state = 'open'
          AND (SELECT COUNT(*) FROM clinic_deliveries WHERE inbox_id = $2) < $6
          AND (SELECT COALESCE(SUM(size), 0) FROM clinic_deliveries WHERE inbox_id = $2) + CAST($4 AS INTEGER) <= $7
          AND (SELECT COALESCE(SUM(size), 0) FROM clinic_deliveries WHERE user_id = i.user_id) + CAST($4 AS INTEGER) <= $8
          AND (SELECT COALESCE(SUM(size), 0) FROM clinic_deliveries) + CAST($4 AS INTEGER) <= CAST($9 AS BIGINT)
          AND (i.app_id IS NULL OR (SELECT COALESCE(SUM(x.size), 0) FROM clinic_deliveries x WHERE x.inbox_id IN (SELECT id FROM clinic_inboxes WHERE app_id = i.app_id)) + CAST($4 AS INTEGER) <= CAST($10 AS BIGINT))`,
      [d.id, inboxId, d.body, d.size, d.created_at, maxWaiting, maxBytes, maxAccountBytes, caps?.totalBytes ?? 1e15, caps?.appBytes ?? 1e15]);
      if (n === 1) await q('UPDATE clinic_inboxes SET last_at = $2 WHERE id = $1', [inboxId, d.created_at]);
      return n === 1 ? 'ok' : 'full';
    },
    async startStudy(s, maxStudies, maxAccountBytes, maxAppBytes) {
      // One statement: the count and the bytes waiting are read where the row is written, so many started at once cannot all pass. A study past its time that the
      // hourly sweep has not removed yet is not counted ($6 is now).
      return (await changed(q, `INSERT INTO inbox_studies (id, inbox_id, user_id, size, session, token_hash, state, created_at, expires_at)
        SELECT $1, i.id, i.user_id, CAST($3 AS BIGINT), $4, $5, 'sending', $6, $7 FROM clinic_inboxes i WHERE i.id = $2 AND i.state = 'open'
          AND (SELECT COUNT(*) FROM inbox_studies WHERE inbox_id = $2 AND expires_at > $6) < $8
          AND (SELECT COALESCE(SUM(size), 0) FROM inbox_studies WHERE user_id = i.user_id AND expires_at > $6) + CAST($3 AS BIGINT) <= CAST($9 AS BIGINT)
          AND (i.app_id IS NULL OR (SELECT COALESCE(SUM(x.size), 0) FROM inbox_studies x WHERE x.expires_at > $6 AND x.inbox_id IN (SELECT id FROM clinic_inboxes WHERE app_id = i.app_id)) + CAST($3 AS BIGINT) <= CAST($10 AS BIGINT))`,
      [s.id, s.inbox_id, s.size, s.session, s.token_hash, s.created_at, s.expires_at, maxStudies, maxAccountBytes, maxAppBytes ?? 1e15])) === 1;
    },
    async study(studyId) {
      return asStudy(await one(q, `SELECT ${STUDY_COLUMNS} FROM inbox_studies WHERE id = $1`, [studyId]));
    },
    async setStudySession(studyId, session) { await q('UPDATE inbox_studies SET session = $2 WHERE id = $1', [studyId, session]); },
    async setStudyToken(studyId, tokenHash) { await q('UPDATE inbox_studies SET token_hash = $2 WHERE id = $1', [studyId, tokenHash]); },
    async finishStudy(studyId, inboxId, expiresAt) {
      return (await changed(q, "UPDATE inbox_studies SET state = 'ready', expires_at = $3 WHERE id = $1 AND inbox_id = $2 AND state = 'sending'", [studyId, inboxId, expiresAt])) === 1;
    },
    async endStudy(studyId) { return (await changed(q, 'DELETE FROM inbox_studies WHERE id = $1', [studyId])) === 1; },
    async studiesOfInbox(userId, inboxId) { return (await many(q, `SELECT ${STUDY_COLUMNS} FROM inbox_studies WHERE user_id = $1 AND inbox_id = $2 ORDER BY created_at, id`, [owner(userId), inboxId])).map(r => asStudy(r)!); },
    async studiesOfUser(userId) { return (await many(q, `SELECT ${STUDY_COLUMNS} FROM inbox_studies WHERE user_id = $1 ORDER BY created_at, id`, [userId])).map(r => asStudy(r)!); },
    async studiesOfApp(appId) { return (await many(q, `SELECT ${STUDY_COLUMNS} FROM inbox_studies WHERE inbox_id IN (SELECT id FROM clinic_inboxes WHERE app_id = $1)`, [appId])).map(r => asStudy(r)!); },
    async expiredStudies(now, limit) { return (await many(q, `SELECT ${STUDY_COLUMNS} FROM inbox_studies WHERE expires_at < $1 ORDER BY expires_at LIMIT ${Math.max(1, Math.floor(limit))}`, [now])).map(r => asStudy(r)!); },
    async studyIds() { return (await many(q, 'SELECT id FROM inbox_studies', [])).map(r => String(r.id)); },
    async deliveriesPage(userId, inboxId, maxBytes) {
      const id = owner(userId);
      // Their sizes first, then only the bodies that fit are read: a reply never holds more than it may.
      const heads = await many<{ id: string; size: number }>(q, 'SELECT id, size FROM clinic_deliveries WHERE inbox_id = $1 AND user_id = $2 ORDER BY created_at, id', [inboxId, id]);
      const chosen: string[] = [];
      let bytes = 0;
      for (const h of heads) {
        if (chosen.length > 0 && bytes + Number(h.size) > maxBytes) break;
        chosen.push(h.id);
        bytes += Number(h.size);
      }
      if (chosen.length === 0) return { deliveries: [], more: false };
      const holders = chosen.map((_, i) => `$${i + 3}`).join(', ');
      const rows = await many<InboxDeliveryRecord>(q, `SELECT id, inbox_id, body, size, created_at FROM clinic_deliveries WHERE inbox_id = $1 AND user_id = $2 AND id IN (${holders}) ORDER BY created_at, id`, [inboxId, id, ...chosen]);
      return { deliveries: rows, more: chosen.length < heads.length };
    },
    async takeReplies(inboxId) {
      const rows = await many<InboxReplyRecord>(q, 'SELECT id, inbox_id, body, created_at FROM clinic_replies WHERE inbox_id = $1 ORDER BY created_at, id', [inboxId]);
      for (const r of rows) await q('DELETE FROM clinic_replies WHERE id = $1 AND inbox_id = $2', [r.id, inboxId]);
      return rows;
    },
  };
}

const STUDY_COLUMNS = 'id, inbox_id, user_id, size, session, token_hash, state, created_at, expires_at';
const asStudy = (r: Record<string, unknown> | null | undefined): InboxStudyRecord | null => (r ? { ...(r as unknown as InboxStudyRecord), size: Number(r.size) } : null);
const APP_COLUMNS = 'id, user_id, name, contact, redirect_uris, sign_key, box_key, secret_hash, keys_changed_at, version, (sealed_keys IS NOT NULL) AS has_sealed_keys, state, review_note, reviewed_by, reviewed_at, created_at, updated_at';
const GRANT_ROW_COLUMNS = 'id, user_id, app_id, scopes, profile_id, inbox_id, state, created_at, updated_at, ended_at, approved_version, copy_key_version, app_pin, clinic_scopes';
const CODE_COLUMNS = 'code_hash, app_id, user_id, redirect_uri, code_challenge, nonce, scopes, sealed, page_sealed, expires_at, created_at';
const asApp = (r: Record<string, unknown>): ClinicAppRecord => ({ ...(r as unknown as ClinicAppRecord), redirect_uris: list(r.redirect_uris), has_sealed_keys: r.has_sealed_keys === true || Number(r.has_sealed_keys) === 1 });
const asGrant = (r: Record<string, unknown>): AppGrantRecord => ({ ...(r as unknown as AppGrantRecord), scopes: list(r.scopes), clinic_scopes: list(r.clinic_scopes) });
const EVENT_COLUMNS = 'id, app_id, grant_id, sub, inbox_id, kind, ref, at, detail';
/** An event as read: its detail is kept as JSON text and given back as what it was. */
const asEvent = (r: Record<string, unknown>): AppEventRecord => {
  let detail: AppEventRecord['detail'] = null;
  if (typeof r.detail === 'string') { try { detail = JSON.parse(r.detail) as AppEventRecord['detail']; } catch { detail = null; } }
  return { ...(r as unknown as AppEventRecord), detail };
};
const detailText = (e: AppEventRecord): string | null => (e.detail && Object.keys(e.detail).length > 0 ? JSON.stringify(e.detail) : null);
const inList = (kinds: readonly AppEventKind[], from: number) => kinds.map((_, i) => `$${from + i}`).join(', ');
const asCode = (r: Record<string, unknown>): OAuthCodeRecord => ({ ...(r as unknown as OAuthCodeRecord), scopes: list(r.scopes) });

/** Clinic apps and "Sign in with Spine" (docs/integrations.md): every statement names the acting account, except the exceptions in `types.ts`. */
export function appRepository(q: Query): AppRepository {
  const grantOf = async (userId: string, appId: string) => {
    const r = await one(q, `SELECT ${GRANT_ROW_COLUMNS} FROM app_grants WHERE user_id = $1 AND app_id = $2`, [owner(userId), appId]);
    return r ? asGrant(r) : null;
  };
  const count = async (appId: string, month: string, amounts: Partial<Record<AppMetric, number>>) => {
    for (const metric of APP_METRICS) {
      const n = amounts[metric];
      if (!n || !Number.isFinite(n) || n <= 0) continue;
      // One statement for each: two counts at once add up, neither is lost.
      await q(`INSERT INTO app_usage (app_id, month, metric, amount) VALUES ($1, $2, $3, $4)
        ON CONFLICT (app_id, month, metric) DO UPDATE SET amount = app_usage.amount + excluded.amount`, [appId, month, metric, Math.round(n)]);
    }
  };
  return {
    async register(userId, a, now) {
      await q(`INSERT INTO clinic_apps (id, user_id, name, contact, redirect_uris, sign_key, box_key, secret_hash, created_at, updated_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9)`, [a.id, owner(userId), a.name, a.contact, JSON.stringify(a.redirect_uris), a.sign_key, a.box_key, a.secret_hash, now]);
    },
    async mine(userId) {
      return (await many(q, `SELECT ${APP_COLUMNS} FROM clinic_apps WHERE user_id = $1 ORDER BY created_at`, [owner(userId)])).map(asApp);
    },
    async change(userId, appId, a, now) {
      return (await changed(q, `UPDATE clinic_apps SET name = $3, contact = $4, redirect_uris = $5, state = 'review', updated_at = $6, version = version + 1
        WHERE id = $1 AND user_id = $2`, [appId, owner(userId), a.name, a.contact, JSON.stringify(a.redirect_uris), now])) === 1;
    },
    async replaceKeys(userId, appId, k, now) {
      return (await changed(q, `UPDATE clinic_apps SET sign_key = $3, box_key = $4, keys_changed_at = $5, version = version + 1, sealed_keys = NULL, state = 'review', updated_at = $5
        WHERE id = $1 AND user_id = $2`, [appId, owner(userId), k.sign_key, k.box_key, now])) === 1;
    },
    async keepSealedKeys(userId, appId, sealed, now) {
      return (await changed(q, 'UPDATE clinic_apps SET sealed_keys = $3, updated_at = $4 WHERE id = $1 AND user_id = $2', [appId, owner(userId), sealed, now])) === 1;
    },
    async sealedKeys(userId, appId) {
      const r = await one(q, 'SELECT sealed_keys FROM clinic_apps WHERE id = $1 AND user_id = $2', [appId, owner(userId)]);
      return typeof r?.sealed_keys === 'string' ? r.sealed_keys : null;
    },
    async setSecret(userId, appId, secretHash, now) {
      return (await changed(q, 'UPDATE clinic_apps SET secret_hash = $3, updated_at = $4 WHERE id = $1 AND user_id = $2', [appId, owner(userId), secretHash, now])) === 1;
    },
    async byId(appId) {
      const r = await one(q, `SELECT ${APP_COLUMNS} FROM clinic_apps WHERE id = $1`, [appId]);
      return r ? asApp(r) : null;
    },
    async waiting() {
      return (await many(q, `SELECT ${APP_COLUMNS} FROM clinic_apps WHERE state = 'review' ORDER BY updated_at`)).map(asApp);
    },
    async opened() {
      return (await many(q, `SELECT ${APP_COLUMNS} FROM clinic_apps WHERE state = 'open' ORDER BY name LIMIT 500`)).map(asApp);
    },
    async decide(appId, state, note, reviewerId, now) {
      return (await changed(q, "UPDATE clinic_apps SET state = $2, review_note = $3, reviewed_by = $4, reviewed_at = $5, updated_at = $5 WHERE id = $1 AND state = 'review'",
        [appId, state, note, owner(reviewerId), now])) === 1;
    },
    async give(appId, userId, now) {
      return (await changed(q, 'UPDATE clinic_apps SET user_id = $2, updated_at = $3 WHERE id = $1 AND user_id IS NULL', [appId, owner(userId), now])) === 1;
    },
    async close(appId, note, reviewerId, now) {
      // Open, or back in review after a change (it was open before, and what people allowed it is still there): either way everything it was allowed ends (S-152).
      const n = await changed(q, "UPDATE clinic_apps SET state = 'declined', review_note = $2, reviewed_by = $3, reviewed_at = $4, updated_at = $4 WHERE id = $1 AND state IN ('open', 'review')", [appId, note, owner(reviewerId), now]);
      if (n !== 1) return false;
      await q("UPDATE app_grants SET state = 'ended', ended_at = $2, updated_at = $2 WHERE app_id = $1 AND state = 'open'", [appId, now]);
      await q('DELETE FROM oauth_codes WHERE app_id = $1', [appId]);
      await q('DELETE FROM inbox_studies WHERE inbox_id IN (SELECT id FROM clinic_inboxes WHERE app_id = $1)', [appId]);
      await q('DELETE FROM clinic_deliveries WHERE inbox_id IN (SELECT id FROM clinic_inboxes WHERE app_id = $1)', [appId]);
      await q('DELETE FROM clinic_replies WHERE inbox_id IN (SELECT id FROM clinic_inboxes WHERE app_id = $1)', [appId]);
      await q("UPDATE clinic_inboxes SET state = 'ended', ended_at = $2 WHERE app_id = $1 AND state = 'open'", [appId, now]);
      return true;
    },
    async grantById(grantId) {
      const r = await one(q, `SELECT ${GRANT_ROW_COLUMNS} FROM app_grants WHERE id = $1`, [grantId]);
      return r ? asGrant(r) : null;
    },
    async allow(userId, g, now) {
      const before = await grantOf(userId, g.app_id);
      const again = `state = 'open', ended_at = NULL, updated_at = excluded.updated_at,
          copy_key_version = CASE WHEN app_grants.state = 'ended' THEN app_grants.copy_key_version + 1 ELSE app_grants.copy_key_version END,
          app_pin = COALESCE(excluded.app_pin, app_grants.app_pin)`;
      // As someone of a clinic: what they allowed as a patient, its inbox and the version of the app they approved then stay, unless they had ended the app.
      if (g.scopes.includes('clinic')) {
        const kept = (column: string, none: string) => `${column} = CASE WHEN app_grants.state = 'ended' THEN ${none} ELSE app_grants.${column} END`;
        await q(`INSERT INTO app_grants (id, user_id, app_id, scopes, clinic_scopes, created_at, updated_at, app_pin) VALUES ($1, $2, $3, '[]', $4, $5, $5, $6)
          ON CONFLICT (user_id, app_id) DO UPDATE SET clinic_scopes = excluded.clinic_scopes, ${kept('scopes', "'[]'")}, ${kept('profile_id', 'NULL')}, ${kept('inbox_id', 'NULL')},
            ${kept('approved_version', 'NULL')}, ${again}`, [g.id, owner(userId), g.app_id, JSON.stringify(g.scopes), now, g.app_pin ?? null]);
        return before?.state === 'ended' ? before.inbox_id : null;
      }
      // The version the person was shown, so an app that changed after the window showed it is asked about again at its next sign-in; without one, the app's
      // version read in the same statement.
      await q(`INSERT INTO app_grants (id, user_id, app_id, scopes, profile_id, inbox_id, created_at, updated_at, approved_version, app_pin)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $7, COALESCE($8, (SELECT version FROM clinic_apps WHERE id = $3)), $9)
        ON CONFLICT (user_id, app_id) DO UPDATE SET scopes = excluded.scopes, profile_id = excluded.profile_id, inbox_id = excluded.inbox_id,
          approved_version = excluded.approved_version, clinic_scopes = CASE WHEN app_grants.state = 'ended' THEN '[]' ELSE app_grants.clinic_scopes END, ${again}`,
      [g.id, owner(userId), g.app_id, JSON.stringify(g.scopes), g.profile_id, g.inbox_id, now, g.approved_version ?? null, g.app_pin ?? null]);
      return before?.inbox_id && before.inbox_id !== g.inbox_id ? before.inbox_id : null;
    },
    async grants(userId) {
      return (await many(q, `SELECT ${GRANT_ROW_COLUMNS} FROM app_grants WHERE user_id = $1 ORDER BY created_at DESC`, [owner(userId)])).map(asGrant);
    },
    grantOf,
    async endGrant(userId, grantId, now) {
      const id = owner(userId);
      const r = await one(q, `SELECT ${GRANT_ROW_COLUMNS} FROM app_grants WHERE id = $1 AND user_id = $2 AND state = 'open'`, [grantId, id]);
      if (!r) return null;
      await q("UPDATE app_grants SET state = 'ended', ended_at = $3, updated_at = $3 WHERE id = $1 AND user_id = $2", [grantId, id, now]);
      await q('DELETE FROM oauth_codes WHERE user_id = $1 AND app_id = $2', [id, r.app_id]);
      return asGrant(r);
    },
    async putCode(userId, c) {
      // Codes past their time go whenever one is made or taken, so an abandoned one is not kept beyond its two minutes for long.
      await q('DELETE FROM oauth_codes WHERE expires_at <= $1', [c.created_at]);
      await q(`INSERT INTO oauth_codes (code_hash, app_id, user_id, redirect_uri, code_challenge, nonce, scopes, sealed, page_sealed, expires_at, created_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`, [c.code_hash, c.app_id, owner(userId), c.redirect_uri, c.code_challenge, c.nonce, JSON.stringify(c.scopes), c.sealed, c.page_sealed, c.expires_at, c.created_at]);
    },
    async takeCode(codeHash, now) {
      // One statement: two exchanges of the same code at once cannot both get it.
      const [r] = await many(q, `DELETE FROM oauth_codes WHERE code_hash = $1 RETURNING ${CODE_COLUMNS}`, [codeHash]);
      // Codes past their time go whenever one is taken.
      await q('DELETE FROM oauth_codes WHERE expires_at <= $1', [now]);
      return r && String(r.expires_at) > now ? asCode(r) : null;
    },
    count,
    async countPerson(appId, month, grantId) {
      // Every app's earlier months go, not only this one's: who counted is kept for the month at most, whichever app is signed in to next.
      await q('DELETE FROM app_usage_people WHERE month < $1', [month]);
      const first = (await changed(q, 'INSERT INTO app_usage_people (app_id, month, grant_id) VALUES ($1, $2, $3) ON CONFLICT (app_id, month, grant_id) DO NOTHING', [appId, month, grantId])) === 1;
      if (first) await count(appId, month, { people: 1 });
      return first;
    },
    async prunePeople(month) {
      return changed(q, 'DELETE FROM app_usage_people WHERE month < $1', [month]);
    },
    async usage(appId, since) {
      const rows = await many(q, 'SELECT month, metric, amount FROM app_usage WHERE app_id = $1 AND month >= $2 ORDER BY month DESC', [appId, since]);
      const months = new Map<string, AppUsageMonth>();
      for (const r of rows) {
        const month = String(r.month);
        if (!months.has(month)) months.set(month, { month, amounts: {} });
        if ((APP_METRICS as readonly string[]).includes(String(r.metric))) months.get(month)!.amounts[r.metric as AppMetric] = Number(r.amount);
      }
      return [...months.values()];
    },
    async standing(appId, monthStart) {
      const connected = await countOf(q, "SELECT COUNT(*) AS n FROM app_grants WHERE app_id = $1 AND state = 'open'", [appId]);
      const clinics = await one(q, 'SELECT COUNT(*) AS n, COALESCE(SUM(bytes), 0) AS bytes FROM backbone_clinics WHERE app_id = $1', [appId]);
      const care = "FROM backbone_files f JOIN backbone_clinics c ON c.id = f.clinic_id WHERE c.app_id = $1 AND f.kind = 'care'";
      const patients = await countOf(q, `SELECT COUNT(*) AS n ${care}`, [appId]);
      const treated = await countOf(q, `SELECT COUNT(*) AS n ${care} AND EXISTS (SELECT 1 FROM backbone_records r WHERE r.clinic_id = f.clinic_id AND r.file_id = f.file_id AND r.created_at >= $2)`, [appId, monthStart]);
      return { connected, clinics: Number(clinics?.n ?? 0), stored_bytes: Number(clinics?.bytes ?? 0), patients, treated };
    },
    async record(userId, e) {
      await q(`INSERT INTO app_events (${EVENT_COLUMNS}, user_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [e.id, e.app_id, e.grant_id, e.sub, e.inbox_id, e.kind, e.ref, e.at, detailText(e), owner(userId)]);
    },
    async recordGone(userId, events) {
      owner(userId);
      for (const e of events) await q(`INSERT INTO app_events (${EVENT_COLUMNS}, user_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NULL) ON CONFLICT (id) DO NOTHING`, [e.id, e.app_id, e.grant_id, e.sub, e.inbox_id, e.kind, e.ref, e.at, detailText(e)]);
    },
    async log(userId, grantId, kinds, since, limit) {
      return (await many(q, `SELECT ${EVENT_COLUMNS} FROM app_events WHERE user_id = $1 AND grant_id = $2 AND at >= $3 AND kind IN (${inList(kinds, 5)})
        ORDER BY at DESC, id DESC LIMIT $4`, [owner(userId), grantId, since, limit, ...kinds])).map(asEvent);
    },
    async feed(appId, kinds, after, since, until, limit) {
      return (await many(q, `SELECT ${EVENT_COLUMNS} FROM app_events WHERE app_id = $1 AND at >= $2 AND at <= $3
        AND (at > $4 OR (at = $4 AND id > $5)) AND kind IN (${inList(kinds, 7)}) ORDER BY at, id LIMIT $6`,
      [appId, since, until, after?.at ?? '', after?.id ?? '', limit, ...kinds])).map(asEvent);
    },
    async pruneEvents(before, goneBefore) {
      return (await changed(q, 'DELETE FROM app_events WHERE at < $1', [before])) + (await changed(q, 'DELETE FROM app_events WHERE user_id IS NULL AND at < $1', [goneBefore]));
    },
  };
}
