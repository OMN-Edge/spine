import type { Query } from './postgres/query.js';
import { changed, many, one } from './postgres/query.js';
import { owner } from './owner.js';
import type { BackboneClinic, BackboneLogEntry, BackboneMember, BackboneRecord, BackboneRepository } from './types.js';

/**
 * The clinic backbone (docs/clinic-backbone.md, SECURITY.md **M-62**), written once for both engines as `practices.ts` is. The routes check that the
 * acting account is an active member of the clinic, with the role a step needs, before they call anything that names only the clinic.
 */
const CLINIC_COLUMNS = 'id, user_id, app_id, name, key_version, recovery_key, bytes, created_at, updated_at';
const MEMBER_COLUMNS = 'id, clinic_id, user_id, role, public_key, state, created_at, removed_at';
const RECORD_COLUMNS = 'id, clinic_id, file_id, key_version, size, created_by, created_at';
const LOG_COLUMNS = 'id, clinic_id, member_id, action, target_id, file_id, record_id, at';
const asClinic = (r: Record<string, unknown>): BackboneClinic => ({ ...(r as unknown as BackboneClinic), key_version: Number(r.key_version), bytes: Number(r.bytes) });
const asRecord = (r: Record<string, unknown>): BackboneRecord => ({ ...(r as unknown as BackboneRecord), key_version: Number(r.key_version), size: Number(r.size) });
const split = (r: Record<string, unknown>) => {
  const clinic: Record<string, unknown> = {}, member: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(r)) (k.startsWith('m_') ? member : clinic)[k.replace(/^[cm]_/, '')] = v;
  return { clinic: asClinic(clinic), member: member as unknown as BackboneMember };
};
const JOINED = `${CLINIC_COLUMNS.split(', ').map(c => `c.${c} AS c_${c}`).join(', ')}, ${MEMBER_COLUMNS.split(', ').map(c => `m.${c} AS m_${c}`).join(', ')}`;
const versionsOf = (rows: Array<{ version: number | string; wrapped: string }>) => rows.map(k => ({ version: Number(k.version), wrapped: k.wrapped }));

