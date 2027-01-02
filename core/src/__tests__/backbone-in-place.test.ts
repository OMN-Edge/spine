import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { openDatabase } from '../store/sqlite/connection.js';
import { openNative } from '../testing/driver-native.js';
import { createAccountsStore } from '../store/index.js';
import { usePool } from '../store/postgres/pool.js';
import { openPglite } from '../testing/pglite-pool.js';

/**
 * A deposit named its patient's Spine account, their grant and their identifier for the app (docs/clinic-backbone.md, "Deposits from patients"); it names
 * the drop-box session the app's server opened now, and a record can be a version of a patient's copy. A database from before is changed in place on its
 * next start, on SQLite and on Postgres, with its rows kept: the three columns go, the two come, and the copies' index is made after its column. A
 * clinic that had opened every file to every member (a choice there is no more) keeps the default.
 */
const AT = '2026-12-01T00:00:00.000Z';
const OLD_DEPOSITS = `CREATE TABLE backbone_deposits (
  id TEXT PRIMARY KEY, clinic_id TEXT NOT NULL REFERENCES backbone_clinics(id), user_id TEXT REFERENCES users(id), grant_id TEXT NOT NULL, sub TEXT NOT NULL,
  size BIGINT NOT NULL, state TEXT NOT NULL DEFAULT 'uploading', dropbox_version INTEGER NOT NULL, header TEXT NOT NULL, session TEXT, token_hash TEXT,
  file_id TEXT, record_id TEXT, decided_by TEXT, decided_at TEXT, created_at TEXT NOT NULL, expires_at TEXT NOT NULL)`;
/** The drop box's keys as they were kept before the app certified them. */
const OLD_DROPBOX = `CREATE TABLE backbone_dropbox (
  clinic_id TEXT NOT NULL REFERENCES backbone_clinics(id), version INTEGER NOT NULL, public_key TEXT NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL,
  PRIMARY KEY (clinic_id, version))`;
const ROWS = [
  "INSERT INTO users (id, email, password_hash, created_at) VALUES ('kept', 'kept@spine.test', 'x', '2026-12-01T00:00:00.000Z')",
  "INSERT INTO clinic_people (id, app_id, email, created_at) VALUES ('kept', 'app-1', 'kept@spine.test', '2026-12-01T00:00:00.000Z')",
  "INSERT INTO backbone_clinics (id, person_id, app_id, name, recovery_key, access, created_at, updated_at) VALUES ('clinic-old-000001', 'kept', 'app-1', 'Clinica Veche', 'rk', 'everyone', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')",
  "INSERT INTO backbone_deposits (id, clinic_id, user_id, grant_id, sub, size, state, dropbox_version, header, created_at, expires_at) VALUES ('deposit-old-00001', 'clinic-old-000001', 'kept', 'grant-1', 'sub-1', 10, 'pending', 1, 'h', '2026-12-01T00:00:00.000Z', '2026-12-31T00:00:00.000Z')",
  "INSERT INTO backbone_dropbox (clinic_id, version, public_key, created_by, created_at) VALUES ('clinic-old-000001', 1, 'pk-old', 'member-1', '2026-12-01T00:00:00.000Z')",
  "UPDATE backbone_clinics SET dropbox_version = 1 WHERE id = 'clinic-old-000001'",
];

