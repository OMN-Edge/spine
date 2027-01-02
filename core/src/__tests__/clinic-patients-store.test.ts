import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAccountsStore } from '../store/index.js';
import type { AccountsStore, NewClinicPatientWay } from '../store/types.js';
import { usePool } from '../store/postgres/pool.js';
import { openPglite } from '../testing/pglite-pool.js';

/** Patients who open their copies with no Spine account, as both engines keep them (docs/clinic-backbone.md, step 10). */
const AT = '2027-01-02T08:00:00.000Z';
const passkey = (id: string): NewClinicPatientWay => ({ id, kind: 'passkey', wrapped: `sealed-${id}`, transports: ['internal'], auth_hash: null, kdf_salt: null, kdf_params: null, created_at: AT });
const password = (id: string): NewClinicPatientWay => ({ id, kind: 'password', wrapped: `sealed-${id}`, transports: null, auth_hash: `hash-${id}`, kdf_salt: 'salt', kdf_params: '{}', created_at: AT });

for (const engine of ['sqlite', 'postgres'] as const) {
  describe(`patients of clinic apps: ${engine}`, () => {
    let store: AccountsStore;
    beforeEach(() => {
      if (engine === 'postgres') usePool(openPglite);
      store = createAccountsStore({ adapter: engine, location: engine === 'postgres' ? 'postgres://pglite/clinic-patients' : ':memory:' });
    });
    afterEach(async () => { await store.close(); if (engine === 'postgres') usePool(null); });
    const ids = async (id: string) => (await store.clinicPatients.ways(id)).map(w => w.id).sort();

    it('starts a secret once from each version, and every earlier way ends with the one before', async () => {
      const p = store.clinicPatients;
      expect(await Promise.all([p.begin('app-1', 'p1', 0, passkey('k1')), p.begin('app-1', 'p1', 0, passkey('k2'))])).toEqual([true, false]);
      expect(await p.byId('p1')).toEqual({ id: 'p1', app_id: 'app-1', version: 1, created_at: AT });
      expect(await p.begin('app-2', 'p1', 1, passkey('k3'))).toBe(false);
      expect(await p.begin('app-1', 'p1', 1, password('w1'))).toBe(true);
      expect(await p.begin('app-1', 'p1', 1, passkey('k4'))).toBe(false);
      expect([(await p.byId('p1'))?.version, await ids('p1')]).toEqual([2, ['w1']]);
      // A way that seals the secret before is not kept beside the new one.
      expect(await p.addWay('p1', 1, passkey('k5'), 10)).toBe(false);
    });

    it('keeps a few passkeys and one password, puts a new password in the old one’s place, and never takes the last way off', async () => {
      const p = store.clinicPatients;
      await p.begin('app-1', 'p1', 0, passkey('k1'));
      // The same passkey in another patient's place is theirs alone: a family may share a device.
      await p.begin('app-1', 'p2', 0, passkey('k1'));
      expect([await p.addWay('p1', 1, passkey('k1'), 10), await p.addWay('p1', 1, passkey('k2'), 2), await p.addWay('p1', 1, passkey('k3'), 2)]).toEqual([false, true, false]);
      // The password counts among them; one in place of the last is no more than there was.
      expect([await p.addWay('p1', 1, password('w0'), 2), await p.addWay('p1', 1, password('w1'), 3), await p.addWay('p1', 1, password('w2'), 3)]).toEqual([false, true, true]);
      expect((await p.ways('p1')).find(w => w.kind === 'password')).toMatchObject({ id: 'w2', wrapped: 'sealed-w2', auth_hash: 'hash-w2', last_used_at: null });
      await p.touchWay('p1', 'w2', '2027-01-02T09:00:00.000Z');
      expect((await p.ways('p1')).find(w => w.id === 'w2')!.last_used_at).toBe('2027-01-02T09:00:00.000Z');
      expect([await p.removeWay('p1', 'k1'), await p.removeWay('p1', 'w2'), await p.removeWay('p1', 'k2'), await ids('p1')]).toEqual([true, true, false, ['k2']]);
      expect([await p.erase('app-2', 'p1'), await p.erase('app-1', 'p1'), await p.erase('app-1', 'p1')]).toEqual([false, true, false]);
      expect([await p.byId('p1'), await ids('p1'), await ids('p2')]).toEqual([null, [], ['k1']]);
    });
  });
}
