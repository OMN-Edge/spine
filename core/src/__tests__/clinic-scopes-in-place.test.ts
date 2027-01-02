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
 * What a person allowed as someone of a clinic, in a database from when a clinic's people signed in with their Spine account (SECURITY.md M-61, M-62): such an approval has ended at the next
 * start, on both engines, whether it was kept in a column of its own or beside a patient's; what anyone allowed as a patient stays as it was. The names are invented.
 */
const AT = '2026-12-01T00:00:00.000Z';
const APP = 'app-old-0000000000001';
const ROWS = [
  ...['staff', 'pat'].map(u => `INSERT INTO users (id, email, password_hash, created_at) VALUES ('${u}', '${u}@spine.test', 'x', '${AT}')`),
  `INSERT INTO clinic_apps (id, user_id, name, sign_key, box_key, state, version, created_at, updated_at) VALUES ('${APP}', NULL, 'Clinica Veche', 'sk', 'bk', 'open', 3, '${AT}', '${AT}')`,
  `INSERT INTO app_grants (id, user_id, app_id, scopes, approved_version, created_at, updated_at) VALUES ('g-staff', 'staff', '${APP}', '["openid","email","clinic"]', 3, '${AT}', '${AT}')`,
  `INSERT INTO app_grants (id, user_id, app_id, scopes, inbox_id, approved_version, created_at, updated_at) VALUES ('g-pat', 'pat', '${APP}', '["openid","visits"]', 'inbox-1', 3, '${AT}', '${AT}')`,
];
/** Kept apart, as the last version did: one who only works at a clinic, and a dentist who is its patient too. */
const APART = ["ALTER TABLE app_grants ADD COLUMN clinic_scopes TEXT NOT NULL DEFAULT '[]'", ...['only', 'both'].map(u => `INSERT INTO users (id, email, password_hash, created_at) VALUES ('${u}', '${u}@spine.test', 'x', '${AT}')`),
  `INSERT INTO app_grants (id, user_id, app_id, scopes, clinic_scopes, created_at, updated_at) VALUES ('g-only', 'only', '${APP}', '[]', '["openid","clinic"]', '${AT}', '${AT}')`,
  `INSERT INTO app_grants (id, user_id, app_id, scopes, clinic_scopes, created_at, updated_at) VALUES ('g-both', 'both', '${APP}', '["openid","email"]', '["openid","clinic"]', '${AT}', '${AT}')`];
const ENDED = { scopes: [], state: 'ended' };

async function holds(store: ReturnType<typeof createAccountsStore>) {
  for (const who of ['staff', 'only']) expect(await store.apps.grantOf(who, APP), who).toMatchObject(ENDED);
  expect(await store.apps.grantOf('both', APP)).toMatchObject({ scopes: ['openid', 'email'], state: 'open' });
  expect(await store.apps.grantOf('pat', APP)).toMatchObject({ scopes: ['openid', 'visits'], approved_version: 3, inbox_id: 'inbox-1', state: 'open' });
}

describe('a staff approval from when a clinic’s people had a Spine account', () => {
  afterEach(() => usePool(null));

  it('has ended on SQLite, and the column it was kept in is gone', async () => {
    const location = path.join(mkdtempSync(path.join(tmpdir(), 'spine-grants-')), 'old.db');
    const old = openDatabase(location, openNative, undefined, 'accounts');
    for (const sql of [...ROWS, ...APART]) old.exec(sql);
    old.close();
    for (let start = 0; start < 2; start++) { const store = createAccountsStore({ adapter: 'sqlite', location }); await holds(store); await store.close(); }
  });

  it('has ended on Postgres, and the column it was kept in is gone', async () => {
    const LOCATION = 'postgres://pglite/clinic-scopes-in-place';
    const db = openPglite(LOCATION);
    usePool(() => db);
    await createAccountsStore({ adapter: 'postgres', location: LOCATION }).users.findById('nobody');
    for (const sql of [...ROWS, ...APART]) await db.query(sql);
    await holds(createAccountsStore({ adapter: 'postgres', location: LOCATION }));
    expect((await db.query("SELECT 1 FROM information_schema.columns WHERE table_name = 'app_grants' AND column_name = 'clinic_scopes'")).rows).toEqual([]);
  });
});
