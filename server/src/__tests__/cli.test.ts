import { holdsRecordsInThisRun } from 'spine-core/testing/store-kind.js';
import { receiptSigner } from '../relay/receipt-key.js';
import { fakeVaultKeys } from 'spine-core/testing/vault.js';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync, chmodSync, readFileSync } from 'fs';
import { digestOf } from '../vault-files.js';
import { tmpdir } from 'os';
import path from 'path';
import { afterEach } from 'vitest';
import { runCli, type CliIo } from '../cli.js';
import { deleteAccount } from '../identity/index.js';
import { getStore, resetStore, getAccountsStore } from 'spine-core/store/index.js';
import { verifyPassword, MIN_PASSWORD_LENGTH } from '../identity/index.js';
import { hashUserToken } from '../identity/index.js';
import { seedDocument, seedSourceFile, createTestUser, OWNER_ID } from './helpers/seed.js';
import { buildTestApp, loginAs } from './helpers/app.js';

/** The operator CLI is the only way to create an account until signup exists. */

function io(stdin = ''): CliIo & { out_: string[]; err_: string[] } {
  const out_: string[] = [];
  const err_: string[] = [];
  return {
    out_, err_,
    out: line => out_.push(line),
    err: line => err_.push(line),
    readPassword: async () => stdin,
  };
}

beforeEach(() => resetStore());

const records = holdsRecordsInThisRun(); // `npm run test:accounts` runs the server's own store, which has none (SECURITY.md M-37)

describe('create-user', () => {
  it('creates an account and prints a generated password once', async () => {
    const console_ = io();
    expect(await runCli(['create-user', 'New@Example.com'], console_)).toBe(0);

    const printed = console_.out_.find(line => line.startsWith('password'))!;
    const password = printed.split(': ')[1];
    expect(password.length).toBeGreaterThanOrEqual(MIN_PASSWORD_LENGTH);

    const user = await getAccountsStore().users.findByEmail('new@example.com'); // lower-cased
    expect(user).not.toBeNull();
    expect(await verifyPassword(user!.password_hash, password)).toBe(true);
  });

  it('never stores the password it printed', async () => {
    const console_ = io();
    await runCli(['create-user', 'store@example.com'], console_);
    const password = console_.out_.find(l => l.startsWith('password'))!.split(': ')[1];

    const user = await getAccountsStore().users.findByEmail('store@example.com');
    expect(user!.password_hash).not.toContain(password);
    expect(user!.password_hash).toMatch(/^\$argon2id\$/);
  });

  it('takes a password from stdin and does not print it', async () => {
    const console_ = io('a-password-from-stdin!');
    expect(await runCli(['create-user', 'stdin@example.com', '--password-stdin'], console_)).toBe(0);

    expect(console_.out_.join('\n')).not.toContain('a-password-from-stdin!');
    const user = await getAccountsStore().users.findByEmail('stdin@example.com');
    expect(await verifyPassword(user!.password_hash, 'a-password-from-stdin!')).toBe(true);
  });

  it('refuses a stdin password that is too short', async () => {
    const console_ = io('short');
    expect(await runCli(['create-user', 'weak@example.com', '--password-stdin'], console_)).toBe(1);
    expect(console_.err_.join()).toMatch(/at least 12/);
    expect(await getAccountsStore().users.findByEmail('weak@example.com')).toBeNull();
  });

  it('refuses a duplicate email, in any case', async () => {
    await runCli(['create-user', 'dupe@example.com'], io());
    const console_ = io();
    expect(await runCli(['create-user', 'DUPE@example.com'], console_)).toBe(1);
    expect(console_.err_.join()).toMatch(/already exists/);
  });

  it('refuses something that is not an email', async () => {
    const console_ = io();
    expect(await runCli(['create-user', 'not-an-email'], console_)).toBe(2);
    expect(await runCli(['create-user'], io())).toBe(2);
  });

  it.skipIf(!records)('gives a new user their own starter tags', async () => {
    await runCli(['create-user', 'tags@example.com'], io());
    const user = await getAccountsStore().users.findByEmail('tags@example.com');
    const names = (await getStore().tags.listFor(user!.id)).map(t => t.name);
    expect(names).toEqual(expect.arrayContaining(['allergy', 'cardiology', 'lab']));
  });
});

