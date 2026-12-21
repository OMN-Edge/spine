import { privateByDefault, keepPrivate } from './permissions.js';
import { existsSync, readFileSync, mkdirSync, readdirSync, statSync, copyFileSync, renameSync, rmSync, utimesSync, openSync, readSync, writeSync, closeSync } from 'fs';
import { createHash } from 'crypto';
import path from 'path';
import { getAccountsStore } from 'spine-core/store/index.js';
import { loadStoreConfig, resolveBackupDir, resolveDataDir } from 'spine-core/config.js';
import { useAccountsStore } from './store.js';
import { objects } from './objects/index.js';
import { SETTLE_MS, stillDamaged } from './vault-files.js';

/**
 * SECURITY.md P11: `data/spine.db` and `data/vault/` must be restorable.
 *
 * The vault is where a person's records live: `vault_objects` in the database holds
 * only the metadata, and the sealed bytes are files under `data/vault/`. A snapshot of
 * the database without them restores an account with nothing in it, so they are
 * mirrored too. They are ciphertext, so the backup holds nothing readable. `data/shares/`
 * is not copied: a share is meant to end, and a copy in a backup would outlive its revoke.
 *
 * Two different problems, two different mechanisms:
 *
 *  - **The database** gets a `VACUUM INTO` snapshot. Copying the file under load
 *    is unsafe in WAL mode — the `-wal` sidecar holds committed pages the main
 *    file does not — and `VACUUM INTO` writes a consistent, already-compacted
 *    copy through SQLite itself.
 *  - **The vault's sealed objects** are plain files, so they are mirrored (copied when
 *    new or changed, dropped when the source drops them): cheap, which matters when the
 *    archive is scans on an SD card.
 *
 * What this does *not* do: survive loss of the medium. A snapshot beside the
 * original is protection against corruption, a bad migration and `rm`, not
 * against a dead SD card. Point `SPINE_BACKUP_DIR` at removable or network
 * storage for that — it is the one knob that turns this into an offsite backup,
 * and it is the operator's call.
 */

export interface BackupOptions {
  dataDir: string;
  backupDir: string;
  /** Database snapshots to retain, newest first. */
  keep: number;
  now?: Date;
  /** False when the database is not a file this process can snapshot (Postgres: managed backups, or `pg_dump`). Default true. */
  database?: boolean;
  /** False when the sealed objects are not files on this machine (a bucket): the bucket's own versioning or soft delete is their backup. Default true. */
  files?: boolean;
  /** Days an object the vault removed stays in the backup, in `vault-removed/<day>/` (default 7, or `SPINE_BACKUP_TRASH_DAYS`); 0 drops it at once, as the mirror used to (SECURITY.md S-60). */
  trashDays?: number;
  /** How long to wait before looking again at an object that differs from its digest (a write may be landing); tests shorten it. */
  settleMs?: number;
}

export interface BackupResult {
  /** The database snapshot, or null where the database is backed up by its host (Postgres). */
  snapshot: string | null;
  /** Sealed vault objects newly copied or replaced by this run. */
  vaultCopied: number;
  /**
   * Objects (`<account>/<id>`) whose bytes on the disk are not what was stored (their digest), read twice: not copied, so the backup keeps the copy
   * it had. The operator restores them from it (`check-vault`).
   */
  vaultDamaged: string[];
  /** Of the objects found damaged on the disk, those put back from the backup's copy, which was what was stored. */
  vaultRepaired: string[];
  /** Older snapshots removed by retention. */
  snapshotsPruned: string[];
}

const SNAPSHOT_PREFIX = 'spine-';
const SNAPSHOT_SUFFIX = '.db';
/** How much older than its source a copied object's time may read and still be current: the resolution of a time held as a double of seconds (measured at about 0.001 ms), with room, and far below any real edit. */
const MTIME_EPSILON_MS = 0.01;

/** A file's SHA-256 (base64url), the form a vault object's digest is kept in. */
const hashFile = (file: string): string => createHash('sha256').update(readFileSync(file)).digest('base64url');

function timestamp(now: Date): string {
  return now.toISOString().replace(/[:.]/g, '-').replace(/Z$/, '');
}

/**
 * An object is overwritten under the same id when it changes, so size
 * alone cannot say it is current: a different size or an older modification time copies
 * it again, and the copy keeps the source's time so the next run can tell. Inside a
 * user's directory the mirror also takes out of `to` what the source no longer has, but does not
 * throw it away at once: whatever removed it (a bug, a mistake, a reset that starts over) would
 * otherwise be copied into the backup at the next run and nothing could be restored. It moves
 * to `removed/<user>/` for `trashDays` (`pruneRemoved` ends that), and `removeFromBackup` takes
 * an account's out at once when the account is deleted. A user's whole directory is removed only
 * by `deleteAccount`, so an empty or missing `data/vault` can never empty the backup.
 */
