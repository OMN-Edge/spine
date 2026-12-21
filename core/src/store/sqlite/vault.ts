import type { Database } from './driver.js';
import { owner } from '../owner.js';
import type { VaultKeys, VaultObjectMeta, VaultRepository } from '../types.js';
import { VAULT_KEY_COLUMNS, VAULT_OBJECT_COLUMNS as COLUMNS, asVaultKeys, asVaultObject as asMeta } from '../account-rows.js';

export function vaultRepository(db: Database): VaultRepository {
  const getKeys = db.prepare(`SELECT ${VAULT_KEY_COLUMNS} FROM vault_keys WHERE user_id = ?`);
  const insertKeys = db.prepare(`
    INSERT OR IGNORE INTO vault_keys (user_id, kdf_salt, kdf_params, wrapped_by_master, wrapped_by_recovery, public_key, wrapped_private_key, reset_verifier, seq, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
  `);
  const updateKeys = db.prepare(`
    UPDATE vault_keys SET kdf_salt = ?, kdf_params = ?, wrapped_by_master = ?, wrapped_by_recovery = ?, public_key = ?, wrapped_private_key = ?, updated_at = ?
    WHERE user_id = ?
  `);
  const list = db.prepare(`SELECT ${COLUMNS} FROM vault_objects WHERE user_id = ? AND seq > ? ORDER BY seq`);
  const get = db.prepare(`SELECT ${COLUMNS} FROM vault_objects WHERE user_id = ? AND id = ?`);
  const bumpSeq = db.prepare('UPDATE vault_keys SET seq = seq + 1 WHERE user_id = ? RETURNING seq');
  const usage = db.prepare('SELECT COUNT(*) AS objects, COALESCE(SUM(size), 0) AS bytes FROM vault_objects WHERE user_id = ? AND deleted = 0');
  const upsert = db.prepare(`
    INSERT INTO vault_objects (user_id, id, profile_id, kind, seq, size, wrapped_key, deleted, created_at, updated_at, digest)
    VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)
    ON CONFLICT(user_id, id) DO UPDATE SET profile_id = excluded.profile_id, kind = excluded.kind, seq = excluded.seq,
      size = excluded.size, wrapped_key = excluded.wrapped_key, updated_at = excluded.updated_at, digest = excluded.digest,
      created_at = CASE WHEN vault_objects.deleted = 1 THEN excluded.created_at ELSE vault_objects.created_at END, deleted = 0
  `);
  const tombstone = db.prepare("UPDATE vault_objects SET deleted = 1, size = 0, digest = '', seq = ?, updated_at = ? WHERE user_id = ? AND id = ?");
  const ids = db.prepare('SELECT id FROM vault_objects WHERE user_id = ?');
  const deleteObjects = db.prepare('DELETE FROM vault_objects WHERE user_id = ?');
  const deleteKeys = db.prepare('DELETE FROM vault_keys WHERE user_id = ?');

  const putTx = db.transaction((userId: string, o: Parameters<VaultRepository['put']>[1], now: string, maxBytes: number) => {
    if (!getKeys.get(userId)) return 'no_vault' as const;
    const current = get.get(userId, o.id) as Record<string, unknown> | undefined;
    const currentSeq = current ? (current.seq as number) : 0;
    if (currentSeq !== o.baseSeq) return 'conflict' as const;
    if (o.profileWrapped !== undefined && (get.get(userId, o.profileId) as Record<string, unknown> | undefined)?.wrapped_key !== o.profileWrapped) return 'key_replaced' as const;
    const used = usage.get(userId) as { bytes: number };
    const freed = current && current.deleted !== 1 ? (current.size as number) : 0;
    if (used.bytes - freed + o.size > maxBytes) return 'quota' as const;
    const { seq } = bumpSeq.get(userId) as { seq: number };
    upsert.run(userId, o.id, o.profileId, o.kind, seq, o.size, o.wrappedKey, now, now, o.digest ?? '');
    return { seq };
  });

  const removeTx = db.transaction((userId: string, id: string, baseSeq: number, now: string) => {
    const current = get.get(userId, id) as Record<string, unknown> | undefined;
    if (!current || current.deleted === 1 || current.seq !== baseSeq) return false as const;
    const { seq } = bumpSeq.get(userId) as { seq: number };
    tombstone.run(seq, now, userId, id);
    return { seq };
  });

  const putBack = db.prepare('UPDATE vault_objects SET profile_id = ?, kind = ?, seq = ?, size = ?, wrapped_key = ?, digest = ?, deleted = 0, updated_at = ? WHERE user_id = ? AND id = ?');
  const restoreTx = db.transaction((userId: string, before: VaultObjectMeta, seq: number, now: string) => {
    if ((get.get(userId, before.id) as Record<string, unknown> | undefined)?.seq !== seq) return false;
    const next = (bumpSeq.get(userId) as { seq: number }).seq;
    putBack.run(before.profile_id, before.kind, next, before.size, before.wrapped_key, before.digest, now, userId, before.id);
    return true;
  });

  // Every live object of the profile must be named, and only those: a key left out would stay sealed under the old profile key.
  const rotatable = (userId: string, profileId: string, objects: Array<{ id: string }>): boolean => {
    const profile = get.get(userId, profileId) as Record<string, unknown> | undefined;
    if (!profile || profile.kind !== 'profile' || profile.deleted === 1) return false;
    const live = (db.prepare("SELECT id FROM vault_objects WHERE user_id = ? AND profile_id = ? AND deleted = 0 AND kind <> 'profile'").all(userId, profileId) as Array<{ id: string }>).map(r => r.id).sort();
    const named = objects.map(o => o.id).sort();
    return live.length === named.length && live.every((id, i) => id === named[i]);
  };
  const rotateTx = db.transaction((userId: string, profileId: string, u: Parameters<VaultRepository['rotateProfile']>[2], now: string) => {
    if (!rotatable(userId, profileId, u.objects)) return null;
    const set = db.prepare('UPDATE vault_objects SET wrapped_key = ?, seq = ?, updated_at = ? WHERE user_id = ? AND id = ?');
    let seq = 0;
    for (const o of u.objects) { seq = (bumpSeq.get(userId) as { seq: number }).seq; set.run(o.wrappedKey, seq, now, userId, o.id); }
    seq = (bumpSeq.get(userId) as { seq: number }).seq;
    db.prepare('UPDATE vault_objects SET wrapped_key = ?, seq = ?, size = ?, digest = ?, updated_at = ? WHERE user_id = ? AND id = ?').run(u.profileWrapped, seq, u.profileSize, u.profileDigest ?? '', now, userId, profileId);
    const rewrap = db.prepare("UPDATE delegations SET wrapped_key = ?, updated_at = ? WHERE owner_user_id = ? AND profile_id = ? AND id = ? AND state IN ('active', 'paused')");
    for (const g of u.grants) rewrap.run(g.wrappedKey, now, userId, profileId, g.id);
    return { seq };
  });

  const eraseTx = db.transaction((userId: string) => {
    const gone = (ids.all(userId) as Array<{ id: string }>).map(r => r.id);
    deleteObjects.run(userId);
    deleteKeys.run(userId);
    return gone;
  });

  return {
    async getKeys(userId) {
      const uid = owner(userId);
      const row = getKeys.get(uid) as Record<string, unknown> | undefined;
      return row ? asVaultKeys(row) : null;
    },

    async putKeys(userId, k: VaultKeys, now) {
      const uid = owner(userId);
      return insertKeys.run(uid, k.kdf_salt, k.kdf_params, k.wrapped_by_master, k.wrapped_by_recovery, k.public_key, k.wrapped_private_key, k.reset_verifier ?? null, now, now).changes === 1;
    },

    async replaceKeys(userId, k: VaultKeys, now) {
      const uid = owner(userId);
      return updateKeys.run(k.kdf_salt, k.kdf_params, k.wrapped_by_master, k.wrapped_by_recovery, k.public_key, k.wrapped_private_key, now, uid).changes === 1;
    },

    async list(userId, since) {
      const uid = owner(userId);
      return (list.all(uid, since) as Array<Record<string, unknown>>).map(asMeta);
    },

    async get(userId, id) {
      const uid = owner(userId);
      const row = get.get(uid, id) as Record<string, unknown> | undefined;
      return row ? asMeta(row) : null;
    },

    async put(userId, object, now, maxBytes) {
      const uid = owner(userId);
      return putTx(uid, object, now, maxBytes);
    },

    async remove(userId, id, baseSeq, now) {
      const uid = owner(userId);
      return removeTx(uid, id, baseSeq, now);
    },

    async restore(userId, before, seq, now) {
      const uid = owner(userId);
      return restoreTx(uid, before, seq, now);
    },

    async usage(userId) {
      const uid = owner(userId);
      return usage.get(uid) as { objects: number; bytes: number };
    },

    async recordDigest(userId, id, digest) {
      return db.prepare("UPDATE vault_objects SET digest = ? WHERE user_id = ? AND id = ? AND deleted = 0 AND digest = ''").run(digest, owner(userId), id).changes === 1;
    },

    async rotateProfile(userId, profileId, update, now, before) {
      const uid = owner(userId);
      if (!rotatable(uid, profileId, update.objects)) return null;
      // The new profile record is stored now, once the check has passed and before anything is changed.
      await before();
      const done = rotateTx(uid, profileId, update, now);
      if (!done) throw new Error('the vault changed during the rotation');
      return done;
    },

    async erase(userId) {
      const uid = owner(userId);
      return eraseTx(uid);
    },
  };
}
