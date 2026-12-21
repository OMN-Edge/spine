import { createHash } from 'crypto';
import { existsSync, readFileSync } from 'fs';
import path from 'path';
import { getAccountsStore } from 'spine-core/store/index.js';
import { digestOf, stillDamaged, storedIntact, streamObject, writeObject } from './vault-files.js';

/**
 * The operator's look at the vault's sealed objects (`npm run cli -- check-vault`): each live object whose digest is kept is read and hashed,
 * twice when the first read differs, and one that still differs is named with what the backup holds of it. The server checks an object before it
 * serves it and the backup before it copies one; this looks at all of them, including those nobody has read for a while.
 *
 *  - `restore`: a damaged object whose backup copy is what was stored is put back from it.
 *  - `record`: an object stored before digests were kept gets one when its bytes and its backup copy agree, two copies on two disks being unlikely to
 *    change the same way; one whose copies disagree is named, for the operator to settle.
 *
 * Nothing is opened: the bytes are sealed, and only their hashes are compared.
 */
export interface VaultCheckOptions { backupDir: string | null; restore: boolean; record: boolean; /** How long to wait before looking again at one that differs (a write may be landing); tests shorten it. */ settleMs?: number }

export type BackupState = 'good' | 'damaged' | 'none';

export interface VaultCheck {
  /** Objects with a digest, read and hashed. */
  checked: number;
  /** Live objects whose bytes the store does not have at all, with what the backup holds; `restored` when put back from it. */
  missing: Array<{ account: string; id: string; backup: BackupState; restored: boolean }>;
  /** Objects whose bytes are not what was stored, with what the backup holds; `restored` when it was put back. */
  damaged: Array<{ account: string; id: string; backup: BackupState; restored: boolean }>;
  /** Objects with no digest (stored before), not checked. */
  unchecked: number;
  /** Of those, the ones given a digest (`record`), and the ones whose copies disagree. */
  recorded: number;
  disagree: Array<{ account: string; id: string }>;
}

const hashOf = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('base64url');

/** The backup's copy of an object, or null where there is none (no backup on this machine, or not copied yet). */
function backupCopy(backupDir: string | null, account: string, id: string): Buffer | null {
  if (!backupDir) return null;
  const file = path.join(backupDir, 'vault', account, id);
  return existsSync(file) ? readFileSync(file) : null;
}

/** The object's bytes hashed as they are read, never held whole. */
async function hashStored(account: string, id: string): Promise<string | null> {
  const opened = await streamObject(account, id);
  if (!opened) return null;
  const hash = createHash('sha256');
  for await (const chunk of opened.body) hash.update(chunk as Buffer);
  return hash.digest('base64url');
}

export async function checkVault(options: VaultCheckOptions): Promise<VaultCheck> {
  const store = getAccountsStore();
  const result: VaultCheck = { checked: 0, missing: [], damaged: [], unchecked: 0, recorded: 0, disagree: [] };
  for (const user of await store.users.list()) {
    for (const o of await store.vault.list(user.id, 0)) {
      if (o.deleted) continue;
      if (o.digest) {
        result.checked += 1;
        const first = await storedIntact(user.id, o.id, o.digest);
        if (first === true || (first === false && !(await stillDamaged(user.id, o.id, o.digest, options.settleMs)))) continue;
        const copy = backupCopy(options.backupDir, user.id, o.id);
        const backup: BackupState = !copy ? 'none' : hashOf(copy) === o.digest ? 'good' : 'damaged';
        // Written over meanwhile (a device saved it again): not damaged, and never put back over the newer write.
        const now = await store.vault.get(user.id, o.id);
        if (!now || now.deleted || now.seq !== o.seq || now.digest !== o.digest) continue;
        let restored = false;
        if (options.restore && backup === 'good') {
          // A write that does not read back (the disk changes it again) is said as not put back, and the check goes on with the rest.
          try { await writeObject(user.id, o.id, copy!); restored = true; } catch { restored = false; }
        }
        (first === null ? result.missing : result.damaged).push({ account: user.id, id: o.id, backup, restored });
        continue;
      }
      result.unchecked += 1;
      if (!options.record) continue;
      const copy = backupCopy(options.backupDir, user.id, o.id);
      if (!copy) continue;
      const stored = await hashStored(user.id, o.id);
      if (stored === null) continue;
      if (stored !== digestOf(copy)) { result.disagree.push({ account: user.id, id: o.id }); continue; }
      if (await store.vault.recordDigest(user.id, o.id, stored)) result.recorded += 1;
    }
  }
  return result;
}