/**
 * Copies `source` to `target` through a file beside it, hashing what is read, and puts it in place only if the hash is `digest`: what reaches the
 * backup is what was stored, even when the disk reads a byte wrongly now and then. Tried twice. False when both reads differ from it.
 */
function copyChecked(source: string, target: string, digest: string): boolean {
  const part = `${target}.part`;
  for (let attempt = 0; attempt < 2; attempt++) {
    const hash = createHash('sha256');
    const input = openSync(source, 'r');
    const output = openSync(part, 'w', 0o600);
    try {
      const chunk = Buffer.alloc(1 << 20);
      for (let n; (n = readSync(input, chunk, 0, chunk.length, null)) > 0;) {
        hash.update(chunk.subarray(0, n));
        writeSync(output, chunk, 0, n);
      }
    } finally {
      closeSync(input);
      closeSync(output);
    }
    if (hash.digest('base64url') === digest) { renameSync(part, target); return true; }
    rmSync(part, { force: true });
  }
  return false;
}

/** What the mirror knows of each object it copies: its digest, '' when it was stored before digests were kept (copied unchecked). */
type DigestOf = (userId: string, id: string) => string;

function mirrorVault(from: string, to: string, removed: string | null, digestOf: DigestOf = () => ''): { copied: number; damaged: string[] } {
  const damaged: string[] = [];
  if (!existsSync(from)) return { copied: 0, damaged };
  let copied = 0;
  for (const user of readdirSync(from, { withFileTypes: true })) {
    if (!user.isDirectory()) continue;
    const sourceDir = path.join(from, user.name);
    const targetDir = path.join(to, user.name);
    mkdirSync(targetDir, { recursive: true, mode: 0o700 });

    const held = new Set<string>();
    for (const entry of readdirSync(sourceDir, { withFileTypes: true })) {
      // A write in flight is a `.part` file beside the object; the rename makes it real.
      if (!entry.isFile() || entry.name.endsWith('.part')) continue;
      held.add(entry.name);
      const source = path.join(sourceDir, entry.name);
      const target = path.join(targetDir, entry.name);
      const s = statSync(source);
      if (existsSync(target)) {
        const t = statSync(target);
        // The copy carries the source's time to the finest a double holds (about a microsecond at today's date), so it is current when it
        // is not older than that. Going through `s.mtime`, a Date, cut it to whole milliseconds and, as float seconds, came back up to
        // a millisecond older on Linux with Node 22: about half the vault looked changed on every run.
        if (t.size === s.size && t.mtimeMs >= s.mtimeMs - MTIME_EPSILON_MS) {
          // Current by its size and time, yet either copy can have changed since on its disk without an error: each is checked against the digest
          // every run. A damaged live object is said (and put back from this copy by the run); a damaged copy is copied again from the live one.
          const digest = digestOf(user.name, entry.name);
          if (!digest) continue;
          if (hashFile(source) !== digest) { damaged.push(`${user.name}/${entry.name}`); continue; }
          if (hashFile(target) === digest) continue;
          if (!copyChecked(source, target, digest)) { damaged.push(`${user.name}/${entry.name}`); continue; }
          utimesSync(target, s.atimeMs / 1000, s.mtimeMs / 1000);
          copied += 1;
          continue;
        }
      }
      const digest = digestOf(user.name, entry.name);
      if (!digest) copyFileSync(source, target);
      else if (!copyChecked(source, target, digest)) { damaged.push(`${user.name}/${entry.name}`); continue; }
      utimesSync(target, s.atimeMs / 1000, s.mtimeMs / 1000);
      copied += 1;
    }
    for (const entry of readdirSync(targetDir, { withFileTypes: true })) {
      if (!entry.isFile() || held.has(entry.name)) continue;
      const gone = path.join(targetDir, entry.name);
      if (removed === null) { rmSync(gone, { force: true }); continue; }
      mkdirSync(path.join(removed, user.name), { recursive: true, mode: 0o700 });
      renameSync(gone, path.join(removed, user.name, entry.name));
    }
  }
  return { copied, damaged };
}

