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
 * What a person allowed as someone of a clinic, in a database from before it was kept apart from what they allowed as a patient (SECURITY.md M-61): moved to its own
 * part at the next start, on both engines, so a staff sign-in never reads as a patient's approval; a patient's is left as it was. The names are invented.
 */
const AT = '2026-12-01T00:00:00.000Z';
const APP = 'app-old-0000000000001';
const ROWS = [
  ...['staff', 'pat'].map(u => `INSERT INTO users (id, email, password_hash, created_at) VALUES ('${u}', '${u}@spine.test', 'x', '${AT}')`),
  `INSERT INTO clinic_apps (id, user_id, name, sign_key, box_key, state, version, created_at, updated_at) VALUES ('${APP}', NULL, 'Clinica Veche', 'sk', 'bk', 'open', 3, '${AT}', '${AT}')`,
  `INSERT INTO app_grants (id, user_id, app_id, scopes, approved_version, created_at, updated_at) VALUES ('g-staff', 'staff', '${APP}', '["openid","email","clinic"]', 3, '${AT}', '${AT}')`,
  `INSERT INTO app_grants (id, user_id, app_id, scopes, inbox_id, approved_version, created_at, updated_at) VALUES ('g-pat', 'pat', '${APP}', '["openid","visits"]', 'inbox-1', 3, '${AT}', '${AT}')`,
];
const MOVED = { scopes: [], clinic_scopes: ['openid', 'email', 'clinic'], approved_version: null };
const KEPT = { scopes: ['openid', 'visits'], clinic_scopes: [], approved_version: 3, inbox_id: 'inbox-1' };

describe('a staff approval from before the two parts were apart', () => {
  afterEach(() => usePool(null));

  it('is moved to its own part on SQLite, once', async () => {
    const location = path.join(mkdtempSync(path.join(tmpdir(), 'spine-grants-')), 'old.db');
    const old = openDatabase(location, openNative, undefined, 'accounts');
    for (const sql of ROWS) old.exec(sql);
    old.exec('ALTER TABLE app_grants DROP COLUMN clinic_scopes');
    old.close();
    for (let start = 0; start < 2; start++) {
      const db = openDatabase(location, openNative, undefined, 'accounts');
      const row = (id: string) => { const r = db.prepare('SELECT scopes, clinic_scopes, approved_version, inbox_id FROM app_grants WHERE id = ?').get(id) as Record<string, string>; return { ...r, scopes: JSON.parse(r.scopes!), clinic_scopes: JSON.parse(r.clinic_scopes!) }; };
      expect(row('g-staff')).toMatchObject(MOVED);
      expect(row('g-pat')).toMatchObject(KEPT);
      db.close();
    }
  });

  it('is moved to its own part on Postgres', async () => {
    const LOCATION = 'postgres://pglite/clinic-scopes-in-place';
    const db = openPglite(LOCATION);
    usePool(() => db);
    await createAccountsStore({ adapter: 'postgres', location: LOCATION }).users.findById('nobody');
    for (const sql of ROWS) await db.query(sql);
    await db.query('ALTER TABLE app_grants DROP COLUMN clinic_scopes');
    const again = createAccountsStore({ adapter: 'postgres', location: LOCATION });
    expect(await again.apps.grantOf('staff', APP)).toMatchObject(MOVED);
    expect(await again.apps.grantOf('pat', APP)).toMatchObject(KEPT);
  });
});
