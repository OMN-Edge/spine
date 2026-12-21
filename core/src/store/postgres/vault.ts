import type { VaultKeys, VaultRepository } from '../types.js';
import { changed, many, one, type Begin, type Query } from './query.js';
import { owner } from '../owner.js';
import { VAULT_KEY_COLUMNS, VAULT_OBJECT_COLUMNS as COLUMNS, asVaultKeys as asKeys, asVaultObject as asMeta } from '../account-rows.js';

export function vaultRepository(q: Query, begin: Begin): VaultRepository {
  const bumpSeq = async (run: Query, userId: string) => Number((await one<{ seq: number }>(run, 'UPDATE vault_keys SET seq = seq + 1 WHERE user_id = $1 RETURNING seq', [userId]))!.seq);

  return {
    async getKeys(userId) {
      const uid = owner(userId);
      const row = await one(q, `SELECT ${VAULT_KEY_COLUMNS} FROM vault_keys WHERE user_id = $1`, [uid]);
      return row ? asKeys(row) : null;
    },

    async putKeys(userId, k: VaultKeys, now) {
      const uid = owner(userId);
      return (await changed(q, `INSERT INTO vault_keys (user_id, kdf_salt, kdf_params, wrapped_by_master, wrapped_by_recovery, public_key, wrapped_private_key, reset_verifier, seq, created_at, updated_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 0, $9, $9) ON CONFLICT DO NOTHING`, [uid, k.kdf_salt, k.kdf_params, k.wrapped_by_master, k.wrapped_by_recovery, k.public_key, k.wrapped_private_key, k.reset_verifier ?? null, now])) === 1;
    },

    async replaceKeys(userId, k: VaultKeys, now) {
      const uid = owner(userId);
      return (await changed(q, `UPDATE vault_keys SET kdf_salt = $1, kdf_params = $2, wrapped_by_master = $3, wrapped_by_recovery = $4, public_key = $5, wrapped_private_key = $6, updated_at = $7
        WHERE user_id = $8`, [k.kdf_salt, k.kdf_params, k.wrapped_by_master, k.wrapped_by_recovery, k.public_key, k.wrapped_private_key, now, uid])) === 1;
    },

    async list(userId, since) {
      const uid = owner(userId);
      return (await many(q, `SELECT ${COLUMNS} FROM vault_objects WHERE user_id = $1 AND seq > $2 ORDER BY seq`, [uid, since])).map(asMeta);
    },

    async get(userId, id) {
      const uid = owner(userId);
      const row = await one(q, `SELECT ${COLUMNS} FROM vault_objects WHERE user_id = $1 AND id = $2`, [uid, id]);
      return row ? asMeta(row) : null;
    },

    // The account's keys row is locked first: two writers of one account take turns, so the base-seq check and the quota are read of a state
    // nobody else is changing (SQLite gets this from having one writer).
    async put(userId, o, now, maxBytes) {
      const uid = owner(userId);
      return begin(async run => {
        if (!(await one(run, 'SELECT 1 FROM vault_keys WHERE user_id = $1 FOR UPDATE', [uid]))) return 'no_vault' as const;
        const current = await one(run, `SELECT ${COLUMNS} FROM vault_objects WHERE user_id = $1 AND id = $2`, [uid, o.id]);
        if ((current ? Number(current.seq) : 0) !== o.baseSeq) return 'conflict' as const;
        if (o.profileWrapped !== undefined && (await one(run, 'SELECT wrapped_key FROM vault_objects WHERE user_id = $1 AND id = $2', [uid, o.profileId]))?.wrapped_key !== o.profileWrapped) return 'key_replaced' as const;
        const used = Number((await one<{ bytes: number }>(run, 'SELECT COALESCE(SUM(size), 0) AS bytes FROM vault_objects WHERE user_id = $1 AND deleted = 0', [uid]))!.bytes);
        const freed = current && current.deleted !== 1 ? Number(current.size) : 0;
        if (used - freed + o.size > maxBytes) return 'quota' as const;
        const seq = await bumpSeq(run, uid);
        await run(`INSERT INTO vault_objects (user_id, id, profile_id, kind, seq, size, wrapped_key, deleted, created_at, updated_at, digest)
          VALUES ($1, $2, $3, $4, $5, $6, $7, 0, $8, $8, $9)
          ON CONFLICT (user_id, id) DO UPDATE SET profile_id = excluded.profile_id, kind = excluded.kind, seq = excluded.seq,
            size = excluded.size, wrapped_key = excluded.wrapped_key, updated_at = excluded.updated_at, digest = excluded.digest,
            created_at = CASE WHEN vault_objects.deleted = 1 THEN excluded.created_at ELSE vault_objects.created_at END, deleted = 0`, [uid, o.id, o.profileId, o.kind, seq, o.size, o.wrappedKey, now, o.digest ?? '']);
        return { seq };
      });
    },

    async remove(userId, id, baseSeq, now) {
      const uid = owner(userId);
      return begin(async run => {
        await run('SELECT 1 FROM vault_keys WHERE user_id = $1 FOR UPDATE', [uid]);
        const current = await one(run, `SELECT ${COLUMNS} FROM vault_objects WHERE user_id = $1 AND id = $2`, [uid, id]);
        if (!current || current.deleted === 1 || Number(current.seq) !== baseSeq) return false as const;
        const seq = await bumpSeq(run, uid);
        await run("UPDATE vault_objects SET deleted = 1, size = 0, digest = '', seq = $1, updated_at = $2 WHERE user_id = $3 AND id = $4", [seq, now, uid, id]);
        return { seq };
      });
    },

    async restore(userId, before, seq, now) {
      const uid = owner(userId);
      return begin(async run => {
        await run('SELECT 1 FROM vault_keys WHERE user_id = $1 FOR UPDATE', [uid]);
        const current = await one(run, 'SELECT seq FROM vault_objects WHERE user_id = $1 AND id = $2', [uid, before.id]);
        if (!current || Number(current.seq) !== seq) return false;
        const next = await bumpSeq(run, uid);
        await run('UPDATE vault_objects SET profile_id = $1, kind = $2, seq = $3, size = $4, wrapped_key = $5, deleted = 0, updated_at = $6, digest = $9 WHERE user_id = $7 AND id = $8', [before.profile_id, before.kind, next, before.size, before.wrapped_key, now, uid, before.id, before.digest]);
        return true;
      });
    },

    async recordDigest(userId, id, digest) {
      const rows = await many(q, "UPDATE vault_objects SET digest = $1 WHERE user_id = $2 AND id = $3 AND deleted = 0 AND digest = '' RETURNING id", [digest, owner(userId), id]);
      return rows.length === 1;
    },

    async usage(userId) {
      const uid = owner(userId);
      const row = (await one<{ objects: number; bytes: number }>(q, 'SELECT COUNT(*) AS objects, COALESCE(SUM(size), 0) AS bytes FROM vault_objects WHERE user_id = $1 AND deleted = 0', [uid]))!;
      return { objects: Number(row.objects), bytes: Number(row.bytes) };
    },

    async rotateProfile(userId, profileId, update, now, before) {
      const uid = owner(userId);
      return begin(async run => {
        await run('SELECT 1 FROM vault_keys WHERE user_id = $1 FOR UPDATE', [uid]);
        const profile = await one(run, `SELECT ${COLUMNS} FROM vault_objects WHERE user_id = $1 AND id = $2`, [uid, profileId]);
        if (!profile || profile.kind !== 'profile' || profile.deleted === 1) return null;
        const live = (await many<{ id: string }>(run, "SELECT id FROM vault_objects WHERE user_id = $1 AND profile_id = $2 AND deleted = 0 AND kind <> 'profile'", [uid, profileId])).map(r => r.id).sort();
        const named = update.objects.map(o => o.id).sort();
        if (live.length !== named.length || live.some((id, i) => id !== named[i])) return null;
        // The new profile record is stored inside the step: if that fails, the step is undone.
        await before();
        let seq = 0;
        for (const o of update.objects) {
          seq = await bumpSeq(run, uid);
          await run('UPDATE vault_objects SET wrapped_key = $1, seq = $2, updated_at = $3 WHERE user_id = $4 AND id = $5', [o.wrappedKey, seq, now, uid, o.id]);
        }
        seq = await bumpSeq(run, uid);
        await run('UPDATE vault_objects SET wrapped_key = $1, seq = $2, size = $3, updated_at = $4, digest = $7 WHERE user_id = $5 AND id = $6', [update.profileWrapped, seq, update.profileSize, now, uid, profileId, update.profileDigest ?? '']);
        for (const g of update.grants) await run("UPDATE delegations SET wrapped_key = $1, updated_at = $2 WHERE owner_user_id = $3 AND profile_id = $4 AND id = $5 AND state IN ('active', 'paused')", [g.wrappedKey, now, uid, profileId, g.id]);
        return { seq };
      });
    },

    async erase(userId) {
      const uid = owner(userId);
      return begin(async run => {
        const gone = (await many<{ id: string }>(run, 'SELECT id FROM vault_objects WHERE user_id = $1', [uid])).map(r => r.id);
        await run('DELETE FROM vault_objects WHERE user_id = $1', [uid]);
        await run('DELETE FROM vault_keys WHERE user_id = $1', [uid]);
        return gone;
      });
    },
  };
}
