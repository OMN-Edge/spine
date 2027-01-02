import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { openDatabase } from '../store/sqlite/connection.js';
import { openNative } from '../testing/driver-native.js';
import { createAccountsStore } from '../store/index.js';
import type { AccountsStore } from '../store/types.js';
import { usePool } from '../store/postgres/pool.js';
import { openPglite } from '../testing/pglite-pool.js';

/**
 * A record keeps the role its writer held when it was stored (docs/clinic-backbone.md, step 4): an app trusts what a record points to by that role, so a
 * role changed after does not change it, and a writer who left meanwhile stores nothing. The clinic's log says the role each joining, change and hand-over
 * gives. A database from before fills the role of its records where the log can tell it, on its next start. Names and keys are invented.
 */
const T = (m: number) => new Date(Date.UTC(2026, 11, 10, 8, m)).toISOString();
const person = (id: string) => ({ id, app_id: 'app-1', email: `${id}@example.com`, name: id, language: null, created_at: T(0) });

for (const engine of ['sqlite', 'postgres'] as const) {
  describe(`a record's writer's role: ${engine}`, () => {
    let store: AccountsStore;
    beforeEach(async () => {
      if (engine === 'postgres') usePool(openPglite);
      store = createAccountsStore({ adapter: engine, location: engine === 'postgres' ? 'postgres://pglite/record-roles' : ':memory:' });
      for (const id of ['ana', 'bogdan', 'carmen']) await store.clinicPeople.create(person(id));
      await store.backbone.createClinic('ana', { id: 'c1', app_id: 'app-1', name: 'Clinica Exemplu', recovery_key: 'rk', access: 'care_team_and_admins', recovery_wrapped: 'rw1', recovery_mark: 'rm1', member: { id: 'm-ana', public_key: 'pk-ana', wrapped: 'k1-ana', start_mark: 'sm', key_slot: 'slot' } }, T(1));
      for (const [code, who, role, mid] of [['h1', 'bogdan', 'doctor', 'm-bog'], ['h2', 'carmen', 'desk', 'm-car']] as const) {
        await store.backbone.invite('c1', { code_hash: code, role, created_by: 'm-ana', expires_at: T(60), created_at: T(2) });
        await store.backbone.accept(who, code, { id: mid, public_key: `pk-${who}`, start_mark: 'sm', key_slot: 'slot' }, T(3));
      }
    });
    afterEach(async () => { await store.close(); if (engine === 'postgres') usePool(null); });
    const rec = (id: string, by: string, minute = 5) => ({ id, clinic_id: 'c1', file_id: 'desk-1', key_version: 1, size: 10, created_by: by, created_at: T(minute) });
    const roles = async () => Object.fromEntries((await store.backbone.records('c1', 'desk-1', null)).map(r => [r.id, r.created_by_role]));
    const bytes = async () => (await store.backbone.memberOf('ana', 'c1'))!.clinic.bytes;

    it('keeps the role held when the record was stored, whatever the writer is made after', async () => {
      expect(await store.backbone.putRecord('c1', rec('as-doctor', 'm-bog'), 1000, 'shared')).toBe('ok');
      expect(await store.backbone.putRecord('c1', rec('as-desk', 'm-car'), 1000, 'shared')).toBe('ok');
      expect(await store.backbone.setRole('c1', 'm-bog', 'doctor', 'desk', T(6))).toBe('doctor');
      expect(await store.backbone.setRole('c1', 'm-car', 'desk', 'doctor', T(6))).toBe('desk');
      expect(await store.backbone.putRecord('c1', rec('now-desk', 'm-bog', 7), 1000, 'shared')).toBe('ok');
      expect(await roles()).toEqual({ 'as-doctor': 'doctor', 'as-desk': 'desk', 'now-desk': 'desk' });
      // The state listing and one record read say it too.
      expect(await store.backbone.putRecord('c1', { ...rec('state-1', 'm-car', 8), file_id: 'desk-2' }, 1000, 'shared', { replaces: null })).toBe('ok');
      expect((await store.backbone.states('c1', 'desk-2', null)).map(r => r.created_by_role)).toEqual(['doctor']);
      expect(await store.backbone.record('c1', 'as-doctor')).toMatchObject({ created_by_role: 'doctor' });
    });

    it('stores nothing from a writer no longer in the clinic, and keeps no room for it', async () => {
      expect(await store.backbone.remove('c1', 'm-bog', T(6))).toBe(true);
      const before = await bytes();
      expect(await store.backbone.putRecord('c1', rec('late', 'm-bog'), 1000, 'shared')).toBe('left');
      expect(await bytes()).toBe(before);
      expect(await store.backbone.record('c1', 'late')).toBeNull();
      // Nor the shared file its record would have started.
      expect(await store.backbone.file('c1', 'desk-1')).toBeNull();
      // A large record's room, kept at its start, goes back to what is on its way for its caller to end.
      const up = { id: 'u1', clinic_id: 'c1', file_id: 'scan', member_id: 'm-car', record_id: 'r-u1', key_version: 1, size: 300, session: null, token_hash: 'th', created_at: T(7), expires_at: T(90) };
      expect(await store.backbone.startUpload(up, 1000)).toBe(true);
      expect(await store.backbone.remove('c1', 'm-car', T(8))).toBe(true);
      expect(await store.backbone.putRecord('c1', { ...rec('r-u1', 'm-car'), size: 300 }, 1000, 'shared', undefined, true)).toBe('left');
      expect([await bytes(), await store.backbone.pendingBytes('c1')]).toEqual([before, 300]);
    });

    it('keeps the roles a log entry gives or changes, and none on the others', async () => {
      await store.backbone.log({ id: 'l1', clinic_id: 'c1', member_id: 'm-ana', action: 'role_changed', target_id: 'm-bog', file_id: null, record_id: null, at: T(6), role_before: 'doctor', role_after: 'admin' });
      await store.backbone.log({ id: 'l2', clinic_id: 'c1', member_id: 'm-ana', action: 'read', target_id: null, file_id: 'desk-1', record_id: null, at: T(7) });
      expect((await store.backbone.logOf('c1', null, 10)).map(l => [l.id, l.role_before, l.role_after])).toEqual([['l2', null, null], ['l1', 'doctor', 'admin']]);
    });

    it('hands a deleted owner’s clinic on with the role its next owner had', async () => {
      const { passed } = await store.backbone.handOver('ana', T(9));
      expect(passed).toEqual([{ clinic_id: 'c1', from: 'm-ana', to: 'm-bog', role: 'doctor' }]);
    });
  });
}