describe('set-password', () => {
  it('changes the password and ends existing sessions', async () => {
    await runCli(['create-user', 'reset@example.com', '--password-stdin'], io('the-first-password'));
    const before = await getAccountsStore().users.findByEmail('reset@example.com');

    const console_ = io('the-second-password');
    expect(await runCli(['set-password', 'reset@example.com', '--password-stdin'], console_)).toBe(0);

    const after = await getAccountsStore().users.findByEmail('reset@example.com');
    expect(after!.auth_version).toBe(before!.auth_version + 1);
    expect(await verifyPassword(after!.password_hash, 'the-second-password')).toBe(true);
    expect(await verifyPassword(after!.password_hash, 'the-first-password')).toBe(false);
    expect(console_.out_.join()).toMatch(/signed out/);
  });

  it('refuses an account with a vault, whose password the operator cannot choose', async () => {
    await runCli(['create-user', 'vaulted@example.com', '--password-stdin'], io('the-first-password'));
    const user = await getAccountsStore().users.findByEmail('vaulted@example.com');
    await getAccountsStore().vault.putKeys(user!.id, { ...fakeVaultKeys(), kdf_params: JSON.stringify(fakeVaultKeys().kdf_params) }, new Date().toISOString());
    const console_ = io('the-second-password');
    expect(await runCli(['set-password', 'vaulted@example.com', '--password-stdin'], console_)).toBe(1);
    expect(console_.err_.join()).toMatch(/has a vault/);
    expect(await verifyPassword((await getAccountsStore().users.findByEmail('vaulted@example.com'))!.password_hash, 'the-first-password')).toBe(true);
  });

  it('reports an unknown account', async () => {
    const console_ = io();
    expect(await runCli(['set-password', 'ghost@example.com'], console_)).toBe(1);
    expect(console_.err_.join()).toMatch(/no account/);
  });
});

describe('disable-2fa', () => {
  it('turns off the second factor, ends their sessions, and removes the secret and codes', async () => {
    await runCli(['create-user', 'lost@example.com', '--password-stdin'], io('the-first-password'));
    const user = (await getAccountsStore().users.findByEmail('lost@example.com'))!;
    await getAccountsStore().users.beginTotp(user.id, 'v1.x', new Date().toISOString());
    await getAccountsStore().users.enableTotp(user.id, 1, ['h1', 'h2'], new Date().toISOString());
    const before = (await getAccountsStore().users.findById(user.id))!;

    const console_ = io();
    expect(await runCli(['disable-2fa', 'lost@example.com'], console_)).toBe(0);

    expect(console_.out_.join()).toMatch(/turned off.*signed out/);
    expect(await getAccountsStore().users.getTotp(user.id)).toBeNull();
    expect(await getAccountsStore().users.countRecoveryCodes(user.id)).toBe(0);
    expect((await getAccountsStore().users.findById(user.id))!.auth_version).toBe(before.auth_version + 1);
  });

  it('leaves an account without one alone, and says so', async () => {
    await runCli(['create-user', 'plain@example.com'], io());
    const user = (await getAccountsStore().users.findByEmail('plain@example.com'))!;
    const console_ = io();

    expect(await runCli(['disable-2fa', 'plain@example.com'], console_)).toBe(0);
    expect(console_.out_.join()).toMatch(/no two-factor/);
    expect((await getAccountsStore().users.findById(user.id))!.auth_version).toBe(user.auth_version);
  });

  it('reports an unknown account', async () => {
    const console_ = io();
    expect(await runCli(['disable-2fa', 'ghost@example.com'], console_)).toBe(1);
    expect(console_.err_.join()).toMatch(/no account/);
  });
});

describe('list-users', () => {
  it('lists accounts without any password material', async () => {
    await runCli(['create-user', 'listed@example.com'], io());
    const console_ = io();
    expect(await runCli(['list-users'], console_)).toBe(0);

    const text = console_.out_.join('\n');
    expect(text).toContain('listed@example.com');
    expect(text).not.toMatch(/argon2/);
  });

  it('says so when there are none', async () => {
    const console_ = io();
    await runCli(['list-users'], console_);
    expect(console_.out_).toEqual(['no accounts']);
  });
});

describe('unknown command', () => {
  it('prints usage and exits 2', async () => {
    const console_ = io();
    expect(await runCli(['frobnicate'], console_)).toBe(2);
    expect(console_.err_.join()).toMatch(/create-user/);
  });
});


