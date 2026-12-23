import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createAccountsStore } from '../store/index.js';
import type { AccountsStore, PracticeFields } from '../store/types.js';
import { usePool } from '../store/postgres/pool.js';
import { openPglite } from '../testing/pglite-pool.js';
import { PRACTICE_ERASE, practiceSchema, UNSERVED_APPS } from '../store/practice-schema.js';

/**
 * Doctors on Spine as both engines keep them (SECURITY.md M-60): a practice and its review, a connection only to an open practice and either
 * side ending it, one ask for each link with a "never" that is told as "asked", a grant only of the patient's own live share to a practice
 * they are connected with, sealed messages with a daily bound, and an account's deletion taking both sides away. The names are invented.
 */
const T = (m: number) => new Date(Date.UTC(2026, 11, 9, 8, m)).toISOString();
const user = (id: string) => ({ id, email: `${id}@example.com`, passwordHash: 'x', createdAt: T(0), verifiedAt: T(0), consent: undefined });
const fields: PracticeFields = { title: 'Dr.', name: 'Ioana Mureșan', practises: 'Dentist', about: '', languages: ['ro', 'en'], hours: 'Weekdays', places: ['Clinica Albastră, Cluj-Napoca'], photo: null };

for (const engine of ['sqlite', 'postgres'] as const) {
  describe(`doctors on Spine: ${engine}`, () => {
    let store: AccountsStore;
    beforeEach(async () => {
      if (engine === 'postgres') usePool(openPglite);
      store = createAccountsStore({ adapter: engine, location: engine === 'postgres' ? 'postgres://pglite/practices' : ':memory:' });
      for (const id of ['ioana', 'sofia', 'radu', 'staff']) await store.users.create(user(id));
    });
    afterEach(async () => { await store.close(); if (engine === 'postgres') usePool(null); });

    const open = async () => {
      await store.practices.save('ioana', fields, 'abc123def4', T(1));
      await store.practices.setRegister('ioana', { body: 'cmsr', number: '40172236', link: null, found: null }, T(2));
      await store.practices.decide('ioana', 'open', null, 'staff', T(2));
    };

    it('keeps a practice, waits for a person to look at it, and finds it by its address', async () => {
      const p = await store.practices.save('ioana', fields, 'abc123def4', T(1));
      expect(p).toMatchObject({ state: 'draft', slug: 'abc123def4', languages: ['ro', 'en'], places: ['Clinica Albastră, Cluj-Napoca'] });
      // Saving again keeps the slug it was given first.
      expect((await store.practices.save('ioana', { ...fields, hours: 'Mondays' }, 'zzzzzzzzzz', T(2))).slug).toBe('abc123def4');
      await store.practices.setRegister('ioana', { body: 'cmr', number: '', link: 'https://regmed.cmr.ro/x', found: null }, T(3));
      expect((await store.practices.waiting()).map(w => w.user_id)).toEqual(['ioana']);
      expect(await store.practices.decide('ioana', 'declined', 'The address opens no certificate.', 'staff', T(4))).toBe(true);
      expect(await store.practices.decide('ioana', 'open', null, 'staff', T(5))).toBe(false);
      expect(await store.practices.mine('ioana')).toMatchObject({ state: 'declined', review_note: 'The address opens no certificate.', reviewed_by: 'staff' });
      // Trying again waits for a person, whatever the lookup says: no practice opens by itself.
      await store.practices.setRegister('ioana', { body: 'cmsr', number: '40172236', link: null, found: '{"status":"activ"}' }, T(6));
      expect(await store.practices.bySlug('abc123def4')).toMatchObject({ state: 'review', register_number: '40172236' });
      expect(await store.practices.decide('ioana', 'open', null, 'staff', T(7))).toBe(true);
      expect(await store.practices.bySlug('abc123def4')).toMatchObject({ state: 'open', review_note: null });
      expect(await store.practices.bySlug('nope')).toBeNull();
    });

    it('connects a patient, lets either side end it, and lets the patient open again only what the patient ended', async () => {
      await open();
      const l = await store.practices.connect('sofia', 'ioana', 'code', 'l1', T(3));
      expect(l).toMatchObject({ id: 'l1', state: 'open', via: 'code' });
      expect((await store.practices.patientsOf('ioana')).map(x => x.user_id)).toEqual(['sofia']);
      expect(await store.practices.link('radu', 'l1')).toBeNull();
      expect(await store.practices.end('sofia', 'l1', T(4))).toBe(true);
      expect((await store.practices.link('ioana', 'l1'))?.state).toBe('ended');
      expect((await store.practices.connect('sofia', 'ioana', 'profile', 'l2', T(5)))).toMatchObject({ id: 'l1', state: 'open', via: 'profile' });
      // One the doctor ended stays ended when the patient connects again.
      expect(await store.practices.end('ioana', 'l1', T(6))).toBe(true);
      expect((await store.practices.connect('sofia', 'ioana', 'code', 'l3', T(7)))).toMatchObject({ id: 'l1', state: 'ended', ended_by: 'ioana' });
      await store.practices.connect('sofia', 'ioana', 'code', 'l1', T(5));
      await store.practices.pin('sofia', 'l1', 'pin-of-ioana');
      await store.practices.pin('ioana', 'l1', 'pin-of-sofia');
      expect(await store.practices.link('ioana', 'l1')).toMatchObject({ patient_pin: 'pin-of-ioana', doctor_pin: 'pin-of-sofia' });
    });

    it('takes one ask for each link and tells a doctor a "never" as an ask still waiting', async () => {
      await open();
      expect(await store.practices.ask('ioana', 'sofia', 'share-1', 'I read the X-ray.', 'a1', T(3))).toBe('ok');
      expect(await store.practices.ask('ioana', 'sofia', 'share-1', 'again', 'a2', T(4))).toBe('asked');
      expect((await store.practices.asksTo('sofia')).map(a => a.id)).toEqual(['a1']);
      expect(await store.practices.answer('radu', 'a1', 'yes', T(5))).toBeNull();
      expect(await store.practices.answer('sofia', 'a1', 'never', T(5))).toMatchObject({ state: 'never' });
      // A later ask from another link of the same patient is kept as "never" and never shown to her.
      expect(await store.practices.ask('ioana', 'sofia', 'share-2', 'please', 'a3', T(6))).toBe('ok');
      expect(await store.practices.asksTo('sofia')).toEqual([]);
    });

    it('addresses only the patient’s own live share, to a practice they are connected with, and drops it when the share ends', async () => {
      await open();
      await store.shared.put('sofia', { id: 'share-1', expiresAt: T(120), requireApproval: true, size: 10, blobs: 0, blobBytes: 0 }, T(2));
      await store.shared.put('radu', { id: 'share-r', expiresAt: T(120), requireApproval: true, size: 10, blobs: 0, blobBytes: 0 }, T(2));
      const g = { share_id: 'share-1', practice_user_id: 'ioana', wrapped_key: 'sealed', ends_at: T(120), created_at: T(3) };
      // Not connected yet: refused.
      expect(await store.practices.grant('sofia', g)).toBe(false);
      await store.practices.connect('sofia', 'ioana', 'code', 'l1', T(3));
      expect(await store.practices.grant('sofia', g)).toBe(true);
      // Someone else's share cannot be addressed by her.
      expect(await store.practices.grant('sofia', { ...g, share_id: 'share-r' })).toBe(false);
      expect((await store.practices.grantsTo('ioana', T(10))).map(x => x.share_id)).toEqual(['share-1']);
      expect(await store.practices.grantsTo('ioana', T(121))).toEqual([]);
      await store.practices.end('sofia', 'l1', T(11));
      expect(await store.practices.grantsTo('ioana', T(12))).toEqual([]);
    });

    for (const ending of ['declined as a fraud', 'its account deleted'] as const) {
      it(`ends the links patients shared with a practice ${ending}, and only those`, async () => {
        await open();
        // Radu is a practice too, and Sofia shares with both; a third link of hers is addressed to nobody.
        await store.practices.save('radu', { ...fields, name: 'Radu Ionescu' }, 'radu00000a', T(1));
        await store.practices.setRegister('radu', { body: 'cmsr', number: '40990001', link: null, found: null }, T(2));
        await store.practices.decide('radu', 'open', null, 'staff', T(2));
        for (const id of ['share-i', 'share-r', 'share-n']) await store.shared.put('sofia', { id, expiresAt: T(120), requireApproval: true, size: 10, blobs: 0, blobBytes: 0 }, T(2));
        await store.practices.connect('sofia', 'ioana', 'code', 'l1', T(3));
        await store.practices.connect('sofia', 'radu', 'code', 'l2', T(3));
        expect(await store.practices.grant('sofia', { share_id: 'share-i', practice_user_id: 'ioana', wrapped_key: 'sealed', ends_at: T(120), created_at: T(3) })).toBe(true);
        expect(await store.practices.grant('sofia', { share_id: 'share-r', practice_user_id: 'radu', wrapped_key: 'sealed', ends_at: T(120), created_at: T(3) })).toBe(true);
        // A visitor of each addressed link was let in, with the link's key sealed to their browser.
        const visitors: Record<string, string> = {};
        for (const id of ['share-i', 'share-r']) {
          visitors[id] = `request-${id}`;
          await store.shared.createRequest(id, { id: visitors[id], visitorKey: `visitor-key-${id}`, note: null, country: null, requestedAt: T(3) }, 10);
          expect(await store.shared.decide('sofia', visitors[id], 'approved', `wrapped-${id}`, T(3))).toBe(true);
        }
        if (ending === 'declined as a fraud') {
          expect(await store.practices.declineAsFraud('ioana', { note: 'Someone else’s certificate.', email: null, profile: '{}', certificateKey: null, certificateType: null }, 'staff', T(4))).toBe(true);
        } else {
          await store.users.delete('ioana');
        }
        // Her device is shown no grant to end any more: the server ended the link itself, and it no longer opens.
        expect((await store.practices.grantsBy('sofia', T(5))).map(x => x.share_id)).toEqual(['share-r']);
        expect((await store.shared.get('share-i'))?.revokedAt).toBeTruthy();
        expect(await store.shared.ownerOf('share-i')).toBeNull();
        expect((await store.shared.getRequest('share-i', visitors['share-i']))?.wrappedKey).toBeNull();
        expect((await store.shared.getRequest('share-r', visitors['share-r']))?.wrappedKey).toBe('wrapped-share-r');
        // What she shared with another doctor, and what she shared with nobody, stay open.
        for (const id of ['share-r', 'share-n']) {
          expect((await store.shared.get(id))?.revokedAt).toBeNull();
          expect(await store.shared.ownerOf(id)).toBe('sofia');
        }
        expect((await store.practices.grantsTo('radu', T(5))).map(x => x.share_id)).toEqual(['share-r']);
      });
    }

    it('keeps sealed messages in order for the two sides only, with a daily bound', async () => {
      await open();
      await store.practices.connect('sofia', 'ioana', 'code', 'l1', T(3));
      expect(await store.practices.post('sofia', 'l1', 'sealed-1', T(4), 2)).toBe(1);
      expect(await store.practices.post('ioana', 'l1', 'sealed-2', T(5), 2)).toBe(2);
      expect(await store.practices.post('radu', 'l1', 'sealed-x', T(6), 2)).toBeNull();
      expect(await store.practices.post('sofia', 'l1', 'sealed-3', T(6), 2)).toBe(3);
      expect(await store.practices.post('sofia', 'l1', 'sealed-4', T(7), 2)).toBe('too_many');
      expect((await store.practices.messages('ioana', 'l1', 1)).map(m => [m.seq, m.user_id, m.body])).toEqual([[2, 'ioana', 'sealed-2'], [3, 'sofia', 'sealed-3']]);
      expect(await store.practices.messages('radu', 'l1', 0)).toEqual([]);
      expect(await store.practices.link('ioana', 'l1')).toMatchObject({ last_from: 'sofia', last_at: T(6) });
      await store.practices.end('ioana', 'l1', T(8));
      expect(await store.practices.post('sofia', 'l1', 'sealed-5', T(9), 9)).toBeNull();
    });

    it('keeps a clinic’s deliveries within the inbox’s bounds, for its token only, and the replies until the clinic takes them', async () => {
      await store.inboxes.create('sofia', { id: 'in-1', label: 'Clinica Albastră', profile_id: 'p-1', public_key: 'pk', sealed_private_key: 'sk', token_hash: 'th-1', created_at: T(1) });
      expect(await store.inboxes.byToken('in-1', 'th-1')).toMatchObject({ user_id: 'sofia', state: 'open' });
      expect(await store.inboxes.byToken('in-1', 'th-x')).toBeNull();
      const d = (id: string, size: number) => ({ id, inbox_id: 'in-1', body: 'sealed', size, created_at: T(2) });
      expect(await store.inboxes.deliver('in-1', d('d1', 10), 2, 25, 1000)).toBe('ok');
      expect(await store.inboxes.deliver('in-1', d('d2', 20), 2, 25, 1000)).toBe('full');
      expect(await store.inboxes.deliver('in-1', d('d3', 10), 2, 25, 1000)).toBe('ok');
      expect(await store.inboxes.deliver('in-1', d('d4', 1), 2, 25, 1000)).toBe('full');
      // What waits in all of an account's inboxes is bounded too: a second inbox cannot take what would pass it.
      await store.inboxes.create('sofia', { id: 'in-2', label: 'Other', profile_id: 'p-1', public_key: 'pk', sealed_private_key: 'sk', token_hash: 'th-2', created_at: T(1) });
      expect(await store.inboxes.deliver('in-2', { ...d('e1', 15), inbox_id: 'in-2' }, 9, 99, 30)).toBe('full');
      expect(await store.inboxes.deliver('in-2', { ...d('e2', 10), inbox_id: 'in-2' }, 9, 99, 30)).toBe('ok');
      expect((await store.inboxes.list('sofia'))[0]).toMatchObject({ id: 'in-1', waiting: 2, last_at: T(2) });
      expect(await store.inboxes.deliveries('radu', 'in-1')).toEqual([]);
      expect((await store.inboxes.deliveries('sofia', 'in-1')).map(x => x.id)).toEqual(['d1', 'd3']);
      expect(await store.inboxes.take('radu', 'in-1', 'd1')).toBe(false);
      expect(await store.inboxes.take('sofia', 'in-1', 'd1')).toBe(true);
      expect(await store.inboxes.pin('sofia', 'in-1', 'pin-1')).toBe(true);
      expect(await store.inboxes.pin('sofia', 'in-1', 'pin-2')).toBe(false);
      expect(await store.inboxes.reply('radu', 'in-1', { id: 'r0', inbox_id: 'in-1', body: 'x', created_at: T(3) })).toBe(false);
      expect(await store.inboxes.reply('sofia', 'in-1', { id: 'r1', inbox_id: 'in-1', body: 'boxed', created_at: T(3) })).toBe(true);
      expect((await store.inboxes.takeReplies('in-1')).map(r => r.body)).toEqual(['boxed']);
      expect(await store.inboxes.takeReplies('in-1')).toEqual([]);
      // Ended, it takes nothing more in and what waited goes.
      expect(await store.inboxes.end('sofia', 'in-1', T(4))).toBe(true);
      expect(await store.inboxes.deliver('in-1', d('d5', 1), 9, 99, 1000)).toBe('full');
      expect(await store.inboxes.deliveries('sofia', 'in-1')).toEqual([]);
      // Starting over ends the inboxes: the records they were for are gone.
      await store.inboxes.create('sofia', { id: 'in-3', label: 'Third', profile_id: 'p-1', public_key: 'pk', sealed_private_key: 'sk', token_hash: 'th-3', created_at: T(1) });
      await store.users.wipe('sofia');
      expect(await store.inboxes.byToken('in-3', 'th-3')).toMatchObject({ state: 'ended' });
      expect(await store.inboxes.deliveries('sofia', 'in-2')).toEqual([]);
      await store.users.delete('sofia');
      expect(await store.inboxes.byToken('in-1', 'th-1')).toBeNull();
    });

    it('keeps one certificate for each account, and flags the same number or certificate on another account, even after it is deleted', async () => {
      await store.practices.save('ioana', fields, 'abc123def4', T(1));
      expect(await store.practices.setCertificate('ioana', { object_key: 'certificates/c1', content_type: 'application/pdf', size: 1200, fingerprint: 'f1', uploaded_at: T(1) })).toBeNull();
      expect(await store.practices.setCertificate('ioana', { object_key: 'certificates/c2', content_type: 'image/jpeg', size: 900, fingerprint: 'f2', uploaded_at: T(2) })).toBe('certificates/c1');
      expect(await store.practices.certificate('ioana')).toMatchObject({ object_key: 'certificates/c2', size: 900, fingerprint: 'f2' });
      await store.practices.remember('ioana', { body: 'cmsr', number: '40172236', name: 'Ioana Mureșan', fingerprint: 'f2' }, 't1', T(2));
      // The same entry again is one row, with the name brought up to date.
      await store.practices.remember('ioana', { body: 'cmsr', number: '40 172 236', name: 'Ioana Maria Mureșan', fingerprint: 'f2' }, 't2', T(3));
      // Her own rows are never a flag for her.
      expect(await store.practices.seenBefore('ioana', { body: 'cmsr', number: '40172236', fingerprint: 'f2' })).toEqual([]);
      // Another account with her number, or with her certificate, is flagged; a physician with no number matches nothing by number.
      expect((await store.practices.seenBefore('radu', { body: 'cmsr', number: '40172236', fingerprint: 'other' })).map(t => [t.user_id, t.name])).toEqual([['ioana', 'Ioana Maria Mureșan']]);
      expect((await store.practices.seenBefore('radu', { body: 'cmr', number: '', fingerprint: 'f2' })).map(t => t.id)).toEqual(['t1']);
      expect(await store.practices.seenBefore('radu', { body: 'cmr', number: '', fingerprint: 'f9' })).toEqual([]);
      // Deleting her account removes the certificate and the practice, and keeps the number, the name and the fingerprint without the account.
      await store.users.delete('ioana');
      expect(await store.practices.certificate('ioana')).toBeNull();
      expect(await store.practices.seenBefore('radu', { body: 'cmsr', number: '40172236', fingerprint: null })).toMatchObject([
        { user_id: null, account_gone: true, name: 'Ioana Maria Mureșan', fingerprint: 'f2', fraud: false, email: null, certificate_key: null },
      ]);
      // A practice that gave no certificate is written down once, however often it is written down.
      await store.practices.remember('radu', { body: 'other', number: 'R 1', name: 'Radu', fingerprint: null }, 'r1', T(4));
      await store.practices.remember('radu', { body: 'other', number: 'R 1', name: 'Radu Ionescu', fingerprint: null }, 'r2', T(5));
      expect(await store.practices.seenBefore('sofia', { body: 'other', number: 'R 1', fingerprint: null })).toMatchObject([{ id: 'r1', name: 'Radu Ionescu', fingerprint: null }]);
    });

    it('declines a fraud whatever its state, ends what it had, and keeps everything until a person deletes it', async () => {
      await open();
      await store.practices.setCertificate('ioana', { object_key: 'certificates/c1', content_type: 'image/png', size: 10, fingerprint: 'f1', uploaded_at: T(2) });
      await store.practices.remember('ioana', { body: 'cmsr', number: '40172236', name: 'Ioana Mureșan', fingerprint: 'f1' }, 't1', T(2));
      await store.practices.connect('sofia', 'ioana', 'code', 'l1', T(3));
      expect(await store.practices.declineAsFraud('ioana', { note: 'Someone else’s certificate.', email: 'ioana@example.com', profile: '{"name":"Ioana Mureșan"}', certificateKey: 'certificates/c1', certificateType: 'image/png' }, 'staff', T(4))).toBe(true);
      expect(await store.practices.mine('ioana')).toMatchObject({ state: 'declined', review_note: 'Someone else’s certificate.' });
      expect(await store.practices.declinedAsFraud('ioana')).toBe(true);
      await store.practices.setRegister('ioana', { body: 'other', number: 'X 1', link: null, found: null }, T(4));
      expect((await store.practices.mine('ioana'))?.state).toBe('declined');
      // The patient cannot connect again on her own: the practice ended it.
      expect(await store.practices.connect('sofia', 'ioana', 'code', 'l2', T(5))).toMatchObject({ state: 'ended', ended_by: 'ioana' });
      expect(await store.practices.certificateHeld('certificates/c1')).toBe(true);
      await store.users.delete('ioana');
      const [kept] = await store.practices.frauds();
      expect(kept).toMatchObject({ user_id: null, fraud: true, email: 'ioana@example.com', certificate_key: 'certificates/c1', fraud_note: 'Someone else’s certificate.' });
      // A second entry of the same account is kept with the first, listed once, and deleted with it.
      await store.practices.remember('ioana', { body: 'cmsr', number: '40172237', name: 'Ioana Mureșan', fingerprint: 'f1' }, 't9', T(3));
      expect((await store.practices.frauds()).length).toBe(1);
      expect(await store.practices.forgetFraud('nope')).toBeNull();
      expect(await store.practices.forgetFraud(kept.id)).toMatchObject({ certificate_key: 'certificates/c1' });
      expect(await store.practices.frauds()).toEqual([]);
      expect(await store.practices.certificateHeld('certificates/c1')).toBe(false);
    });

    it('keeps a clinic app for a person to look at, what people allow it, codes that are taken once, and the app when its developer’s account goes', async () => {
      const app = { name: 'Clinica Exemplu', contact: 'dev@example.com', redirect_uris: ['https://app.example.com/back'], sign_key: 'sk', box_key: 'bk' };
      await store.apps.register('radu', { ...app, id: 'app-1', secret_hash: null }, T(1));
      expect(await store.apps.byId('app-1')).toMatchObject({ state: 'review', redirect_uris: ['https://app.example.com/back'], user_id: 'radu' });
      expect((await store.apps.waiting()).map(a => a.id)).toEqual(['app-1']);
      expect(await store.apps.decide('app-1', 'open', null, 'staff', T(2))).toBe(true);
      // Changing it sends it back to a person; nobody else can change it.
      expect(await store.apps.change('sofia', 'app-1', { ...app, name: 'Taken' }, T(3))).toBe(false);
      expect(await store.apps.change('radu', 'app-1', { ...app, name: 'Clinica Exemplu Nord' }, T(3))).toBe(true);
      expect((await store.apps.byId('app-1'))?.state).toBe('review');
      await store.apps.decide('app-1', 'open', null, 'staff', T(4));
      // A change never touches the keys; replacing them is its own step, which says when, sends it back, and drops the old key file's copy.
      expect(await store.apps.keepSealedKeys('radu', 'app-1', 'sealed-file', T(4))).toBe(true);
      expect(await store.apps.keepSealedKeys('sofia', 'app-1', 'theirs', T(4))).toBe(false);
      expect(await store.apps.sealedKeys('sofia', 'app-1')).toBeNull();
      expect(await store.apps.byId('app-1')).toMatchObject({ sign_key: 'sk', has_sealed_keys: true, keys_changed_at: null });
      expect(await store.apps.replaceKeys('sofia', 'app-1', { sign_key: 'x', box_key: 'y' }, T(4))).toBe(false);
      expect(await store.apps.replaceKeys('radu', 'app-1', { sign_key: 'sk2', box_key: 'bk2' }, T(4))).toBe(true);
      expect(await store.apps.byId('app-1')).toMatchObject({ sign_key: 'sk2', box_key: 'bk2', state: 'review', keys_changed_at: T(4), has_sealed_keys: false });
      await store.apps.decide('app-1', 'open', null, 'staff', T(4));
      // A person allows it; allowing again with a new inbox gives the old one back to be ended.
      expect(await store.apps.allow('sofia', { id: 'g1', app_id: 'app-1', scopes: ['openid', 'visits'], profile_id: 'p1', inbox_id: 'in-1' }, T(5))).toBeNull();
      expect(await store.apps.allow('sofia', { id: 'g2', app_id: 'app-1', scopes: ['openid'], profile_id: 'p1', inbox_id: 'in-2' }, T(6))).toBe('in-1');
      expect(await store.apps.grantOf('sofia', 'app-1')).toMatchObject({ id: 'g1', scopes: ['openid'], inbox_id: 'in-2', state: 'open' });
      // As someone of a clinic: what they allowed as a patient stays, with its inbox and the version of the app they approved then, and the other way round.
      const asPatient = await store.apps.grantOf('sofia', 'app-1');
      expect(await store.apps.allow('sofia', { id: 'g-c', app_id: 'app-1', scopes: ['openid', 'clinic'], profile_id: null, inbox_id: null, approved_version: 99 }, T(6))).toBeNull();
      expect(await store.apps.grantOf('sofia', 'app-1')).toMatchObject({ id: 'g1', scopes: ['openid'], clinic_scopes: ['openid', 'clinic'], profile_id: 'p1', inbox_id: 'in-2', approved_version: asPatient!.approved_version });
      expect(await store.apps.allow('sofia', { id: 'g-p', app_id: 'app-1', scopes: ['openid', 'email'], profile_id: 'p1', inbox_id: 'in-2' }, T(6))).toBeNull();
      expect(await store.apps.grantOf('sofia', 'app-1')).toMatchObject({ scopes: ['openid', 'email'], clinic_scopes: ['openid', 'clinic'] });
      // A code is taken once, and not after its time.
      const code = { code_hash: 'h1', app_id: 'app-1', redirect_uri: 'https://app.example.com/back', code_challenge: 'c', nonce: null, scopes: ['openid'], sealed: null, page_sealed: null, expires_at: T(8), created_at: T(6) };
      await store.apps.putCode('sofia', code);
      expect(await store.apps.takeCode('h1', T(7))).toMatchObject({ user_id: 'sofia', scopes: ['openid'] });
      expect(await store.apps.takeCode('h1', T(7))).toBeNull();
      await store.apps.putCode('sofia', { ...code, code_hash: 'h2' });
      expect(await store.apps.takeCode('h2', T(9))).toBeNull();
      expect(await store.apps.endGrant('radu', 'g1', T(9))).toBeNull();
      expect(await store.apps.endGrant('sofia', 'g1', T(9))).toMatchObject({ inbox_id: 'in-2' });
      expect((await store.apps.grantOf('sofia', 'app-1'))?.state).toBe('ended');
      // Ended is both parts: allowed again as one, the other starts empty.
      await store.apps.allow('sofia', { id: 'g-c', app_id: 'app-1', scopes: ['openid', 'clinic'], profile_id: null, inbox_id: null }, T(9));
      expect(await store.apps.grantOf('sofia', 'app-1')).toMatchObject({ scopes: [], clinic_scopes: ['openid', 'clinic'], profile_id: null, inbox_id: null, state: 'open' });
      await store.apps.endGrant('sofia', 'g1', T(9));
      // The account that registered it goes, and the app stays, with what people allowed it and the inboxes made for it: it waits for a new developer,
      // and nobody can change it meanwhile. The key file sealed under the gone account's key goes, since nobody else could open it.
      await store.inboxes.create('sofia', { id: 'in-3', label: 'Clinica', profile_id: 'p1', public_key: 'k', sealed_private_key: 's', token_hash: 'th-3', created_at: T(9), app_id: 'app-1' });
      await store.apps.allow('sofia', { id: 'g3', app_id: 'app-1', scopes: ['openid'], profile_id: null, inbox_id: 'in-3' }, T(10));
      expect(await store.apps.keepSealedKeys('radu', 'app-1', 'sealed-again', T(10))).toBe(true);
      await store.users.delete('radu');
      expect(await store.apps.byId('app-1')).toMatchObject({ user_id: null, state: 'open', sign_key: 'sk2', has_sealed_keys: false });
      expect(await store.apps.grantOf('sofia', 'app-1')).toMatchObject({ id: 'g1', state: 'open', inbox_id: 'in-3' });
      expect((await store.inboxes.list('sofia')).find(i => i.id === 'in-3')?.state).toBe('open');
      expect(await store.apps.change('radu', 'app-1', { ...app, name: 'Taken' }, T(11))).toBe(false);
      // The support job gives it to another account, once: that account changes it from then on.
      expect(await store.apps.give('app-1', 'ioana', T(11))).toBe(true);
      expect(await store.apps.give('app-1', 'staff', T(11))).toBe(false);
      expect((await store.apps.mine('ioana')).map(a => a.id)).toEqual(['app-1']);
      expect(await store.apps.change('ioana', 'app-1', { ...app, name: 'Clinica Exemplu Sud' }, T(12))).toBe(true);
      expect(await store.apps.give('no-such-app', 'ioana', T(12))).toBe(false);
    });

    it('counts what an app used, month by month, each person once a month, and keeps it when its developer’s account goes', async () => {
      const app = { name: 'Clinica Exemplu', contact: '', redirect_uris: ['https://app.example.com/back'], sign_key: 'sk', box_key: 'bk' };
      await store.apps.register('radu', { ...app, id: 'app-1', secret_hash: null }, T(1));
      await store.apps.decide('app-1', 'open', null, 'staff', T(2));
      await store.apps.allow('sofia', { id: 'g1', app_id: 'app-1', scopes: ['openid'], profile_id: null, inbox_id: null }, T(3));
      // Counts at once add up; nothing is lost to a race of two.
      await Promise.all([store.apps.count('app-1', '2026-11', { sign_ins: 1 }), store.apps.count('app-1', '2026-11', { sign_ins: 1, delivery_bytes: 5_000_000_000 })]);
      expect(await store.apps.countPerson('app-1', '2026-11', 'g1')).toBe(true);
      expect(await store.apps.countPerson('app-1', '2026-11', 'g1')).toBe(false);
      // A new month: the person counts again there, and last month's list of who counted goes (the count stays).
      expect(await store.apps.countPerson('app-1', '2026-12', 'g1')).toBe(true);
      expect(await store.apps.usage('app-1', '2026-01')).toEqual([
        { month: '2026-12', amounts: { people: 1 } },
        { month: '2026-11', amounts: { sign_ins: 2, delivery_bytes: 5_000_000_000, people: 1 } },
      ]);
      expect(await store.apps.usage('app-1', '2026-12')).toHaveLength(1);
      // Who counted in a month that has ended goes with the hourly pass, though no one signs in again; this month's stays, and the counts do.
      expect(await store.apps.countPerson('app-1', '2026-12', 'g1')).toBe(false);
      expect(await store.apps.prunePeople('2026-12')).toBe(0);
      // The pass in January: December's list of who counted is gone (counting the same person in December would count them again).
      expect(await store.apps.prunePeople('2027-01')).toBe(1);
      expect(await store.apps.countPerson('app-1', '2026-12', 'g1')).toBe(true);
      expect(await store.apps.standing('app-1', '2026-12-01T00:00:00.000Z')).toEqual({ connected: 1, clinics: 0, stored_bytes: 0, patients: 0, treated: 0 });
      // The person's account goes: what counted them this month goes with it, the counts stay. The app's developer's account goes: the app stays, with its counts.
      await store.users.delete('sofia');
      expect(await store.apps.countPerson('app-1', '2026-12', 'g1')).toBe(true);
      await store.users.delete('radu');
      expect((await store.apps.usage('app-1', '2026-01')).map(m => m.month)).toEqual(['2026-12', '2026-11']);
    });

    it('deletes with its developer’s account an app that never served anyone, and keeps one that did', async () => {
      const app = { name: 'Clinica Exemplu', contact: 'dev@example.com', redirect_uris: ['https://app.example.com/back'], sign_key: 'sk', box_key: 'bk' };
      // Waiting for review, declined, and open with a code nobody took: none was allowed, used or given a clinic or an inbox.
      await store.apps.register('radu', { ...app, id: 'app-waiting', secret_hash: null }, T(1));
      await store.apps.register('radu', { ...app, id: 'app-declined', secret_hash: null }, T(1));
      await store.apps.decide('app-declined', 'declined', 'No such clinic.', 'staff', T(2));
      await store.apps.register('radu', { ...app, id: 'app-unused', secret_hash: null }, T(1));
      await store.apps.decide('app-unused', 'open', null, 'staff', T(2));
      await store.apps.putCode('sofia', { code_hash: 'h-unused', app_id: 'app-unused', redirect_uri: 'https://app.example.com/back', code_challenge: 'c', nonce: null, scopes: ['openid'], sealed: null, page_sealed: null, expires_at: T(9), created_at: T(3) });
      // One a person allowed and then left with their account: their grant is gone, what it counted is not.
      await store.apps.register('radu', { ...app, id: 'app-counted', secret_hash: null }, T(1));
      await store.apps.decide('app-counted', 'open', null, 'staff', T(2));
      await store.apps.count('app-counted', '2026-12', { sign_ins: 1 });
      // One only an inbox was made for, and one the developer tried alone.
      await store.apps.register('radu', { ...app, id: 'app-inbox', secret_hash: null }, T(1));
      await store.inboxes.create('sofia', { id: 'in-9', label: 'Clinica', profile_id: 'p1', public_key: 'k', sealed_private_key: 's', token_hash: 'th-9', created_at: T(3), app_id: 'app-inbox' });
      await store.apps.register('radu', { ...app, id: 'app-tried', secret_hash: null }, T(1));
      await store.apps.decide('app-tried', 'open', null, 'staff', T(2));
      await store.apps.allow('radu', { id: 'g-own', app_id: 'app-tried', scopes: ['openid'], profile_id: null, inbox_id: null }, T(3));
      // Another developer's app that never served anyone is not touched.
      await store.apps.register('ioana', { ...app, id: 'app-other', secret_hash: null }, T(1));
      await store.users.delete('radu');
      for (const id of ['app-waiting', 'app-declined', 'app-unused']) expect(await store.apps.byId(id), id).toBeNull();
      expect(await store.apps.takeCode('h-unused', T(4))).toBeNull();
      for (const id of ['app-counted', 'app-inbox', 'app-tried']) expect(await store.apps.byId(id), id).toMatchObject({ user_id: null });
      expect(await store.apps.byId('app-other')).toMatchObject({ user_id: 'ioana', state: 'review' });
    });

    it('asks every table that names an app whether the app served anyone, or deletes its rows with it, before deleting it with its developer', () => {
      const naming = [...practiceSchema.matchAll(/CREATE TABLE IF NOT EXISTS (\w+) \(([^;]*?)\n\);/g)].filter(m => /\n {2}app_id TEXT/.test(m[2])).map(m => m[1]);
      expect(naming.length).toBeGreaterThan(5);
      const deleted = (table: string) => PRACTICE_ERASE.some(t => t === `DELETE FROM ${table} WHERE app_id IN (${UNSERVED_APPS})`);
      for (const table of naming) expect(UNSERVED_APPS.includes(`FROM ${table} x WHERE x.app_id = a.id`) || deleted(table), table).toBe(true);
      expect(deleted('oauth_codes')).toBe(true);
    });

    it('takes both sides away when either account is deleted', async () => {
      await open();
      await store.practices.connect('sofia', 'ioana', 'code', 'l1', T(3));
      await store.practices.post('ioana', 'l1', 'sealed', T(4), 5);
      await store.practices.ask('ioana', 'sofia', 'share-1', '', 'a1', T(4));
      await store.users.delete('sofia');
      expect(await store.practices.patientsOf('ioana')).toEqual([]);
      expect(await store.practices.asksBy('ioana')).toEqual([]);
      await store.practices.connect('radu', 'ioana', 'code', 'l2', T(5));
      await store.practices.post('radu', 'l2', 'sealed', T(6), 5);
      await store.users.delete('ioana');
      expect(await store.practices.linksOf('radu')).toEqual([]);
      expect(await store.practices.bySlug('abc123def4')).toBeNull();
    });
  });
}
