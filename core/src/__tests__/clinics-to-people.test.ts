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
 * A database from when a clinic's people were Spine accounts, moved at its next start (`store/clinics-to-people.ts`): each account becomes a person of each app it has a clinic in, every
 * clinic, file, role and care team stays, and nobody is active until their clinic lets them back in, since the keys they had belonged to the old sign-in. Names are invented.
 */
const AT = '2026-12-01T00:00:00.000Z';
const MADE = `'${AT}'`;
/** The two tables as they were, and the sessions there are no more. */
const OLD_TABLES = [
  `CREATE TABLE backbone_clinics (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), app_id TEXT NOT NULL, name TEXT NOT NULL, key_version INTEGER NOT NULL DEFAULT 1, recovery_key TEXT NOT NULL,
  access TEXT NOT NULL DEFAULT 'care_team_and_admins', bytes BIGINT NOT NULL DEFAULT 0, pending BIGINT NOT NULL DEFAULT 0, dropbox_version INTEGER NOT NULL DEFAULT 0, dropbox_stale INTEGER NOT NULL DEFAULT 0,
  deposit_roles TEXT NOT NULL DEFAULT 'owner,admin,doctor', deposit_confirm_mb INTEGER NOT NULL DEFAULT 100, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  recovery_set INTEGER NOT NULL DEFAULT 1, recovery_by TEXT NOT NULL DEFAULT '', recovery_mark TEXT)`,
  'CREATE INDEX idx_backbone_clinics_user ON backbone_clinics(user_id)',
  `CREATE TABLE backbone_members (
  id TEXT PRIMARY KEY, clinic_id TEXT NOT NULL REFERENCES backbone_clinics(id), user_id TEXT NOT NULL REFERENCES users(id), role TEXT NOT NULL, public_key TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL, removed_at TEXT, key_slot TEXT, start_mark TEXT, UNIQUE (clinic_id, user_id))`,
  'CREATE INDEX idx_backbone_members_user ON backbone_members(user_id)',
  `CREATE TABLE backbone_sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), app_id TEXT NOT NULL, grant_id TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'clinic', jkt TEXT NOT NULL DEFAULT '', expires_at TEXT NOT NULL, created_at TEXT NOT NULL)`,
];
const clinic = (id: string, user: string, app: string, by: string) => `INSERT INTO backbone_clinics (id, user_id, app_id, name, recovery_key, dropbox_version, created_at, updated_at, recovery_by, bytes) VALUES ('${id}', '${user}', '${app}', 'Clinica ${id}', 'rk', 1, ${MADE}, ${MADE}, '${by}', 500)`;
const member = (id: string, c: string, user: string, role: string, state = 'active') => `INSERT INTO backbone_members (id, clinic_id, user_id, role, public_key, state, created_at, key_slot) VALUES ('${id}', '${c}', '${user}', '${role}', 'pk-${id}', '${state}', ${MADE}, 'slot')`;
const ROWS = [
  `INSERT INTO users (id, email, password_hash, created_at, display_name, language) VALUES ('ana', 'Ana@spine.test', 'x', ${MADE}, 'Ana Exemplu', 'ro')`,
  ...['bogdan', 'carmen', 'stranger'].map(u => `INSERT INTO users (id, email, password_hash, created_at) VALUES ('${u}', '${u}@spine.test', 'x', ${MADE})`),
  clinic('c1', 'ana', 'app-1', 'bogdan'), clinic('c2', 'ana', 'app-2', ''), clinic('c3', 'bogdan', 'app-1', 'gone'),
  member('m1', 'c1', 'ana', 'owner'), member('m2', 'c1', 'bogdan', 'doctor'), member('m3', 'c1', 'carmen', 'desk', 'removed'), member('m4', 'c2', 'ana', 'owner'), member('m5', 'c3', 'bogdan', 'owner'),
  "INSERT INTO backbone_keys (clinic_id, version, member_id, wrapped) VALUES ('c1', 1, 'm1', 'w')",
  "INSERT INTO backbone_recovery (clinic_id, version, wrapped) VALUES ('c1', 1, 'to-the-paper')",
  "INSERT INTO backbone_dropbox_keys (clinic_id, version, member_id, wrapped) VALUES ('c1', 1, 'm1', 'w')",
  `INSERT INTO backbone_invites (code_hash, clinic_id, role, created_by, expires_at, created_at) VALUES ('h', 'c1', 'doctor', 'm1', '2099-01-01T00:00:00.000Z', ${MADE})`,
  `INSERT INTO backbone_files (clinic_id, file_id, kind, created_by, created_at) VALUES ('c1', 'f1', 'care', 'm2', ${MADE})`,
  "INSERT INTO backbone_care (clinic_id, file_id, member_id, added_by, added_at) VALUES ('c1', 'f1', 'm2', 'm2', '2026-12-01T00:00:00.000Z')",
  `INSERT INTO backbone_sessions (token_hash, user_id, app_id, grant_id, jkt, expires_at, created_at) VALUES ('t', 'ana', 'app-1', 'g', 'k', '2099-01-01T00:00:00.000Z', ${MADE})`,
];

