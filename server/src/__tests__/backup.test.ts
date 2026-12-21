import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, existsSync, rmSync, readFileSync, statSync, utimesSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import Database from 'better-sqlite3';
import { buildTestApp } from './helpers/app.js';
import { OWNER_ID } from './helpers/seed.js';
import { getStore } from 'spine-core/store/index.js';
import { removeFromBackup, repairFrom, runBackup } from '../backup.js';
import { getAccountsStore } from 'spine-core/store/index.js';
import { fakeVaultKeys } from 'spine-core/testing/vault.js';
import { digestOf } from '../vault-files.js';

/** P11: spine.db and data/vault/ must be restorable. */

let app: Awaited<ReturnType<typeof buildTestApp>>;
let dataDir: string;
let backupDir: string;

beforeAll(async () => { app = await buildTestApp(); });
afterAll(async () => { await app.close(); });

beforeEach(() => {
  dataDir = mkdtempSync(path.join(tmpdir(), 'spine-data-'));
  backupDir = mkdtempSync(path.join(tmpdir(), 'spine-backup-'));
});

function snapshots(): string[] {
  return readdirSync(backupDir).filter(f => f.startsWith('spine-') && f.endsWith('.db')).sort();
}

describe('runBackup — database snapshot', () => {
  it('writes a snapshot that is a readable database with the real rows', async () => {
    const result = await runBackup({ dataDir, backupDir, keep: 7 });

    expect(existsSync(result.snapshot!)).toBe(true);

    // Open the snapshot as its own database — a file that cannot be read back
    // is not a backup.
    const restored = new Database(result.snapshot!, { readonly: true });
    try {
      const row = restored.prepare('SELECT id FROM users WHERE id = ?').get(OWNER_ID) as
        { id: string } | undefined;
      expect(row?.id).toBe(OWNER_ID);
    } finally {
      restored.close();
    }
  });
});