describe('the backbone’s deposits and records, in a database from before patients’ copies and app-opened sessions', () => {
  afterEach(() => usePool(null));

  it('are changed in place on SQLite, the deposit kept and naming no account', () => {
    const location = path.join(mkdtempSync(path.join(tmpdir(), 'spine-bb-')), 'old.db');
    const names = (db: ReturnType<typeof openDatabase>, table: string) => (db.prepare(`SELECT name FROM pragma_table_info('${table}')`).all() as Array<{ name: string }>).map(c => c.name);
    const fresh = openDatabase(location, openNative, undefined, 'accounts');
    // A new database is made with the new shape: no account in a deposit or a drop-box session.
    expect(names(fresh, 'backbone_deposits')).not.toEqual(expect.arrayContaining(['user_id']));
    expect(names(fresh, 'backbone_deposit_sessions').sort()).toEqual(['app_id', 'clinic_id', 'created_at', 'expires_at', 'token_hash']);
    // Made as it was before.
    fresh.exec('DROP TABLE backbone_deposits');
    fresh.exec(OLD_DEPOSITS);
    fresh.exec('DROP TABLE backbone_dropbox');
    fresh.exec(OLD_DROPBOX);
    fresh.exec('CREATE INDEX idx_backbone_deposits_user ON backbone_deposits(user_id)');
    fresh.exec('DROP INDEX idx_backbone_records_copy');
    fresh.exec('ALTER TABLE backbone_records DROP COLUMN copy_id');
    for (const sql of ROWS) fresh.exec(sql);
    fresh.close();

    const again = openDatabase(location, openNative, undefined, 'accounts');
    expect(names(again, 'backbone_deposits')).toEqual(expect.arrayContaining(['opened_by']));
    for (const gone of ['user_id', 'grant_id', 'sub']) expect(names(again, 'backbone_deposits')).not.toContain(gone);
    expect(names(again, 'backbone_records')).toContain('copy_id');
    expect(again.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_backbone_records_copy'").get()).toBeTruthy();
    expect(again.prepare("SELECT id, state, opened_by, secret_hash FROM backbone_deposits").all()).toEqual([{ id: 'deposit-old-00001', state: 'pending', opened_by: null, secret_hash: null }]);
    // A deposit from before has no secret, and a drop-box key from before no certificate (docs/clinic-backbone.md, step 9).
    expect(again.prepare("SELECT version, public_key, certificate FROM backbone_dropbox").all()).toEqual([{ version: 1, public_key: 'pk-old', certificate: null }]);
    // A clinic that had opened every file to every member keeps the default now.
    expect(again.prepare("SELECT access FROM backbone_clinics").all()).toEqual([{ access: 'care_team_and_admins' }]);
    again.close();
  });

  it('are changed in place on Postgres, the deposit kept and naming no account', async () => {
    const LOCATION = 'postgres://pglite/backbone-in-place';
    const db = openPglite(LOCATION);
    usePool(() => db);
    const first = createAccountsStore({ adapter: 'postgres', location: LOCATION });
    await first.users.findById('nobody');
    const columns = async (table: string) => ((await db.query('SELECT column_name FROM information_schema.columns WHERE table_name = $1', [table])).rows as Array<{ column_name: string }>).map(r => r.column_name);
    expect((await columns('backbone_deposit_sessions')).sort()).toEqual(['app_id', 'clinic_id', 'created_at', 'expires_at', 'token_hash']);
    await db.query('DROP TABLE backbone_deposits');
    await db.query(OLD_DEPOSITS);
    await db.query('DROP TABLE backbone_dropbox');
    await db.query(OLD_DROPBOX);
    await db.query('DROP INDEX idx_backbone_records_copy');
    await db.query('ALTER TABLE backbone_records DROP COLUMN copy_id');
    for (const sql of ROWS) await db.query(sql);
    expect(await columns('backbone_deposits')).toContain('user_id');

    const again = createAccountsStore({ adapter: 'postgres', location: LOCATION });
    await again.users.findById('nobody');
    expect(await columns('backbone_deposits')).toContain('opened_by');
    for (const gone of ['user_id', 'grant_id', 'sub']) expect(await columns('backbone_deposits')).not.toContain(gone);
    expect(await columns('backbone_records')).toContain('copy_id');
    expect((await db.query("SELECT indexname FROM pg_indexes WHERE indexname = 'idx_backbone_records_copy'")).rows).toHaveLength(1);
    expect(await again.backbone.deposit('deposit-old-00001')).toMatchObject({ id: 'deposit-old-00001', state: 'pending', opened_by: null, secret_hash: null });
    expect(await again.backbone.dropboxKey('clinic-old-000001')).toEqual({ version: 1, public_key: 'pk-old', certificate: null });
    expect((await db.query('SELECT access FROM backbone_clinics')).rows).toEqual([{ access: 'care_team_and_admins' }]);
  });
});
