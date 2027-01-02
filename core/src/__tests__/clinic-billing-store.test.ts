import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAccountsStore } from '../store/index.js';
import type { AccountsStore } from '../store/types.js';
import { usePool } from '../store/postgres/pool.js';
import { openPglite } from '../testing/pglite-pool.js';

/** What an app's clinics did and how it stands with paying for them, as both engines keep it (docs/billing.md, "Clinics"). The names are invented. */
const T = (day: number, h = 8) => new Date(Date.UTC(2027, 0, day, h)).toISOString();

for (const engine of ['sqlite', 'postgres'] as const) {
  describe(`paying for clinics: ${engine}`, () => {
    let store: AccountsStore;
    beforeEach(async () => {
      if (engine === 'postgres') usePool(openPglite);
      store = createAccountsStore({ adapter: engine, location: engine === 'postgres' ? 'postgres://pglite/clinic-billing' : ':memory:' });
      for (const id of ['dev', 'staff']) await store.users.create({ id, email: `${id}@example.com`, passwordHash: 'x', createdAt: T(1), verifiedAt: T(1), consent: undefined });
      await store.clinicPeople.create({ id: 'ana', app_id: 'app-1', email: 'ana@example.com', name: 'Ana', language: null, created_at: T(1) });
      await store.apps.register('dev', { id: 'app-1', name: 'Clinica Exemplu', contact: '', redirect_uris: ['https://app.example.com/back'], sign_key: 'sk', box_key: 'bk', secret_hash: null }, T(1));
      await store.apps.decide('app-1', 'open', null, 'staff', T(1));
    });
    afterEach(async () => { await store.close(); if (engine === 'postgres') usePool(null); });
    const clinic = async (id: string, name: string, appId = 'app-1') => {
      await store.backbone.createClinic('ana', { id, app_id: appId, name, recovery_key: 'rk', access: 'care_team_and_admins', recovery_wrapped: 'rw', recovery_mark: 'rm', member: { id: `m-${id}`, public_key: 'pk', wrapped: 'w', start_mark: 'sm', key_slot: 'slot' } }, T(1));
    };
    const care = (clinicId: string, fileId: string) => store.backbone.createCareFile(clinicId, { file_id: fileId, created_by: `m-${clinicId}`, care_team: [`m-${clinicId}`], keys: [{ member_id: `m-${clinicId}`, public_key: 'pk', wrapped: 'w' }], recovery_wrapped: 'r', stale: false }, T(1));
    const write = (clinicId: string, fileId: string, id: string, size: number, at: string) => store.backbone.putRecord(clinicId, { id, clinic_id: clinicId, file_id: fileId, key_version: 1, size, created_by: `m-${clinicId}`, created_at: at }, 1e12, 'care');

    it('counts for each clinic the patients treated between two times, all on file, what it keeps and what was read', async () => {
      await clinic('c1', 'Nord'); await clinic('c2', 'Sud'); await clinic('c3', 'A altei aplicații', 'app-2');
      for (const f of ['f1', 'f2', 'f3']) await care('c1', f);
      expect(await write('c1', 'f1', 'r0', 100, T(4))).toBe('ok');
      await write('c1', 'f1', 'r1', 100, T(5)); await write('c1', 'f1', 'r2', 100, T(9)); await write('c1', 'f2', 'r3', 6_000_000_000, T(20, 7)); await write('c1', 'f3', 'r4', 100, T(20));
      await store.clinicBilling.countRead('c1', '2027-01-04', 1); await store.clinicBilling.countRead('c1', '2027-01-05', 4_000_000_000);
      await store.clinicBilling.countRead('c1', '2027-01-05', 2_000_000_000); await store.clinicBilling.countRead('c1', '2027-01-20', 7);
      expect(await store.clinicBilling.use('app-1', T(5), T(20))).toEqual([
        { id: 'c1', name: 'Nord', patients: 3, treated: 2, stored_bytes: 6_000_000_400, read_bytes: 6_000_000_000 },
        { id: 'c2', name: 'Sud', patients: 0, treated: 0, stored_bytes: 0, read_bytes: 0 },
      ]);
      expect(await store.clinicBilling.pruneReads('2027-01-05')).toBe(1);
      // A clinic deleted takes its counts with it.
      await store.backbone.deleteClinic('c1');
      expect((await store.clinicBilling.use('app-1', T(5), T(20))).map(c => c.id)).toEqual(['c2']);
    });

    it('starts the free months once, and keeps the latest word of the subscription of the payer there is', async () => {
      const b = store.clinicBilling;
      expect(await b.get('app-1')).toBeNull();
      expect(await b.start('app-1', T(30))).toBe(true);
      expect(await b.start('app-1', T(31))).toBe(false);
      expect(await b.get('app-1')).toEqual({ app_id: 'app-1', free_until: T(30), payer: 1, status: null, current_period_end: null, cancel_scheduled: false, told_at: null, subscribed: false, over_since: null, unpaid_since: null, month_unpaid: false, mailed: {} });
      const active = { status: 'active', current_period_end: T(28), cancel_scheduled: false };
      expect(await b.keep('app-1', 1, active, T(6))).toBe(true);
      expect(await b.keep('app-1', 1, { ...active, status: 'past_due' }, T(5))).toBe(false);
      expect(await b.keep('app-1', 2, { ...active, status: 'canceled' }, T(7))).toBe(false);
      expect(await b.get('app-1')).toMatchObject({ status: 'active', subscribed: true });
      await b.payerLeft('app-1', 1); await b.payerLeft('app-1', 1);
      expect(await b.get('app-1')).toMatchObject({ payer: 2, status: null, told_at: null, subscribed: false, free_until: T(30) });
      expect(await b.keep('app-1', 1, active, T(9))).toBe(false);
    });

    it('notes the first day something was owed, and claims each mail once', async () => {
      const b = store.clinicBilling;
      await b.start('app-1', T(2));
      await b.setUnpaid('app-1', T(3)); await b.setUnpaid('app-1', T(4)); await b.setOver('app-1', T(5)); await b.setOver('app-1', T(6));
      expect(await b.get('app-1')).toMatchObject({ unpaid_since: T(3), over_since: T(5) });
      await b.setUnpaid('app-1', null); await b.setOver('app-1', null);
      expect(await b.get('app-1')).toMatchObject({ unpaid_since: null, over_since: null });
      const claims = await Promise.all([b.claimMail('app-1', 'unpaid', T(3)), b.claimMail('app-1', 'unpaid', T(3)), b.claimMail('app-1', 'near', T(3))]);
      expect(claims.filter(Boolean)).toHaveLength(2);
      expect(await b.claimMail('app-1', 'unpaid', T(4))).toBe(true);
      expect((await b.get('app-1'))!.mailed).toEqual({ unpaid: T(4), near: T(3) });
    });

    it('notes a subscription that ended with a month unpaid, and not one that ended paid', async () => {
      const b = store.clinicBilling;
      await b.start('app-1', T(1));
      const sub = (status: string) => ({ status, current_period_end: T(28), cancel_scheduled: false });
      await b.keep('app-1', 1, sub('active'), T(2)); await b.keep('app-1', 1, sub('canceled'), T(3));
      expect((await b.get('app-1'))!.month_unpaid).toBe(false);
      await b.keep('app-1', 1, sub('past_due'), T(4)); await b.keep('app-1', 1, sub('canceled'), T(5)); await b.keep('app-1', 1, sub('canceled'), T(6));
      expect((await b.get('app-1'))!.month_unpaid).toBe(true);
      await b.settled('app-1');
      await b.keep('app-1', 1, sub('active'), T(7)); await b.setOver('app-1', T(7)); await b.keep('app-1', 1, sub('canceled'), T(8));
      expect((await b.get('app-1'))!.month_unpaid).toBe(true);
      await b.payerLeft('app-1', 1);
      expect(await b.get('app-1')).toMatchObject({ month_unpaid: false, over_since: null, unpaid_since: null });
    });

    it('lists the apps open or with a subscription, one that is without a developer too', async () => {
      await store.apps.register('dev', { id: 'app-2', name: 'Waiting', contact: '', redirect_uris: ['https://app.example.com/b'], sign_key: 's2', box_key: 'b2', secret_hash: null }, T(2));
      expect((await store.clinicBilling.apps()).map(a => a.id)).toEqual(['app-1']);
      await store.clinicBilling.start('app-1', T(9));
      await store.clinicBilling.keep('app-1', 1, { status: 'active', current_period_end: null, cancel_scheduled: false }, T(3));
      await store.apps.close('app-1', 'why', 'staff', T(4));
      expect(await store.clinicBilling.apps()).toEqual([{ id: 'app-1', name: 'Clinica Exemplu', state: 'declined', user_id: 'dev' }]);
    });
  });
}