describe('runBackup — vault mirror', () => {
  function seedVault(user: string, id: string, body: string, when?: Date) {
    const dir = path.join(dataDir, 'vault', user);
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, id);
    writeFileSync(file, body);
    if (when) utimesSync(file, when, when);
  }
  const mirrored = (user: string, id: string) => path.join(backupDir, 'vault', user, id);

  it('copies sealed objects, and only what is new on a second run', async () => {
    seedVault('u1', 'obj-aaaaaaaa', 'sealed-1');
    seedVault('u2', 'obj-bbbbbbbb', 'sealed-2');

    expect((await runBackup({ dataDir, backupDir, keep: 7 })).vaultCopied).toBe(2);
    expect(readFileSync(mirrored('u1', 'obj-aaaaaaaa'), 'utf8')).toBe('sealed-1');
    expect((await runBackup({ dataDir, backupDir, keep: 7 })).vaultCopied).toBe(0);
  });

  it('keeps an object\'s modification time to the finest the file system holds, so the next run finds it current', async () => {
    // A time with a fraction of a millisecond, as a real write has. A copy that went through a whole-millisecond Date came back up to a
    // millisecond older than its source, and on Linux with Node 22 that made about half of the objects look changed on every run.
    const seconds = 1793452416.9714485;
    seedVault('u1', 'obj-aaaaaaaa', 'sealed-1');
    utimesSync(path.join(dataDir, 'vault', 'u1', 'obj-aaaaaaaa'), seconds, seconds);

    await runBackup({ dataDir, backupDir, keep: 7 });
    const source = statSync(path.join(dataDir, 'vault', 'u1', 'obj-aaaaaaaa')).mtimeMs;
    // A double holds a time this large to about a microsecond, so that is the most a copy can differ by.
    expect(Math.abs(statSync(mirrored('u1', 'obj-aaaaaaaa')).mtimeMs - source)).toBeLessThan(0.01);
    expect((await runBackup({ dataDir, backupDir, keep: 7 })).vaultCopied).toBe(0);
  });

  it('copies an object again when it was overwritten under the same id, even at the same size', async () => {
    seedVault('u1', 'obj-aaaaaaaa', 'revision-1', new Date(Date.UTC(2026, 0, 1)));
    await runBackup({ dataDir, backupDir, keep: 7 });

    seedVault('u1', 'obj-aaaaaaaa', 'revision-2', new Date(Date.UTC(2026, 0, 2)));
    expect((await runBackup({ dataDir, backupDir, keep: 7 })).vaultCopied).toBe(1);
    expect(readFileSync(mirrored('u1', 'obj-aaaaaaaa'), 'utf8')).toBe('revision-2');
  });

  const removedAt = (day: string, user: string, id: string) => path.join(backupDir, 'vault-removed', day, user, id);

  // SECURITY.md S-60: the mirror used to drop what the vault no longer had at once, so whatever deleted records (a bug, a mistake, a reset that
  // starts over) was copied into the backup at the next run and nothing could be restored. A removed object waits a week in a dated folder.
  it('keeps an object the vault deleted for a week in a dated folder, out of the mirror, and never empties the backup because the vault is missing', async () => {
    seedVault('u1', 'obj-aaaaaaaa', 'one');
    seedVault('u1', 'obj-cccccccc', 'two');
    const monday = new Date('2026-11-02T03:00:00Z');
    await runBackup({ dataDir, backupDir, keep: 7, now: monday });

    rmSync(path.join(dataDir, 'vault', 'u1', 'obj-cccccccc'));
    await runBackup({ dataDir, backupDir, keep: 7, now: new Date('2026-11-03T03:00:00Z') });
    expect(existsSync(mirrored('u1', 'obj-cccccccc'))).toBe(false);
    expect(readFileSync(removedAt('2026-11-03', 'u1', 'obj-cccccccc'), 'utf8')).toBe('two');
    expect(existsSync(mirrored('u1', 'obj-aaaaaaaa'))).toBe(true);

    rmSync(path.join(dataDir, 'vault'), { recursive: true });
    await runBackup({ dataDir, backupDir, keep: 7, now: new Date('2026-11-04T03:00:00Z') });
    expect(existsSync(mirrored('u1', 'obj-aaaaaaaa'))).toBe(true);
  });

  it('drops what was removed when its week has passed, and not before', async () => {
    seedVault('u1', 'obj-dddddddd', 'gone');
    await runBackup({ dataDir, backupDir, keep: 7, now: new Date('2026-11-02T03:00:00Z') });
    rmSync(path.join(dataDir, 'vault', 'u1', 'obj-dddddddd'));
    await runBackup({ dataDir, backupDir, keep: 7, now: new Date('2026-11-03T03:00:00Z') });
    await runBackup({ dataDir, backupDir, keep: 7, now: new Date('2026-11-09T03:00:00Z') }); // six days on
    expect(existsSync(removedAt('2026-11-03', 'u1', 'obj-dddddddd'))).toBe(true);
    await runBackup({ dataDir, backupDir, keep: 7, now: new Date('2026-11-10T03:00:00Z') }); // seven days on
    expect(existsSync(path.join(backupDir, 'vault-removed', '2026-11-03'))).toBe(false);
  });

  it('keeps the removed objects for as long as the operator says, and not at all with 0', async () => {
    seedVault('u1', 'obj-eeeeeeee', 'one');
    await runBackup({ dataDir, backupDir, keep: 7, now: new Date('2026-11-02T03:00:00Z'), trashDays: 0 });
    rmSync(path.join(dataDir, 'vault', 'u1', 'obj-eeeeeeee'));
    await runBackup({ dataDir, backupDir, keep: 7, now: new Date('2026-11-03T03:00:00Z'), trashDays: 0 });
    expect(existsSync(path.join(backupDir, 'vault-removed'))).toBe(false);
    expect(existsSync(mirrored('u1', 'obj-eeeeeeee'))).toBe(false);
  });

  it('is emptied of an account at once when the account is deleted, the removed objects too', async () => {
    seedVault('u1', 'obj-ffffffff', 'one');
    seedVault('u2', 'obj-gggggggg', 'two');
    await runBackup({ dataDir, backupDir, keep: 7, now: new Date('2026-11-02T03:00:00Z') });
    rmSync(path.join(dataDir, 'vault', 'u1', 'obj-ffffffff'));
    rmSync(path.join(dataDir, 'vault', 'u2', 'obj-gggggggg'));
    await runBackup({ dataDir, backupDir, keep: 7, now: new Date('2026-11-03T03:00:00Z') });
    removeFromBackup('u1', backupDir);
    expect(existsSync(path.join(backupDir, 'vault', 'u1'))).toBe(false);
    expect(existsSync(removedAt('2026-11-03', 'u1', 'obj-ffffffff'))).toBe(false);
    expect(readFileSync(removedAt('2026-11-03', 'u2', 'obj-gggggggg'), 'utf8')).toBe('two'); // another account's stay
  });

  it('copies an object only as it was stored, puts one whose bytes changed on the disk back from a good copy, and says the one it cannot (S-159)', async () => {
    const store = getAccountsStore();
    await store.vault.putKeys(OWNER_ID, { ...fakeVaultKeys(), kdf_params: JSON.stringify(fakeVaultKeys().kdf_params) }, new Date().toISOString());
    const stored = (id: string, body: string) => store.vault.put(OWNER_ID, { id, profileId: 'profile-0001', kind: 'blob', size: body.length, wrappedKey: 'k', digest: digestOf(Buffer.from(body)), baseSeq: 0 }, new Date().toISOString(), 1e9);
    await stored('obj-intact01', 'sealed-intact');
    await stored('obj-damaged1', 'sealed-damage');
    seedVault(OWNER_ID, 'obj-intact01', 'sealed-intact');
    seedVault(OWNER_ID, 'obj-damaged1', 'sealed-damage', new Date('2026-11-03T21:46:57Z'));
    expect((await runBackup({ dataDir, backupDir, keep: 7, settleMs: 0 })).vaultDamaged).toEqual([]);
    expect(readFileSync(mirrored(OWNER_ID, 'obj-damaged1'), 'utf8')).toBe('sealed-damage');
    // One byte changes on the disk, and the file's time and size do not: the backup's copy looks current, and is not trusted for it.
    seedVault(OWNER_ID, 'obj-damaged1', 'sealed-dameGe', new Date('2026-11-03T21:46:57Z'));
    // And a byte of the backup's copy of the intact one changes on its own disk: it is copied again from the live one.
    writeFileSync(mirrored(OWNER_ID, 'obj-intact01'), 'sealed-intacX');
    utimesSync(mirrored(OWNER_ID, 'obj-intact01'), new Date('2030-01-01'), new Date('2030-01-01'));
    // A second one whose backup copy is damaged too: nothing to put it back from.
    await stored('obj-bothbad', 'sealed-twice');
    mkdirSync(path.join(backupDir, 'vault', OWNER_ID), { recursive: true });
    writeFileSync(path.join(backupDir, 'vault', OWNER_ID, 'obj-bothbad'), 'sealed-twicX');
    utimesSync(path.join(backupDir, 'vault', OWNER_ID, 'obj-bothbad'), new Date('2020-01-01'), new Date('2020-01-01'));
    seedVault(OWNER_ID, 'obj-bothbad', 'sealed-tXice', new Date('2026-11-03T21:51:46Z'));
    const second = await runBackup({ dataDir, backupDir, keep: 7, now: new Date('2026-12-21T03:00:00Z'), settleMs: 0 });
    // The one whose backup copy is good is put back from it; its damaged bytes are kept aside, by day; the backup's copy is untouched.
    expect(second.vaultRepaired).toEqual([`${OWNER_ID}/obj-damaged1`]);
    expect(readFileSync(path.join(dataDir, 'vault', OWNER_ID, 'obj-damaged1'), 'utf8')).toBe('sealed-damage');
    expect(readFileSync(path.join(backupDir, 'vault-damaged', '2026-12-21', OWNER_ID, 'obj-damaged1'), 'utf8')).toBe('sealed-dameGe');
    expect(readFileSync(mirrored(OWNER_ID, 'obj-damaged1'), 'utf8')).toBe('sealed-damage');
    // The other is said, and neither of its copies is changed.
    expect(second.vaultDamaged).toEqual([`${OWNER_ID}/obj-bothbad`]);
    expect(readFileSync(mirrored(OWNER_ID, 'obj-intact01'), 'utf8')).toBe('sealed-intact');
    expect(readFileSync(mirrored(OWNER_ID, 'obj-bothbad'), 'utf8')).toBe('sealed-twicX');
    expect(readdirSync(path.join(backupDir, 'vault', OWNER_ID)).filter(f => f.endsWith('.part'))).toEqual([]);
    expect(readdirSync(path.join(dataDir, 'vault', OWNER_ID)).filter(f => f.endsWith('.part'))).toEqual([]);
    // Deleting the account leaves no copy, the damaged ones kept aside included (S-60).
    removeFromBackup(OWNER_ID, backupDir);
    expect(existsSync(path.join(backupDir, 'vault-damaged', '2026-12-21', OWNER_ID))).toBe(false);
  });

  it('never puts older bytes over an object written again while it repaired it (S-159)', async () => {
    seedVault('u9', 'obj-rewrite1', 'the newer write');
    const copy = path.join(backupDir, 'older-copy');
    writeFileSync(copy, 'the older bytes');
    const file = path.join(dataDir, 'vault', 'u9', 'obj-rewrite1');
    const digest = digestOf(Buffer.from('the older bytes'));
    // Changed before the rename: nothing is renamed in, and no file is left beside it.
    expect(await repairFrom(copy, file, digest, path.join(backupDir, 'aside'), async () => false)).toBe('changed');
    expect(readFileSync(file, 'utf8')).toBe('the newer write');
    expect(readdirSync(path.dirname(file))).toEqual(['obj-rewrite1']);
    // Unchanged: put back.
    expect(await repairFrom(copy, file, digest, path.join(backupDir, 'aside'), async () => true)).toBe(true);
    expect(readFileSync(file, 'utf8')).toBe('the older bytes');
  });

  it('leaves a write in flight alone and does not copy data/shares', async () => {
    seedVault('u1', 'obj-aaaaaaaa.1234.part', 'half');
    mkdirSync(path.join(dataDir, 'shares', 'abc'), { recursive: true });
    writeFileSync(path.join(dataDir, 'shares', 'abc', 'db'), 'sealed share');

    expect((await runBackup({ dataDir, backupDir, keep: 7 })).vaultCopied).toBe(0);
    expect(existsSync(path.join(backupDir, 'shares'))).toBe(false);
  });
});

