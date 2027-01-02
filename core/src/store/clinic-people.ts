import { COULD_OPEN } from './backbone.js';
import type { Query } from './postgres/query.js';
import { changed, many, one } from './postgres/query.js';
import type { ClinicCode, ClinicPeopleRepository, ClinicPerson, ClinicWay, NewClinicWay } from './types.js';

/** The people of clinic apps and how they sign in (docs/clinic-backbone.md), written once for both engines as `practices.ts` is: every statement is atomic on its own. */
const PERSON = 'id, app_id, email, name, language, secret_version, created_at';
const WAY = 'id, person_id, kind, secret_version, wrapped, name, public_key, counter, transports, auth_hash, kdf_salt, kdf_params, created_at, last_used_at';
const WAY_OF = WAY.split(', ').map(c => `w.${c}`).join(', ');
/** A way opens something only while it seals the person's present secret. */
const PRESENT = 'FROM clinic_ways w JOIN clinic_people p ON p.id = w.person_id AND p.secret_version = w.secret_version';

const asPerson = (r: Record<string, unknown>): ClinicPerson => ({ ...(r as unknown as ClinicPerson), secret_version: Number(r.secret_version) });
const asWay = (r: Record<string, unknown>): ClinicWay => ({
  ...(r as unknown as ClinicWay), secret_version: Number(r.secret_version), counter: Number(r.counter), transports: r.transports ? JSON.parse(String(r.transports)) as string[] : null,
});

/**
 * What a person's deletion removes once their clinics were passed on (`backbone.handOver`): their places at clinics, with the keys sealed to them, and how they signed in. A file whose key
 * they held waits for a new version without them, and so does a drop box. What they wrote stays the clinic's, with their member id and no name.
 */
const MINE = '(SELECT id FROM backbone_members WHERE person_id = $1)';
const ERASE = [
  `UPDATE backbone_clinics SET pending = CASE WHEN pending >= (SELECT COALESCE(SUM(u.size), 0) FROM backbone_uploads u WHERE u.clinic_id = backbone_clinics.id AND u.member_id IN ${MINE}) THEN pending - (SELECT COALESCE(SUM(u.size), 0) FROM backbone_uploads u WHERE u.clinic_id = backbone_clinics.id AND u.member_id IN ${MINE}) ELSE 0 END`,
  `DELETE FROM backbone_uploads WHERE member_id IN ${MINE}`,
  `UPDATE backbone_clinics SET dropbox_stale = 1 WHERE EXISTS (SELECT 1 FROM backbone_dropbox_keys k WHERE k.clinic_id = backbone_clinics.id AND k.member_id IN ${MINE})`,
  `DELETE FROM backbone_dropbox_keys WHERE member_id IN ${MINE}`,
  `DELETE FROM backbone_keys WHERE member_id IN ${MINE}`,
  `UPDATE backbone_files SET stale = 1 WHERE ${COULD_OPEN('m.person_id = $1')}`,
  `DELETE FROM backbone_file_keys WHERE holder IN ${MINE}`,
  `DELETE FROM backbone_care WHERE member_id IN ${MINE}`,
  `DELETE FROM backbone_asks WHERE member_id IN ${MINE}`,
  `DELETE FROM backbone_invites WHERE created_by IN ${MINE} OR member_id IN ${MINE}`,
  'DELETE FROM backbone_members WHERE person_id = $1',
  'DELETE FROM app_usage_people WHERE grant_id = $1',
  'DELETE FROM clinic_codes WHERE EXISTS (SELECT 1 FROM clinic_people p WHERE p.id = $1 AND p.app_id = clinic_codes.app_id AND p.email = clinic_codes.email)',
  'DELETE FROM clinic_sessions WHERE person_id = $1',
  'DELETE FROM clinic_ways WHERE person_id = $1',
  'DELETE FROM clinic_people WHERE id = $1',
] as const;

