import type { Query } from './postgres/query.js';
import { changed, many, one } from './postgres/query.js';
import { owner } from './owner.js';
import type { BackboneAsk, BackboneClinic, BackboneCopy, BackboneDeposit, BackboneFile, BackboneKeyLink, BackboneLogEntry, BackboneMember, BackboneRecord, BackboneRepository, BackboneRole, BackboneUpload, NewBackboneRecord } from './types.js';


/** An invitation's maker still an active owner or admin of its clinic, for the invitations row under `alias` (S-156). */
const makerStillThere = (alias: string): string =>
  `EXISTS (SELECT 1 FROM backbone_members mk WHERE mk.id = ${alias}.created_by AND mk.clinic_id = ${alias}.clinic_id AND mk.state = 'active' AND mk.role IN ('owner', 'admin'))`;

/**
 * The clinic backbone (docs/clinic-backbone.md, SECURITY.md **M-62**), written once for both engines as `practices.ts` is. The routes check that the
 * acting account is an active member of the clinic, with the role a step needs, before they call anything that names only the clinic.
 */
const CLINIC_COLUMNS = 'id, person_id, app_id, name, key_version, recovery_key, access, bytes, dropbox_version, dropbox_stale, deposit_roles, deposit_confirm_mb, created_at, updated_at, recovery_set, recovery_by, recovery_mark';
const FILE_COLUMNS = 'clinic_id, file_id, kind, key_version, stale, created_by, created_at';
const ASK_COLUMNS = 'id, clinic_id, file_id, member_id, state, decided_by, until, created_at, decided_at';
const asFile = (r: Record<string, unknown>): BackboneFile => ({ ...(r as unknown as BackboneFile), key_version: Number(r.key_version), stale: Number(r.stale) === 1 });
const MEMBER_COLUMNS = 'id, clinic_id, person_id, role, public_key, state, created_at, removed_at, key_slot, start_mark';
const RECORD_COLUMNS = 'id, clinic_id, file_id, key_version, size, created_by, created_at, created_by_role';
/**
 * A record's row, with its writer's role read from their membership in the same statement: none goes in for a writer who is not an active member
 * when it is stored, and a role changed a moment before is the one it carries. `$8` is the row's `state`, `$9` the copy it is a version of.
 */
const INSERT_RECORD = `INSERT INTO backbone_records (${RECORD_COLUMNS}, state, copy_id)
  SELECT $1, $2, $3, CAST($4 AS INTEGER), CAST($5 AS BIGINT), $6, $7, m.role, CAST($8 AS INTEGER), $9 FROM backbone_members m WHERE m.id = $6 AND m.clinic_id = $2 AND m.state = 'active'`;
const recordRow = (r: NewBackboneRecord, clinicId: string, state: number, copyId: string | null) => [r.id, clinicId, r.file_id, r.key_version, r.size, r.created_by, r.created_at, state, copyId];
const COPY_COLUMNS = 'id, clinic_id, file_id, version_id, created_by, created_at';
const COPY_READ = `${COPY_COLUMNS}, items_version`;
const UPLOAD_COLUMNS = 'id, clinic_id, file_id, member_id, record_id, key_version, size, session, token_hash, created_at, expires_at';
const asUpload = (r: Record<string, unknown>): BackboneUpload => ({ ...(r as unknown as BackboneUpload), key_version: Number(r.key_version), size: Number(r.size) });
const LOG_COLUMNS = 'id, clinic_id, member_id, action, target_id, file_id, record_id, at, role_before, role_after';
/** Rows before a page's edge, newest first: before its time, or at its time with a lower id (`$n` the time, `$n+1` the id, empty for none). */
const BEFORE = (column: string, n: number): string => `(${column} < $${n} OR (${column} = $${n} AND id < $${n + 1}))`;
const ROLE_SET: readonly BackboneRole[] = ['owner', 'admin', 'doctor', 'desk'];
/**
 * A member who may review and holds no key of the drop box's current version (a role given to theirs, an invitation accepted, a new owner) leaves the drop
 * box waiting for a new version made for them: it takes no deposit until then, and they read none that waits.
 */
/**
 * Someone back with a new key pair: what the care files' keys were sealed to before is gone, so those who open the files see the person in `missing` and seal them again. A file they opened
 * only by asking is stale, since they knew its key and will not be sealed it again; what they asked for is asked again.
 */
/**
 * The files `who` (an SQL condition on a member `m`) could open: those a key of is sealed to them, those whose care team they are on, and, for an owner or admin of a clinic that opens its
 * care files to them, every care file. Not the keys alone: someone just let back in has none until they are sealed again, and knows the files' keys from before.
 */
export const COULD_OPEN = (who: string) => `EXISTS (SELECT 1 FROM backbone_members m JOIN backbone_clinics c ON c.id = m.clinic_id WHERE m.clinic_id = backbone_files.clinic_id AND m.state <> 'removed' AND ${who} AND (
  EXISTS (SELECT 1 FROM backbone_file_keys k WHERE k.clinic_id = m.clinic_id AND k.file_id = backbone_files.file_id AND k.holder = m.id)
  OR EXISTS (SELECT 1 FROM backbone_care x WHERE x.clinic_id = m.clinic_id AND x.file_id = backbone_files.file_id AND x.member_id = m.id)
  OR (backbone_files.kind = 'care' AND m.role IN ('owner', 'admin') AND c.access = 'care_team_and_admins')))`;
const NOT_ON_CARE = 'NOT EXISTS (SELECT 1 FROM backbone_care y WHERE y.clinic_id = m.clinic_id AND y.file_id = backbone_files.file_id AND y.member_id = m.id)';

async function newKeys(q: Query, clinicId: string, memberId: string): Promise<void> {
  await q("UPDATE backbone_files SET stale = 1 WHERE clinic_id = $1 AND EXISTS (SELECT 1 FROM backbone_asks a WHERE a.clinic_id = $1 AND a.file_id = backbone_files.file_id AND a.member_id = $2 AND a.state = 'given')", [clinicId, memberId]);
  for (const t of ['backbone_file_keys WHERE holder', 'backbone_asks WHERE member_id']) await q(`DELETE FROM ${t} = $2 AND clinic_id = $1`, [clinicId, memberId]);
}

async function markKeyless(q: Query, clinicId: string): Promise<void> {
  const c = await one<{ dropbox_version: number | string; deposit_roles: string }>(q, 'SELECT dropbox_version, deposit_roles FROM backbone_clinics WHERE id = $1', [clinicId]);
  if (!c || Number(c.dropbox_version) < 1) return;
  const roles = rolesOf(c.deposit_roles);
  for (const m of await many<{ id: string; role: string }>(q, "SELECT id, role FROM backbone_members WHERE clinic_id = $1 AND state = 'active'", [clinicId])) {
    if (!roles.includes(m.role as BackboneRole)) continue;
    if (!(await one(q, 'SELECT 1 AS x FROM backbone_dropbox_keys WHERE clinic_id = $1 AND version = $2 AND member_id = $3', [clinicId, Number(c.dropbox_version), m.id]))) {
      await q('UPDATE backbone_clinics SET dropbox_stale = 1 WHERE id = $1', [clinicId]);
      return;
    }
  }
}

/** Who may review deposits, as kept (a list of roles): the owner always may. */
const rolesOf = (v: unknown): BackboneRole[] => [...new Set(['owner', ...String(v ?? 'owner,admin,doctor').split(',')])].filter((x): x is BackboneRole => (ROLE_SET as readonly string[]).includes(x));
const asCopy = (r: Record<string, unknown> | null | undefined): BackboneCopy | null => (r ? { ...(r as unknown as BackboneCopy), items_version: Number(r.items_version) } : null);
const asClinic = (r: Record<string, unknown>): BackboneClinic => ({ ...(r as unknown as BackboneClinic), key_version: Number(r.key_version), bytes: Number(r.bytes), dropbox_version: Number(r.dropbox_version ?? 0), dropbox_stale: Number(r.dropbox_stale ?? 0) === 1, deposit_roles: rolesOf(r.deposit_roles), deposit_confirm_mb: Number(r.deposit_confirm_mb ?? 100), recovery_set: Number(r.recovery_set ?? 1), recovery_by: String(r.recovery_by ?? '') });
const DEPOSIT_COLUMNS = 'id, clinic_id, opened_by, size, state, dropbox_version, header, session, token_hash, file_id, record_id, decided_by, decided_at, created_at, expires_at, secret_hash';
const asDeposit = (r: Record<string, unknown>): BackboneDeposit => ({ ...(r as unknown as BackboneDeposit), size: Number(r.size), dropbox_version: Number(r.dropbox_version) });
const DEPOSIT_STATES = ['uploading', 'pending', 'accepted', 'rejected', 'expired'];
const asRecord = (r: Record<string, unknown>): BackboneRecord => ({ ...(r as unknown as BackboneRecord), key_version: Number(r.key_version), size: Number(r.size) });
const split = (r: Record<string, unknown>) => {
  const clinic: Record<string, unknown> = {}, member: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(r)) (k.startsWith('m_') ? member : clinic)[k.replace(/^[cm]_/, '')] = v;
  return { clinic: asClinic(clinic), member: member as unknown as BackboneMember };
};
const JOINED = `${CLINIC_COLUMNS.split(', ').map(c => `c.${c} AS c_${c}`).join(', ')}, ${MEMBER_COLUMNS.split(', ').map(c => `m.${c} AS m_${c}`).join(', ')}`;
const versionsOf = (rows: Array<{ version: number | string; wrapped: string }>) => rows.map(k => ({ version: Number(k.version), wrapped: k.wrapped }));
/** Versions of a key with what ties each to the one before (none for the first), read with `LINKED` over the rows' alias `k`. */
const linkedOf = (rows: Array<{ version: number | string; wrapped: string; follows: number | string | null; proof: string | null }>) =>
  rows.map(k => ({ version: Number(k.version), wrapped: k.wrapped, ...(k.proof ? { link: { follows: Number(k.follows), proof: k.proof } } : {}) }));
const LINKED = (file: string) => `LEFT JOIN backbone_key_links l ON l.clinic_id = k.clinic_id AND l.file_id = ${file} AND l.version = k.version`;
const keepLink = (q: Query, clinicId: string, fileId: string, version: number, link: BackboneKeyLink) =>
  q('INSERT INTO backbone_key_links (clinic_id, file_id, version, follows, proof) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (clinic_id, file_id, version) DO NOTHING', [clinicId, fileId, version, link.follows, link.proof]);

/**
 * A version is passed over when the latest does not build on it, as whoever made a later one said by what it follows: one whose proof did not hold on the clinic's devices, which this
 * server cannot tell from a good one. Nobody is asked for it any more (without this, one bad version would keep the clinic from being handed over for good), and nothing sealed of it
 * goes for that: records may be under it.
 */
async function markPassed(q: Query, clinicId: string, fileId: string, latest: number): Promise<void> {
  const rows = await many<{ version: number | string; follows: number | string; passed: number | string }>(q, 'SELECT version, follows, passed FROM backbone_key_links WHERE clinic_id = $1 AND file_id = $2', [clinicId, fileId]);
  const follows = new Map(rows.map(r => [Number(r.version), Number(r.follows)]));
  const stands = new Set<number>();
  for (let v: number | undefined = latest; v !== undefined && !stands.has(v); v = follows.get(v)) stands.add(v);
  for (const r of rows) {
    const passed = stands.has(Number(r.version)) ? 0 : 1;
    if (passed !== Number(r.passed)) await q('UPDATE backbone_key_links SET passed = $4 WHERE clinic_id = $1 AND file_id = $2 AND version = $3', [clinicId, fileId, r.version, passed]);
  }
}
/** The versions up to `latest` that were not passed over: what whoever opens the key must hold, and what a way back (the recovery key) must cover. */
async function neededOf(q: Query, clinicId: string, fileId: string, latest: number): Promise<number[]> {
  const passed = new Set((await many<{ version: number | string }>(q, 'SELECT version FROM backbone_key_links WHERE clinic_id = $1 AND file_id = $2 AND passed = 1', [clinicId, fileId])).map(r => Number(r.version)));
  return Array.from({ length: latest }, (_, i) => i + 1).filter(v => !passed.has(v));
}
const STANDS = (file: string) => `NOT EXISTS (SELECT 1 FROM backbone_key_links p WHERE p.clinic_id = k.clinic_id AND p.file_id = ${file} AND p.version = k.version AND p.passed = 1)`;
const PASSED = (clinic: string, file: string) => `(SELECT COUNT(*) FROM backbone_key_links p WHERE p.clinic_id = ${clinic} AND p.file_id = ${file} AND p.passed = 1)`;
/** Whether these are versions of a key, once each, with every one needed among them. */
const covers = (versions: number[], latest: number, needed: number[]) =>
  new Set(versions).size === versions.length && versions.every(v => Number.isInteger(v) && v >= 1 && v <= latest) && needed.every(v => versions.includes(v));