export function backboneRepository(q: Query): BackboneRepository {
  return {
    async putSession(userId, s) {
      await q('DELETE FROM backbone_sessions WHERE expires_at <= $1', [s.created_at]);
      await q('INSERT INTO backbone_sessions (token_hash, user_id, app_id, grant_id, expires_at, created_at) VALUES ($1, $2, $3, $4, $5, $6)', [s.token_hash, owner(userId), s.app_id, s.grant_id, s.expires_at, s.created_at]);
    },
    async session(tokenHash, now) {
      return one<{ user_id: string; app_id: string; grant_id: string }>(q, 'SELECT user_id, app_id, grant_id FROM backbone_sessions WHERE token_hash = $1 AND expires_at > $2', [tokenHash, now]);
    },
    async endSessions(userId, grantId) {
      await q('DELETE FROM backbone_sessions WHERE user_id = $1 AND grant_id = $2', [owner(userId), grantId]);
    },

    async createClinic(userId, c, now) {
      const id = owner(userId);
      await q('INSERT INTO backbone_clinics (id, user_id, app_id, name, recovery_key, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $6)', [c.id, id, c.app_id, c.name, c.recovery_key, now]);
      await q('INSERT INTO backbone_recovery (clinic_id, version, wrapped) VALUES ($1, 1, $2)', [c.id, c.recovery_wrapped]);
      await q(`INSERT INTO backbone_members (id, clinic_id, user_id, role, public_key, created_at) VALUES ($1, $2, $3, 'owner', $4, $5)`, [c.member.id, c.id, id, c.member.public_key, now]);
      await q('INSERT INTO backbone_keys (clinic_id, version, member_id, wrapped) VALUES ($1, 1, $2, $3)', [c.id, c.member.id, c.member.wrapped]);
    },
    async clinicsOf(userId) {
      return (await many(q, `SELECT ${JOINED} FROM backbone_members m JOIN backbone_clinics c ON c.id = m.clinic_id WHERE m.user_id = $1 AND m.state = 'active' ORDER BY c.name`, [owner(userId)])).map(split);
    },
    async memberOf(userId, clinicId) {
      const r = await one(q, `SELECT ${JOINED} FROM backbone_members m JOIN backbone_clinics c ON c.id = m.clinic_id WHERE m.user_id = $1 AND m.clinic_id = $2 AND m.state = 'active'`, [owner(userId), clinicId]);
      return r ? split(r) : null;
    },
    async keysOf(memberId) {
      return versionsOf(await many(q, 'SELECT version, wrapped FROM backbone_keys WHERE member_id = $1 ORDER BY version', [memberId]));
    },
    async recoveryOf(clinicId) {
      return versionsOf(await many(q, 'SELECT version, wrapped FROM backbone_recovery WHERE clinic_id = $1 ORDER BY version', [clinicId]));
    },
    async members(clinicId) {
      return many<BackboneMember>(q, `SELECT ${MEMBER_COLUMNS} FROM backbone_members WHERE clinic_id = $1 ORDER BY created_at`, [clinicId]);
    },
    async invite(clinicId, i) {
      await q('DELETE FROM backbone_invites WHERE expires_at <= $1', [i.created_at]);
      await q('INSERT INTO backbone_invites (code_hash, clinic_id, role, created_by, expires_at, created_at) VALUES ($1, $2, $3, $4, $5, $6)', [i.code_hash, clinicId, i.role, i.created_by, i.expires_at, i.created_at]);
    },
    async invitedTo(codeHash, now) {
      return one<{ clinic_id: string; app_id: string }>(q, 'SELECT i.clinic_id, c.app_id FROM backbone_invites i JOIN backbone_clinics c ON c.id = i.clinic_id WHERE i.code_hash = $1 AND i.expires_at > $2', [codeHash, now]);
    },
    async accept(userId, codeHash, m, now) {
      const id = owner(userId);
      const before0 = await one<{ state: string }>(q, 'SELECT m.state FROM backbone_members m JOIN backbone_invites i ON i.clinic_id = m.clinic_id WHERE i.code_hash = $1 AND m.user_id = $2', [codeHash, id]);
      // A member already is not one again, and the invitation is left for whoever it was meant for.
      if (before0?.state === 'active') return null;
      // One statement takes the invitation: two acceptances at once cannot both have it.
      const [inv] = await many<{ clinic_id: string; role: string; expires_at: string }>(q, 'DELETE FROM backbone_invites WHERE code_hash = $1 RETURNING clinic_id, role, expires_at', [codeHash]);
      if (!inv || inv.expires_at <= now) return null;
      const before = await one<{ id: string; state: string }>(q, 'SELECT id, state FROM backbone_members WHERE clinic_id = $1 AND user_id = $2', [inv.clinic_id, id]);
      if (before?.state === 'active') return null;
      // Someone removed earlier comes back under the same row, with the new key pair and no key of the clinic until one is sealed to them.
      if (before) {
        await q('DELETE FROM backbone_keys WHERE member_id = $1', [before.id]);
        await q("UPDATE backbone_members SET role = $2, public_key = $3, state = 'active', removed_at = NULL WHERE id = $1", [before.id, inv.role, m.public_key]);
      } else {
        await q('INSERT INTO backbone_members (id, clinic_id, user_id, role, public_key, created_at) VALUES ($1, $2, $3, $4, $5, $6)', [m.id, inv.clinic_id, id, inv.role, m.public_key, now]);
      }
      return one<BackboneMember>(q, `SELECT ${MEMBER_COLUMNS} FROM backbone_members WHERE id = $1`, [before?.id ?? m.id]);
    },
    async giveKey(clinicId, memberId, version, wrapped) {
      return (await changed(q, `INSERT INTO backbone_keys (clinic_id, version, member_id, wrapped)
        SELECT $1, $3, $2, $4 WHERE EXISTS (SELECT 1 FROM backbone_members WHERE id = $2 AND clinic_id = $1 AND state = 'active')
          AND EXISTS (SELECT 1 FROM backbone_clinics WHERE id = $1 AND key_version >= $3)
        ON CONFLICT (clinic_id, version, member_id) DO NOTHING`, [clinicId, memberId, version, wrapped])) === 1;
    },
    async replaceOwnKey(userId, clinicId, publicKey, wrapped) {
      const id = owner(userId);
      const m = await one<{ id: string }>(q, "SELECT id FROM backbone_members WHERE clinic_id = $1 AND user_id = $2 AND state = 'active' AND role = 'owner'", [clinicId, id]);
      // Each version once: a list that names one twice is refused before anything of the owner's goes.
      if (!m || new Set(wrapped.map(w => w.version)).size !== wrapped.length) return false;
      await q('UPDATE backbone_members SET public_key = $2 WHERE id = $1', [m.id, publicKey]);
      await q('DELETE FROM backbone_keys WHERE member_id = $1', [m.id]);
      for (const w of wrapped) await q('INSERT INTO backbone_keys (clinic_id, version, member_id, wrapped) VALUES ($1, $2, $3, $4)', [clinicId, w.version, m.id, w.wrapped]);
      return true;
    },
    async remove(clinicId, memberId, now) {
      const n = await changed(q, "UPDATE backbone_members SET state = 'removed', removed_at = $3 WHERE id = $1 AND clinic_id = $2 AND state = 'active' AND role <> 'owner'", [memberId, clinicId, now]);
      if (n === 1) await q('DELETE FROM backbone_keys WHERE member_id = $1', [memberId]);
      return n === 1;
    },
    async rotate(clinicId, version, wrapped, recoveryWrapped, now) {
      const c = await one<{ key_version: number }>(q, 'SELECT key_version FROM backbone_clinics WHERE id = $1', [clinicId]);
      if (!c || Number(c.key_version) + 1 !== version) return 'stale';
      const active = (await many<{ id: string }>(q, "SELECT id FROM backbone_members WHERE clinic_id = $1 AND state = 'active'", [clinicId])).map(r => r.id).sort();
      const named = [...new Set(wrapped.map(w => w.member_id))].sort();
      if (named.length !== wrapped.length || named.join() !== active.join()) return 'members';
      // The recovery row of the new version is the claim on it: the primary key lets one rotation in, and nothing replaces it after.
      if ((await changed(q, 'INSERT INTO backbone_recovery (clinic_id, version, wrapped) VALUES ($1, $2, $3) ON CONFLICT (clinic_id, version) DO NOTHING', [clinicId, version, recoveryWrapped])) !== 1) return 'stale';
      for (const w of wrapped) await q('INSERT INTO backbone_keys (clinic_id, version, member_id, wrapped) VALUES ($1, $2, $3, $4) ON CONFLICT (clinic_id, version, member_id) DO NOTHING', [clinicId, version, w.member_id, w.wrapped]);
      await q('UPDATE backbone_clinics SET key_version = $2, updated_at = $3 WHERE id = $1 AND key_version = $4', [clinicId, version, now, version - 1]);
      return 'ok';
    },

    async hasRoom(clinicId, size, maxBytes) {
      const c = await one<{ bytes: number | string }>(q, 'SELECT bytes FROM backbone_clinics WHERE id = $1', [clinicId]);
      return !!c && Number(c.bytes) + size <= maxBytes;
    },
    async putRecord(clinicId, r, maxBytes) {
      const n = await changed(q, 'UPDATE backbone_clinics SET bytes = bytes + CAST($2 AS BIGINT), updated_at = $3 WHERE id = $1 AND bytes + CAST($2 AS BIGINT) <= CAST($4 AS BIGINT)', [clinicId, r.size, r.created_at, maxBytes]);
      if (n !== 1) return 'full';
      await q(`INSERT INTO backbone_records (${RECORD_COLUMNS}) VALUES ($1, $2, $3, $4, $5, $6, $7)`, [r.id, clinicId, r.file_id, r.key_version, r.size, r.created_by, r.created_at]);
      return 'ok';
    },
    async files(clinicId, limit, after) {
      const rows = await many<{ file_id: string; records: number | string; updated_at: string }>(q, `SELECT file_id, COUNT(*) AS records, MAX(created_at) AS updated_at FROM backbone_records
        WHERE clinic_id = $1 AND file_id > $2 GROUP BY file_id ORDER BY file_id LIMIT ${Math.max(1, Math.min(500, Math.floor(limit)))}`, [clinicId, after ?? '']);
      return rows.map(r => ({ file_id: r.file_id, records: Number(r.records), updated_at: r.updated_at }));
    },
    async records(clinicId, fileId, before) {
      return (await many(q, `SELECT ${RECORD_COLUMNS} FROM backbone_records WHERE clinic_id = $1 AND file_id = $2 AND created_at < $3 ORDER BY created_at DESC, id DESC LIMIT 500`, [clinicId, fileId, before ?? '9999'])).map(asRecord);
    },
    async record(clinicId, recordId) {
      const r = await one(q, `SELECT ${RECORD_COLUMNS} FROM backbone_records WHERE clinic_id = $1 AND id = $2`, [clinicId, recordId]);
      return r ? asRecord(r) : null;
    },

    async log(e) {
      await q(`INSERT INTO backbone_log (${LOG_COLUMNS}) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`, [e.id, e.clinic_id, e.member_id, e.action, e.target_id, e.file_id, e.record_id, e.at]);
    },
    async logOf(clinicId, before, limit) {
      return many<BackboneLogEntry>(q, `SELECT ${LOG_COLUMNS} FROM backbone_log WHERE clinic_id = $1 AND at < $2 ORDER BY at DESC, id DESC LIMIT ${Math.max(1, Math.min(500, Math.floor(limit)))}`, [clinicId, before ?? '9999']);
    },

    async handOver(userId, now) {
      const id = owner(userId);
      const memberships = await many<{ clinic_id: string; member_id: string }>(q, "SELECT clinic_id, id AS member_id FROM backbone_members WHERE user_id = $1 AND state = 'active'", [id]);
      const passed: Array<{ clinic_id: string; from: string; to: string }> = [], alone: string[] = [];
      for (const c of await many<{ id: string }>(q, 'SELECT id FROM backbone_clinics WHERE user_id = $1', [id])) {
        // An admin who holds the latest key first, then anyone who holds it, then whoever joined first.
        const next = await one<{ id: string; user_id: string }>(q, `SELECT m.id, m.user_id FROM backbone_members m JOIN backbone_clinics c ON c.id = m.clinic_id
          WHERE m.clinic_id = $1 AND m.user_id <> $2 AND m.state = 'active'
          ORDER BY CASE WHEN EXISTS (SELECT 1 FROM backbone_keys k WHERE k.member_id = m.id AND k.version = c.key_version) THEN 0 ELSE 1 END,
            CASE m.role WHEN 'admin' THEN 0 ELSE 1 END, m.created_at LIMIT 1`, [c.id, id]);
        if (!next) { alone.push(c.id); continue; }
        const from = memberships.find(x => x.clinic_id === c.id)?.member_id ?? '';
        await q("UPDATE backbone_members SET role = 'owner' WHERE id = $1", [next.id]);
        await q('UPDATE backbone_clinics SET user_id = $2, updated_at = $3 WHERE id = $1', [c.id, next.user_id, now]);
        passed.push({ clinic_id: c.id, from, to: next.id });
      }
      return { passed, alone, memberships: memberships.filter(x => !alone.includes(x.clinic_id)) };
    },
    async deleteClinic(clinicId) {
      const ids = (await many<{ id: string }>(q, 'SELECT id FROM backbone_records WHERE clinic_id = $1', [clinicId])).map(r => r.id);
      for (const t of ['backbone_log', 'backbone_records', 'backbone_keys', 'backbone_invites', 'backbone_recovery']) await q(`DELETE FROM ${t} WHERE clinic_id = $1`, [clinicId]);
      await q('DELETE FROM backbone_members WHERE clinic_id = $1', [clinicId]);
      await q('DELETE FROM backbone_clinics WHERE id = $1', [clinicId]);
      return ids;
    },
  };
}