export function clinicPeopleRepository(q: Query): ClinicPeopleRepository {
  /** Written only while the person's secret is still the one the way was made beside (`from`). */
  const insert = async (personId: string, from: number, version: number, w: NewClinicWay) =>
    (await changed(q, `INSERT INTO clinic_ways (id, person_id, kind, secret_version, wrapped, name, public_key, counter, transports, auth_hash, kdf_salt, kdf_params, created_at)
      SELECT $1, p.id, $3, CAST($4 AS INTEGER), $5, $6, $7, CAST($8 AS BIGINT), $9, $10, $11, $12, $13 FROM clinic_people p WHERE p.id = $2 AND p.secret_version = $14
      ON CONFLICT DO NOTHING`, [w.id, personId, w.kind, version, w.wrapped, w.name, w.public_key, w.counter ?? 0, w.transports ? JSON.stringify(w.transports) : null, w.auth_hash, w.kdf_salt, w.kdf_params, w.created_at, from])) === 1;
  return {
    async create(p) {
      const made = await changed(q, 'INSERT INTO clinic_people (id, app_id, email, name, language, created_at) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING', [p.id, p.app_id, p.email, p.name, p.language, p.created_at]);
      return made === 1 ? this.byId(p.id) : null;
    },
    async byId(id) {
      const r = await one(q, `SELECT ${PERSON} FROM clinic_people WHERE id = $1`, [id]);
      return r ? asPerson(r) : null;
    },
    async byEmail(appId, email) {
      const r = await one(q, `SELECT ${PERSON} FROM clinic_people WHERE app_id = $1 AND email = $2`, [appId, email]);
      return r ? asPerson(r) : null;
    },
    async ways(personId) {
      return (await many(q, `SELECT ${WAY_OF} ${PRESENT} WHERE w.person_id = $1 ORDER BY w.created_at, w.id`, [personId])).map(asWay);
    },
    async passkey(appId, credentialId) {
      const r = await one(q, `SELECT ${WAY_OF} ${PRESENT} WHERE w.id = $1 AND w.kind = 'passkey' AND p.app_id = $2`, [credentialId, appId]);
      return r ? asWay(r) : null;
    },
    async wayTaken(id) {
      return !!(await one(q, 'SELECT 1 AS x FROM clinic_ways WHERE id = $1', [id]));
    },
    addWay: (personId, secretVersion, way) => insert(personId, secretVersion, secretVersion, way),
    async startAgain(personId, from, way) {
      // The new way is written beside the old ones and opens nothing until the version moves, in one statement: there is no moment with none, or with both.
      // What a try that stopped halfway left at the next version is not this person's way in.
      await q('DELETE FROM clinic_ways WHERE person_id = $1 AND secret_version > (SELECT secret_version FROM clinic_people WHERE id = $1)', [personId]);
      if (!(await insert(personId, from, from + 1, way))) return false;
      const moved = (await changed(q, `UPDATE clinic_people SET secret_version = secret_version + 1 WHERE id = $1 AND secret_version = $2
        AND EXISTS (SELECT 1 FROM clinic_ways w WHERE w.id = $3 AND w.person_id = $1 AND w.secret_version = $2 + 1)`, [personId, from, way.id])) === 1;
      if (moved) await q('DELETE FROM clinic_ways WHERE person_id = $1 AND (secret_version <= $2 OR id <> $3)', [personId, from, way.id]);
      return moved;
    },
    async changePassword(personId, secretVersion, w) {
      return (await changed(q, `UPDATE clinic_ways SET wrapped = $3, auth_hash = $4, kdf_salt = $5, kdf_params = $6, created_at = $7, last_used_at = NULL
        WHERE person_id = $1 AND secret_version = $2 AND kind = 'password' AND EXISTS (SELECT 1 FROM clinic_people p WHERE p.id = $1 AND p.secret_version = $2)`, [personId, secretVersion, w.wrapped, w.auth_hash, w.kdf_salt, w.kdf_params, w.created_at])) === 1;
    },
    async touchWay(personId, wayId, counter, at) {
      await q('UPDATE clinic_ways SET counter = CASE WHEN counter < $3 THEN $3 ELSE counter END, last_used_at = $4 WHERE id = $2 AND person_id = $1', [personId, wayId, counter, at]);
    },
    async removeWay(personId, wayId) {
      return (await changed(q, `DELETE FROM clinic_ways WHERE id = $2 AND person_id = $1
        AND EXISTS (SELECT 1 ${PRESENT} WHERE w.person_id = $1 AND w.id <> $2)`, [personId, wayId])) === 1;
    },
    async putSession(s) {
      await q('DELETE FROM clinic_sessions WHERE expires_at <= $1', [s.created_at]);
      // One statement, so a sign-in under way when its password is changed or its passkey removed leaves no session behind.
      return (await changed(q, `INSERT INTO clinic_sessions (token_hash, person_id, secret_version, jkt, expires_at, created_at)
        SELECT $1, w.person_id, w.secret_version, $4, $5, $6 ${PRESENT} WHERE w.person_id = $2 AND w.secret_version = $3 AND w.id = $7 AND w.created_at = $8`, [s.token_hash, s.person_id, s.secret_version, s.jkt, s.expires_at, s.created_at, s.way_id, s.way_at])) === 1;
    },
    async session(tokenHash, now) {
      const r = await one(q, `SELECT ${PERSON.split(', ').map(c => `p.${c}`).join(', ')}, s.jkt, s.created_at AS signed_in_at FROM clinic_sessions s
        JOIN clinic_people p ON p.id = s.person_id AND p.secret_version = s.secret_version WHERE s.token_hash = $1 AND s.expires_at > $2`, [tokenHash, now]);
      if (!r) return null;
      const { jkt, signed_in_at, ...person } = r;
      return { person: asPerson(person), jkt: String(jkt), created_at: String(signed_in_at) };
    },
    async endSession(tokenHash) {
      await q('DELETE FROM clinic_sessions WHERE token_hash = $1', [tokenHash]);
    },
    async endSessions(personId, but = '') {
      await q('DELETE FROM clinic_sessions WHERE person_id = $1 AND token_hash <> $2', [personId, but]);
    },
    async erase(personId) {
      for (const text of ERASE) await q(text, [personId]);
    },
    async putCode(c) {
      await q('DELETE FROM clinic_codes WHERE expires_at <= $1', [c.created_at]);
      await q('INSERT INTO clinic_codes (id, app_id, email, purpose, code_hash, expires_at, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7)', [c.id, c.app_id, c.email, c.purpose, c.code_hash, c.expires_at, c.created_at]);
    },
    async tryCode(appId, id, most, now) {
      if ((await changed(q, 'UPDATE clinic_codes SET tries = tries + 1 WHERE id = $1 AND app_id = $2 AND tries < $3 AND expires_at > $4', [id, appId, most, now])) !== 1) return null;
      return one<ClinicCode & Record<string, unknown>>(q, 'SELECT id, app_id, email, purpose, code_hash, expires_at, created_at FROM clinic_codes WHERE id = $1', [id]);
    },
    async spendCode(id) {
      return (await changed(q, 'DELETE FROM clinic_codes WHERE id = $1', [id])) === 1;
    },
  };
}