/** A key sealed to a member, with the public key it was sealed to. */
type SealedTo = { member_id: string; public_key: string; wrapped: string };
/** Whether each is sealed to the public key the member has now: one made for a key pair they no longer hold would open for nobody (or for whoever has the old one). */
async function toPresentKeys(q: Query, clinicId: string, sealed: ReadonlyArray<Pick<SealedTo, 'member_id' | 'public_key'>>): Promise<boolean> {
  const now = new Map((await many<{ id: string; public_key: string }>(q, "SELECT id, public_key FROM backbone_members WHERE clinic_id = $1 AND state = 'active'", [clinicId])).map(m => [m.id, m.public_key]));
  return sealed.every(k => now.get(k.member_id) === k.public_key);
}
/**
 * One sealed key kept, only while the member still has the public key it was sealed to, asked in the same statement: a new key pair made before this leaves the version
 * missing, to be given again, rather than a copy the member cannot open.
 */
const sealed = {
  clinic: (q: Query, clinicId: string, version: number, k: SealedTo) => changed(q, `INSERT INTO backbone_keys (clinic_id, version, member_id, wrapped)
    SELECT $1, CAST($2 AS INTEGER), $3, $4 WHERE EXISTS (SELECT 1 FROM backbone_members WHERE id = $3 AND clinic_id = $1 AND state = 'active' AND public_key = $5)
    ON CONFLICT (clinic_id, version, member_id) DO NOTHING`, [clinicId, version, k.member_id, k.wrapped, k.public_key]),
  file: (q: Query, clinicId: string, fileId: string, version: number, k: SealedTo) => changed(q, `INSERT INTO backbone_file_keys (clinic_id, file_id, version, holder, wrapped)
    SELECT $1, $2, CAST($3 AS INTEGER), $4, $5 WHERE EXISTS (SELECT 1 FROM backbone_members WHERE id = $4 AND clinic_id = $1 AND state = 'active' AND public_key = $6)
    ON CONFLICT (clinic_id, file_id, version, holder) DO NOTHING`, [clinicId, fileId, version, k.member_id, k.wrapped, k.public_key]),
  dropbox: (q: Query, clinicId: string, version: number, k: SealedTo) => changed(q, `INSERT INTO backbone_dropbox_keys (clinic_id, version, member_id, wrapped)
    SELECT $1, CAST($2 AS INTEGER), $3, $4 WHERE EXISTS (SELECT 1 FROM backbone_members WHERE id = $3 AND clinic_id = $1 AND state = 'active' AND public_key = $5)
    ON CONFLICT (clinic_id, version, member_id) DO NOTHING`, [clinicId, version, k.member_id, k.wrapped, k.public_key]),
};
/**
 * Who a care file's key is sealed to for a clinic's recovery key of a set: 'recovery' for its first (as every file was before a recovery key could be
 * replaced), 'recovery:<n>' for its nth. A member's id is base64url, with no ':', and is never 'recovery'.
 */
export const recoveryHolder = (set: number): string => (set <= 1 ? 'recovery' : `recovery:${set}`);
const NOT_RECOVERY = "holder <> 'recovery' AND holder NOT LIKE 'recovery:%'";
const IS_RECOVERY = "(holder = 'recovery' OR holder LIKE 'recovery:%')";
const setOfHolder = (holder: string): number => (holder === 'recovery' ? 1 : Number(holder.slice('recovery:'.length)));
/** Whether the recovery key a writer sealed to (`expected`, when it says) is still the clinic's: a write sealed to one replaced meanwhile is refused, not filed under the new. */
async function recoveryStill(q: Query, clinicId: string, expected: number | undefined): Promise<boolean> {
  const c = await one<{ recovery_set: number | string }>(q, 'SELECT recovery_set FROM backbone_clinics WHERE id = $1', [clinicId]);
  if (!c) return false;
  // Not saying is taken as the first recovery key, as every write was before one could be replaced: after a replacement, a writer must say which it sealed to.
  return Number(c.recovery_set) === (expected ?? 1);
}
async function currentHolder(q: Query, clinicId: string): Promise<string> {
  const c = await one<{ recovery_set: number | string }>(q, 'SELECT recovery_set FROM backbone_clinics WHERE id = $1', [clinicId]);
  return recoveryHolder(Number(c?.recovery_set ?? 1));
}