describe('reset-link', () => {
  it('prints a one-time link without needing a mailer', async () => {
    await runCli(['create-user', 'link@example.com'], io());
    const console_ = io();
    expect(await runCli(['reset-link', 'link@example.com'], console_)).toBe(0);

    const link = console_.out_.find(line => line.includes('/reset#'))!;
    const token = link.split('#')[1];
    expect(token).toHaveLength(43);

    const user = await getAccountsStore().users.findByEmail('link@example.com');
    const now = new Date().toISOString();
    expect(await getAccountsStore().users.consumeToken(hashUserToken(token), 'reset', now)).toBe(user!.id);
    // And only once.
    expect(await getAccountsStore().users.consumeToken(hashUserToken(token), 'reset', now)).toBeNull();
  });

  it('reports an unknown account and a silly lifetime', async () => {
    expect(await runCli(['reset-link', 'ghost@example.com'], io())).toBe(1);
    await runCli(['create-user', 'life@example.com'], io());
    expect(await runCli(['reset-link', 'life@example.com', '--hours=500'], io())).toBe(2);
  });
});

describe('list-users', () => {
  it('marks an account that has not confirmed its address', async () => {
    await createTestUser('unconfirmed@example.com', { verified: false });
    const console_ = io();
    await runCli(['list-users'], console_);
    expect(console_.out_.join('\n')).toMatch(/unconfirmed@example\.com.*UNVERIFIED/);
  });
});