/** The digests the store keeps for the objects of each account the vault has a directory for. */
async function digestsOf(vaultDir: string): Promise<DigestOf> {
  const known = new Map<string, Map<string, string>>();
  if (existsSync(vaultDir)) {
    for (const user of readdirSync(vaultDir, { withFileTypes: true })) {
      if (!user.isDirectory()) continue;
      known.set(user.name, new Map((await getAccountsStore().vault.list(user.name, 0)).filter(o => !o.deleted && o.digest).map(o => [o.id, o.digest])));
    }
  }
  return (userId, id) => known.get(userId)?.get(id) ?? '';
}

const DAY_MS = 86_400_000;

function trashDaysFromEnvironment(): number {
  const raw = process.env.SPINE_BACKUP_TRASH_DAYS;
  const days = raw === undefined || raw === '' ? 7 : Number(raw);
  return Number.isInteger(days) && days >= 0 ? days : 7;
}
const REMOVED = 'vault-removed';
/** Where the backup keeps the damaged bytes of an object it put back, by day, for a look; pruned with what was removed. */
const DAMAGED = 'vault-damaged';


/**
 * Puts the backup's copy in place of damaged bytes: through a file beside them, read back before it is renamed in; the damaged bytes are kept aside.
 * `unchanged` asks the store, just before the rename and once after, whether the object's row is still the one the damage was found under: the
 * server may have written the object again meanwhile, and a newer write is never covered with older bytes. 'changed' then: neither put back nor damaged.
 */
export async function repairFrom(copy: string, file: string, digest: string, aside: string, unchanged: () => Promise<boolean>): Promise<boolean | 'changed'> {
  const part = `${file}.part`;
  for (let attempt = 0; attempt < 2; attempt++) {
    copyFileSync(copy, part);
    if (hashFile(part) !== digest) { rmSync(part, { force: true }); continue; }
    if (!(await unchanged())) { rmSync(part, { force: true }); return 'changed'; }
    mkdirSync(aside, { recursive: true, mode: 0o700 });
    if (existsSync(file)) copyFileSync(file, path.join(aside, path.basename(file)));
    const s = existsSync(file) ? statSync(file) : null;
    renameSync(part, file);
    if (s) utimesSync(file, s.atimeMs / 1000, s.mtimeMs / 1000);
    if (!(await unchanged())) return 'changed';
    return hashFile(file) === digest;
  }
  return false;
}
const dayOf = (now: Date) => now.toISOString().slice(0, 10);

/** Ends the stay of what the mirror took out of the backup: a dated folder is dropped when `days` have passed since its day. */
function pruneRemoved(backupDir: string, now: Date, days: number, folder: string = REMOVED): void {
  const root = path.join(backupDir, folder);
  if (!existsSync(root)) return;
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^\d{4}-\d{2}-\d{2}$/.test(entry.name)) continue;
    if ((Date.parse(dayOf(now)) - Date.parse(entry.name)) / DAY_MS >= days) rmSync(path.join(root, entry.name), { recursive: true, force: true });
  }
  if (readdirSync(root).length === 0) rmSync(root, { recursive: true, force: true });
}

/** An account's ciphertext in the backup, the mirror's and what it removed, gone at once: a deletion leaves no copy (SECURITY.md S-60). */
export function removeFromBackup(userId: string, backupDir: string = resolveBackupDir()): void {
  rmSync(path.join(backupDir, 'vault', userId), { recursive: true, force: true });
  for (const folder of [REMOVED, DAMAGED]) {
    const root = path.join(backupDir, folder);
    if (!existsSync(root)) continue;
    for (const day of readdirSync(root)) rmSync(path.join(root, day, userId), { recursive: true, force: true });
  }
}

function pruneSnapshots(backupDir: string, keep: number): string[] {
  const snapshots = readdirSync(backupDir)
    .filter(f => f.startsWith(SNAPSHOT_PREFIX) && f.endsWith(SNAPSHOT_SUFFIX))
    .sort()
    .reverse();

  const doomed = snapshots.slice(Math.max(keep, 1));
  for (const file of doomed) rmSync(path.join(backupDir, file), { force: true });
  return doomed;
}

