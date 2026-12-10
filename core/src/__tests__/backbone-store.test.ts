import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createAccountsStore } from '../store/index.js';
import type { AccountsStore } from '../store/types.js';
import { usePool } from '../store/postgres/pool.js';
import { openPglite } from '../testing/pglite-pool.js';

/**
 * The clinic backbone as both engines keep it (docs/clinic-backbone.md, SECURITY.md M-62): a clinic with its owner and the key sealed to them, an
 * invitation taken once, a key given only to an active member, a new key version only for exactly the active members, records within the clinic's
 * bytes, and a deleted owner's clinic passing to the next member (or going, when nobody else is in it). Names and keys are invented.
 */
const T = (m: number) => new Date(Date.UTC(2026, 11, 10, 8, m)).toISOString();
const user = (id: string) => ({ id, email: `${id}@example.com`, passwordHash: 'x', createdAt: T(0), verifiedAt: T(0), consent: undefined });

for (const engine of ['sqlite', 'postgres'] as const) {
  describe(`the clinic backbone: ${engine}`, () => {
    let store: AccountsStore;
    beforeEach(async () => {
      if (engine === 'postgres') usePool(openPglite);
      store = createAccountsStore({ adapter: engine, location: engine === 'postgres' ? 'postgres://pglite/backbone' : ':memory:' });
      for (const id of ['ana', 'bogdan', 'carmen', 'dan']) await store.users.create(user(id));
    });
    afterEach(async () => { await store.close(); if (engine === 'postgres') usePool(null); });
    const clinic = () => store.backbone.createClinic('ana', { id: 'c1', app_id: 'app-1', name: 'Clinica Exemplu', recovery_key: 'rk', recovery_wrapped: 'rw1', member: { id: 'm-ana', public_key: 'pk-ana', wrapped: 'k1-ana' } }, T(1));
    const rec = (id: string, size: number, file = 'file-7') => ({ id, clinic_id: 'c1', file_id: file, key_version: 1, size, created_by: 'm-ana', created_at: T(5) });

    it('keeps a clinic for its owner, takes an invitation once, and gives the key only to an active member', async () => {
      await clinic();
      expect((await store.backbone.clinicsOf('ana')).map(x => [x.clinic.name, x.member.role])).toEqual([['Clinica Exemplu', 'owner']]);
      expect(await store.backbone.memberOf('bogdan', 'c1')).toBeNull();
      expect(await store.backbone.keysOf('m-ana')).toEqual([{ version: 1, wrapped: 'k1-ana' }]);
      await store.backbone.invite('c1', { code_hash: 'h1', role: 'member', created_by: 'm-ana', expires_at: T(60), created_at: T(2) });
      expect(await store.backbone.accept('bogdan', 'h1', { id: 'm-bog', public_key: 'pk-bog' }, T(3))).toMatchObject({ role: 'member', state: 'active' });
      expect(await store.backbone.accept('carmen', 'h1', { id: 'm-car', public_key: 'pk-car' }, T(3))).toBeNull();
      await store.backbone.invite('c1', { code_hash: 'h2', role: 'admin', created_by: 'm-ana', expires_at: T(4), created_at: T(2) });
      expect(await store.backbone.accept('carmen', 'h2', { id: 'm-car', public_key: 'pk-car' }, T(5))).toBeNull();
      expect(await store.backbone.giveKey('c1', 'm-bog', 1, 'k1-bog')).toBe(true);
      // What was sealed to someone is never replaced: an admin cannot overwrite the owner's key.
      expect(await store.backbone.giveKey('c1', 'm-ana', 1, 'garbage')).toBe(false);
      expect(await store.backbone.keysOf('m-ana')).toEqual([{ version: 1, wrapped: 'k1-ana' }]);
      expect(await store.backbone.invitedTo('h9', T(3))).toBeNull();
      expect(await store.backbone.giveKey('c1', 'm-bog', 2, 'k2-bog')).toBe(false);
      expect(await store.backbone.remove('c1', 'm-ana', T(6))).toBe(false);
      expect(await store.backbone.remove('c1', 'm-bog', T(6))).toBe(true);
      expect(await store.backbone.keysOf('m-bog')).toEqual([]);
      expect(await store.backbone.memberOf('bogdan', 'c1')).toBeNull();
      expect(await store.backbone.giveKey('c1', 'm-bog', 1, 'again')).toBe(false);
      // Invited again, the same person comes back, with no key until one is sealed to them.
      await store.backbone.invite('c1', { code_hash: 'h3', role: 'admin', created_by: 'm-ana', expires_at: T(60), created_at: T(7) });
      expect(await store.backbone.accept('bogdan', 'h3', { id: 'm-new', public_key: 'pk-bog-2' }, T(8))).toMatchObject({ id: 'm-bog', role: 'admin', state: 'active', public_key: 'pk-bog-2' });
      expect(await store.backbone.keysOf('m-bog')).toEqual([]);
    });

    it('moves to a new key only for exactly the active members, and only from the version before', async () => {
      await clinic();
      await store.backbone.invite('c1', { code_hash: 'h1', role: 'member', created_by: 'm-ana', expires_at: T(60), created_at: T(2) });
      await store.backbone.accept('bogdan', 'h1', { id: 'm-bog', public_key: 'pk-bog' }, T(3));
      expect(await store.backbone.rotate('c1', 2, [{ member_id: 'm-ana', wrapped: 'k2-ana' }], 'rw2', T(4))).toBe('members');
      expect(await store.backbone.rotate('c1', 3, [{ member_id: 'm-ana', wrapped: 'x' }, { member_id: 'm-bog', wrapped: 'y' }], 'rw2', T(4))).toBe('stale');
      expect(await store.backbone.rotate('c1', 2, [{ member_id: 'm-ana', wrapped: 'k2-ana' }, { member_id: 'm-bog', wrapped: 'k2-bog' }], 'rw2', T(4))).toBe('ok');
      expect(await store.backbone.rotate('c1', 2, [{ member_id: 'm-ana', wrapped: 'x' }, { member_id: 'm-bog', wrapped: 'y' }], 'other', T(4))).toBe('stale');
      expect((await store.backbone.memberOf('ana', 'c1'))?.clinic).toMatchObject({ key_version: 2, recovery_key: 'rk' });
      // Every version stays sealed to the recovery key, once each: nothing a later rotation sends replaces one.
      expect(await store.backbone.recoveryOf('c1')).toEqual([{ version: 1, wrapped: 'rw1' }, { version: 2, wrapped: 'rw2' }]);
      expect(await store.backbone.keysOf('m-bog')).toEqual([{ version: 2, wrapped: 'k2-bog' }]);
      // The owner's new device after every other was lost.
      expect(await store.backbone.replaceOwnKey('ana', 'c1', 'pk-ana-2', [{ version: 1, wrapped: 'n1' }, { version: 2, wrapped: 'n2' }])).toBe(true);
      expect(await store.backbone.keysOf('m-ana')).toEqual([{ version: 1, wrapped: 'n1' }, { version: 2, wrapped: 'n2' }]);
      expect(await store.backbone.replaceOwnKey('carmen', 'c1', 'pk', [])).toBe(false);
      expect(await store.backbone.replaceOwnKey('bogdan', 'c1', 'pk', [])).toBe(false);
      expect(await store.backbone.replaceOwnKey('ana', 'c1', 'pk', [{ version: 1, wrapped: 'a' }, { version: 1, wrapped: 'b' }])).toBe(false);
      expect(await store.backbone.keysOf('m-ana')).toHaveLength(2);
    });

    it('keeps records within the clinic’s bytes, lists them by file, and keeps the log', async () => {
      await clinic();
      expect(await store.backbone.hasRoom('c1', 600, 1000)).toBe(true);
      expect(await store.backbone.putRecord('c1', rec('r1', 600), 1000)).toBe('ok');
      expect(await store.backbone.hasRoom('c1', 600, 1000)).toBe(false);
      expect(await store.backbone.putRecord('c1', rec('r2', 600), 1000)).toBe('full');
      expect(await store.backbone.putRecord('c1', rec('r3', 400, 'file-8'), 1000)).toBe('ok');
      expect(await store.backbone.files('c1', 10, null)).toEqual([{ file_id: 'file-7', records: 1, updated_at: T(5) }, { file_id: 'file-8', records: 1, updated_at: T(5) }]);
      expect((await store.backbone.files('c1', 10, 'file-7')).map(f => f.file_id)).toEqual(['file-8']);
      expect((await store.backbone.records('c1', 'file-7', null)).map(r => r.id)).toEqual(['r1']);
      expect(await store.backbone.records('c1', 'file-7', T(5))).toEqual([]);
      // Sizes past 2 GB, the default ceiling of 1 GB and more: BIGINT on Postgres.
      expect(await store.backbone.putRecord('c1', rec('big', 3 * 2 ** 30, 'file-9'), 5 * 2 ** 30)).toBe('ok');
      expect((await store.backbone.memberOf('ana', 'c1'))?.clinic.bytes).toBe(3 * 2 ** 30 + 1000);
      expect(await store.backbone.record('c1', 'r3')).toMatchObject({ size: 400, key_version: 1 });
      expect(await store.backbone.record('c2', 'r3')).toBeNull();
      await store.backbone.log({ id: 'l1', clinic_id: 'c1', member_id: 'm-ana', action: 'read', target_id: null, file_id: 'file-7', record_id: 'r1', at: T(6) });
      await store.backbone.log({ id: 'l2', clinic_id: 'c1', member_id: 'm-ana', action: 'write', target_id: null, file_id: 'file-8', record_id: 'r3', at: T(7) });
      expect((await store.backbone.logOf('c1', null, 10)).map(l => l.id)).toEqual(['l2', 'l1']);
      expect((await store.backbone.logOf('c1', T(7), 10)).map(l => l.id)).toEqual(['l1']);
    });

    it('passes a deleted owner’s clinic to an admin first, and gives back one with nobody else', async () => {
      await clinic();
      await store.backbone.createClinic('ana', { id: 'c2', app_id: 'app-1', name: 'Alone', recovery_key: 'rk2', recovery_wrapped: 'r', member: { id: 'm-ana2', public_key: 'p', wrapped: 'w' } }, T(1));
      for (const [code, who, role, mid] of [['h1', 'bogdan', 'member', 'm-bog'], ['h2', 'carmen', 'admin', 'm-car']] as const) {
        await store.backbone.invite('c1', { code_hash: code, role, created_by: 'm-ana', expires_at: T(60), created_at: T(2) });
        await store.backbone.accept(who, code, { id: mid, public_key: `pk-${who}` }, T(3));
      }
      await store.backbone.putRecord('c2', { ...rec('r9', 10), clinic_id: 'c2' }, 1000);
      expect(await store.backbone.handOver('ana', T(8))).toEqual({ passed: [{ clinic_id: 'c1', from: 'm-ana', to: 'm-car' }], alone: ['c2'], memberships: [{ clinic_id: 'c1', member_id: 'm-ana' }] });
      expect((await store.backbone.memberOf('carmen', 'c1'))).toMatchObject({ clinic: { user_id: 'carmen' }, member: { role: 'owner' } });
      expect(await store.backbone.deleteClinic('c2')).toEqual(['r9']);
      await store.users.delete('ana');
      expect(await store.backbone.memberOf('ana', 'c1')).toBeNull();
      expect((await store.backbone.members('c1')).map(m => m.user_id).sort()).toEqual(['bogdan', 'carmen']);
    });
  });
}