/** S-18: deleting an account removes its rows and its files, and only its own. */
describe('delete-user', () => {
  let dataDir: string;
  let backupDir: string;
  const saved = { data: process.env.DATA_DIR, backup: process.env.SPINE_BACKUP_DIR };

  afterEach(() => {
    process.env.DATA_DIR = saved.data; process.env.SPINE_BACKUP_DIR = saved.backup;
    if (saved.data === undefined) delete process.env.DATA_DIR;
    if (saved.backup === undefined) delete process.env.SPINE_BACKUP_DIR;
    for (const dir of [dataDir, backupDir]) if (dir) rmSync(dir, { recursive: true, force: true });
  });

  function setUp() {
    dataDir = mkdtempSync(path.join(tmpdir(), 'spine-del-data-'));
    backupDir = mkdtempSync(path.join(tmpdir(), 'spine-del-backup-'));
    process.env.DATA_DIR = dataDir;
    process.env.SPINE_BACKUP_DIR = backupDir;
  }

  function filesFor(userId: string, sourceFileId: string) {
    const original = path.join(dataDir, 'vault', userId);
    const page = path.join(dataDir, 'pages', sourceFileId);
    const mirrored = path.join(backupDir, 'vault', userId);
    for (const dir of [original, page, mirrored]) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, 'f'), 'x');
    }
    return { original, page, mirrored };
  }

  it('shows what it would remove and does nothing without --yes', async () => {
    setUp();
    await createTestUser();
    const keys = fakeVaultKeys();
    const now = new Date().toISOString();
    await getAccountsStore().vault.putKeys(OWNER_ID, { ...keys, kdf_params: JSON.stringify(keys.kdf_params) }, now);
    await getAccountsStore().vault.put(OWNER_ID, { id: 'object-0001', profileId: 'profile-0001', kind: 'bundle', size: 4, wrappedKey: 'k', baseSeq: 0 }, now, 1 << 20);
    const console_ = io();

    expect(await runCli(['delete-user', 'owner@spine.test'], console_)).toBe(1);
    expect(console_.err_.join()).toMatch(/has 1 sealed object\(s\).*--yes/);
    expect(await getAccountsStore().users.findByEmail('owner@spine.test')).not.toBeNull();
  });

  it.skipIf(!records)('removes the account, its rows, its files and its backup copy', async () => {
    setUp();
    await createTestUser();
    const { sourceFileId } = await seedDocument();
    const paths = filesFor(OWNER_ID, sourceFileId);

    const console_ = io();
    expect(await runCli(['delete-user', 'owner@spine.test', '--yes'], console_)).toBe(0);

    expect(await getAccountsStore().users.findByEmail('owner@spine.test')).toBeNull();
    expect(await getStore().sourceFiles.listFor(OWNER_ID)).toEqual([]);
    expect(await getStore().documents.listFor(OWNER_ID, { limit: 10, offset: 0 })).toEqual([]);
    expect(existsSync(paths.original)).toBe(false);
    expect(existsSync(paths.mirrored)).toBe(false);
    expect(console_.out_.join()).toMatch(/snapshots already taken/);
  });

  // As root nothing is read-only, so there is no failure to see.
  it.skipIf(process.getuid?.() === 0)('deletes nothing when the backup’s copy cannot be removed, so the account is never left half deleted', async () => {
    // Nov 3: the web service could not write to the backup on another disk; the live vault was removed, then the backup's copy failed,
    // and the account was left signed in with no records and its backup copy still there.
    setUp();
    await createTestUser();
    const paths = filesFor(OWNER_ID, 'no-upload');
    // The backup's tree read-only, as a disk the process may not write to is.
    const readOnly = [path.dirname(paths.mirrored), paths.mirrored];
    for (const dir of readOnly) chmodSync(dir, 0o555);
    try {
      await expect(deleteAccount(OWNER_ID)).rejects.toThrow();
    } finally {
      for (const dir of readOnly) chmodSync(dir, 0o755);
    }
    expect(await getAccountsStore().users.findByEmail('owner@spine.test')).not.toBeNull();
    expect(existsSync(path.join(paths.original, 'f'))).toBe(true);
    expect(existsSync(path.join(paths.mirrored, 'f'))).toBe(true);
  });

  it.skipIf(!records)('leaves every other user’s records and files alone', async () => {
    setUp();
    await createTestUser();
    const other = await createTestUser('other@example.com');
    const mine = await seedDocument({ userId: OWNER_ID });
    const theirs = await seedDocument({ userId: other.id, tags: ['lab'], aiSummary: 'other user summary' });
    filesFor(OWNER_ID, mine.sourceFileId);
    const theirPaths = filesFor(other.id, theirs.sourceFileId);

    await runCli(['delete-user', 'owner@spine.test', '--yes'], io());

    expect(await getStore().documents.findFor(other.id, theirs.id)).not.toBeNull();
    expect(await getStore().tags.namesForDocument(other.id, theirs.id)).toContain('lab');
    expect((await getStore().tags.listFor(other.id)).length).toBeGreaterThan(0);
    expect(existsSync(theirPaths.original)).toBe(true);
    expect(existsSync(theirPaths.mirrored)).toBe(true);
    // Search still finds theirs, and only theirs.
    expect((await getStore().documents.listFor(other.id, { q: 'other', limit: 10, offset: 0 })).map(d => d.id))
      .toEqual([theirs.id]);
  });

  it('signs the deleted user out', async () => {
    setUp();
    const app = await buildTestApp();
    try {
      const cookie = await loginAs(app);
      expect((await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })).statusCode).toBe(200);

      await runCli(['delete-user', 'owner@spine.test', '--yes'], io());

      expect((await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })).statusCode).toBe(401);
    } finally { await app.close(); }
  });

  it('reports an unknown account', async () => {
    setUp();
    expect(await runCli(['delete-user', 'ghost@example.com', '--yes'], io())).toBe(1);
  });
});

