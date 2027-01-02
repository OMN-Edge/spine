import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAccountsStore } from '../store/index.js';
import type { AccountsStore, NewClinicWay } from '../store/types.js';
import { usePool } from '../store/postgres/pool.js';
import { openPglite } from '../testing/pglite-pool.js';

/** The people of clinic apps and how they sign in, as both engines keep them (docs/clinic-backbone.md). The names are invented. */
const AT = '2027-01-02T08:00:00.000Z';
const LATER = '2027-01-02T08:10:00.000Z';
const person = (id: string, app = 'app-1', email = 'ana@example.com') => ({ id, app_id: app, email, name: 'Ana Exemplu', language: 'ro', created_at: AT });
const passkey = (id: string): NewClinicWay => ({ id, kind: 'passkey', wrapped: `sealed-${id}`, name: 'Phone', public_key: 'pk', transports: ['internal'], auth_hash: null, kdf_salt: null, kdf_params: null, created_at: AT });
const password = (id: string): NewClinicWay => ({ id, kind: 'password', wrapped: `sealed-${id}`, name: '', public_key: null, transports: null, auth_hash: 'hash', kdf_salt: 'salt', kdf_params: '{}', created_at: AT });

for (const engine of ['sqlite', 'postgres'] as const) {
  describe(`people of clinic apps: ${engine}`, () => {
    let store: AccountsStore;
    beforeEach(() => {
      if (engine === 'postgres') usePool(openPglite);
      store = createAccountsStore({ adapter: engine, location: engine === 'postgres' ? 'postgres://pglite/clinic-people' : ':memory:' });
    });
    afterEach(async () => { await store.close(); if (engine === 'postgres') usePool(null); });
    const ids = async (id: string) => (await store.clinicPeople.ways(id)).map(w => w.id);

    it('keeps one person for an address in an app, and another for the same address in another app', async () => {
      const p = store.clinicPeople;
      expect(await p.create(person('p1'))).toEqual({ ...person('p1'), secret_version: 1 });
      expect(await p.create(person('p2'))).toBeNull();
      expect(await p.create(person('p3', 'app-2'))).toMatchObject({ id: 'p3' });
      expect((await p.byEmail('app-1', 'ana@example.com'))?.id).toBe('p1');
      expect(await p.byEmail('app-3', 'ana@example.com')).toBeNull();
    });

    it('adds passkeys and one password, finds a passkey in its own app alone, and never takes the last way off', async () => {
      const p = store.clinicPeople;
      await p.create(person('p1')); await p.create(person('p2', 'app-2'));
      expect(await p.addWay('p1', 1, passkey('k1'))).toBe(true);
      expect(await p.addWay('p2', 1, passkey('k1'))).toBe(false);
      expect(await p.addWay('p1', 2, passkey('k2'))).toBe(false);
      expect(await p.addWay('p1', 1, password('w1'))).toBe(true);
      expect(await p.addWay('p1', 1, password('w2'))).toBe(false);
      expect(await p.passkey('app-1', 'k1')).toMatchObject({ person_id: 'p1', transports: ['internal'], counter: 0, last_used_at: null });
      expect(await p.passkey('app-2', 'k1')).toBeNull();
      expect(await p.passkey('app-1', 'w1')).toBeNull();
      await p.touchWay('p1', 'k1', 7, LATER); await p.touchWay('p1', 'k1', 3, LATER);
      expect(await p.passkey('app-1', 'k1')).toMatchObject({ counter: 7, last_used_at: LATER });
      expect(await p.removeWay('p2', 'k1')).toBe(false);
      expect(await p.removeWay('p1', 'k1')).toBe(true);
      expect(await p.removeWay('p1', 'w1')).toBe(false);
      expect(await ids('p1')).toEqual(['w1']);
    });

    it('starts again with a new secret: every earlier way ends, once', async () => {
      const p = store.clinicPeople;
      await p.create(person('p1'));
      await p.addWay('p1', 1, passkey('k1')); await p.addWay('p1', 1, password('w1'));
      // A passkey known already starts nothing, and what opened before still does.
      expect(await p.startAgain('p1', 1, passkey('k1'))).toBe(false);
      expect((await ids('p1')).sort()).toEqual(['k1', 'w1']);
      expect(await p.startAgain('p1', 1, password('w2'))).toBe(true);
      expect(await ids('p1')).toEqual(['w2']);
      expect(await p.passkey('app-1', 'k1')).toBeNull();
      expect((await p.byId('p1'))?.secret_version).toBe(2);
      expect(await p.startAgain('p1', 1, passkey('k3'))).toBe(false);
      expect(await p.addWay('p1', 1, passkey('k4'))).toBe(false);
      expect(await ids('p1')).toEqual(['w2']);
    });

    it('keeps a session until its time, and only for the secret it was made with', async () => {
      const p = store.clinicPeople;
      await p.create(person('p1')); await p.addWay('p1', 1, passkey('k1'));
      const session = (token_hash: string, secret_version = 1) => ({ token_hash, person_id: 'p1', secret_version, jkt: 'jkt', expires_at: LATER, created_at: AT, way_id: 'k1', way_at: AT });
      expect([await p.putSession(session('s1')), await p.putSession(session('s2'))]).toEqual([true, true]);
      // A way changed or gone since it was read signs nobody in.
      expect([await p.putSession({ ...session('s3'), way_at: LATER }), await p.putSession({ ...session('s3'), way_id: 'k9' }), await p.putSession(session('s3', 2)), await p.session('s3', AT)]).toEqual([false, false, false, null]);
      expect(await p.session('s1', AT)).toEqual({ person: { ...person('p1'), secret_version: 1 }, jkt: 'jkt', created_at: AT });
      expect(await p.session('s1', LATER)).toBeNull();
      await p.endSessions('p1', 's1');
      expect(await p.session('s2', AT)).toBeNull();
      await p.startAgain('p1', 1, password('w1'));
      expect(await p.session('s1', AT)).toBeNull();
    });

    it('goes with an app nobody used, when its developer’s account is deleted', async () => {
      const p = store.clinicPeople;
      await store.users.create({ id: 'dev', email: 'dev@example.com', passwordHash: 'x', createdAt: AT, verifiedAt: AT, consent: undefined });
      await store.apps.register('dev', { id: 'app-1', name: 'Clinica Exemplu', contact: '', redirect_uris: ['https://app.example.com/back'], sign_key: 'sk', box_key: 'bk', secret_hash: null }, AT);
      await p.create(person('p1')); await p.addWay('p1', 1, passkey('k1'));
      await p.create(person('p2', 'app-2')); await p.addWay('p2', 1, passkey('k2'));
      await store.users.delete('dev');
      expect(await p.byId('p1')).toBeNull();
      expect(await p.addWay('p2', 1, passkey('k1'))).toBe(true);
      expect(await ids('p2')).toEqual(['k1', 'k2']);
    });

    it('gives a mailed code for so many tries, until its time, to its own app, and spends it once', async () => {
      const p = store.clinicPeople;
      const code = (id: string, expires_at: string) => ({ id, app_id: 'app-1', email: 'ana@example.com', purpose: 'join', code_hash: 'h', expires_at, created_at: AT });
      await p.putCode(code('c1', LATER));
      expect(await p.tryCode('app-2', 'c1', 2, AT)).toBeNull();
      expect(await p.tryCode('app-1', 'c1', 2, LATER)).toBeNull();
      expect(await p.tryCode('app-1', 'c1', 2, AT)).toEqual(code('c1', LATER));
      expect(await p.tryCode('app-1', 'c1', 2, AT)).not.toBeNull();
      expect(await p.tryCode('app-1', 'c1', 2, AT)).toBeNull();
      expect(await p.spendCode('c1')).toBe(true);
      expect(await p.spendCode('c1')).toBe(false);
      // One past its time goes when the next is kept.
      await p.putCode(code('c2', AT)); await p.putCode({ ...code('c3', LATER) });
      expect(await p.spendCode('c2')).toBe(false);
    });
  });
}