describe('runBackup — retention', () => {
  it('keeps the newest N snapshots and prunes the rest', async () => {
    for (let day = 1; day <= 5; day++) {
      await runBackup({
        dataDir, backupDir, keep: 3,
        now: new Date(Date.UTC(2026, 0, day, 3, 0, 0)),
      });
    }

    const remaining = snapshots();
    expect(remaining).toHaveLength(3);
    // The three most recent dates, not the first three.
    expect(remaining.join(' ')).toContain('2026-01-05');
    expect(remaining.join(' ')).toContain('2026-01-03');
    expect(remaining.join(' ')).not.toContain('2026-01-01');
  });

  it('never prunes below one snapshot, even if asked', async () => {
    await runBackup({ dataDir, backupDir, keep: 0, now: new Date(Date.UTC(2026, 0, 1)) });
    await runBackup({ dataDir, backupDir, keep: 0, now: new Date(Date.UTC(2026, 0, 2)) });
    expect(snapshots()).toHaveLength(1);
  });

  it('leaves unrelated files in the backup directory alone', async () => {
    const stray = path.join(backupDir, 'README.txt');
    writeFileSync(stray, 'operator notes');

    await runBackup({ dataDir, backupDir, keep: 1 });
    await runBackup({ dataDir, backupDir, keep: 1, now: new Date(Date.UTC(2027, 0, 1)) });

    expect(existsSync(stray)).toBe(true);
  });

  it('overwrites rather than failing if a snapshot for that instant exists', async () => {
    const now = new Date(Date.UTC(2026, 5, 1, 12, 0, 0));
    const first = await runBackup({ dataDir, backupDir, keep: 7, now });
    const second = await runBackup({ dataDir, backupDir, keep: 7, now });
    expect(second.snapshot).toBe(first.snapshot);
    expect(existsSync(second.snapshot!)).toBe(true);
  });

  it('takes no snapshot where the database is backed up by its host, and still mirrors the vault', async () => {
    const result = await runBackup({ dataDir, backupDir, keep: 7, database: false });
    expect(result.snapshot).toBeNull();
    expect(snapshots()).toEqual([]);
  });
});

afterAll(() => {
  for (const dir of [dataDir, backupDir]) {
    if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  }
});