describe('check-vault', () => {
  const saved = { data: process.env.DATA_DIR, backup: process.env.SPINE_BACKUP_DIR };
  let dataDir: string;
  let backupDir: string;
  afterEach(() => {
    process.env.DATA_DIR = saved.data; process.env.SPINE_BACKUP_DIR = saved.backup;
    if (saved.data === undefined) delete process.env.DATA_DIR;
    if (saved.backup === undefined) delete process.env.SPINE_BACKUP_DIR;
    for (const dir of [dataDir, backupDir]) if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it('names an object whose bytes changed on the disk, puts it back from a good backup copy, and gives a digest to older ones whose copies agree (S-159)', async () => {
    dataDir = mkdtempSync(path.join(tmpdir(), 'spine-check-data-'));
    backupDir = mkdtempSync(path.join(tmpdir(), 'spine-check-backup-'));
    process.env.DATA_DIR = dataDir;
    process.env.SPINE_BACKUP_DIR = backupDir;
    await createTestUser();
    const store = getAccountsStore();
    const keys = fakeVaultKeys();
    const now = new Date().toISOString();
    await store.vault.putKeys(OWNER_ID, { ...keys, kdf_params: JSON.stringify(keys.kdf_params) }, now);
    const live = path.join(dataDir, 'vault', OWNER_ID);
    const backup = path.join(backupDir, 'vault', OWNER_ID);
    mkdirSync(live, { recursive: true }); mkdirSync(backup, { recursive: true });
    const object = async (id: string, body: string, { digest = true, onDisk = body, inBackup = body }: { digest?: boolean; onDisk?: string; inBackup?: string | null } = {}) => {
      await store.vault.put(OWNER_ID, { id, profileId: 'profile-0001', kind: 'blob', size: body.length, wrappedKey: 'k', ...(digest ? { digest: digestOf(Buffer.from(body)) } : {}), baseSeq: 0 }, now, 1 << 20);
      writeFileSync(path.join(live, id), onDisk);
      if (inBackup !== null) writeFileSync(path.join(backup, id), inBackup);
    };
    await object('obj-intact-1', 'sealed-one');
    await object('obj-damaged1', 'sealed-two', { onDisk: 'sealed-twO' });
    await object('obj-nobackup', 'sealed-six', { onDisk: 'sealed-siX', inBackup: null });
    await object('obj-older-01', 'sealed-three', { digest: false });
    await object('obj-missing1', 'sealed-five');
    rmSync(path.join(live, 'obj-missing1'));
    await object('obj-differs1', 'sealed-four', { digest: false, inBackup: 'sealed-fouR' });

    const first = io();
    expect(await runCli(['check-vault', '--server-stopped'], first)).toBe(1);
    expect(first.out_).toContain(`damaged: account ${OWNER_ID} object obj-damaged1: the backup copy is good: run again with --restore`);
    expect(first.out_).toContain(`damaged: account ${OWNER_ID} object obj-nobackup: no backup copy`);
    expect(first.out_).toContain(`missing: account ${OWNER_ID} object obj-missing1: the backup copy is good: run again with --restore`);
    expect(first.out_.at(-1)).toMatch(/^4 checked, 2 damaged \(0 put back\), 1 missing, 2 stored before/);

    const second = io();
    expect(await runCli(['check-vault', '--restore', '--record', '--server-stopped'], second)).toBe(1);
    expect(second.out_).toContain(`damaged: account ${OWNER_ID} object obj-damaged1: put back from the backup`);
    expect(second.out_).toContain(`differs from its backup copy, no digest to tell which is right: account ${OWNER_ID} object obj-differs1`);
    expect(readFileSync(path.join(live, 'obj-damaged1'), 'utf8')).toBe('sealed-two');
    expect(readFileSync(path.join(live, 'obj-missing1'), 'utf8')).toBe('sealed-five');
    expect((await store.vault.get(OWNER_ID, 'obj-older-01'))!.digest).toBe(digestOf(Buffer.from('sealed-three')));
    expect((await store.vault.get(OWNER_ID, 'obj-differs1'))!.digest).toBe('');
    // A put back that does not read back is said as not put back, and the check still ends with its report.
    writeFileSync(path.join(live, 'obj-damaged1'), 'sealed-twO');
    const { objects } = await import('../objects/index.js');
    const store_ = objects();
    const real = store_.put.bind(store_);
    const spy = vi.spyOn(store_, 'put').mockImplementation(async (key, given) => real(key, Buffer.concat([given, Buffer.from('!')])));
    const third = io();
    try { expect(await runCli(['check-vault', '--restore', '--server-stopped'], third)).toBe(1); } finally { spy.mockRestore(); }
    expect(third.out_).toContain(`damaged: account ${OWNER_ID} object obj-damaged1: the backup copy is good: run again with --restore`);
    expect(third.out_.at(-1)).toMatch(/checked/);
    // A digest already kept is never replaced.
    expect(await store.vault.recordDigest(OWNER_ID, 'obj-older-01', 'another')).toBe(false);
  });
});

describe('receipt-key', () => {
  it('prints a key for the relay and its public half for the server, a pair that signs and checks', async () => {
    const console_ = io();
    expect(await runCli(['receipt-key'], console_)).toBe(0);
    const [seedLine, publicLine] = console_.out_;
    const seed = /^SPINE_RELAY_RECEIPT_KEY=([A-Za-z0-9_-]{43})$/.exec(seedLine ?? '')?.[1];
    const publicKey = /^SPINE_RECEIPT_KEYS=([A-Za-z0-9_-]{43})$/.exec(publicLine ?? '')?.[1];
    expect(seed && publicKey).toBeTruthy();
    expect((await receiptSigner(seed!)).publicKey).toBe(publicKey);
  });
});