/** A clinic from before roles were kept: each writer's story in the log decides whether their records get a role. */
const ROWS = [
  ...['ana', 'bogdan', 'carmen', 'dan'].map(u => `INSERT INTO clinic_people (id, app_id, email, created_at) VALUES ('${u}', 'app-1', '${u}@spine.test', '${T(0)}')`),
  `INSERT INTO backbone_clinics (id, person_id, app_id, name, recovery_key, created_at, updated_at) VALUES ('c1', 'ana', 'app-1', 'Clinica Veche', 'rk', '${T(0)}', '${T(0)}')`,
  // Ana owns it; Bogdan was a doctor, moved to the desk; Carmen was removed and came back; Dan never changed.
  ...[['m-ana', 'ana', 'owner', 'active'], ['m-bog', 'bogdan', 'desk', 'active'], ['m-car', 'carmen', 'doctor', 'active'], ['m-dan', 'dan', 'doctor', 'removed']]
    .map(([id, u, role, state]) => `INSERT INTO backbone_members (id, clinic_id, person_id, role, public_key, state, created_at) VALUES ('${id}', 'c1', '${u}', '${role}', 'pk', '${state}', '${T(1)}')`),
  ...[['l1', 'm-ana', 'created', null, 1], ['l2', 'm-bog', 'joined', null, 2], ['l3', 'm-ana', 'role_changed', 'm-bog', 3], ['l4', 'm-car', 'joined', null, 2], ['l5', 'm-ana', 'removed', 'm-car', 4], ['l6', 'm-car', 'joined', null, 5], ['l7', 'm-dan', 'joined', null, 2], ['l8', 'm-ana', 'removed', 'm-dan', 6]]
    .map(([id, by, action, target, m]) => `INSERT INTO backbone_log (id, clinic_id, member_id, action, target_id, at) VALUES ('${id}', 'c1', '${by}', '${action}', ${target ? `'${target}'` : 'NULL'}, '${T(m as number)}')`),
  // One record each, and one by someone whose membership went with their account.
  ...[['r-ana', 'm-ana'], ['r-bog', 'm-bog'], ['r-car', 'm-car'], ['r-dan', 'm-dan'], ['r-gone', 'm-gone']]
    .map(([id, by]) => `INSERT INTO backbone_records (id, clinic_id, file_id, key_version, size, created_by, created_at) VALUES ('${id}', 'c1', 'desk-1', 1, 10, '${by}', '${T(2)}')`),
];
const FILLED = { 'r-ana': 'owner', 'r-bog': null, 'r-car': null, 'r-dan': 'doctor', 'r-gone': null };
const OLD = ['ALTER TABLE backbone_records DROP COLUMN created_by_role', 'ALTER TABLE backbone_log DROP COLUMN role_before', 'ALTER TABLE backbone_log DROP COLUMN role_after'];

describe('records kept before roles were', () => {
  afterEach(() => usePool(null));

  it('get their writer’s role on SQLite where the log can tell it, and none where it cannot', () => {
    const location = path.join(mkdtempSync(path.join(tmpdir(), 'spine-roles-')), 'old.db');
    const fresh = openDatabase(location, openNative, undefined, 'accounts');
    for (const sql of [...OLD, ...ROWS]) fresh.exec(sql);
    fresh.close();
    const again = openDatabase(location, openNative, undefined, 'accounts');
    const rows = again.prepare('SELECT id, created_by_role FROM backbone_records').all() as Array<{ id: string; created_by_role: string | null }>;
    expect(Object.fromEntries(rows.map(r => [r.id, r.created_by_role]))).toEqual(FILLED);
    again.close();
  });

  it('get their writer’s role on Postgres where the log can tell it, and none where it cannot', async () => {
    const LOCATION = 'postgres://pglite/record-roles-in-place';
    const db = openPglite(LOCATION);
    usePool(() => db);
    await createAccountsStore({ adapter: 'postgres', location: LOCATION }).users.findById('nobody');
    for (const sql of [...OLD, ...ROWS]) await db.query(sql);
    const again = createAccountsStore({ adapter: 'postgres', location: LOCATION });
    await again.users.findById('nobody');
    expect(Object.fromEntries((await again.backbone.records('c1', 'desk-1', null)).map(r => [r.id, r.created_by_role]))).toEqual(FILLED);
  });
});