async function holds(store: ReturnType<typeof createAccountsStore>) {
  const { clinicPeople: p, backbone: b } = store;
  const ana = (await p.byEmail('app-1', 'ana@spine.test'))!, anaElsewhere = (await p.byEmail('app-2', 'ana@spine.test'))!, bogdan = (await p.byEmail('app-1', 'bogdan@spine.test'))!;
  expect([ana.name, ana.language, bogdan.name, (await p.byEmail('app-1', 'carmen@spine.test'))?.name]).toEqual(['Ana Exemplu', 'ro', 'bogdan', 'carmen']);
  // A person for each app they work in, and none for an account at no clinic.
  expect(ana.id).not.toBe(anaElsewhere.id);
  expect(await p.byEmail('app-1', 'stranger@spine.test')).toBeNull();
  expect(await p.ways(ana.id)).toEqual([]);
  // The printed key's maker follows; one whose account had gone stays someone else.
  expect(await b.clinicById('c1')).toMatchObject({ person_id: ana.id, recovery_by: bogdan.id, name: 'Clinica c1', bytes: 500, dropbox_stale: true });
  expect(await b.clinicById('c2')).toMatchObject({ person_id: anaElsewhere.id, recovery_by: '' });
  expect(await b.clinicById('c3')).toMatchObject({ person_id: bogdan.id, recovery_by: 'gone' });
  expect((await b.members('c1')).map(m => [m.id, m.person_id === ana.id || m.person_id === bogdan.id, m.role, m.state]).sort()).toEqual([['m1', true, 'owner', 'suspended'], ['m2', true, 'doctor', 'suspended'], ['m3', false, 'desk', 'removed']]);
  // Nobody is a member until they are let back in; the paper's way back, the files and the care teams are there.
  expect(await b.clinicsOf(ana.id)).toEqual([]);
  expect((await b.clinicsOf(ana.id, true)).map(x => x.clinic.id)).toEqual(['c1']);
  expect(await b.keysOf('m1')).toEqual([]);
  expect(await b.invitedTo('h', AT)).toBeNull();
  expect((await b.recoveryOf('c1')).map(r => r.wrapped)).toEqual(['to-the-paper']);
  expect(await b.careTeam('c1', 'f1')).toEqual(['m2']);
}

describe('clinics from when their people were Spine accounts', () => {
  afterEach(() => usePool(null));

  it('are moved to people of their app on SQLite, once', async () => {
    const location = path.join(mkdtempSync(path.join(tmpdir(), 'spine-people-')), 'old.db');
    const fresh = openDatabase(location, openNative, undefined, 'accounts');
    fresh.pragma('foreign_keys = OFF');
    for (const t of ['backbone_members', 'backbone_clinics', 'clinic_sessions', 'clinic_ways', 'clinic_people']) fresh.exec(`DROP TABLE ${t}`);
    for (const sql of [...OLD_TABLES, ...ROWS]) fresh.exec(sql);
    fresh.close();
    for (let start = 0; start < 2; start++) {
      const store = createAccountsStore({ adapter: 'sqlite', location });
      await holds(store);
      await store.close();
    }
    const after = openDatabase(location, openNative, undefined, 'accounts');
    expect(after.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    expect(after.prepare("SELECT name FROM sqlite_master WHERE name IN ('backbone_sessions', 'idx_backbone_members_user') OR name LIKE '%_moved'").all()).toEqual([]);
    after.close();
  });

  it('are moved to people of their app on Postgres, once', async () => {
    const LOCATION = 'postgres://pglite/clinics-to-people';
    const db = openPglite(LOCATION);
    usePool(() => db);
    await createAccountsStore({ adapter: 'postgres', location: LOCATION }).users.findById('nobody');
    for (const t of ['backbone_members', 'backbone_clinics', 'clinic_sessions', 'clinic_ways', 'clinic_people']) await db.query(`DROP TABLE ${t} CASCADE`);
    for (const sql of [...OLD_TABLES, ...ROWS]) await db.query(sql);
    for (let start = 0; start < 2; start++) await holds(createAccountsStore({ adapter: 'postgres', location: LOCATION }));
    expect((await db.query("SELECT to_regclass('backbone_sessions') AS t")).rows).toEqual([{ t: null }]);
  });
});