export function backboneRepository(q: Query): BackboneRepository {
  const release = (clinicId: string, size: number) =>
    q('UPDATE backbone_clinics SET pending = CASE WHEN pending >= CAST($2 AS BIGINT) THEN pending - CAST($2 AS BIGINT) ELSE 0 END WHERE id = $1', [clinicId, size]).then(() => undefined);
  return {
    async putDepositSession(s) {
      await q('DELETE FROM backbone_deposit_sessions WHERE expires_at <= $1', [s.created_at]);
      await q('INSERT INTO backbone_deposit_sessions (token_hash, app_id, clinic_id, expires_at, created_at) VALUES ($1, $2, $3, $4, $5)', [s.token_hash, s.app_id, s.clinic_id, s.expires_at, s.created_at]);
    },
    async depositSession(tokenHash, now) {
      return one<{ app_id: string; clinic_id: string }>(q, 'SELECT app_id, clinic_id FROM backbone_deposit_sessions WHERE token_hash = $1 AND expires_at > $2', [tokenHash, now]);
    },

    async createClinic(personId, c, now) {
      const id = owner(personId);
      // The id is made from what the device sent (the route): the same set-up sent twice makes one clinic.
      if ((await changed(q, 'INSERT INTO backbone_clinics (id, person_id, app_id, name, recovery_key, access, created_at, updated_at, recovery_by, recovery_mark) VALUES ($1, $2, $3, $4, $5, $7, $6, $6, $2, $8) ON CONFLICT (id) DO NOTHING', [c.id, id, c.app_id, c.name, c.recovery_key, now, c.access, c.recovery_mark])) !== 1) {
        // One whose first try stopped before it had its owner is finished now; any other is there already.
        const half = await one(q, 'SELECT 1 AS x FROM backbone_clinics c WHERE c.id = $1 AND c.person_id = $2 AND c.app_id = $3 AND NOT EXISTS (SELECT 1 FROM backbone_members m WHERE m.clinic_id = c.id)', [c.id, id, c.app_id]);
        if (!half) return false;
      }
      await q('INSERT INTO backbone_recovery (clinic_id, version, wrapped) VALUES ($1, 1, $2) ON CONFLICT (clinic_id, version) DO NOTHING', [c.id, c.recovery_wrapped]);
      if ((await changed(q, `INSERT INTO backbone_members (id, clinic_id, person_id, role, public_key, created_at, key_slot, start_mark) VALUES ($1, $2, $3, 'owner', $4, $5, $6, $7) ON CONFLICT (clinic_id, person_id) DO NOTHING`, [c.member.id, c.id, id, c.member.public_key, now, c.member.key_slot ?? null, c.member.start_mark])) !== 1) return false;
      await q('INSERT INTO backbone_keys (clinic_id, version, member_id, wrapped) VALUES ($1, 1, $2, $3)', [c.id, c.member.id, c.member.wrapped]);
      return true;
    },
    async clinicById(clinicId) {
      const r = await one(q, `SELECT ${CLINIC_COLUMNS} FROM backbone_clinics WHERE id = $1`, [clinicId]);
      return r ? asClinic(r) : null;
    },
    async clinicsOf(personId, suspended = false) {
      return (await many(q, `SELECT ${JOINED} FROM backbone_members m JOIN backbone_clinics c ON c.id = m.clinic_id WHERE m.person_id = $1 AND (m.state = 'active' OR (m.state = 'suspended' AND $2 = 1)) ORDER BY c.name`, [owner(personId), suspended ? 1 : 0])).map(split);
    },
    async memberOf(personId, clinicId) {
      const r = await one(q, `SELECT ${JOINED} FROM backbone_members m JOIN backbone_clinics c ON c.id = m.clinic_id WHERE m.person_id = $1 AND m.clinic_id = $2 AND m.state = 'active'`, [owner(personId), clinicId]);
      return r ? split(r) : null;
    },
    async keysOf(memberId) {
      return linkedOf(await many(q, `SELECT k.version, k.wrapped, l.follows, l.proof FROM backbone_keys k ${LINKED("''")} WHERE k.member_id = $1 ORDER BY k.version`, [memberId]));
    },
    async recoveryOf(clinicId) {
      return linkedOf(await many(q, `SELECT k.version, k.wrapped, l.follows, l.proof FROM backbone_recovery k ${LINKED("''")} WHERE k.clinic_id = $1 ORDER BY k.version`, [clinicId]));
    },
    async members(clinicId) {
      return many<BackboneMember>(q, `SELECT ${MEMBER_COLUMNS} FROM backbone_members WHERE clinic_id = $1 ORDER BY created_at`, [clinicId]);
    },
    async invite(clinicId, i) {
      await q('DELETE FROM backbone_invites WHERE expires_at <= $1', [i.created_at]);
      // A code to let someone back in takes the place of any made for them before: only the last one handed over works.
      if (i.member_id) await q('DELETE FROM backbone_invites WHERE clinic_id = $1 AND member_id = $2', [clinicId, i.member_id]);
      await q('INSERT INTO backbone_invites (code_hash, clinic_id, role, created_by, expires_at, created_at, member_id) VALUES ($1, $2, $3, $4, $5, $6, $7)', [i.code_hash, clinicId, i.role, i.created_by, i.expires_at, i.created_at, i.member_id ?? null]);
    },
    async invitedTo(codeHash, now) {
      // An invitation stands only while whoever made it is still an owner or admin of the clinic: one kept by a member since removed opens nothing (S-156).
      return one<{ clinic_id: string; app_id: string }>(q, `SELECT i.clinic_id, c.app_id FROM backbone_invites i JOIN backbone_clinics c ON c.id = i.clinic_id
        WHERE i.code_hash = $1 AND i.expires_at > $2 AND ${makerStillThere('i')}`, [codeHash, now]);
    },
    async accept(personId, codeHash, m, now) {
      const id = owner(personId);
      const meant = await one<{ clinic_id: string; member_id: string | null }>(q, 'SELECT clinic_id, member_id FROM backbone_invites WHERE code_hash = $1', [codeHash]);
      if (!meant) return null;
      const before = await one<{ id: string; state: string; role: string }>(q, 'SELECT id, state, role FROM backbone_members WHERE clinic_id = $1 AND person_id = $2', [meant.clinic_id, id]);
      // A member already is not one again, and someone suspended comes back only by an invitation made for them, which is nobody else's: any other is left for whoever it was meant for.
      if (before?.state === 'active' || (meant.member_id ?? '') !== (before?.state === 'suspended' ? before.id : '')) return null;
      // One statement takes the invitation: two acceptances at once cannot both have it.
      const [inv] = await many<{ clinic_id: string; role: string; expires_at: string }>(q, `DELETE FROM backbone_invites WHERE code_hash = $1 AND ${makerStillThere('backbone_invites')} RETURNING clinic_id, role, expires_at`, [codeHash]);
      if (!inv || inv.expires_at <= now) return null;
      // Someone removed earlier, or suspended, comes back under the same row, with the new key pair and no key of the clinic until one is sealed to them.
      if (before) {
        await q('DELETE FROM backbone_keys WHERE member_id = $1', [before.id]);
        await newKeys(q, meant.clinic_id, before.id);
        // No other code made for them stands: one kept would let them in another day with nobody asked.
        await q('DELETE FROM backbone_invites WHERE clinic_id = $1 AND member_id = $2', [meant.clinic_id, before.id]);
        // Only from the state it was read in: one removed or let back in meanwhile is not taken over.
        if ((await changed(q, "UPDATE backbone_members SET role = $2, public_key = $3, state = 'active', removed_at = NULL, key_slot = $4, start_mark = $5 WHERE id = $1 AND state = $6", [before.id, meant.member_id ? before.role : inv.role, m.public_key, m.key_slot ?? null, m.start_mark, before.state])) !== 1) return null;
      } else {
        await q('INSERT INTO backbone_members (id, clinic_id, person_id, role, public_key, created_at, key_slot, start_mark) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)', [m.id, inv.clinic_id, id, inv.role, m.public_key, now, m.key_slot ?? null, m.start_mark]);
      }
      await markKeyless(q, inv.clinic_id);
      return one<BackboneMember>(q, `SELECT ${MEMBER_COLUMNS} FROM backbone_members WHERE id = $1`, [before?.id ?? m.id]);
    },
    async giveKey(clinicId, version, k) {
      const c = await one<{ key_version: number | string }>(q, 'SELECT key_version FROM backbone_clinics WHERE id = $1', [clinicId]);
      return !!c && version >= 1 && version <= Number(c.key_version) && (await sealed.clinic(q, clinicId, version, k)) === 1;
    },
    async lackingKeys(clinicId) {
      // Every version, not the latest alone: a member checks each version against the one before, from the first (docs/clinic-backbone.md, "Which versions a device believes").
      return (await many<{ id: string }>(q, `SELECT m.id FROM backbone_members m JOIN backbone_clinics c ON c.id = m.clinic_id WHERE m.clinic_id = $1 AND m.state = 'active'
        AND (SELECT COUNT(*) FROM backbone_keys k WHERE k.member_id = m.id AND k.version <= c.key_version AND ${STANDS("''")}) < c.key_version - ${PASSED('c.id', "''")} ORDER BY m.created_at, m.id`, [clinicId])).map(r => r.id);
    },
    async versionsNeeded(clinicId, fileId, latest) { return neededOf(q, clinicId, fileId, latest); },
    async rekey(clinicId, memberId, k, owner) {
      // An owner who proved the printed key is sealed to before they are let in (`ownerBack`): a stop between the two leaves them out, to try again, and never in with a key they no longer have.
      const m = await one<{ id: string }>(q, `SELECT id FROM backbone_members WHERE id = $1 AND clinic_id = $2 AND (state = 'active'${owner ? " OR (state = 'suspended' AND role = 'owner')" : ''})`, [memberId, clinicId]);
      if (!m) return 'not_found';
      const versions = k.wrapped.map(w => w.version);
      if (new Set(versions).size !== versions.length) return 'versions';
      // A member seals again exactly the versions of the clinic's key they hold; the owner, who holds the printed key's way back to every version, any of them.
      // A member seals again versions they hold, any of them: one they cannot open (sealed to a key pair they no longer have) they leave out, to be given again.
      if (!owner) {
        const held = new Set((await many<{ version: number | string }>(q, 'SELECT version FROM backbone_keys WHERE member_id = $1', [memberId])).map(r => Number(r.version)));
        if (versions.some(v => !held.has(v))) return 'versions';
      }
      // A care file's keys sealed again to the new key pair: only of files the member holds keys of, each version they hold once (one passed over may be left out). What they do not send
      // again goes, and those who open the file seal it to them again (`missing`).
      const heldFiles = new Map<string, number[]>();
      for (const r of await many<{ file_id: string; version: number | string }>(q, 'SELECT file_id, version FROM backbone_file_keys WHERE clinic_id = $1 AND holder = $2', [clinicId, memberId])) {
        heldFiles.set(r.file_id, [...(heldFiles.get(r.file_id) ?? []), Number(r.version)]);
      }
      for (const f of k.files) {
        const had = heldFiles.get(f.file_id), sent = f.keys.map(x => x.version);
        if (!had || new Set(sent).size !== sent.length || !sent.every(v => had.includes(v))) return 'files';
        const needed = await neededOf(q, clinicId, f.file_id, Math.max(...had));
        if (needed.some(v => had.includes(v) && !sent.includes(v))) return 'files';
      }
      // A care file left out must still be opened by someone else, as when someone is taken off its care team (`last`): else only the printed key would.
      if (!owner) {
        const sent = new Set(k.files.map(f => f.file_id));
        for (const fileId of heldFiles.keys()) {
          if (sent.has(fileId)) continue;
          const others = await one<{ x: number }>(q, `SELECT 1 AS x FROM backbone_file_keys k JOIN backbone_files f ON f.clinic_id = k.clinic_id AND f.file_id = k.file_id AND f.key_version = k.version
            JOIN backbone_members o ON o.id = k.holder AND o.state = 'active'
            WHERE k.clinic_id = $1 AND k.file_id = $2 AND k.holder <> $3`, [clinicId, fileId, memberId]);
          if (!others) return 'files';
        }
      }
      await q('UPDATE backbone_members SET public_key = $2, key_slot = $3, start_mark = $4 WHERE id = $1', [memberId, k.public_key, k.key_slot, k.start_mark]);
      await q('DELETE FROM backbone_keys WHERE member_id = $1', [memberId]);
      await q('DELETE FROM backbone_file_keys WHERE clinic_id = $1 AND holder = $2', [clinicId, memberId]);
      for (const w of k.wrapped) await q('INSERT INTO backbone_keys (clinic_id, version, member_id, wrapped) VALUES ($1, $2, $3, $4) ON CONFLICT (clinic_id, version, member_id) DO NOTHING', [clinicId, w.version, memberId, w.wrapped]);
      for (const f of k.files) for (const x of f.keys) await q('INSERT INTO backbone_file_keys (clinic_id, file_id, version, holder, wrapped) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (clinic_id, file_id, version, holder) DO NOTHING', [clinicId, f.file_id, x.version, memberId, x.wrapped]);
      // The drop box's private keys were sealed to the old key pair: they go, and it waits for a new version made for the new one.
      if ((await changed(q, 'DELETE FROM backbone_dropbox_keys WHERE clinic_id = $1 AND member_id = $2', [clinicId, memberId])) > 0) await q('UPDATE backbone_clinics SET dropbox_stale = 1 WHERE id = $1', [clinicId]);
      return 'ok';
    },
    async passOwnership(clinicId, fromMemberId, toMemberId, toPersonId, now) {
      // The owner stops being one first, only from owner: of two hand-overs at once, one finds no owner to move and does nothing. Then the admin is made
      // owner, only from an active admin; when they are not one any more, the owner is put back.
      if ((await changed(q, "UPDATE backbone_members SET role = 'admin' WHERE id = $1 AND clinic_id = $2 AND state = 'active' AND role = 'owner'", [fromMemberId, clinicId])) !== 1) return false;
      if ((await changed(q, "UPDATE backbone_members SET role = 'owner' WHERE id = $1 AND clinic_id = $2 AND state = 'active' AND role = 'admin'", [toMemberId, clinicId])) !== 1) {
        await q("UPDATE backbone_members SET role = 'owner' WHERE id = $1 AND clinic_id = $2", [fromMemberId, clinicId]);
        return false;
      }
      const before = await one<{ person_id: string }>(q, 'SELECT person_id FROM backbone_clinics WHERE id = $1', [clinicId]);
      // A clinic from before whose printed key's maker was not kept: it was the owner's, who is handing it over now.
      await q("UPDATE backbone_clinics SET person_id = $2, updated_at = $3, recovery_by = CASE WHEN recovery_by = '' THEN $4 ELSE recovery_by END WHERE id = $1", [clinicId, owner(toPersonId), now, before?.person_id ?? '']);
      // The drop box as after a role change: the old owner, an admin now, keeps its keys only if admins review; the new owner, who always reviews, waits for a version made for them.
      const c = await one<{ deposit_roles: string }>(q, 'SELECT deposit_roles FROM backbone_clinics WHERE id = $1', [clinicId]);
      if (!rolesOf(c?.deposit_roles).includes('admin') && (await changed(q, 'DELETE FROM backbone_dropbox_keys WHERE clinic_id = $1 AND member_id = $2', [clinicId, fromMemberId])) > 0) {
        await q('UPDATE backbone_clinics SET dropbox_stale = 1 WHERE id = $1', [clinicId]);
      }
      await markKeyless(q, clinicId);
      return true;
    },
    async replaceRecovery(clinicId, personId, recoveryKey, mark, wrapped, now) {
      const c = await one<{ key_version: number | string; recovery_set: number | string }>(q, 'SELECT key_version, recovery_set FROM backbone_clinics WHERE id = $1', [clinicId]);
      if (!c) return 'not_found';
      const latest = Number(c.key_version);
      // Every version of the clinic's key that was not passed over, once each: the clinic's way back covers all of them, or the old one stays. A version passed over and not
      // sent keeps its copy, sealed to the paper before.
      if (!covers(wrapped.map(w => w.version), latest, await neededOf(q, clinicId, '', latest))) return 'versions';
      const set = Number(c.recovery_set) + 1;
      // Not while a new version of the clinic's key is being made (its recovery row is written before the clinic's version moves on): that one would be lost.
      if ((await changed(q, 'UPDATE backbone_clinics SET recovery_key = $2, recovery_set = $3, recovery_by = $4, updated_at = $5, recovery_mark = $8 WHERE id = $1 AND recovery_set = $6 AND key_version = $7 AND NOT EXISTS (SELECT 1 FROM backbone_recovery r WHERE r.clinic_id = $1 AND r.version > $7)', [clinicId, recoveryKey, set, owner(personId), now, set - 1, latest, mark])) !== 1) return 'changed';
      for (const w of wrapped) await q('DELETE FROM backbone_recovery WHERE clinic_id = $1 AND version = $2', [clinicId, w.version]);
      for (const w of wrapped) await q('INSERT INTO backbone_recovery (clinic_id, version, wrapped) VALUES ($1, $2, $3)', [clinicId, w.version, w.wrapped]);
      return set;
    },
    async fileRecoveryOf(clinicId, fileId) {
      return (await many<{ version: number | string; wrapped: string; holder: string; follows: number | string | null; proof: string | null }>(q, `SELECT k.version, k.wrapped, k.holder, l.follows, l.proof FROM backbone_file_keys k ${LINKED('k.file_id')} WHERE k.clinic_id = $1 AND k.file_id = $2 AND ${IS_RECOVERY} ORDER BY k.version`, [clinicId, fileId]))
        .map(r => ({ ...linkedOf([r])[0]!, recovery_set: setOfHolder(r.holder) }));
    },
    async sealFileRecovery(clinicId, fileId, keys, recoverySet, byOwner) {
      if (!(await recoveryStill(q, clinicId, recoverySet))) return 'recovery_changed';
      const f = await one<{ key_version: number | string }>(q, "SELECT key_version FROM backbone_files WHERE clinic_id = $1 AND file_id = $2 AND kind = 'care'", [clinicId, fileId]);
      if (!f) return 'not_found';
      const latest = Number(f.key_version);
      if (!covers(keys.map(k => k.version), latest, await neededOf(q, clinicId, fileId, latest))) return 'versions';
      const holder = await currentHolder(q, clinicId);
      // Anyone who holds the file's key adds what is not sealed to the present key yet, and replaces nothing, and the old paper's copies stay: so a member cannot
      // take the owner's way back. The owner, who holds the new paper and can check what was added, puts theirs in place of it and lets the old paper's go.
      if (byOwner) for (const k of keys) await q(`DELETE FROM backbone_file_keys WHERE clinic_id = $1 AND file_id = $2 AND version = $3 AND holder = $4`, [clinicId, fileId, k.version, holder]);
      for (const k of keys) await q('INSERT INTO backbone_file_keys (clinic_id, file_id, version, holder, wrapped) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (clinic_id, file_id, version, holder) DO NOTHING', [clinicId, fileId, k.version, holder, k.wrapped]);
      // Only of the versions sent: one passed over and left out keeps the old paper's copy, the clinic's one way back to what was written under it.
      if (byOwner) for (const k of keys) await q(`DELETE FROM backbone_file_keys WHERE clinic_id = $1 AND file_id = $2 AND version = $3 AND ${IS_RECOVERY} AND holder <> $4`, [clinicId, fileId, k.version, holder]);
      return 'ok';
    },
    async filesWithoutRecovery(clinicId, after, limit, withOlder) {
      const holder = await currentHolder(q, clinicId);
      // With `withOlder` (the owner's list), a file still holding an earlier key's copies too: someone added the present key's, which the owner checks and puts in place.
      const older = withOlder ? ` OR EXISTS (SELECT 1 FROM backbone_file_keys o WHERE o.clinic_id = f.clinic_id AND o.file_id = f.file_id AND (o.holder = 'recovery' OR o.holder LIKE 'recovery:%') AND o.holder <> $3
        AND EXISTS (SELECT 1 FROM backbone_file_keys n WHERE n.clinic_id = o.clinic_id AND n.file_id = o.file_id AND n.version = o.version AND n.holder = $3))` : '';
      return (await many<{ file_id: string }>(q, `SELECT f.file_id FROM backbone_files f WHERE f.clinic_id = $1 AND f.kind = 'care' AND f.file_id > $2
        AND ((SELECT COUNT(*) FROM backbone_file_keys k WHERE k.clinic_id = f.clinic_id AND k.file_id = f.file_id AND k.holder = $3 AND k.version <= f.key_version AND ${STANDS('k.file_id')}) < f.key_version - ${PASSED('f.clinic_id', 'f.file_id')}${older})
        ORDER BY f.file_id LIMIT ${Math.max(1, Math.min(500, Math.floor(limit)))}`, [clinicId, after, holder])).map(r => r.file_id);
    },
    async suspend(personId) {
      const mine = await many<{ id: string; clinic_id: string }>(q, "SELECT id, clinic_id FROM backbone_members WHERE person_id = $1 AND state = 'active'", [owner(personId)]);
      for (const m of mine) {
        await q("UPDATE backbone_members SET state = 'suspended' WHERE id = $1 AND state = 'active'", [m.id]);
        // What was sealed to their old key pair opens for whoever has the old secret alone: it goes, and is sealed again to the new one once they are back.
        await q('DELETE FROM backbone_keys WHERE member_id = $1', [m.id]);
        // The care files' stay, given to nobody while they are out: they say which files the person could open, and so which are stale if they are removed. They go once the person is back (`newKeys`).
        // The invitations they made stand for nobody while they are out, and are not to stand again when they are back; nor does a code made for them another time.
        await q('DELETE FROM backbone_invites WHERE clinic_id = $1 AND (created_by = $2 OR member_id = $2)', [m.clinic_id, m.id]);
        if ((await changed(q, 'DELETE FROM backbone_dropbox_keys WHERE clinic_id = $1 AND member_id = $2', [m.clinic_id, m.id])) > 0) await q('UPDATE backbone_clinics SET dropbox_stale = 1 WHERE id = $1', [m.clinic_id]);
      }
      return mine.map(m => ({ clinic_id: m.clinic_id, member_id: m.id }));
    },
    async ownerBack(clinicId, memberId) {
      if ((await changed(q, "UPDATE backbone_members SET state = 'active' WHERE id = $1 AND clinic_id = $2 AND state = 'suspended' AND role = 'owner'", [memberId, clinicId])) !== 1) return false;
      await newKeys(q, clinicId, memberId);
      // The drop box waits for a version sealed to them too, whatever was made while they were out.
      await markKeyless(q, clinicId);
      return true;
    },
    async remove(clinicId, memberId, now) {
      // Each care file they could open is stale until a new version is made without them: marked first, while they are still a member, so a stop half-way leaves no file that looks safe.
      await q(`UPDATE backbone_files SET stale = 1 WHERE clinic_id = $1 AND ${COULD_OPEN("m.id = $2 AND m.role <> 'owner'")}`, [clinicId, memberId]);
      const n = await changed(q, "UPDATE backbone_members SET state = 'removed', removed_at = $3 WHERE id = $1 AND clinic_id = $2 AND state IN ('active', 'suspended') AND role <> 'owner'", [memberId, clinicId, now]);
      if (n !== 1) return false;
      await q('DELETE FROM backbone_keys WHERE member_id = $1', [memberId]);
      // The invitations they made go with them, and one made to let them back in: a code they kept would bring them back (S-156).
      await q('DELETE FROM backbone_invites WHERE clinic_id = $1 AND (created_by = $2 OR member_id = $2)', [clinicId, memberId]);
      // Their keys of care files, their place on care teams and their asks go.
      for (const t of ['backbone_file_keys WHERE holder', 'backbone_care WHERE member_id', 'backbone_asks WHERE member_id']) await q(`DELETE FROM ${t} = $2 AND clinic_id = $1`, [clinicId, memberId]);
      // A reviewer's keys of the drop box go, and it takes no new deposit until a new version is made without them.
      if ((await changed(q, 'DELETE FROM backbone_dropbox_keys WHERE clinic_id = $1 AND member_id = $2', [clinicId, memberId])) > 0) await q('UPDATE backbone_clinics SET dropbox_stale = 1 WHERE id = $1', [clinicId]);
      return true;
    },
    async setRole(clinicId, memberId, expected, role, now) {
      // Only from the role the caller checked: one changed meanwhile (an admin's move of a doctor the owner just made an admin) changes nothing.
      const m = await one<{ role: string }>(q, "SELECT role FROM backbone_members WHERE id = $1 AND clinic_id = $2 AND state = 'active'", [memberId, clinicId]);
      if (!m || m.role !== expected || m.role === 'owner' || role === 'owner' || m.role === role) return null;
      const before = m.role as BackboneRole;
      // What the new role may not open goes as it does when someone leaves it: each such file they could open is stale until a new version is made without them. The front desk is on no
      // care team, so it leaves every one; an admin who moves down stops opening the files the clinic opens to admins, unless they are on the care team. Marked before the role moves.
      const leaves = role === 'desk' ? 'm.id = $2' : before === 'admin' ? `m.id = $2 AND c.access = 'care_team_and_admins' AND ${NOT_ON_CARE}` : null;
      const lost = leaves ? (await many<{ file_id: string }>(q, `UPDATE backbone_files SET stale = 1 WHERE clinic_id = $1 AND ${COULD_OPEN(leaves)} RETURNING file_id`, [clinicId, memberId])).map(r => r.file_id) : [];
      // One statement takes the change from the role it was read with: two changes at once cannot both land.
      if ((await changed(q, "UPDATE backbone_members SET role = $3 WHERE id = $1 AND clinic_id = $2 AND state = 'active' AND role = $4", [memberId, clinicId, role, before])) !== 1) return null;
      const c = await one<{ access: string; deposit_roles: string }>(q, 'SELECT access, deposit_roles FROM backbone_clinics WHERE id = $1', [clinicId]);
      for (const f of lost) await q('DELETE FROM backbone_file_keys WHERE clinic_id = $1 AND file_id = $2 AND holder = $3', [clinicId, f, memberId]);
      if (role === 'desk') await q('DELETE FROM backbone_care WHERE clinic_id = $1 AND member_id = $2', [clinicId, memberId]);
      // An admin who moves down loses the invitations they made, as one removed does: kept, they would work again if the admin were made one again (S-156).
      if (before === 'admin') await q('DELETE FROM backbone_invites WHERE clinic_id = $1 AND created_by = $2', [clinicId, memberId]);
      // A reviewer whose new role does not review loses their keys of the drop box, and it waits for a version without them; one who now reviews and
      // holds no key leaves it waiting for one.
      const reviewers = rolesOf(c?.deposit_roles);
      if (reviewers.includes(before) && !reviewers.includes(role) && (await changed(q, 'DELETE FROM backbone_dropbox_keys WHERE clinic_id = $1 AND member_id = $2', [clinicId, memberId])) > 0) {
        await q('UPDATE backbone_clinics SET dropbox_stale = 1 WHERE id = $1', [clinicId]);
      }
      await markKeyless(q, clinicId);
      await q('UPDATE backbone_clinics SET updated_at = $2 WHERE id = $1', [clinicId, now]);
      return before;
    },
    async rotate(clinicId, version, link, wrapped, recoveryWrapped, now, recoverySet) {
      const c = await one<{ key_version: number }>(q, 'SELECT key_version FROM backbone_clinics WHERE id = $1', [clinicId]);
      if (!c || Number(c.key_version) + 1 !== version) return 'stale';
      if (!(await recoveryStill(q, clinicId, recoverySet))) return 'recovery_changed';
      const active = (await many<{ id: string }>(q, "SELECT id FROM backbone_members WHERE clinic_id = $1 AND state = 'active'", [clinicId])).map(r => r.id).sort();
      const named = [...new Set(wrapped.map(w => w.member_id))].sort();
      if (named.length !== wrapped.length || named.join() !== active.join()) return 'members';
      if (!(await toPresentKeys(q, clinicId, wrapped))) return 'changed';
      // The recovery row of the new version is the claim on it: the primary key lets one rotation in, and nothing replaces it after.
      if ((await changed(q, 'INSERT INTO backbone_recovery (clinic_id, version, wrapped) VALUES ($1, $2, $3) ON CONFLICT (clinic_id, version) DO NOTHING', [clinicId, version, recoveryWrapped])) !== 1) return 'stale';
      await keepLink(q, clinicId, '', version, link);
      for (const w of wrapped) await sealed.clinic(q, clinicId, version, w);
      await q('UPDATE backbone_clinics SET key_version = $2, updated_at = $3 WHERE id = $1 AND key_version = $4', [clinicId, version, now, version - 1]);
      await markPassed(q, clinicId, '', version);
      return 'ok';
    },

    async setAccess(clinicId, access, now) {
      if (access === 'care_team') {
        // The owner and admins who are not on a care team stop opening that file: what was sealed to them goes, and the file waits for a new key.
        await q(`UPDATE backbone_files SET stale = 1 WHERE clinic_id = $1 AND ${COULD_OPEN(`m.role IN ('owner', 'admin') AND ${NOT_ON_CARE}`)}`, [clinicId]);
        await q(`DELETE FROM backbone_file_keys WHERE clinic_id = $1 AND holder IN (SELECT id FROM backbone_members WHERE clinic_id = $1 AND role IN ('owner', 'admin'))
          AND NOT EXISTS (SELECT 1 FROM backbone_care c WHERE c.clinic_id = backbone_file_keys.clinic_id AND c.file_id = backbone_file_keys.file_id AND c.member_id = backbone_file_keys.holder)`, [clinicId]);
      }
      await q('UPDATE backbone_clinics SET access = $2, updated_at = $3 WHERE id = $1', [clinicId, access, now]);
      return 'ok';
    },

    async file(clinicId, fileId) {
      const r = await one(q, `SELECT ${FILE_COLUMNS} FROM backbone_files WHERE clinic_id = $1 AND file_id = $2`, [clinicId, fileId]);
      return r ? asFile(r) : null;
    },
    async wasDeleted(clinicId, fileId) {
      return !!(await one(q, 'SELECT 1 AS x FROM backbone_deleted_files WHERE clinic_id = $1 AND file_id = $2', [clinicId, fileId]));
    },
    async createCareFile(clinicId, f, now) {
      if (!(await recoveryStill(q, clinicId, f.recovery_set))) return 'recovery_changed';
      if (!(await toPresentKeys(q, clinicId, f.keys))) return 'changed';
      // The row is the claim on the id: one file of it, whoever asks at once.
      if ((await changed(q, `INSERT INTO backbone_files (clinic_id, file_id, kind, key_version, created_by, created_at, stale) VALUES ($1, $2, 'care', 1, $3, $4, $5) ON CONFLICT (clinic_id, file_id) DO NOTHING`, [clinicId, f.file_id, f.created_by, now, f.stale ? 1 : 0])) !== 1) return false;
      for (const m of f.care_team) await q('INSERT INTO backbone_care (clinic_id, file_id, member_id, added_by, added_at) VALUES ($1, $2, $3, $4, $5)', [clinicId, f.file_id, m, f.created_by, now]);
      for (const k of f.keys) await sealed.file(q, clinicId, f.file_id, 1, k);
      await q('INSERT INTO backbone_file_keys (clinic_id, file_id, version, holder, wrapped) VALUES ($1, $2, 1, $3, $4)', [clinicId, f.file_id, await currentHolder(q, clinicId), f.recovery_wrapped]);
      return true;
    },
    async careTeam(clinicId, fileId) {
      return (await many<{ member_id: string }>(q, 'SELECT member_id FROM backbone_care WHERE clinic_id = $1 AND file_id = $2 ORDER BY added_at, member_id', [clinicId, fileId])).map(r => r.member_id);
    },
    async fileKeysOf(clinicId, fileId, holder) {
      return linkedOf(await many(q, `SELECT k.version, k.wrapped, l.follows, l.proof FROM backbone_file_keys k ${LINKED('k.file_id')} WHERE k.clinic_id = $1 AND k.file_id = $2 AND k.holder = $3 ORDER BY k.version`, [clinicId, fileId, holder]));
    },
    async holders(clinicId, fileId, latest) {
      return (await many<{ holder: string }>(q, `SELECT k.holder FROM backbone_file_keys k WHERE k.clinic_id = $1 AND k.file_id = $2 AND k.version <= CAST($3 AS INTEGER) AND ${NOT_RECOVERY} AND ${STANDS('k.file_id')}
        GROUP BY k.holder HAVING COUNT(*) >= CAST($3 AS INTEGER) - ${PASSED('$1', '$2')}`, [clinicId, fileId, latest])).map(r => r.holder);
    },
    async addToCare(clinicId, fileId, memberId, addedBy, now) {
      await q('INSERT INTO backbone_care (clinic_id, file_id, member_id, added_by, added_at) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (clinic_id, file_id, member_id) DO NOTHING', [clinicId, fileId, memberId, addedBy, now]);
    },
    async giveFileKeys(clinicId, fileId, to, keys) {
      const f = await one<{ key_version: number | string }>(q, "SELECT key_version FROM backbone_files WHERE clinic_id = $1 AND file_id = $2 AND kind = 'care'", [clinicId, fileId]);
      let n = 0;
      for (const k of keys) if (f && k.version <= Number(f.key_version)) n += await sealed.file(q, clinicId, fileId, k.version, { ...to, wrapped: k.wrapped });
      return n;
    },
    async removeFromCare(clinicId, fileId, memberId) {
      // Stale whether or not its key was sealed to them yet: someone just let back in knows it from before.
      const was = await changed(q, 'DELETE FROM backbone_care WHERE clinic_id = $1 AND file_id = $2 AND member_id = $3', [clinicId, fileId, memberId]);
      if ((await changed(q, 'DELETE FROM backbone_file_keys WHERE clinic_id = $1 AND file_id = $2 AND holder = $3', [clinicId, fileId, memberId])) + was > 0) {
        await q('UPDATE backbone_files SET stale = 1 WHERE clinic_id = $1 AND file_id = $2', [clinicId, fileId]);
      }
    },
    async rotateFile(clinicId, fileId, version, link, keys, recoveryWrapped, recoverySet) {
      const f = await one<{ key_version: number | string }>(q, "SELECT key_version FROM backbone_files WHERE clinic_id = $1 AND file_id = $2 AND kind = 'care'", [clinicId, fileId]);
      if (!f || Number(f.key_version) + 1 !== version) return 'stale';
      if (!(await recoveryStill(q, clinicId, recoverySet))) return 'recovery_changed';
      if (!(await toPresentKeys(q, clinicId, keys))) return 'changed';
      // The recovery key's row of the new version is the claim on it, as for the clinic's key: one only, whichever recovery key it is sealed to.
      if ((await changed(q, `INSERT INTO backbone_file_keys (clinic_id, file_id, version, holder, wrapped) SELECT $1, $2, $3, $4, $5
        WHERE NOT EXISTS (SELECT 1 FROM backbone_file_keys k WHERE k.clinic_id = $1 AND k.file_id = $2 AND k.version = $3 AND (k.holder = 'recovery' OR k.holder LIKE 'recovery:%'))
        ON CONFLICT (clinic_id, file_id, version, holder) DO NOTHING`, [clinicId, fileId, version, await currentHolder(q, clinicId), recoveryWrapped])) !== 1) return 'stale';
      await keepLink(q, clinicId, fileId, version, link);
      for (const k of keys) await sealed.file(q, clinicId, fileId, version, k);
      await q('UPDATE backbone_files SET key_version = $3, stale = 0 WHERE clinic_id = $1 AND file_id = $2 AND key_version = $4', [clinicId, fileId, version, version - 1]);
      await markPassed(q, clinicId, fileId, version);
      return 'ok';
    },

    async ask(a) {
      // One waiting ask for a file and a member, for a day (as long as it is shown to those who answer): asking again answers the one there; one older
      // has lapsed. Keys left from an ask given earlier go: the member does not open the file now (the route checks), so they hold nothing of it.
      const day = new Date(Date.parse(a.created_at) - 86_400_000).toISOString();
      await q("UPDATE backbone_asks SET state = 'lapsed' WHERE clinic_id = $1 AND file_id = $2 AND member_id = $3 AND state = 'waiting' AND created_at <= $4", [a.clinic_id, a.file_id, a.member_id, day]);
      await q('DELETE FROM backbone_file_keys WHERE clinic_id = $1 AND file_id = $2 AND holder = $3', [a.clinic_id, a.file_id, a.member_id]);
      const waiting = await one<BackboneAsk>(q, `SELECT ${ASK_COLUMNS} FROM backbone_asks WHERE clinic_id = $1 AND file_id = $2 AND member_id = $3 AND state = 'waiting'`, [a.clinic_id, a.file_id, a.member_id]);
      if (waiting) return waiting;
      await q('INSERT INTO backbone_asks (id, clinic_id, file_id, member_id, created_at) VALUES ($1, $2, $3, $4, $5)', [a.id, a.clinic_id, a.file_id, a.member_id, a.created_at]);
      return (await one<BackboneAsk>(q, `SELECT ${ASK_COLUMNS} FROM backbone_asks WHERE id = $1`, [a.id]))!;
    },
    async askById(clinicId, askId) {
      return one<BackboneAsk>(q, `SELECT ${ASK_COLUMNS} FROM backbone_asks WHERE clinic_id = $1 AND id = $2`, [clinicId, askId]);
    },
    async asksFor(clinicId, memberId, now) {
      const day = new Date(Date.parse(now) - 86_400_000).toISOString();
      const waiting = await many<BackboneAsk>(q, `SELECT ${ASK_COLUMNS} FROM backbone_asks a WHERE a.clinic_id = $1 AND a.state = 'waiting' AND a.created_at > $3
        AND EXISTS (SELECT 1 FROM backbone_files f JOIN backbone_file_keys k ON k.clinic_id = f.clinic_id AND k.file_id = f.file_id AND k.version = f.key_version
          WHERE f.clinic_id = a.clinic_id AND f.file_id = a.file_id AND k.holder = $2) ORDER BY a.created_at`, [clinicId, memberId, day]);
      const mine = await many<BackboneAsk>(q, `SELECT ${ASK_COLUMNS} FROM backbone_asks WHERE clinic_id = $1 AND member_id = $2 AND created_at > $3 ORDER BY created_at DESC`, [clinicId, memberId, day]);
      return { waiting, mine };
    },
    async decide(clinicId, askId, d, now) {
      const a = await one<{ file_id: string; member_id: string }>(q, "SELECT file_id, member_id FROM backbone_asks WHERE clinic_id = $1 AND id = $2 AND state = 'waiting'", [clinicId, askId]);
      if (!a) return false;
      const to = { member_id: a.member_id, public_key: d.state === 'given' ? d.public_key : '' };
      // A new key pair of whoever asked, since the giver read it: nothing they could open would be kept.
      if (d.state === 'given' && !(await toPresentKeys(q, clinicId, [to]))) return 'changed';
      if ((await changed(q, "UPDATE backbone_asks SET state = $3, decided_by = $4, until = $5, decided_at = $6 WHERE clinic_id = $1 AND id = $2 AND state = 'waiting'", [clinicId, askId, d.state, d.by, d.until, now])) !== 1) return false;
      if (d.state === 'given') {
        // What an earlier ask left sealed to them is replaced: they were not opening the file before this one.
        await q('DELETE FROM backbone_file_keys WHERE clinic_id = $1 AND file_id = $2 AND holder = $3', [clinicId, a.file_id, a.member_id]);
        let kept = 0;
        for (const k of d.keys) kept += await sealed.file(q, clinicId, a.file_id, k.version, { ...to, wrapped: k.wrapped });
        // The key pair changed in between: the ask waits again, to be given to the new one, rather than stand given with nothing to open.
        if (kept !== d.keys.length) {
          await q('DELETE FROM backbone_file_keys WHERE clinic_id = $1 AND file_id = $2 AND holder = $3', [clinicId, a.file_id, a.member_id]);
          await q("UPDATE backbone_asks SET state = 'waiting', decided_by = NULL, until = NULL, decided_at = NULL WHERE clinic_id = $1 AND id = $2", [clinicId, askId]);
          return 'changed';
        }
      }
      return true;
    },
    async grantUntil(clinicId, fileId, memberId, now) {
      const r = await one<{ until: string }>(q, "SELECT MAX(until) AS until FROM backbone_asks WHERE clinic_id = $1 AND file_id = $2 AND member_id = $3 AND state = 'given' AND until > $4", [clinicId, fileId, memberId, now]);
      return r?.until ?? null;
    },

    async hasRoom(clinicId, size, maxBytes) {
      const c = await one<{ bytes: number | string; pending: number | string }>(q, 'SELECT bytes, pending FROM backbone_clinics WHERE id = $1', [clinicId]);
      return !!c && Number(c.bytes) + Number(c.pending) + size <= maxBytes;
    },
    async putRecord(clinicId, r, maxBytes, kind, state, reserved) {
      // A writer no longer in the clinic makes nothing, not even the empty shared file their record would have started.
      if (!(await one(q, "SELECT 1 AS x FROM backbone_members WHERE id = $1 AND clinic_id = $2 AND state = 'active'", [r.created_by, clinicId]))) {
        return 'left';
      }
      // The file first: a record for a shared file never lands in a care file made at the same moment, nor the other way round.
      // Never under the id of a file that was deleted: a late write gets 'gone', not a new shared file where a care file was.
      await q(`INSERT INTO backbone_files (clinic_id, file_id, kind, created_by, created_at) SELECT $1, $2, 'shared', $3, $4
        WHERE NOT EXISTS (SELECT 1 FROM backbone_deleted_files WHERE clinic_id = $1 AND file_id = $2) ON CONFLICT (clinic_id, file_id) DO NOTHING`, [clinicId, r.file_id, r.created_by, r.created_at]);
      const f = await one<{ kind: string }>(q, 'SELECT kind FROM backbone_files WHERE clinic_id = $1 AND file_id = $2', [clinicId, r.file_id]);
      if (!f) return 'gone';
      if (f.kind !== kind) return 'kind';
      // A large record's room was kept when it started: it moves to the stored bytes. Any other record needs room beside what is kept and on its way.
      const n = reserved
        ? await changed(q, 'UPDATE backbone_clinics SET bytes = bytes + CAST($2 AS BIGINT), pending = pending - CAST($2 AS BIGINT), updated_at = $3 WHERE id = $1 AND pending >= CAST($2 AS BIGINT)', [clinicId, r.size, r.created_at])
        : await changed(q, 'UPDATE backbone_clinics SET bytes = bytes + CAST($2 AS BIGINT), updated_at = $3 WHERE id = $1 AND bytes + pending + CAST($2 AS BIGINT) <= CAST($4 AS BIGINT)', [clinicId, r.size, r.created_at, maxBytes]);
      if (n !== 1) return 'full';
      if ((await changed(q, INSERT_RECORD, recordRow(r, clinicId, state ? 1 : 0, null))) !== 1) {
        // Its writer left the clinic meanwhile: the room it took goes back, as it was.
        await q('UPDATE backbone_clinics SET bytes = CASE WHEN bytes >= CAST($2 AS BIGINT) THEN bytes - CAST($2 AS BIGINT) ELSE 0 END WHERE id = $1', [clinicId, r.size]);
        if (reserved) await q('UPDATE backbone_clinics SET pending = pending + CAST($2 AS BIGINT) WHERE id = $1', [clinicId, r.size]);
        return 'left';
      }
      // Its bytes are given back only by the statement that removed its row: a file deleted at the same moment counted them already. A large record's
      // room goes back to what is on its way, as it was before, since its caller gives that back with the upload it ends.
      const undo = async () => {
        if (await one(q, 'DELETE FROM backbone_records WHERE id = $1 RETURNING id', [r.id])) await q('UPDATE backbone_clinics SET bytes = CASE WHEN bytes >= CAST($2 AS BIGINT) THEN bytes - CAST($2 AS BIGINT) ELSE 0 END WHERE id = $1', [clinicId, r.size]);
        if (reserved) await q('UPDATE backbone_clinics SET pending = pending + CAST($2 AS BIGINT) WHERE id = $1', [clinicId, r.size]);
      };
      const fileThere = async () => !!(await one(q, 'SELECT 1 AS x FROM backbone_files WHERE clinic_id = $1 AND file_id = $2', [clinicId, r.file_id]));
      // A state takes the file's place in one statement, and only from the one its writer read: two writers never both win.
      if (state && await changed(q, "UPDATE backbone_files SET state_id = $3 WHERE clinic_id = $1 AND file_id = $2 AND COALESCE(state_id, '') = $4", [clinicId, r.file_id, r.id, state.replaces ?? '']) !== 1) {
        await undo();
        return (await fileThere()) ? 'changed' : 'gone';
      }
      // The file deleted while this was written: the record goes too, rather than stay with no file.
      if (!(await fileThere())) { await undo(); return 'gone'; }
      return 'ok';
    },
    async files(clinicId, who, limit, after) {
      // Shared files, and the care files the member opens: on its care team, given for now, or every one when the clinic lets admins open them.
      const rows = await many<{ file_id: string; kind: 'shared' | 'care'; key_version: number | string; stale: number | string; records: number | string; state_id: string | null; updated_at: string | null; created_at: string }>(q, `SELECT f.file_id, f.kind, f.key_version, f.stale, f.state_id, f.created_at,
          (SELECT COUNT(*) FROM backbone_records r WHERE r.clinic_id = f.clinic_id AND r.file_id = f.file_id AND r.state = 0) AS records,
          (SELECT MAX(r.created_at) FROM backbone_records r WHERE r.clinic_id = f.clinic_id AND r.file_id = f.file_id AND r.state < 2) AS updated_at
        FROM backbone_files f WHERE f.clinic_id = $1 AND f.file_id > $2 AND (f.kind = 'shared' OR $3 = 1
          OR EXISTS (SELECT 1 FROM backbone_care c WHERE c.clinic_id = f.clinic_id AND c.file_id = f.file_id AND c.member_id = $4)
          OR EXISTS (SELECT 1 FROM backbone_asks a WHERE a.clinic_id = f.clinic_id AND a.file_id = f.file_id AND a.member_id = $4 AND a.state = 'given' AND a.until > $5))
        ORDER BY f.file_id LIMIT ${Math.max(1, Math.min(500, Math.floor(limit)))}`, [clinicId, after ?? '', who.allCare ? 1 : 0, who.memberId, who.now]);
      return rows.map(r => ({ file_id: r.file_id, kind: r.kind, key_version: Number(r.key_version), stale: Number(r.stale) === 1, records: Number(r.records), state_id: r.state_id ?? null, updated_at: r.updated_at ?? r.created_at }));
    },
    async records(clinicId, fileId, before) {
      return (await many(q, `SELECT ${RECORD_COLUMNS} FROM backbone_records WHERE clinic_id = $1 AND file_id = $2 AND state = 0 AND ${BEFORE('created_at', 3)} ORDER BY created_at DESC, id DESC LIMIT 500`, [clinicId, fileId, before?.at ?? '9999', before?.id ?? ''])).map(asRecord);
    },
    async stateOf(clinicId, fileId) {
      const r = await one(q, `SELECT ${RECORD_COLUMNS.split(', ').map(c => `r.${c}`).join(', ')} FROM backbone_files f JOIN backbone_records r ON r.id = f.state_id WHERE f.clinic_id = $1 AND f.file_id = $2`, [clinicId, fileId]);
      return r ? asRecord(r) : null;
    },
    async states(clinicId, fileId, before) {
      // A state whose writer lost the race was deleted then: these are the states that held the file's place.
      return (await many(q, `SELECT ${RECORD_COLUMNS} FROM backbone_records WHERE clinic_id = $1 AND file_id = $2 AND state = 1 AND ${BEFORE('created_at', 3)} ORDER BY created_at DESC, id DESC LIMIT 500`, [clinicId, fileId, before?.at ?? '9999', before?.id ?? ''])).map(asRecord);
    },
    async startUpload(u, maxBytes) {
      // The room first, in one statement on the clinic's row: two starts at once cannot both take the last of it.
      const kept = await changed(q, 'UPDATE backbone_clinics SET pending = pending + CAST($2 AS BIGINT) WHERE id = $1 AND bytes + pending + CAST($2 AS BIGINT) <= CAST($3 AS BIGINT)', [u.clinic_id, u.size, maxBytes]);
      if (kept !== 1) return false;
      await q(`INSERT INTO backbone_uploads (${UPLOAD_COLUMNS}) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`, [u.id, u.clinic_id, u.file_id, u.member_id, u.record_id, u.key_version, u.size, u.session, u.token_hash, u.created_at, u.expires_at]);
      return true;
    },
    async claimUpload(clinicId, uploadId, memberId, now) {
      const r = await one(q, `DELETE FROM backbone_uploads WHERE id = $1 AND clinic_id = $2 AND member_id = $3 AND expires_at > $4 RETURNING ${UPLOAD_COLUMNS}`, [uploadId, clinicId, memberId, now]);
      return r ? asUpload(r) : null;
    },
    release,
    async uploadsBy(personId) {
      return (await many(q, `SELECT ${UPLOAD_COLUMNS.split(', ').map(c => `u.${c}`).join(', ')} FROM backbone_uploads u JOIN backbone_members m ON m.id = u.member_id WHERE m.person_id = $1`, [personId])).map(asUpload);
    },
    async dropRecord(clinicId, recordId) {
      const r = await one<{ size: number | string }>(q, 'DELETE FROM backbone_records WHERE clinic_id = $1 AND id = $2 RETURNING size', [clinicId, recordId]);
      if (r) await q('UPDATE backbone_clinics SET bytes = CASE WHEN bytes >= CAST($2 AS BIGINT) THEN bytes - CAST($2 AS BIGINT) ELSE 0 END WHERE id = $1', [clinicId, Number(r.size)]);
    },
    async setUploadSession(uploadId, session) {
      await q('UPDATE backbone_uploads SET session = $2 WHERE id = $1', [uploadId, session]);
    },
    async setUploadToken(uploadId, tokenHash) {
      await q('UPDATE backbone_uploads SET token_hash = $2 WHERE id = $1', [uploadId, tokenHash]);
    },
    async upload(uploadId) {
      const r = await one(q, `SELECT ${UPLOAD_COLUMNS} FROM backbone_uploads WHERE id = $1`, [uploadId]);
      return r ? asUpload(r) : null;
    },
    async pendingBytes(clinicId) {
      const r = await one<{ pending: number | string }>(q, 'SELECT pending FROM backbone_clinics WHERE id = $1', [clinicId]);
      return Number(r?.pending ?? 0);
    },
    async endUpload(uploadId) {
      const r = await one<{ clinic_id: string; size: number | string }>(q, 'DELETE FROM backbone_uploads WHERE id = $1 RETURNING clinic_id, size', [uploadId]);
      if (!r) return false;
      await release(r.clinic_id, Number(r.size));
      return true;
    },
    async expiredUploads(now) {
      return (await many(q, `SELECT ${UPLOAD_COLUMNS} FROM backbone_uploads WHERE expires_at <= $1 ORDER BY expires_at LIMIT 500`, [now])).map(asUpload);
    },
    async uploadsOf(clinicId) {
      return (await many(q, `SELECT ${UPLOAD_COLUMNS} FROM backbone_uploads WHERE clinic_id = $1`, [clinicId])).map(asUpload);
    },

    async record(clinicId, recordId) {
      const r = await one(q, `SELECT ${RECORD_COLUMNS} FROM backbone_records WHERE clinic_id = $1 AND id = $2`, [clinicId, recordId]);
      return r ? asRecord(r) : null;
    },

    async dropboxKey(clinicId) {
      const r = await one<{ version: number | string; public_key: string; certificate: string | null }>(q, 'SELECT d.version, d.public_key, d.certificate FROM backbone_dropbox d JOIN backbone_clinics c ON c.id = d.clinic_id AND c.dropbox_version = d.version WHERE d.clinic_id = $1', [clinicId]);
      return r ? { version: Number(r.version), public_key: r.public_key, certificate: r.certificate ?? null } : null;
    },
    async dropboxKeysOf(clinicId, memberId) {
      return versionsOf(await many(q, 'SELECT version, wrapped FROM backbone_dropbox_keys WHERE clinic_id = $1 AND member_id = $2 ORDER BY version', [clinicId, memberId]));
    },
    async setDropbox(clinicId, version, publicKey, certificate, wrapped, by, now) {
      const c = await one<{ dropbox_version: number | string; deposit_roles: string }>(q, 'SELECT dropbox_version, deposit_roles FROM backbone_clinics WHERE id = $1', [clinicId]);
      if (!c || Number(c.dropbox_version) + 1 !== version) return 'stale';
      const roles = rolesOf(c.deposit_roles);
      const reviewers = (await many<{ id: string; role: string }>(q, "SELECT id, role FROM backbone_members WHERE clinic_id = $1 AND state = 'active'", [clinicId])).filter(m => roles.includes(m.role as BackboneRole)).map(m => m.id).sort();
      const named = [...new Set(wrapped.map(w => w.member_id))].sort();
      if (named.length !== wrapped.length || named.join() !== reviewers.join()) return 'members';
      if (!(await toPresentKeys(q, clinicId, wrapped))) return 'changed';
      // Not in one transaction (the two engines share this text), so in an order that leaves nothing half-done: what an attempt that stopped half-way left (a
      // version above the clinic's) goes first; the key's row and each member's key are made; and the clinic's own version moves last, which is the claim on it.
      // Readers take the clinic's version, so nothing above it is ever seen.
      await q('DELETE FROM backbone_dropbox_keys WHERE clinic_id = $1 AND version >= $2', [clinicId, version]);
      await q('DELETE FROM backbone_dropbox WHERE clinic_id = $1 AND version >= $2', [clinicId, version]);
      if ((await changed(q, 'INSERT INTO backbone_dropbox (clinic_id, version, public_key, created_by, created_at, certificate) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (clinic_id, version) DO NOTHING', [clinicId, version, publicKey, by, now, certificate])) !== 1) return 'stale';
      for (const w of wrapped) await sealed.dropbox(q, clinicId, version, w);
      if ((await changed(q, 'UPDATE backbone_clinics SET dropbox_version = $2, dropbox_stale = 0, updated_at = $3 WHERE id = $1 AND dropbox_version = $4', [clinicId, version, now, version - 1])) !== 1) return 'stale';
      // A reviewer whose key pair changed while this was kept has none of it: the drop box waits for a version made for them.
      await markKeyless(q, clinicId);
      return 'ok';
    },
    async setDepositSettings(clinicId, s, now) {
      const c = await one<{ deposit_roles: string; deposit_confirm_mb: number | string }>(q, 'SELECT deposit_roles, deposit_confirm_mb FROM backbone_clinics WHERE id = $1', [clinicId]);
      if (!c) return;
      const before = rolesOf(c.deposit_roles);
      const roles = s.roles ? rolesOf(s.roles.join(',')) : before;
      await q('UPDATE backbone_clinics SET deposit_roles = $2, deposit_confirm_mb = $3, updated_at = $4 WHERE id = $1', [clinicId, roles.join(','), s.confirm_mb ?? Number(c.deposit_confirm_mb), now]);
      // A role taken off takes its members' keys of the drop box, and it waits for a new version without them.
      const away = before.filter(r => !roles.includes(r));
      // A role given to members who hold no key of the drop box leaves it waiting for a key for them.
      await markKeyless(q, clinicId);
      if (away.length === 0) return;
      const gone = (await many<{ id: string; role: string }>(q, 'SELECT id, role FROM backbone_members WHERE clinic_id = $1', [clinicId])).filter(m => away.includes(m.role as BackboneRole));
      let n = 0;
      for (const m of gone) n += await changed(q, 'DELETE FROM backbone_dropbox_keys WHERE clinic_id = $1 AND member_id = $2', [clinicId, m.id]);
      if (n > 0) await q('UPDATE backbone_clinics SET dropbox_stale = 1 WHERE id = $1', [clinicId]);
    },
    async startDeposit(d, caps) {
      // The room first, in one statement on the clinic's row (as a large record's): two starts at once cannot both take the last of it.
      const kept = await changed(q, 'UPDATE backbone_clinics SET pending = pending + CAST($2 AS BIGINT) WHERE id = $1 AND bytes + pending + CAST($2 AS BIGINT) <= CAST($3 AS BIGINT)', [d.clinic_id, d.size, caps.maxBytes]);
      if (kept !== 1) return 'room';
      await q(`INSERT INTO backbone_deposits (${DEPOSIT_COLUMNS}) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
        [d.id, d.clinic_id, d.opened_by, d.size, d.state, d.dropbox_version, d.header, d.session, d.token_hash, d.file_id, d.record_id, d.decided_by, d.decided_at, d.created_at, d.expires_at, d.secret_hash]);
      // Then what waits, for this session and for the clinic, counted with this row in; over a bound, the row goes with its room. Two starts that raced may both
      // be refused where one would have fitted: the app sends it again.
      const mine = await one<{ n: number | string; bytes: number | string; up: number | string }>(q, "SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS bytes, COALESCE(SUM(CASE WHEN state = 'uploading' THEN 1 ELSE 0 END), 0) AS up FROM backbone_deposits WHERE clinic_id = $1 AND opened_by = $2 AND state IN ('uploading', 'pending')", [d.clinic_id, d.opened_by]);
      // What waits for review counts in full; what is still on its way counts only up to a share of the bound, so uploads that are never filled cannot hold all of it.
      const all = await one<{ pending: number | string; uploading: number | string }>(q, "SELECT COALESCE(SUM(CASE WHEN state = 'pending' THEN size ELSE 0 END), 0) AS pending, COALESCE(SUM(CASE WHEN state = 'uploading' THEN size ELSE 0 END), 0) AS uploading FROM backbone_deposits WHERE clinic_id = $1 AND state IN ('uploading', 'pending')", [d.clinic_id]);
      const tooMany = Number(mine?.up ?? 0) > caps.sessionUploading;
      // Those on their way are bounded on their own too, at the drop box's bound: counted only up to a share above, so uploads never filled do not keep real ones out,
      // they would otherwise be bounded only by the clinic's whole room, and fill it (S-158). What deposits reserve is then at most twice the drop box's bound,
      // which the start-up check keeps below the clinic's room.
      const uploading = Number(all?.uploading ?? 0);
      if (tooMany || Number(mine?.n ?? 0) > caps.sessionCount || Number(mine?.bytes ?? 0) > caps.sessionBytes || uploading > caps.clinicBytes
        || Number(all?.pending ?? 0) + Math.min(uploading, caps.uploadingBytes) > caps.clinicBytes) {
        await q('DELETE FROM backbone_deposits WHERE id = $1', [d.id]);
        await release(d.clinic_id, d.size);
        return tooMany ? 'uploads' : 'caps';
      }
      return 'ok';
    },
    async deposit(depositId) {
      const r = await one(q, `SELECT ${DEPOSIT_COLUMNS} FROM backbone_deposits WHERE id = $1`, [depositId]);
      return r ? asDeposit(r) : null;
    },
    async setDepositSession(depositId, session) {
      await q('UPDATE backbone_deposits SET session = $2 WHERE id = $1', [depositId, session]);
    },
    async setDepositToken(depositId, tokenHash) {
      await q('UPDATE backbone_deposits SET token_hash = $2 WHERE id = $1', [depositId, tokenHash]);
    },
    async setDepositSecret(depositId, secretHash) {
      return (await changed(q, "UPDATE backbone_deposits SET secret_hash = $2 WHERE id = $1 AND state = 'uploading'", [depositId, secretHash])) === 1;
    },
    async finishDeposit(depositId, now, reviewUntil) {
      // Taken once, in one statement: of two finishes at the same moment only one has it.
      const r = await one(q, `UPDATE backbone_deposits SET state = 'pending', expires_at = $3 WHERE id = $1 AND state = 'uploading' AND expires_at > $2 RETURNING ${DEPOSIT_COLUMNS}`, [depositId, now, reviewUntil]);
      if (!r) return null;
      const d = asDeposit(r);
      await q('UPDATE backbone_clinics SET bytes = bytes + CAST($2 AS BIGINT), pending = CASE WHEN pending >= CAST($2 AS BIGINT) THEN pending - CAST($2 AS BIGINT) ELSE 0 END, updated_at = $3 WHERE id = $1', [d.clinic_id, d.size, now]);
      return d;
    },
    async acceptDeposit(depositId, by, fileId, recordId, now) {
      // Only into a file that is there: one deleted since its record was written would leave the deposit naming nothing, its bytes kept for good.
      return (await changed(q, `UPDATE backbone_deposits SET state = 'accepted', decided_by = $2, file_id = $3, record_id = $4, decided_at = $5, header = '' WHERE id = $1 AND state = 'pending'
        AND EXISTS (SELECT 1 FROM backbone_files f WHERE f.clinic_id = backbone_deposits.clinic_id AND f.file_id = $3)`, [depositId, by, fileId, recordId, now])) === 1;
    },
    async extendDeposit(depositId, until) {
      return (await changed(q, "UPDATE backbone_deposits SET expires_at = $2 WHERE id = $1 AND state = 'uploading' AND expires_at < $2", [depositId, until])) === 1;
    },
    async closeDeposit(depositId, to, by, now) {
      const r = await one(q, `UPDATE backbone_deposits SET state = $2, decided_by = $3, decided_at = $4, header = '' WHERE id = $1 AND state = 'pending' RETURNING ${DEPOSIT_COLUMNS}`, [depositId, to, by, now]);
      if (!r) return null;
      const d = asDeposit(r);
      await q('UPDATE backbone_clinics SET bytes = CASE WHEN bytes >= CAST($2 AS BIGINT) THEN bytes - CAST($2 AS BIGINT) ELSE 0 END WHERE id = $1', [d.clinic_id, d.size]);
      return d;
    },
    async endDeposit(depositId) {
      const r = await one(q, `DELETE FROM backbone_deposits WHERE id = $1 AND state = 'uploading' RETURNING ${DEPOSIT_COLUMNS}`, [depositId]);
      if (!r) return null;
      const d = asDeposit(r);
      await release(d.clinic_id, d.size);
      return d;
    },
    async depositsOf(clinicId, states, after, limit) {
      const wanted = states.filter(x => DEPOSIT_STATES.includes(x));
      if (wanted.length === 0) return [];
      return (await many(q, `SELECT ${DEPOSIT_COLUMNS} FROM backbone_deposits WHERE clinic_id = $1 AND state IN (${wanted.map(x => `'${x}'`).join(', ')}) AND (created_at > $2 OR (created_at = $2 AND id > $3))
        ORDER BY created_at, id LIMIT ${Math.max(1, Math.min(100, Math.floor(limit)))}`, [clinicId, after?.at ?? '', after?.id ?? ''])).map(asDeposit);
    },
    async depositsMine(clinicId, openedBy, limit) {
      return (await many(q, `SELECT ${DEPOSIT_COLUMNS} FROM backbone_deposits WHERE clinic_id = $1 AND opened_by = $2 ORDER BY created_at DESC, id DESC LIMIT ${Math.max(1, Math.min(100, Math.floor(limit)))}`, [clinicId, openedBy])).map(asDeposit);
    },
    async depositsIn(clinicId) {
      return (await many(q, `SELECT ${DEPOSIT_COLUMNS} FROM backbone_deposits WHERE clinic_id = $1`, [clinicId])).map(asDeposit);
    },
    async expiredDeposits(now) {
      return (await many(q, `SELECT ${DEPOSIT_COLUMNS} FROM backbone_deposits WHERE state IN ('uploading', 'pending') AND expires_at <= $1 ORDER BY expires_at LIMIT 500`, [now])).map(asDeposit);
    },
    async closedDepositsSince(since) {
      return (await many(q, `SELECT ${DEPOSIT_COLUMNS} FROM backbone_deposits WHERE state IN ('rejected', 'expired') AND decided_at >= $1 ORDER BY decided_at LIMIT 500`, [since])).map(asDeposit);
    },
    async pruneDeposits(before) {
      return changed(q, "DELETE FROM backbone_deposits WHERE state IN ('rejected', 'expired') AND decided_at < $1", [before]);
    },

    async putCopy(clinicId, copy, r, maxBytes, replaces) {
      const there = await one<{ file_id: string; version_id: string }>(q, 'SELECT file_id, version_id FROM backbone_copies WHERE id = $1 AND clinic_id = $2', [copy.id, clinicId]);
      if (replaces === null ? there : (!there || there.file_id !== copy.file_id)) return replaces === null ? 'changed' : 'gone';
      if (there && there.version_id !== replaces) return 'changed';
      const n = await changed(q, 'UPDATE backbone_clinics SET bytes = bytes + CAST($2 AS BIGINT), updated_at = $3 WHERE id = $1 AND bytes + pending + CAST($2 AS BIGINT) <= CAST($4 AS BIGINT)', [clinicId, r.size, r.created_at, maxBytes]);
      if (n !== 1) return 'full';
      if ((await changed(q, INSERT_RECORD, recordRow(r, clinicId, 2, copy.id))) !== 1) {
        await q('UPDATE backbone_clinics SET bytes = CASE WHEN bytes >= CAST($2 AS BIGINT) THEN bytes - CAST($2 AS BIGINT) ELSE 0 END WHERE id = $1', [clinicId, r.size]);
        return 'left';
      }
      // A new copy is one row, made once; a version takes the copy's place in one statement, and only from the one its writer read: two writers never both win.
      const placed = replaces === null
        ? await changed(q, `INSERT INTO backbone_copies (${COPY_COLUMNS}) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (id) DO NOTHING`, [copy.id, clinicId, copy.file_id, r.id, copy.created_by, copy.created_at])
        : await changed(q, 'UPDATE backbone_copies SET version_id = $3 WHERE id = $1 AND clinic_id = $2 AND version_id = $4', [copy.id, clinicId, r.id, replaces]);
      // Its bytes are given back only by the statement that removed its row: a copy ended, or a file deleted, at the same moment counted them already.
      const undo = async () => {
        if (await one(q, 'DELETE FROM backbone_records WHERE id = $1 RETURNING id', [r.id])) await q('UPDATE backbone_clinics SET bytes = CASE WHEN bytes >= CAST($2 AS BIGINT) THEN bytes - CAST($2 AS BIGINT) ELSE 0 END WHERE id = $1', [clinicId, r.size]);
      };
      if (placed !== 1) { await undo(); return 'changed'; }
      // The care file deleted while this was written: the copy goes too, rather than stay readable with no file.
      if (!(await one(q, 'SELECT 1 AS x FROM backbone_files WHERE clinic_id = $1 AND file_id = $2', [clinicId, copy.file_id]))) {
        if (replaces === null) await q('DELETE FROM backbone_copies WHERE id = $1 AND clinic_id = $2', [copy.id, clinicId]);
        await undo();
        return 'gone';
      }
      return 'ok';
    },
    async copy(copyId) {
      return asCopy(await one(q, `SELECT ${COPY_READ} FROM backbone_copies WHERE id = $1`, [copyId]));
    },
    async copiesOf(clinicId, fileId) {
      return (await many(q, `SELECT ${COPY_READ} FROM backbone_copies WHERE clinic_id = $1 AND file_id = $2 ORDER BY created_at, id LIMIT 500`, [clinicId, fileId])).map(r => asCopy(r)!);
    },
    async copyVersion(copyId, recordId) {
      const r = await one(q, `SELECT ${RECORD_COLUMNS} FROM backbone_records WHERE id = $1 AND copy_id = $2 AND state = 2`, [recordId, copyId]);
      return r ? asRecord(r) : null;
    },
    async copyVersions(copyId, before) {
      return (await many(q, `SELECT ${RECORD_COLUMNS} FROM backbone_records WHERE copy_id = $1 AND state = 2 AND ${BEFORE('created_at', 2)} ORDER BY created_at DESC, id DESC LIMIT 500`, [copyId, before?.at ?? '9999', before?.id ?? ''])).map(asRecord);
    },
    async setCopyItems(clinicId, copyId, fileId, records, from, by, at) {
      const copy = await one<{ items_version: number | string }>(q, 'SELECT items_version FROM backbone_copies WHERE id = $1 AND clinic_id = $2 AND file_id = $3', [copyId, clinicId, fileId]);
      if (!copy) return 'gone';
      if (Number(copy.items_version) !== from) return 'changed';
      const wanted = new Set(records), now = new Set((await many<{ record_id: string }>(q, 'SELECT record_id FROM backbone_copy_items WHERE copy_id = $1', [copyId])).map(r => r.record_id));
      const added = [...wanted].filter(r => !now.has(r)), ended = [...now].filter(r => !wanted.has(r));
      // Only records of this care file in their own right: never its state, a copy's version or another file's record. Asked before anything changes.
      for (const r of added) if (!(await one(q, 'SELECT 1 AS x FROM backbone_records WHERE id = $1 AND clinic_id = $2 AND file_id = $3 AND state = 0', [r, clinicId, fileId]))) return 'records';
      // One statement takes the change from the list its writer read: a page open since before something was held back cannot share it again.
      if ((await changed(q, 'UPDATE backbone_copies SET items_version = items_version + 1 WHERE id = $1 AND items_version = $2', [copyId, from])) !== 1) return 'changed';
      for (const r of ended) await q('DELETE FROM backbone_copy_items WHERE copy_id = $1 AND record_id = $2', [copyId, r]);
      // Written only while the copy is there, in the statement that writes it: one ended at the same moment shares nothing.
      for (const r of added) await q(`INSERT INTO backbone_copy_items (copy_id, record_id, clinic_id, file_id, shared_by, created_at)
        SELECT c.id, $2, c.clinic_id, c.file_id, $3, $4 FROM backbone_copies c WHERE c.id = $1 ON CONFLICT (copy_id, record_id) DO NOTHING`, [copyId, r, by, at]);
      return { added, ended };
    },
    async copyItems(copyId) {
      return (await many<{ record_id: string }>(q, 'SELECT record_id FROM backbone_copy_items WHERE copy_id = $1 ORDER BY created_at, record_id', [copyId])).map(r => r.record_id);
    },
    async itemsOfFile(clinicId, fileId) {
      const of: Record<string, string[]> = {};
      for (const r of await many<{ copy_id: string; record_id: string }>(q, 'SELECT copy_id, record_id FROM backbone_copy_items WHERE clinic_id = $1 AND file_id = $2 ORDER BY created_at, record_id', [clinicId, fileId])) (of[r.copy_id] ??= []).push(r.record_id);
      return of;
    },
    async copyItem(copyId, recordId) {
      const r = await one(q, `SELECT ${RECORD_COLUMNS} FROM backbone_records WHERE id = $1 AND state = 0 AND EXISTS (SELECT 1 FROM backbone_copy_items i WHERE i.copy_id = $2 AND i.record_id = backbone_records.id)`, [recordId, copyId]);
      return r ? asRecord(r) : null;
    },
    async deleteFile(clinicId, fileId) {
      // The file's row is the claim: of two deletes at once, one has it. Then what hangs on it, each statement giving back only the bytes it removed.
      if ((await changed(q, 'DELETE FROM backbone_files WHERE clinic_id = $1 AND file_id = $2', [clinicId, fileId])) !== 1) return null;
      await q('INSERT INTO backbone_deleted_files (clinic_id, file_id, deleted_at) VALUES ($1, $2, $3) ON CONFLICT (clinic_id, file_id) DO NOTHING', [clinicId, fileId, new Date().toISOString()]);
      for (const t of ['backbone_care', 'backbone_file_keys', 'backbone_key_links', 'backbone_asks', 'backbone_copies', 'backbone_copy_items']) await q(`DELETE FROM ${t} WHERE clinic_id = $1 AND file_id = $2`, [clinicId, fileId]);
      const records = await many<{ id: string; size: number | string }>(q, 'DELETE FROM backbone_records WHERE clinic_id = $1 AND file_id = $2 RETURNING id, size', [clinicId, fileId]);
      const deposits = (await many(q, `DELETE FROM backbone_deposits WHERE clinic_id = $1 AND file_id = $2 RETURNING ${DEPOSIT_COLUMNS}`, [clinicId, fileId])).map(asDeposit);
      // An accepted deposit's bytes count toward the clinic's room from its accept on, as a record's do.
      const size = records.reduce((n, r) => n + Number(r.size), 0) + deposits.filter(d => d.state === 'accepted').reduce((n, d) => n + d.size, 0);
      if (size > 0) await q('UPDATE backbone_clinics SET bytes = CASE WHEN bytes >= CAST($2 AS BIGINT) THEN bytes - CAST($2 AS BIGINT) ELSE 0 END WHERE id = $1', [clinicId, size]);
      return { records: records.map(r => r.id), deposits };
    },
    async endCopy(clinicId, copyId) {
      if ((await changed(q, 'DELETE FROM backbone_copies WHERE id = $1 AND clinic_id = $2', [copyId, clinicId])) !== 1) return [];
      await q('DELETE FROM backbone_copy_items WHERE copy_id = $1 AND clinic_id = $2', [copyId, clinicId]);
      // The rows this statement removed, and only those, give their bytes back: a version a writer was keeping at the same moment gives back its own.
      const rows = await many<{ id: string; size: number | string }>(q, 'DELETE FROM backbone_records WHERE clinic_id = $1 AND copy_id = $2 AND state = 2 RETURNING id, size', [clinicId, copyId]);
      const size = rows.reduce((n, r) => n + Number(r.size), 0);
      if (size > 0) await q('UPDATE backbone_clinics SET bytes = CASE WHEN bytes >= CAST($2 AS BIGINT) THEN bytes - CAST($2 AS BIGINT) ELSE 0 END WHERE id = $1', [clinicId, size]);
      return rows.map(r => r.id);
    },

    async log(e) {
      await q(`INSERT INTO backbone_log (${LOG_COLUMNS}) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`, [e.id, e.clinic_id, e.member_id, e.action, e.target_id, e.file_id, e.record_id, e.at, e.role_before ?? null, e.role_after ?? null]);
    },
    async logOf(clinicId, before, limit) {
      return many<BackboneLogEntry>(q, `SELECT ${LOG_COLUMNS} FROM backbone_log WHERE clinic_id = $1 AND ${BEFORE('at', 2)} ORDER BY at DESC, id DESC LIMIT ${Math.max(1, Math.min(500, Math.floor(limit)))}`, [clinicId, before?.at ?? '9999', before?.id ?? '']);
    },

    async handOver(personId, now) {
      const id = owner(personId);
      const memberships = await many<{ clinic_id: string; member_id: string }>(q, "SELECT clinic_id, id AS member_id FROM backbone_members WHERE person_id = $1 AND state IN ('active', 'suspended')", [id]);
      const passed: Array<{ clinic_id: string; from: string; to: string; role: BackboneRole }> = [], alone: string[] = [];
      for (const c of await many<{ id: string }>(q, 'SELECT id FROM backbone_clinics WHERE person_id = $1', [id])) {
        // Someone who is out (`suspended`) only when nobody else is there: they prove the printed key as any owner who is out, and the clinic's records are not lost with one person.
        // Whoever holds every version of the key first (they can check it and give it to the others), then the latest alone, an admin before the rest; then whoever joined first.
        const next = await one<{ id: string; person_id: string; role: BackboneRole }>(q, `SELECT m.id, m.person_id, m.role FROM backbone_members m JOIN backbone_clinics c ON c.id = m.clinic_id
          WHERE m.clinic_id = $1 AND m.person_id <> $2 AND m.state IN ('active', 'suspended')
          ORDER BY CASE m.state WHEN 'active' THEN 0 ELSE 1 END, CASE WHEN (SELECT COUNT(*) FROM backbone_keys k WHERE k.member_id = m.id AND k.version <= c.key_version AND ${STANDS("''")}) >= c.key_version - ${PASSED('c.id', "''")} THEN 0 WHEN EXISTS (SELECT 1 FROM backbone_keys k WHERE k.member_id = m.id AND k.version = c.key_version) THEN 1 ELSE 2 END,
            CASE m.role WHEN 'admin' THEN 0 ELSE 1 END, m.created_at LIMIT 1`, [c.id, id]);
        if (!next) { alone.push(c.id); continue; }
        const from = memberships.find(x => x.clinic_id === c.id)?.member_id ?? '';
        await q("UPDATE backbone_members SET role = 'owner' WHERE id = $1", [next.id]);
        // A clinic from before whose printed key's maker was not kept: it was the owner's, who goes now.
        await q("UPDATE backbone_clinics SET person_id = $2, updated_at = $3, recovery_by = CASE WHEN recovery_by = '' THEN $4 ELSE recovery_by END WHERE id = $1", [c.id, next.person_id, now, id]);
        passed.push({ clinic_id: c.id, from, to: next.id, role: next.role });
        await markKeyless(q, c.id);
      }
      return { passed, alone, memberships: memberships.filter(x => !alone.includes(x.clinic_id)) };
    },
    async deleteClinic(clinicId) {
      const ids = (await many<{ id: string }>(q, 'SELECT id FROM backbone_records WHERE clinic_id = $1', [clinicId])).map(r => r.id);
      for (const t of ['clinic_reads', 'backbone_log', 'backbone_deleted_files', 'backbone_copy_items', 'backbone_copies', 'backbone_deposit_sessions', 'backbone_deposits', 'backbone_dropbox_keys', 'backbone_dropbox', 'backbone_uploads', 'backbone_records', 'backbone_asks', 'backbone_file_keys', 'backbone_key_links', 'backbone_care', 'backbone_files', 'backbone_keys', 'backbone_invites', 'backbone_recovery']) await q(`DELETE FROM ${t} WHERE clinic_id = $1`, [clinicId]);
      await q('DELETE FROM backbone_members WHERE clinic_id = $1', [clinicId]);
      await q('DELETE FROM backbone_clinics WHERE id = $1', [clinicId]);
      return ids;
    },
  };
}
