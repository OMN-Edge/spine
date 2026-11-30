import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createAccountsStore } from '../store/index.js';
import type { AccountsStore } from '../store/types.js';
import { usePool } from '../store/postgres/pool.js';
import { openPglite } from '../testing/pglite-pool.js';

/**
 * The operator's side and a person's requests for help, as both engines keep them (SECURITY.md M-57, M-58): jobs, the log, the support key, one open request
 * an account, a closed one opened by the person's next words, the desk's lists, and what the person removes.
 */
const T = (m: number) => new Date(Date.UTC(2026, 10, 30, 8, m)).toISOString();
const user = (id: string, email: string) => ({ id, email, passwordHash: 'x', createdAt: T(0), verifiedAt: T(0), consent: undefined });
const request = (id: string) => ({ id, key_id: 'k1', wrapped_user: 'wu', wrapped_support: 'ws', context: 'ctx', opened_at: T(1) });

for (const engine of ['sqlite', 'postgres'] as const) {
  describe(`the operator's side and requests for help: ${engine}`, () => {
    let store: AccountsStore;
    beforeEach(async () => {
      if (engine === 'postgres') usePool(openPglite);
      store = createAccountsStore({ adapter: engine, location: engine === 'postgres' ? 'postgres://pglite/support' : ':memory:' });
      await store.users.create(user('maria', 'maria@example.com'));
      await store.users.create(user('ana', 'ana@example.com'));
      await store.users.create(user('ion', 'ion@example.com'));
    });
    afterEach(async () => { await store.close(); if (engine === 'postgres') usePool(null); });

    it('keeps a person’s jobs and notice hours apart, and forgets them with the account', async () => {
      await store.staff.setNotices('ana', { days: '1111100', from: 480, to: 1140, mode: 'hourly' }, T(0));
      await store.staff.put('ana', { support: true, billing: 'look', marketing: 'off' }, 'admin', T(1));
      expect(await store.staff.get('ana')).toMatchObject({ support: true, billing: 'look', marketing: 'off', notice_days: '1111100', notice_from: 480, notice_to: 1140, notice_mode: 'hourly' });
      // The morning mail is claimed once for a day; the daytime one once in its gap.
      expect(await store.staff.claimMorning('ana', '2026-11-30')).toBe(true);
      expect(await store.staff.claimMorning('ana', '2026-11-30')).toBe(false);
      expect(await store.staff.claimNotice('ana', T(10), T(0))).toBe(true);
      expect(await store.staff.claimNotice('ana', T(12), T(0))).toBe(false);
      expect(await store.staff.claimNotice('ana', T(30), T(15))).toBe(true);
      await store.users.delete('ana');
      expect(await store.staff.get('ana')).toBeNull();
    });

    it('makes one support key at a time and keeps the retired one', async () => {
      expect(await store.staff.makeSupportKey({ id: 'k1', public_key: 'p1', made_by: 'ana', made_at: T(1) }, null)).toBe(true);
      expect(await store.staff.makeSupportKey({ id: 'k2', public_key: 'p2', made_by: 'ana', made_at: T(2) }, null)).toBe(false);
      expect(await store.staff.makeSupportKey({ id: 'k2', public_key: 'p2', made_by: 'ana', made_at: T(2) }, 'k1')).toBe(true);
      expect((await store.staff.supportKey())?.id).toBe('k2');
      expect((await store.staff.supportKeys()).map(k => [k.id, !!k.retired_at])).toEqual([['k1', true], ['k2', false]]);
      await store.staff.putHolder({ key_id: 'k2', user_id: 'ion', sealed: null, boxed: 'b', given_by: 'ana', given_at: T(3) });
      expect((await store.staff.heldBy('ion')).map(h => h.boxed)).toEqual(['b']);
      await store.staff.removeHolder('ion');
      expect(await store.staff.holders('k2')).toEqual([]);
    });

    it('logs who did what, newest first, and prunes the old', async () => {
      await store.staff.log({ at: T(1), actor_id: 'admin', subject_id: 'ana', kind: 'job_given', detail: '{"support":true}' });
      await store.staff.log({ at: T(2), actor_id: 'maria', subject_id: 'maria', kind: 'support_deleted', detail: null });
      expect((await store.staff.logPage(10)).map(l => l.kind)).toEqual(['support_deleted', 'job_given']);
      expect(await store.staff.pruneLog(T(2))).toBe(1);
      expect(await store.staff.logCount()).toBe(1);
    });

    it('opens one request at a time, answers, closes, and opens a closed one at the person’s next words', async () => {
      expect(await store.support.open('maria', request('r1'), 'sealed-1')).toBe('ok');
      expect(await store.support.open('maria', request('r2'), 'sealed-2')).toBe('open_exists');
      expect(await store.support.counts()).toMatchObject({ waiting: 1, oldest_waiting_at: T(1) });
      expect(await store.support.addFromSupport('r1', 'ana', 'text', 'sealed-3', T(5))).toBe(2);
      expect(await store.support.get('maria', 'r1')).toMatchObject({ state: 'answered', answered_by: 'ana', last_from: 'support' });
      // Asking for the records is a message of its own kind, and leaves the request as it was.
      expect(await store.support.addFromSupport('r1', 'ana', 'records_ask', 'sealed-ask', T(6))).toBe(3);
      expect((await store.support.get('maria', 'r1'))?.last_at).toBe(T(5));
      expect(await store.support.close('r1', 'ana', T(7))).toBe(true);
      expect(await store.support.close('r1', 'ana', T(7))).toBe(false);
      expect(await store.support.addFromSupport('r1', 'ana', 'text', 'late', T(8))).toBeNull();
      expect(await store.support.addFromPerson('maria', 'r1', 'text', 'sealed-4', T(9))).toBe(4);
      expect(await store.support.get('maria', 'r1')).toMatchObject({ state: 'waiting', closed_at: null });
      expect((await store.support.messages('maria', 'r1')).map(m => [m.seq, m.author, m.kind])).toEqual([[1, 'person', 'text'], [2, 'support', 'text'], [3, 'support', 'records_ask'], [4, 'person', 'text']]);
      expect(await store.support.writtenSince('maria', T(0))).toBe(2);
      // Another account sees none of it.
      expect(await store.support.get('ion', 'r1')).toBeNull();
      expect(await store.support.messages('ion', 'r1')).toEqual([]);
      expect(await store.support.addFromPerson('ion', 'r1', 'text', 'x', T(10))).toBeNull();
      expect(await store.support.remove('ion', 'r1')).toBeNull();
    });

    it('gives the desk the waiting oldest first, one account’s whole thread, and the person alone removes a request', async () => {
      await store.support.open('maria', request('r1'), 'm1');
      await store.support.open('ion', { ...request('r2'), opened_at: T(0) }, 'i1');
      expect((await store.support.deskList('waiting', 10)).map(r => r.id)).toEqual(['r2', 'r1']);
      await store.support.close('r1', 'ana', T(3));
      await store.support.open('maria', { ...request('r3'), opened_at: T(4) }, 'm2');
      expect((await store.support.deskOf('maria')).map(r => [r.id, r.messages.length])).toEqual([['r1', 1], ['r3', 1]]);
      expect(await store.support.reopen('r1', T(5))).toBe(true);
      expect((await store.support.remove('maria', 'r1'))?.id).toBe('r1');
      expect(await store.support.request('r1')).toBeNull();
      expect((await store.support.deskOf('maria')).map(r => r.id)).toEqual(['r3']);
    });

    it('prunes requests closed long ago, and the account takes its requests with it', async () => {
      await store.support.open('maria', request('r1'), 'm1');
      await store.support.close('r1', 'ana', T(2));
      await store.support.open('ion', request('r2'), 'i1');
      expect(await store.support.prune(T(3))).toBe(1);
      expect(await store.support.request('r1')).toBeNull();
      await store.users.delete('ion');
      expect(await store.support.request('r2')).toBeNull();
    });
  });
}
