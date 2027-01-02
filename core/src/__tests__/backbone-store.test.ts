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
const person = (id: string) => ({ id, app_id: 'app-1', email: `${id}@example.com`, name: id, language: null, created_at: T(0) });

/** What ties a version to the one before: the store keeps it as it is sent, and cannot check it. */
const LINK = { follows: 1, proof: 'proof-of-2' };

for (const engine of ['sqlite', 'postgres'] as const) {
  describe(`the clinic backbone: ${engine}`, () => {
    let store: AccountsStore;
    beforeEach(async () => {
      if (engine === 'postgres') usePool(openPglite);
      store = createAccountsStore({ adapter: engine, location: engine === 'postgres' ? 'postgres://pglite/backbone' : ':memory:' });
      for (const id of ['ana', 'bogdan', 'carmen', 'dan']) await store.clinicPeople.create(person(id));
    });
    afterEach(async () => { await store.close(); if (engine === 'postgres') usePool(null); });
    const clinic = () => store.backbone.createClinic('ana', { id: 'c1', app_id: 'app-1', name: 'Clinica Exemplu', recovery_key: 'rk', access: 'care_team_and_admins', recovery_wrapped: 'rw1', recovery_mark: 'rm1', member: { id: 'm-ana', public_key: 'pk-ana', wrapped: 'k1-ana', start_mark: 'sm', key_slot: 'slot' } }, T(1));
    const rec = (id: string, size: number, file = 'file-7') => ({ id, clinic_id: 'c1', file_id: file, key_version: 1, size, created_by: 'm-ana', created_at: T(5) });

    it('suspends whoever began again in every clinic, and lets them back only by an invitation made for them, or the owner by the printed key', async () => {
      await clinic();
      const join = async (who: string, hash: string, role: 'admin' | 'doctor', id: string) => {
        await store.backbone.invite('c1', { code_hash: hash, role, created_by: 'm-ana', expires_at: T(60), created_at: T(2) });
        return store.backbone.accept(who, hash, { id, public_key: `pk-${who}`, start_mark: 'sm', key_slot: 'slot' }, T(3));
      };
      await join('bogdan', 'h1', 'admin', 'm-bog'); await join('carmen', 'h2', 'doctor', 'm-car');
      await store.backbone.giveKey('c1', 1, { member_id: 'm-bog', public_key: 'pk-bogdan', wrapped: 'w' });
      await store.backbone.invite('c1', { code_hash: 'by-bog', role: 'doctor', created_by: 'm-bog', expires_at: T(60), created_at: T(4) });
      expect(await store.backbone.suspend('bogdan')).toEqual([{ clinic_id: 'c1', member_id: 'm-bog' }]);
      expect([await store.backbone.memberOf('bogdan', 'c1'), await store.backbone.clinicsOf('bogdan'), await store.backbone.keysOf('m-bog'), await store.backbone.invitedTo('by-bog', T(5))]).toEqual([null, [], [], null]);
      expect((await store.backbone.clinicsOf('bogdan', true)).map(x => x.member.state)).toEqual(['suspended']);
      expect(await store.backbone.giveKey('c1', 1, { member_id: 'm-bog', public_key: 'pk-bogdan', wrapped: 'again' })).toBe(false);
      // An ordinary invitation does not bring them back, and the one made for them brings nobody else in; each is left for whom it is for.
      const back = { public_key: 'pk-new', start_mark: 'sm2', key_slot: 'slot' };
      await store.backbone.invite('c1', { code_hash: 'any', role: 'doctor', created_by: 'm-ana', expires_at: T(60), created_at: T(5) });
      await store.backbone.invite('c1', { code_hash: 'his', role: 'admin', member_id: 'm-bog', created_by: 'm-ana', expires_at: T(60), created_at: T(5) });
      expect([await store.backbone.accept('bogdan', 'any', { id: 'x1', ...back }, T(6)), await store.backbone.accept('dan', 'his', { id: 'x2', ...back }, T(6))]).toEqual([null, null]);
      expect(await store.backbone.accept('bogdan', 'his', { id: 'x3', ...back }, T(6))).toMatchObject({ id: 'm-bog', role: 'admin', state: 'active', public_key: 'pk-new' });
      expect(await store.backbone.lackingKeys('c1')).toContain('m-bog');
      // The owner comes back by the paper alone, and only an owner who is out; anyone else who is out can be removed.
      await store.backbone.suspend('ana'); await store.backbone.suspend('carmen');
      expect([await store.backbone.ownerBack('c1', 'm-car'), await store.backbone.ownerBack('c1', 'm-ana'), await store.backbone.ownerBack('c1', 'm-ana')]).toEqual([false, true, false]);
      expect((await store.backbone.memberOf('ana', 'c1'))?.member.role).toBe('owner');
      expect(await store.backbone.remove('c1', 'm-car', T(9))).toBe(true);
    });

    it('marks stale what someone who is out could open, when they are removed or let back in, and seals them nothing twice', async () => {
      await clinic();
      const b = store.backbone, at = T(3);
      const join = async (who: string, id: string) => { await b.invite('c1', { code_hash: `h-${who}`, role: 'doctor', created_by: 'm-ana', expires_at: T(60), created_at: T(2) }); return b.accept(who, `h-${who}`, { id, public_key: `pk-${who}`, start_mark: 'sm', key_slot: 'slot' }, at); };
      await join('bogdan', 'm-bog'); await join('carmen', 'm-car');
      const team = (id: string) => ({ member_id: id, public_key: id === 'm-ana' ? 'pk-ana' : id === 'm-bog' ? 'pk-bogdan' : 'pk-carmen', wrapped: `f-${id}` });
      for (const [f, who] of [['f-bog', 'm-bog'], ['f-car', 'm-car'], ['f-ask', 'm-ana']] as const) expect(await b.createCareFile('c1', { file_id: f, created_by: 'm-ana', care_team: [who], keys: who === 'm-ana' ? [team('m-ana')] : [team('m-ana'), team(who)], recovery_wrapped: 'r' }, at)).toBeTruthy();
      const ask = await b.ask({ id: 'a1', clinic_id: 'c1', file_id: 'f-ask', member_id: 'm-bog', created_at: at });
      expect(await b.decide('c1', ask.id, { state: 'given', by: 'm-ana', until: T(50), public_key: 'pk-bogdan', keys: [{ version: 1, wrapped: 'w' }] }, at)).toBe(true);
      const stale = async () => Promise.all(['f-bog', 'f-car', 'f-ask'].map(async f => !!(await b.file('c1', f))?.stale));
      await b.suspend('bogdan'); await b.suspend('carmen');
      expect(await stale()).toEqual([false, false, false]);
      // Removed while out: the file they could open waits for a version without them.
      await b.remove('c1', 'm-car', T(6));
      expect(await stale()).toEqual([false, true, false]);
      // Let back in: on the care team still, with nothing sealed to the key pair they no longer have, so it can be sealed to the new one; and the file they opened by asking waits for a version.
      await b.invite('c1', { code_hash: 'old', role: 'admin', member_id: 'm-bog', created_by: 'm-ana', expires_at: T(60), created_at: T(6) });
      await b.invite('c1', { code_hash: 'back', role: 'admin', member_id: 'm-bog', created_by: 'm-ana', expires_at: T(60), created_at: T(6) });
      expect(await b.accept('bogdan', 'old', { id: 'x', public_key: 'pk-2', start_mark: 'sm', key_slot: 'slot' }, T(7))).toBeNull();
      // The role is the one they have, whatever the code was made with.
      expect(await b.accept('bogdan', 'back', { id: 'x', public_key: 'pk-2', start_mark: 'sm', key_slot: 'slot' }, T(7))).toMatchObject({ id: 'm-bog', role: 'doctor' });
      expect(await stale()).toEqual([false, true, true]);
      expect(await b.giveFileKeys('c1', 'f-bog', { member_id: 'm-bog', public_key: 'pk-2' }, [{ version: 1, wrapped: 'new' }])).toBe(1);
    });

    it('marks stale every file someone just let back in knew, however they lose it before anything is sealed to them again', async () => {
      const b = store.backbone;
      await clinic();
      const join = async (who: string, role: 'admin' | 'doctor', id: string) => { await b.invite('c1', { code_hash: `h-${who}`, role, created_by: 'm-ana', expires_at: T(60), created_at: T(2) }); await b.accept(who, `h-${who}`, { id, public_key: `pk-${who}`, start_mark: 'sm', key_slot: 'slot' }, T(3)); };
      await join('bogdan', 'admin', 'm-bog'); await join('carmen', 'doctor', 'm-car');
      // A file of the care team's own and one of another's, which an admin opens by their role alone.
      const file = async (f: string, team: string[]) => b.createCareFile('c1', { file_id: f, created_by: 'm-ana', care_team: team, keys: [...new Set(['m-ana', 'm-bog', ...team])].map(id => ({ member_id: id, public_key: `pk-${{ 'm-ana': 'ana', 'm-bog': 'bogdan', 'm-car': 'carmen' }[id]}`, wrapped: 'f' })), recovery_wrapped: 'r' }, T(4));
      const stale = async (f: string) => !!(await b.file('c1', f))?.stale;
      let n = 0;
      const outAndBack = async (who: string, id: string) => { await b.suspend(who); const code = `back-${++n}`; await b.invite('c1', { code_hash: code, role: 'doctor', member_id: id, created_by: 'm-ana', expires_at: T(60), created_at: T(6) }); expect(await b.accept(who, code, { id: 'x', public_key: `pk-${who}`, start_mark: 'sm', key_slot: 'slot' }, T(7))).not.toBeNull(); };
      await outAndBack('carmen', 'm-car');
      expect(await file('f1', ['m-car'])).toBeTruthy(); await outAndBack('carmen', 'm-car');
      expect(await stale('f1')).toBe(false);
      await b.removeFromCare('c1', 'f1', 'm-car');
      expect(await stale('f1')).toBe(true);
      expect(await file('f2', ['m-car'])).toBeTruthy(); await outAndBack('carmen', 'm-car');
      expect(await b.setRole('c1', 'm-car', 'doctor', 'desk', T(8))).toBe('doctor');
      expect(await stale('f2')).toBe(true);
      expect(await file('f3', ['m-ana'])).toBeTruthy(); await outAndBack('bogdan', 'm-bog');
      expect(await b.setRole('c1', 'm-bog', 'admin', 'doctor', T(8))).toBe('admin');
      expect(await stale('f3')).toBe(true);
      expect(await b.setRole('c1', 'm-bog', 'doctor', 'admin', T(8))).toBe('doctor');
      expect(await file('f4', ['m-ana'])).toBeTruthy(); await outAndBack('bogdan', 'm-bog');
      expect(await b.remove('c1', 'm-bog', T(9))).toBe(true);
      expect(await stale('f4')).toBe(true);
      // And someone who deletes how they sign in, on the care team with nothing sealed to them.
      await join('dan', 'doctor', 'm-dan');
      expect(await b.createCareFile('c1', { file_id: 'f5', created_by: 'm-ana', care_team: ['m-dan'], keys: [{ member_id: 'm-ana', public_key: 'pk-ana', wrapped: 'f' }, { member_id: 'm-dan', public_key: 'pk-dan', wrapped: 'f' }], recovery_wrapped: 'r' }, T(9))).toBeTruthy();
      await outAndBack('dan', 'm-dan'); await store.clinicPeople.erase('dan');
      expect(await stale('f5')).toBe(true);
    });

    it('leaves no care file open to a colleague who is out alone, when someone changes their key', async () => {
      const b = store.backbone;
      await clinic(); await b.setAccess('c1', 'care_team', T(2));
      for (const [who, id] of [['bogdan', 'm-bog'], ['carmen', 'm-car']] as const) { await b.invite('c1', { code_hash: `h-${who}`, role: 'doctor', created_by: 'm-ana', expires_at: T(60), created_at: T(2) }); await b.accept(who, `h-${who}`, { id, public_key: `pk-${who}`, start_mark: 'sm', key_slot: 'slot' }, T(3)); }
      expect(await b.createCareFile('c1', { file_id: 'f1', created_by: 'm-bog', care_team: ['m-bog', 'm-car'], keys: [{ member_id: 'm-bog', public_key: 'pk-bogdan', wrapped: 'f' }, { member_id: 'm-car', public_key: 'pk-carmen', wrapped: 'f' }], recovery_wrapped: 'r' }, T(4))).toBeTruthy();
      const again = { public_key: 'pk-2', start_mark: 'sm', key_slot: 'slot', wrapped: [], files: [] };
      await b.suspend('carmen');
      expect(await b.rekey('c1', 'm-bog', again, false)).toBe('files');
      expect(await b.rekey('c1', 'm-bog', { ...again, files: [{ file_id: 'f1', keys: [{ version: 1, wrapped: 'n' }] }] }, false)).toBe('ok');
    });

    it('keeps room for a large record from its start, gives it to one finish only, and gives it back when it ends', async () => {
      await clinic();
      const up = (id: string, size: number, expires = T(90)) => ({ id, clinic_id: 'c1', file_id: 'scan', member_id: 'm-ana', record_id: `r-${id}`, key_version: 1, size, session: null, token_hash: 'th', created_at: T(5), expires_at: expires });
      expect(await store.backbone.startUpload(up('u1', 600), 1000)).toBe(true);
      // The room is on the clinic's row: a second start past it is refused, and so is a record sent whole.
      expect(await store.backbone.startUpload(up('u2', 600), 1000)).toBe(false);
      expect(await store.backbone.upload('u2')).toBeNull();
      expect(await store.backbone.putRecord('c1', rec('whole', 500), 1000, 'shared')).toBe('full');
      expect(await store.backbone.pendingBytes('c1')).toBe(600);
      // Taken once: the second finish finds nothing; a finished one turns its room into stored bytes.
      expect(await store.backbone.claimUpload('c1', 'u1', 'm-ana', T(10))).toMatchObject({ id: 'u1', size: 600 });
      expect(await store.backbone.claimUpload('c1', 'u1', 'm-ana', T(10))).toBeNull();
      expect(await store.backbone.putRecord('c1', rec('r-u1', 600), 1000, 'shared', undefined, true)).toBe('ok');
      expect([await store.backbone.pendingBytes('c1'), (await store.backbone.memberOf('ana', 'c1'))!.clinic.bytes]).toEqual([0, 600]);
      // One that ends gives its room back; one past its time is not another's to take, and is swept.
      expect(await store.backbone.startUpload(up('u3', 300, T(20)), 1000)).toBe(true);
      expect(await store.backbone.claimUpload('c1', 'u3', 'm-bog', T(10))).toBeNull();
      expect(await store.backbone.claimUpload('c1', 'u3', 'm-ana', T(30))).toBeNull();
      expect((await store.backbone.expiredUploads(T(30))).map(u => u.id)).toEqual(['u3']);
      expect(await store.backbone.endUpload('u3')).toBe(true);
      expect(await store.backbone.endUpload('u3')).toBe(false);
      expect(await store.backbone.pendingBytes('c1')).toBe(0);
      await store.backbone.dropRecord('c1', 'r-u1');
      expect((await store.backbone.memberOf('ana', 'c1'))!.clinic.bytes).toBe(0);
    });

    it('replaces the printed recovery key, seals care files to it one by one, hands the clinic to an admin, and lists the keys kept in an account', async () => {
      await clinic();
      await store.backbone.invite('c1', { code_hash: 'h-adm', role: 'admin', created_by: 'm-ana', expires_at: T(60), created_at: T(2) });
      await store.backbone.accept('bogdan', 'h-adm', { id: 'm-bog', public_key: 'pk-bog', start_mark: 'sm', key_slot: 'slot-bogdan-0000000001' }, T(3));
      expect(await store.backbone.giveKey('c1', 1, { member_id: 'm-bog', public_key: 'pk-bog', wrapped: 'k1-bog' })).toBe(true);
      // Two care files under the first recovery key.
      for (const f of ['care-a', 'care-b']) expect(await store.backbone.createCareFile('c1', { file_id: f, created_by: 'm-ana', care_team: ['m-ana'], keys: [{ member_id: 'm-ana', public_key: 'pk-ana', wrapped: `${f}-ana` }, { member_id: 'm-bog', public_key: 'pk-bog', wrapped: `${f}-bog` }], recovery_wrapped: `${f}-r1`, stale: false }, T(4))).toBe(true);
      expect(await store.backbone.fileRecoveryOf('c1', 'care-a')).toEqual([{ version: 1, wrapped: 'care-a-r1', recovery_set: 1 }]);
      expect(await store.backbone.filesWithoutRecovery('c1', '', 100)).toEqual([]);

      // A new recovery key: every version of the clinic's key, once each, or nothing changes.
      expect(await store.backbone.replaceRecovery('c1', 'ana', 'rk2', 'rm2', [], T(5))).toBe('versions');
      expect(await store.backbone.replaceRecovery('c1', 'ana', 'rk2', 'rm2', [{ version: 1, wrapped: 'rw1-new' }], T(5))).toBe(2);
      expect((await store.backbone.clinicById('c1'))).toMatchObject({ recovery_key: 'rk2', recovery_set: 2 });
      expect(await store.backbone.recoveryOf('c1')).toEqual([{ version: 1, wrapped: 'rw1-new' }]);
      // The care files are still sealed to the old one until each is sealed again; a new one is made under the new.
      expect(await store.backbone.filesWithoutRecovery('c1', '', 100)).toEqual(['care-a', 'care-b']);
      expect(await store.backbone.sealFileRecovery('c1', 'care-a', [], 2)).toBe('versions');
      // Sealed to an earlier key, or not saying (taken as the first): refused.
      expect(await store.backbone.sealFileRecovery('c1', 'care-a', [{ version: 1, wrapped: 'x' }])).toBe('recovery_changed');
      // A member adds the present key's copy beside the old paper's; the owner's own puts it in place, and the old paper's goes.
      expect(await store.backbone.sealFileRecovery('c1', 'care-a', [{ version: 1, wrapped: 'care-a-by-member' }], 2)).toBe('ok');
      expect((await store.backbone.fileRecoveryOf('c1', 'care-a')).map(r => r.recovery_set).sort()).toEqual([1, 2]);
      expect(await store.backbone.filesWithoutRecovery('c1', '', 100, true)).toEqual(['care-a', 'care-b']);
      expect(await store.backbone.sealFileRecovery('c1', 'care-a', [{ version: 1, wrapped: 'care-a-r2' }], 2, true)).toBe('ok');
      expect(await store.backbone.fileRecoveryOf('c1', 'care-a')).toEqual([{ version: 1, wrapped: 'care-a-r2', recovery_set: 2 }]);
      expect(await store.backbone.filesWithoutRecovery('c1', '', 100)).toEqual(['care-b']);
      expect(await store.backbone.createCareFile('c1', { file_id: 'care-c', created_by: 'm-ana', care_team: ['m-ana'], keys: [{ member_id: 'm-ana', public_key: 'pk-ana', wrapped: 'c-ana' }, { member_id: 'm-bog', public_key: 'pk-bog', wrapped: 'c-bog' }], recovery_wrapped: 'care-c-r2', stale: false, recovery_set: 2 }, T(6))).toBe(true);
      expect(await store.backbone.fileRecoveryOf('c1', 'care-c')).toEqual([{ version: 1, wrapped: 'care-c-r2', recovery_set: 2 }]);
      // A recovery key is never taken for a member who holds a file's key.
      expect(await store.backbone.holders('c1', 'care-a', 1)).toEqual(expect.arrayContaining(['m-ana', 'm-bog']));
      expect(await store.backbone.holders('c1', 'care-a', 1)).toHaveLength(2);

      // Handed to the admin: they are the owner now, the owner an admin; a doctor cannot be given it.
      expect(await store.backbone.passOwnership('c1', 'm-ana', 'm-nobody', 'dan', T(7))).toBe(false);
      expect(await store.backbone.passOwnership('c1', 'm-ana', 'm-bog', 'bogdan', T(7))).toBe(true);
      expect((await store.backbone.memberOf('bogdan', 'c1'))?.member.role).toBe('owner');
      expect((await store.backbone.memberOf('ana', 'c1'))?.member.role).toBe('admin');
      expect((await store.backbone.clinicById('c1'))).toMatchObject({ person_id: 'bogdan', recovery_by: 'ana' });
      expect(await store.backbone.passOwnership('c1', 'm-ana', 'm-bog', 'bogdan', T(8))).toBe(false);
    });

    it('keeps a clinic for its owner, takes an invitation once, and gives the key only to an active member', async () => {
      await clinic();
      expect((await store.backbone.clinicsOf('ana')).map(x => [x.clinic.name, x.member.role])).toEqual([['Clinica Exemplu', 'owner']]);
      expect(await store.backbone.memberOf('bogdan', 'c1')).toBeNull();
      expect(await store.backbone.keysOf('m-ana')).toEqual([{ version: 1, wrapped: 'k1-ana' }]);
      await store.backbone.invite('c1', { code_hash: 'h1', role: 'doctor', created_by: 'm-ana', expires_at: T(60), created_at: T(2) });
      expect(await store.backbone.accept('bogdan', 'h1', { id: 'm-bog', public_key: 'pk-bog', start_mark: 'sm', key_slot: 'slot' }, T(3))).toMatchObject({ role: 'doctor', state: 'active' });
      expect(await store.backbone.accept('carmen', 'h1', { id: 'm-car', public_key: 'pk-car', start_mark: 'sm', key_slot: 'slot' }, T(3))).toBeNull();
      await store.backbone.invite('c1', { code_hash: 'h2', role: 'admin', created_by: 'm-ana', expires_at: T(4), created_at: T(2) });
      expect(await store.backbone.accept('carmen', 'h2', { id: 'm-car', public_key: 'pk-car', start_mark: 'sm', key_slot: 'slot' }, T(5))).toBeNull();
      expect(await store.backbone.giveKey('c1', 1, { member_id: 'm-bog', public_key: 'pk-bog', wrapped: 'k1-bog' })).toBe(true);
      // What was sealed to someone is never replaced: an admin cannot overwrite the owner's key.
      expect(await store.backbone.giveKey('c1', 1, { member_id: 'm-ana', public_key: 'pk-ana', wrapped: 'garbage' })).toBe(false);
      expect(await store.backbone.keysOf('m-ana')).toEqual([{ version: 1, wrapped: 'k1-ana' }]);
      expect(await store.backbone.invitedTo('h9', T(3))).toBeNull();
      expect(await store.backbone.giveKey('c1', 2, { member_id: 'm-bog', public_key: 'pk-bog', wrapped: 'k2-bog' })).toBe(false);
      expect(await store.backbone.remove('c1', 'm-ana', T(6))).toBe(false);
      expect(await store.backbone.remove('c1', 'm-bog', T(6))).toBe(true);
      expect(await store.backbone.keysOf('m-bog')).toEqual([]);
      expect(await store.backbone.memberOf('bogdan', 'c1')).toBeNull();
      expect(await store.backbone.giveKey('c1', 1, { member_id: 'm-bog', public_key: 'pk-bog', wrapped: 'again' })).toBe(false);
      // Invited again, the same person comes back, with no key until one is sealed to them.
      await store.backbone.invite('c1', { code_hash: 'h3', role: 'admin', created_by: 'm-ana', expires_at: T(60), created_at: T(7) });
      expect(await store.backbone.accept('bogdan', 'h3', { id: 'm-new', public_key: 'pk-bog-2', start_mark: 'sm', key_slot: 'slot' }, T(8))).toMatchObject({ id: 'm-bog', role: 'admin', state: 'active', public_key: 'pk-bog-2' });
      expect(await store.backbone.keysOf('m-bog')).toEqual([]);
    });

    it('moves to a new key only for exactly the active members, and only from the version before', async () => {
      await clinic();
      await store.backbone.invite('c1', { code_hash: 'h1', role: 'doctor', created_by: 'm-ana', expires_at: T(60), created_at: T(2) });
      await store.backbone.accept('bogdan', 'h1', { id: 'm-bog', public_key: 'pk-bog', start_mark: 'sm', key_slot: 'slot' }, T(3));
      expect(await store.backbone.rotate('c1', 2, LINK, [{ member_id: 'm-ana', public_key: 'pk-ana', wrapped: 'k2-ana' }], 'rw2', T(4))).toBe('members');
      expect(await store.backbone.rotate('c1', 3, LINK, [{ member_id: 'm-ana', public_key: 'pk-ana', wrapped: 'x' }, { member_id: 'm-bog', public_key: 'pk-bog', wrapped: 'y' }], 'rw2', T(4))).toBe('stale');
      expect(await store.backbone.rotate('c1', 2, LINK, [{ member_id: 'm-ana', public_key: 'pk-ana', wrapped: 'k2-ana' }, { member_id: 'm-bog', public_key: 'pk-bog', wrapped: 'k2-bog' }], 'rw2', T(4))).toBe('ok');
      expect(await store.backbone.rotate('c1', 2, LINK, [{ member_id: 'm-ana', public_key: 'pk-ana', wrapped: 'x' }, { member_id: 'm-bog', public_key: 'pk-bog', wrapped: 'y' }], 'other', T(4))).toBe('stale');
      expect((await store.backbone.memberOf('ana', 'c1'))?.clinic).toMatchObject({ key_version: 2, recovery_key: 'rk' });
      // Every version stays sealed to the recovery key, once each: nothing a later rotation sends replaces one.
      expect(await store.backbone.recoveryOf('c1')).toEqual([{ version: 1, wrapped: 'rw1' }, { version: 2, wrapped: 'rw2', link: LINK }]);
      expect(await store.backbone.keysOf('m-bog')).toEqual([{ version: 2, wrapped: 'k2-bog', link: LINK }]);
      // He joined between the two and was given the second alone: he lacks the first, which every later one is checked from.
      expect(await store.backbone.lackingKeys('c1')).toEqual(['m-bog']);
      // The owner's new device after every other was lost.
      const rekey = (member: string, wrapped: Array<{ version: number; wrapped: string }>, owner: boolean, slot = 'slot') => store.backbone.rekey('c1', member, { public_key: `pk-${member}-new`, start_mark: `sm-${member}`, key_slot: slot, wrapped, files: [] }, owner);
      expect(await rekey('m-ana', [{ version: 1, wrapped: 'n1' }, { version: 2, wrapped: 'n2' }], true)).toBe('ok');
      expect(await store.backbone.keysOf('m-ana')).toEqual([{ version: 1, wrapped: 'n1' }, { version: 2, wrapped: 'n2', link: LINK }]);
      expect((await store.backbone.memberOf('ana', 'c1'))?.member.start_mark).toBe('sm-m-ana');
      expect(await rekey('m-nobody', [], true)).toBe('not_found');
      expect(await rekey('m-ana', [{ version: 1, wrapped: 'a' }, { version: 1, wrapped: 'b' }], true)).toBe('versions');
      expect(await store.backbone.keysOf('m-ana')).toHaveLength(2);
      // A member who is not the owner seals again versions they hold (never one they do not), and can keep the new key in their account.
      expect(await rekey('m-bog', [{ version: 1, wrapped: 'x' }, { version: 2, wrapped: 'y' }], false)).toBe('versions');
      expect(await rekey('m-bog', [{ version: 2, wrapped: 'k2-bog-new' }], false, 'slot-of-bogdan-0001')).toBe('ok');
      expect((await store.backbone.memberOf('bogdan', 'c1'))?.member).toMatchObject({ public_key: 'pk-m-bog-new', key_slot: 'slot-of-bogdan-0001' });
      // Sealed to the key pair he no longer has: nothing is kept, by any way a key is sealed to someone.
      const old = { member_id: 'm-bog', public_key: 'pk-bog', wrapped: 'to-the-old' };
      const ana = { member_id: 'm-ana', public_key: 'pk-m-ana-new', wrapped: 'k3-ana' };
      expect(await store.backbone.rotate('c1', 3, LINK, [ana, old], 'rw3', T(5))).toBe('changed');
      expect(await store.backbone.giveKey('c1', 1, old)).toBe(false);
      expect(await store.backbone.createCareFile('c1', { file_id: 'care-x', created_by: 'm-ana', care_team: ['m-bog'], keys: [ana, old], recovery_wrapped: 'r' }, T(5))).toBe('changed');
      expect(await store.backbone.setDropbox('c1', 1, 'drop', null, [ana, old], 'm-ana', T(5))).toBe('changed');
      expect(await store.backbone.lackingKeys('c1')).toEqual(['m-bog']);
      expect(await store.backbone.giveKey('c1', 1, { ...old, public_key: 'pk-m-bog-new' })).toBe(true);
      expect(await store.backbone.lackingKeys('c1')).toEqual([]);
    });

    it('keeps records within the clinic’s bytes, lists them by file, and keeps the log', async () => {
      await clinic();
      expect(await store.backbone.hasRoom('c1', 600, 1000)).toBe(true);
      expect(await store.backbone.putRecord('c1', rec('r1', 600), 1000, 'shared')).toBe('ok');
      expect(await store.backbone.hasRoom('c1', 600, 1000)).toBe(false);
      expect(await store.backbone.putRecord('c1', rec('r2', 600), 1000, 'shared')).toBe('full');
      expect(await store.backbone.putRecord('c1', rec('r3', 400, 'file-8'), 1000, 'shared')).toBe('ok');
      expect(await store.backbone.files('c1', { memberId: 'm-ana', allCare: true, now: T(5) }, 10, null)).toEqual([{ file_id: 'file-7', kind: 'shared', key_version: 0, stale: false, records: 1, state_id: null, updated_at: T(5) }, { file_id: 'file-8', kind: 'shared', key_version: 0, stale: false, records: 1, state_id: null, updated_at: T(5) }]);
      expect((await store.backbone.files('c1', { memberId: 'm-ana', allCare: true, now: T(5) }, 10, 'file-7')).map(f => f.file_id)).toEqual(['file-8']);
      expect((await store.backbone.records('c1', 'file-7', null)).map(r => r.id)).toEqual(['r1']);
      expect(await store.backbone.records('c1', 'file-7', { at: T(5), id: '' })).toEqual([]);
      // Sizes past 2 GB, the default ceiling of 1 GB and more: BIGINT on Postgres.
      expect(await store.backbone.putRecord('c1', rec('big', 3 * 2 ** 30, 'file-9'), 5 * 2 ** 30, 'shared')).toBe('ok');
      expect((await store.backbone.memberOf('ana', 'c1'))?.clinic.bytes).toBe(3 * 2 ** 30 + 1000);
      expect(await store.backbone.record('c1', 'r3')).toMatchObject({ size: 400, key_version: 1 });
      expect(await store.backbone.record('c2', 'r3')).toBeNull();
      await store.backbone.log({ id: 'l1', clinic_id: 'c1', member_id: 'm-ana', action: 'read', target_id: null, file_id: 'file-7', record_id: 'r1', at: T(6) });
      await store.backbone.log({ id: 'l2', clinic_id: 'c1', member_id: 'm-ana', action: 'write', target_id: null, file_id: 'file-8', record_id: 'r3', at: T(7) });
      expect((await store.backbone.logOf('c1', null, 10)).map(l => l.id)).toEqual(['l2', 'l1']);
      expect((await store.backbone.logOf('c1', { at: T(7), id: '' }, 10)).map(l => l.id)).toEqual(['l1']);
      // Two lines of the same millisecond at a page's edge: the next page, from the last line's time and id, has the other.
      await store.backbone.log({ id: 'l3', clinic_id: 'c1', member_id: 'm-ana', action: 'read', target_id: null, file_id: 'file-7', record_id: 'r1', at: T(8) });
      await store.backbone.log({ id: 'l4', clinic_id: 'c1', member_id: 'm-ana', action: 'read', target_id: null, file_id: 'file-8', record_id: 'r3', at: T(8) });
      expect((await store.backbone.logOf('c1', null, 1)).map(l => l.id)).toEqual(['l4']);
      expect((await store.backbone.logOf('c1', { at: T(8), id: 'l4' }, 2)).map(l => l.id)).toEqual(['l3', 'l2']);
    });

    it('keeps care files to their care team, marks them stale when someone who held a key leaves, and gives an ask once', async () => {
      await clinic();
      for (const [code, who, role, mid] of [['h1', 'bogdan', 'doctor', 'm-bog'], ['h2', 'carmen', 'admin', 'm-car'], ['h3', 'dan', 'desk', 'm-dan']] as const) {
        await store.backbone.invite('c1', { code_hash: code, role, created_by: 'm-ana', expires_at: T(60), created_at: T(2) });
        await store.backbone.accept(who, code, { id: mid, public_key: `pk-${who}`, start_mark: 'sm', key_slot: 'slot' }, T(3));
      }
      const care = { file_id: 'care-1', created_by: 'm-dan', care_team: ['m-bog'], keys: [{ member_id: 'm-bog', public_key: 'pk-bogdan', wrapped: 'f1-bog' }, { member_id: 'm-ana', public_key: 'pk-ana', wrapped: 'f1-ana' }, { member_id: 'm-car', public_key: 'pk-carmen', wrapped: 'f1-car' }], recovery_wrapped: 'f1-r' };
      expect(await store.backbone.createCareFile('c1', care, T(4))).toBe(true);
      expect(await store.backbone.createCareFile('c1', care, T(4))).toBe(false);
      await store.backbone.putRecord('c1', rec('r1', 10, 'desk-1'), 1000, 'shared');
      expect(await store.backbone.file('c1', 'care-1')).toMatchObject({ kind: 'care', key_version: 1, stale: false, created_by: 'm-dan' });
      expect(await store.backbone.file('c1', 'desk-1')).toMatchObject({ kind: 'shared' });
      // A record sent as for a shared file never lands in a care file of that id, and nothing is counted.
      expect(await store.backbone.putRecord('c1', rec('r2', 10, 'care-1'), 1000, 'shared')).toBe('kind');
      expect(await store.backbone.records('c1', 'care-1', null)).toEqual([]);
      expect(await store.backbone.putRecord('c1', rec('r3', 10, 'care-1'), 1000, 'care')).toBe('ok');
      // A state replaces the current one only from it: the loser keeps nothing and is not counted; the one replaced stays as history.
      const held = async () => (await store.backbone.clinicsOf('ana')).find(x => x.clinic.id === 'c1')!.clinic.bytes;
      expect(await store.backbone.putRecord('c1', rec('s1', 10, 'care-1'), 1000, 'care', { replaces: null })).toBe('ok');
      const bytes = await held();
      expect(await store.backbone.putRecord('c1', rec('s2', 10, 'care-1'), 1000, 'care', { replaces: null })).toBe('changed');
      expect(await held()).toBe(bytes);
      expect(await store.backbone.putRecord('c1', rec('s3', 10, 'care-1'), 1000, 'care', { replaces: 's1' })).toBe('ok');
      expect((await store.backbone.stateOf('c1', 'care-1'))?.id).toBe('s3');
      expect((await store.backbone.states('c1', 'care-1', null)).map(r => r.id).sort()).toEqual(['s1', 's3']);
      expect((await store.backbone.records('c1', 'care-1', null)).map(r => r.id)).toEqual(['r3']);
      expect(await store.backbone.stateOf('c1', 'desk-1')).toBeNull();
      const names = async (memberId: string, allCare = false) => (await store.backbone.files('c1', { memberId, allCare, now: T(5) }, 10, null)).map(f => f.file_id);
      expect(await names('m-dan')).toEqual(['desk-1']);
      expect(await names('m-bog')).toEqual(['care-1', 'desk-1']);
      expect((await store.backbone.files('c1', { memberId: 'm-bog', allCare: false, now: T(5) }, 10, null))[0]).toMatchObject({ records: 1, state_id: 's3' });
      expect(await names('m-car', true)).toEqual(['care-1', 'desk-1']);
      expect(await store.backbone.fileKeysOf('c1', 'care-1', 'recovery')).toEqual([{ version: 1, wrapped: 'f1-r' }]);
      // The desk asks once; it is given until a time, once, with the key sealed to it; it reads till then and lists the file.
      const a = await store.backbone.ask({ id: 'a1', clinic_id: 'c1', file_id: 'care-1', member_id: 'm-dan', created_at: T(5) });
      expect((await store.backbone.ask({ id: 'a2', clinic_id: 'c1', file_id: 'care-1', member_id: 'm-dan', created_at: T(5) })).id).toBe(a.id);
      expect((await store.backbone.asksFor('c1', 'm-bog', T(6))).waiting.map(x => x.id)).toEqual(['a1']);
      expect((await store.backbone.asksFor('c1', 'm-dan', T(6))).waiting).toEqual([]);
      // Given to a key pair the one who asked no longer has: refused, and the ask still waits for the right one.
      expect(await store.backbone.decide('c1', 'a1', { state: 'given', by: 'm-bog', until: T(30), public_key: 'pk-old', keys: [{ version: 1, wrapped: 'f1-old' }] }, T(6))).toBe('changed');
      expect((await store.backbone.askById('c1', 'a1'))?.state).toBe('waiting');
      expect(await store.backbone.decide('c1', 'a1', { state: 'given', by: 'm-bog', until: T(30), public_key: 'pk-dan', keys: [{ version: 1, wrapped: 'f1-dan' }] }, T(6))).toBe(true);
      expect(await store.backbone.decide('c1', 'a1', { state: 'declined', by: 'm-bog', until: null, keys: [] }, T(6))).toBe(false);
      expect(await store.backbone.grantUntil('c1', 'care-1', 'm-dan', T(10))).toBe(T(30));
      expect(await store.backbone.grantUntil('c1', 'care-1', 'm-dan', T(31))).toBeNull();
      expect(await names('m-dan')).toEqual(['care-1', 'desk-1']);
      // An ask nobody answered in a day lapses: asking again makes a new one, and what an earlier given ask left sealed to the member goes.
      expect((await store.backbone.ask({ id: 'a3', clinic_id: 'c1', file_id: 'care-1', member_id: 'm-dan', created_at: T(40) })).id).toBe('a3');
      expect(await store.backbone.fileKeysOf('c1', 'care-1', 'm-dan')).toEqual([]);
      expect((await store.backbone.ask({ id: 'a4', clinic_id: 'c1', file_id: 'care-1', member_id: 'm-dan', created_at: new Date(Date.parse(T(40)) + 2 * 86_400_000).toISOString() })).id).toBe('a4');
      expect((await store.backbone.askById('c1', 'a3'))?.state).toBe('lapsed');
      // Owner and admins off it by the owner's choice: their keys go, the file is stale; a new version only as the next number, once.
      expect(await store.backbone.setAccess('c1', 'care_team', T(7))).toBe('ok');
      expect(await store.backbone.fileKeysOf('c1', 'care-1', 'm-car')).toEqual([]);
      expect(await store.backbone.holders('c1', 'care-1', 1)).toEqual(['m-bog']);
      expect(await store.backbone.file('c1', 'care-1')).toMatchObject({ stale: true });
      expect(await store.backbone.rotateFile('c1', 'care-1', 3, LINK, [{ member_id: 'm-bog', public_key: 'pk-bogdan', wrapped: 'f2' }], 'f2-r')).toBe('stale');
      expect(await store.backbone.rotateFile('c1', 'care-1', 2, LINK, [{ member_id: 'm-bog', public_key: 'pk-bogdan', wrapped: 'f2' }], 'f2-r')).toBe('ok');
      expect(await store.backbone.rotateFile('c1', 'care-1', 2, LINK, [{ member_id: 'm-bog', public_key: 'pk-bogdan', wrapped: 'f2b' }], 'f2-r')).toBe('stale');
      expect(await store.backbone.file('c1', 'care-1')).toMatchObject({ key_version: 2, stale: false });
      expect(await store.backbone.fileKeysOf('c1', 'care-1', 'm-bog')).toEqual([{ version: 1, wrapped: 'f1-bog' }, { version: 2, wrapped: 'f2', link: LINK }]);
      expect(await store.backbone.fileRecoveryOf('c1', 'care-1')).toEqual([{ version: 1, wrapped: 'f1-r', recovery_set: 1 }, { version: 2, wrapped: 'f2-r', recovery_set: 1, link: LINK }]);
      expect(await store.backbone.rotateFile('c1', 'care-1', 3, LINK, [{ member_id: 'm-bog', public_key: 'pk-old', wrapped: 'f3' }], 'f3-r')).toBe('changed');
      // A key already sealed is never replaced; a version that does not exist is not taken.
      expect(await store.backbone.giveFileKeys('c1', 'care-1', { member_id: 'm-bog', public_key: 'pk-bogdan' }, [{ version: 2, wrapped: 'other' }, { version: 3, wrapped: 'x' }])).toBe(0);
      await store.backbone.addToCare('c1', 'care-1', 'm-ana', 'm-bog', T(8));
      expect(await store.backbone.giveFileKeys('c1', 'care-1', { member_id: 'm-ana', public_key: 'pk-ana' }, [{ version: 1, wrapped: 'a1' }, { version: 2, wrapped: 'a2' }].slice(1))).toBe(1);
      // The latest alone is not enough to check it with: she counts as holding the file once she has every version.
      expect(await store.backbone.holders('c1', 'care-1', 2)).toEqual(['m-bog']);
      expect(await store.backbone.giveFileKeys('c1', 'care-1', { member_id: 'm-ana', public_key: 'pk-ana' }, [{ version: 1, wrapped: 'a1' }, { version: 2, wrapped: 'a2' }])).toBe(1);
      expect((await store.backbone.holders('c1', 'care-1', 2)).sort()).toEqual(['m-ana', 'm-bog']);
      expect(await store.backbone.careTeam('c1', 'care-1')).toEqual(['m-bog', 'm-ana']);
      await store.backbone.removeFromCare('c1', 'care-1', 'm-ana');
      expect(await store.backbone.file('c1', 'care-1')).toMatchObject({ stale: true });
      // The owner's recovery on a new device: the care files' keys sealed to the lost key pair go, to be sealed again.
      await store.backbone.addToCare('c1', 'care-1', 'm-ana', 'm-bog', T(8));
      await store.backbone.giveFileKeys('c1', 'care-1', { member_id: 'm-ana', public_key: 'pk-ana' }, [{ version: 1, wrapped: 'a1' }, { version: 2, wrapped: 'a2' }]);
      expect(await store.backbone.rekey('c1', 'm-ana', { public_key: 'pk-new', start_mark: 'sm2', key_slot: 'slot', wrapped: [{ version: 1, wrapped: 'k' }], files: [] }, true)).toBe('ok');
      expect(await store.backbone.fileKeysOf('c1', 'care-1', 'm-ana')).toEqual([]);
      await store.backbone.removeFromCare('c1', 'care-1', 'm-ana');
            // The doctor removed from the clinic: off the care team, their keys gone.
      await store.backbone.rotateFile('c1', 'care-1', 3, LINK, [{ member_id: 'm-bog', public_key: 'pk-bogdan', wrapped: 'f3' }], 'f3-r');
      expect(await store.backbone.remove('c1', 'm-bog', T(9))).toBe(true);
      expect(await store.backbone.careTeam('c1', 'care-1')).toEqual([]);
      expect(await store.backbone.file('c1', 'care-1')).toMatchObject({ key_version: 3, stale: true });
      expect(await store.backbone.fileKeysOf('c1', 'care-1', 'm-bog')).toEqual([]);
      await store.backbone.deleteClinic('c1');
      expect(await store.backbone.file('c1', 'care-1')).toBeNull();
    });

    it('passes a deleted owner’s clinic to an admin first, and gives back one with nobody else', async () => {
      await clinic();
      await store.backbone.createClinic('ana', { id: 'c2', app_id: 'app-1', name: 'Alone', recovery_key: 'rk2', access: 'care_team_and_admins', recovery_wrapped: 'r', recovery_mark: 'rm1', member: { id: 'm-ana2', public_key: 'p', wrapped: 'w', start_mark: 'sm', key_slot: 'slot' } }, T(1));
      for (const [code, who, role, mid] of [['h1', 'bogdan', 'doctor', 'm-bog'], ['h2', 'carmen', 'admin', 'm-car']] as const) {
        await store.backbone.invite('c1', { code_hash: code, role, created_by: 'm-ana', expires_at: T(60), created_at: T(2) });
        await store.backbone.accept(who, code, { id: mid, public_key: `pk-${who}`, start_mark: 'sm', key_slot: 'slot' }, T(3));
      }
      // A set-up that stopped before the clinic had its owner is finished when the same one is sent again; one that is whole is not made twice.
      const half = { id: 'c4', app_id: 'app-1', name: 'Half', recovery_key: 'rk4', access: 'care_team' as const, recovery_wrapped: 'r', recovery_mark: 'rm', member: { id: 'm-dan4', public_key: 'p', wrapped: 'w', start_mark: 'sm', key_slot: 'slot' } };
      await expect(store.backbone.createClinic('dan', { ...half, member: { ...half.member, public_key: null as unknown as string } }, T(1))).rejects.toThrow();
      expect(await store.backbone.createClinic('dan', half, T(1))).toBe(true);
      expect((await store.backbone.memberOf('dan', 'c4'))?.member.role).toBe('owner');
      expect(await store.backbone.createClinic('dan', half, T(1))).toBe(false);
      // The admin holds the latest version alone, the doctor both: the clinic goes to who can check the key and give it on.
      await store.backbone.createClinic('ana', { id: 'c3', app_id: 'app-1', name: 'Two versions', recovery_key: 'rk3', access: 'care_team_and_admins', recovery_wrapped: 'r', recovery_mark: 'rm1', member: { id: 'm-ana3', public_key: 'p', wrapped: 'w', start_mark: 'sm', key_slot: 'slot' } }, T(1));
      for (const [code, who, role, mid] of [['h4', 'bogdan', 'doctor', 'm-bog3'], ['h5', 'carmen', 'admin', 'm-car3']] as const) {
        await store.backbone.invite('c3', { code_hash: code, role, created_by: 'm-ana3', expires_at: T(60), created_at: T(2) });
        await store.backbone.accept(who, code, { id: mid, public_key: `pk-${who}`, start_mark: 'sm', key_slot: 'slot' }, T(3));
      }
      expect(await store.backbone.rotate('c3', 2, LINK, [['m-ana3', 'p'], ['m-bog3', 'pk-bogdan'], ['m-car3', 'pk-carmen']].map(([member_id, public_key]) => ({ member_id: member_id!, public_key: public_key!, wrapped: 'k2' })), 'r2', T(4))).toBe('ok');
      expect(await store.backbone.giveKey('c3', 1, { member_id: 'm-bog3', public_key: 'pk-bogdan', wrapped: 'k1' })).toBe(true);
      await store.backbone.putRecord('c2', { ...rec('r9', 10), clinic_id: 'c2', created_by: 'm-ana2' }, 1000, 'shared');
      expect(await store.backbone.handOver('ana', T(8))).toEqual({
        passed: expect.arrayContaining([{ clinic_id: 'c1', from: 'm-ana', to: 'm-car', role: 'admin' }, { clinic_id: 'c3', from: 'm-ana3', to: 'm-bog3', role: 'doctor' }]), alone: ['c2'],
        memberships: expect.arrayContaining([{ clinic_id: 'c1', member_id: 'm-ana' }, { clinic_id: 'c3', member_id: 'm-ana3' }]),
      });
      expect((await store.backbone.memberOf('carmen', 'c1'))).toMatchObject({ clinic: { person_id: 'carmen' }, member: { role: 'owner' } });
      expect(await store.backbone.deleteClinic('c2')).toEqual(['r9']);
      await store.clinicPeople.erase('ana');
      expect(await store.clinicPeople.byId('ana')).toBeNull();
      expect(await store.backbone.memberOf('ana', 'c1')).toBeNull();
      expect((await store.backbone.members('c1')).map(m => m.person_id).sort()).toEqual(['bogdan', 'carmen']);
      // With everyone else out, the clinic still passes to one of them, who must prove the printed key: its records do not go with one person.
      await store.backbone.suspend('bogdan');
      expect((await store.backbone.handOver('carmen', T(9))).passed).toContainEqual({ clinic_id: 'c1', from: 'm-car', to: 'm-bog', role: 'doctor' });
      expect((await store.backbone.members('c1')).find(m => m.id === 'm-bog')).toMatchObject({ role: 'owner', state: 'suspended' });
    });
  });
}