export async function runBackup({
  dataDir,
  backupDir,
  keep,
  now = new Date(),
  database = true,
  files = true,
  trashDays,
  settleMs = SETTLE_MS,
}: BackupOptions): Promise<BackupResult> {
  mkdirSync(backupDir, { recursive: true, mode: 0o700 });

  const snapshot = database ? path.join(backupDir, `${SNAPSHOT_PREFIX}${timestamp(now)}${SNAPSHOT_SUFFIX}`) : null;
  if (snapshot && existsSync(snapshot)) rmSync(snapshot); // VACUUM INTO refuses an existing file

  // How the snapshot is taken is the adapter's business (VACUUM INTO for
  // SQLite); this file only decides where it goes and what to keep.
  if (snapshot) await getAccountsStore().maintenance.snapshotTo(snapshot);

  // After the snapshot, never before: an object's row is written before its file, so the files copied now are those of the rows just
  // snapshotted, or newer.
  const days = trashDays ?? trashDaysFromEnvironment();
  const repaired: string[] = [];
  const mirrored = files ? mirrorVault(path.join(dataDir, 'vault'), path.join(backupDir, 'vault'), days > 0 ? path.join(backupDir, REMOVED, dayOf(now)) : null, await digestsOf(path.join(dataDir, 'vault'))) : { copied: 0, damaged: [] };
  // One being written over while the mirror ran (its row first, then its bytes) differs from its digest without being damaged, and the next run
  // copies it. Only one that still differs after a while, under the same row, is said to be damaged.
  const given = await digestsOf(path.join(dataDir, 'vault'));
  const damaged: string[] = [];
  for (const object of mirrored.damaged) {
    const [account, id] = object.split('/') as [string, string];
    const file = path.join(dataDir, 'vault', account, id);
    const hashed = async () => (existsSync(file) ? hashFile(file) === given(account, id) : null);
    if (!(await stillDamaged(account, id, given(account, id), settleMs, hashed))) continue;
    // The backup's copy was checked when it was made: where it is still what was stored, it goes back in place of the damaged bytes, through a file
    // beside them and checked again, and the damaged ones are kept beside the backup for a look.
    const copy = path.join(backupDir, 'vault', account, id);
    const row = await getAccountsStore().vault.get(account, id);
    const unchanged = async () => {
      const now_ = await getAccountsStore().vault.get(account, id);
      return !!now_ && !!row && !now_.deleted && now_.seq === row.seq && now_.digest === row.digest;
    };
    const done = existsSync(copy) && hashFile(copy) === given(account, id) ? await repairFrom(copy, file, given(account, id), path.join(backupDir, DAMAGED, dayOf(now), account), unchanged) : false;
    if (done === true) repaired.push(object);
    else if (done === false) damaged.push(object);
  }
  mirrored.damaged = damaged;
  if (files) { pruneRemoved(backupDir, now, days); pruneRemoved(backupDir, now, Math.max(days, 1), DAMAGED); }

  return { snapshot, vaultCopied: mirrored.copied, vaultDamaged: mirrored.damaged, vaultRepaired: repaired, snapshotsPruned: pruneSnapshots(backupDir, keep) };
}

/** CLI entry point: `node dist/backup.js`, run by spine-backup.service. */
async function main(): Promise<void> {
  privateByDefault();
  useAccountsStore();
  const dataDir = resolveDataDir();
  const backupDir = resolveBackupDir();
  const keep = Number(process.env.SPINE_BACKUP_KEEP ?? 7);

  if (!Number.isInteger(keep) || keep < 1) {
    console.error(`SPINE_BACKUP_KEEP must be a positive integer, got "${process.env.SPINE_BACKUP_KEEP}"`);
    process.exit(1);
  }

  const closed = keepPrivate([dataDir, backupDir]);
  if (closed.length > 0) console.log(`backup: closed to other users: ${closed.join(', ')}`);
  const result = await runBackup({ dataDir, backupDir, keep, database: loadStoreConfig().adapter === 'sqlite', files: objects().kind === 'filesystem' });
  console.log(
    `backup: ${result.snapshot ?? 'database left to its host'}, ` +
      `${result.vaultCopied} vault object(s) mirrored, ` +
      `${result.snapshotsPruned.length} old snapshot(s) pruned`,
  );
  // Said, and the run ends as failed, so the unit's state shows it; the backup keeps the copy it had of each.
  for (const object of result.vaultRepaired) console.log(`backup: vault object ${object} had changed on the disk and was put back from the backup's copy`);
  for (const object of result.vaultDamaged) console.error(`backup: vault object ${object} is not what was stored (its bytes changed on the disk); the backup kept its earlier copy. Run: npm run cli -- check-vault`);
  if (result.vaultDamaged.length > 0) process.exitCode = 1;
}

// Only when executed directly, so importing this in a test does not run it.
if (process.argv[1] && path.resolve(process.argv[1]).endsWith(path.join('dist', 'backup.js'))) {
  await main();
}
