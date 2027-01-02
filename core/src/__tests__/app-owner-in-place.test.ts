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
 * A clinic app outlives the account that registered it (docs/integrations.md, "When its developer's account is deleted"): `clinic_apps.user_id` is
 * emptied then, so it may be null. A database from before, where it may not, is changed on its next start, on SQLite (the table made again, its rows,
 * its indexes and what names it kept) and on Postgres (the constraint dropped in place). The names and values are invented.
 */
const AT = '2026-12-01T00:00:00.000Z';
const ROWS = [
  `INSERT INTO users (id, email, password_hash, created_at) VALUES ('dev', 'dev@spine.test', 'x', '${AT}')`,
  `INSERT INTO users (id, email, password_hash, created_at) VALUES ('pat', 'pat@spine.test', 'x', '${AT}')`,
  `INSERT INTO clinic_apps (id, user_id, name, sign_key, box_key, state, version, created_at, updated_at) VALUES ('app-old-0000000000001', 'dev', 'Clinica Veche', 'sk', 'bk', 'open', 3, '${AT}', '${AT}')`,
  `INSERT INTO app_grants (id, user_id, app_id, scopes, created_at, updated_at) VALUES ('grant-1', 'pat', 'app-old-0000000000001', '["openid"]', '${AT}', '${AT}')`,
];

describe('the account of a clinic app, in a database from before an app could have none', () => {
  afterEach(() => usePool(null));

  it('is made optional on SQLite, with the app, its grant, its indexes and the foreign keys kept', async () => {
    const location = path.join(mkdtempSync(path.join(tmpdir(), 'spine-apps-')), 'old.db');
    const required = (db: ReturnType<typeof openDatabase>) => (db.prepare("SELECT \"notnull\" AS n FROM pragma_table_info('clinic_apps') WHERE name = 'user_id'").get() as { n: number }).n;
    const fresh = openDatabase(location, openNative, undefined, 'accounts');
    expect(required(fresh)).toBe(0);
    // Made as it was before: the same table with the account required.
    const made = (fresh.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'clinic_apps'").get() as { sql: string }).sql;
    fresh.pragma('foreign_keys = OFF');
    fresh.exec('DROP TABLE clinic_apps');
    fresh.exec(made.replace('user_id TEXT REFERENCES users(id)', 'user_id TEXT NOT NULL REFERENCES users(id)'));
    // A fault in a table that has nothing to do with apps is not this change's to refuse: it is left as it is.
    fresh.exec("INSERT INTO user_recovery_codes (user_id, code_hash) VALUES ('nobody', 'h')");
    fresh.pragma('foreign_keys = ON');
    for (const sql of ROWS) fresh.exec(sql);
    expect(required(fresh)).toBe(1);
    fresh.close();

    const again = openDatabase(location, openNative, undefined, 'accounts');
    expect(required(again)).toBe(0);
    expect(again.prepare('SELECT id, user_id, name, state, version FROM clinic_apps').all()).toEqual([{ id: 'app-old-0000000000001', user_id: 'dev', name: 'Clinica Veche', state: 'open', version: 3 }]);
    expect(again.prepare('SELECT id, app_id FROM app_grants').all()).toEqual([{ id: 'grant-1', app_id: 'app-old-0000000000001' }]);
    expect(again.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name IN ('idx_clinic_apps_user', 'idx_clinic_apps_state') ORDER BY name").all()).toEqual([{ name: 'idx_clinic_apps_state' }, { name: 'idx_clinic_apps_user' }]);
    expect(again.prepare('PRAGMA foreign_key_check').all()).toEqual([expect.objectContaining({ table: 'user_recovery_codes' })]);
    // The grant still names the table: one for an app that is not there is refused.
    expect(() => again.exec(`INSERT INTO app_grants (id, user_id, app_id, created_at, updated_at) VALUES ('grant-2', 'pat', 'no-such-app', '${AT}', '${AT}')`)).toThrow();
    // Its developer's account can go now, the app staying with no account (the deletion's own statements are checked on both engines in practice-store.test.ts).
    again.exec("UPDATE clinic_apps SET user_id = NULL WHERE user_id = 'dev'");
    again.exec("DELETE FROM users WHERE id = 'dev'");
    expect(again.prepare('SELECT user_id, state FROM clinic_apps').all()).toEqual([{ user_id: null, state: 'open' }]);
    again.close();
  });

  it('is made optional on Postgres, with the app kept', async () => {
    const LOCATION = 'postgres://pglite/app-owner-in-place';
    const db = openPglite(LOCATION);
    usePool(() => db);
    const first = createAccountsStore({ adapter: 'postgres', location: LOCATION });
    await first.users.findById('nobody');
    const nullable = async () => ((await db.query("SELECT is_nullable FROM information_schema.columns WHERE table_name = 'clinic_apps' AND column_name = 'user_id'")).rows as Array<{ is_nullable: string }>)[0]!.is_nullable;
    expect(await nullable()).toBe('YES');
    await db.query('ALTER TABLE clinic_apps ALTER COLUMN user_id SET NOT NULL');
    for (const sql of ROWS) await db.query(sql);
    expect(await nullable()).toBe('NO');

    const again = createAccountsStore({ adapter: 'postgres', location: LOCATION });
    await again.users.findById('nobody');
    expect(await nullable()).toBe('YES');
    await again.users.delete('dev');
    expect(await again.apps.byId('app-old-0000000000001')).toMatchObject({ user_id: null, state: 'open', version: 3 });
    expect(await again.apps.grantOf('pat', 'app-old-0000000000001')).toMatchObject({ id: 'grant-1', state: 'open' });
  });
});
