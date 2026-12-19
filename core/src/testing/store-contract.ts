import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { v4 as uuid } from 'uuid';
import type { Change, ResolvedShareLink, Store } from '../store/types.js';
import { isBlank, isListed } from '../store/visibility.js';

/**
 * What every store must do, through the interface and nothing else. `describeStoreContract` is run once for each adapter
 * (`store-contract.test.ts`), so a second adapter is finished when this passes for it. The rest of the suite goes through the interface as
 * well, but against the one adapter there is; this is the part that says what the interface *means*: who sees what, in what order, and
 * what a transaction, a rename or a sync does.
 */
const A = 'user-a';
const B = 'user-b';

export function describeStoreContract(name: string, make: () => Store | Promise<Store>) {
  describe(`the store contract: ${name}`, () => {
    let store: Store;
    beforeEach(async () => {
      store = await make();
      for (const [id, email] of [[A, 'a@spine.test'], [B, 'b@spine.test']]) {
        await store.users.create({ id, email, passwordHash: 'x', createdAt: new Date().toISOString(), verifiedAt: new Date().toISOString(), consent: undefined });
      }
    });
    afterEach(async () => { await store.close(); });

    /** An upload with pages, and one document over them, made as the pipeline makes them. */
    async function document(user: string, o: {deliveryId?: string; replacedBy?: string;  title?: string; summary?: string; date?: string | null; pages?: number; hidden?: boolean[]; confirmed?: boolean; tags?: string[]; upload?: string; needsReading?: boolean } = {}) {
      const sourceFileId = o.upload ?? uuid();
      if (!o.upload) {
        await store.sourceFiles.create(user, { ...(o.deliveryId ? { deliveryId: o.deliveryId } : {}), ...(o.replacedBy ? { replacedBy: o.replacedBy } : {}), id: sourceFileId, uploadedAt: new Date().toISOString(), originalFilename: 'scan.pdf', filePath: '/tmp/x.pdf', mimeType: 'application/pdf', checksum: uuid() });
        await store.sourceFiles.setStatus(user, sourceFileId, 'done');
        if (o.confirmed === false) await store.sourceFiles.setGroupingConfirmed(user, sourceFileId, false);
      }
      const pageCount = o.pages ?? 1;
      const pageIds: string[] = [];
      for (let n = 1; n <= pageCount; n++) {
        const id = uuid();
        pageIds.push(id);
        await store.pages.create(user, { id, sourceFileId, pageNumber: n, imagePath: '/tmp/p.png', imageWidth: 800, imageHeight: 1100, rawText: `page ${n} text`, elements: [], extractionSource: 'native_text', isContinuation: null, continuationConfidence: null, continuationReasoning: null });
        if (o.hidden?.[n - 1]) await store.pages.setHidden(user, id, true);
      }
      const id = uuid();
      await store.documents.create(user, { id, sourceFileId, pageStart: 1, pageEnd: Math.max(pageCount, 1), title: o.title ?? null, docDate: o.date === undefined ? '2026-01-15' : o.date, provider: 'Example Clinic', docType: 'lab_result', aiSummary: o.summary ?? 'A lab result.', ...(o.needsReading ? { needsReading: true } : {}) });
      if (o.tags?.length) await store.tags.setForDocument(user, id, o.tags);
      return { id, sourceFileId, pageIds };
    }
    const resolved = (scope: string, scopeValue: string | null): ResolvedShareLink =>
      ({ id: uuid(), userId: A, scope, scopeValue, expiresAt: '2999-01-01T00:00:00.000Z', includeScans: false, language: null, requireApproval: false, allowChat: false });
    const list = async (user: string, filter: Partial<Parameters<Store['documents']['listFor']>[1]> = {}) =>
      (await store.documents.listFor(user, { limit: 100, offset: 0, ...filter })).map(d => d.id);

    describe('who sees what', () => {
      it('gives a user their own documents and no one else’s, whatever they ask for', async () => {
        const mine = await document(A, { tags: ['cardio'], summary: 'hemoglobin result' });
        const theirs = await document(B, { tags: ['cardio'], summary: 'hemoglobin result' });
        expect(await list(A)).toEqual([mine.id]);
        expect(await list(A, { q: 'hemoglobin' })).toEqual([mine.id]);
        expect(await list(A, { tag: 'cardio' })).toEqual([mine.id]);
        expect(await store.documents.findFor(A, theirs.id)).toBeNull();
        expect(await store.documents.findFor(B, mine.id)).toBeNull();
      });

      it('changes and deletes nothing of another user’s', async () => {
        const mine = await document(A, { title: 'mine' });
        await store.documents.update(B, mine.id, { title: 'taken' });
        await store.documents.delete(B, mine.id);
        expect((await store.documents.findFor(A, mine.id))?.title).toBe('mine');
        expect(await store.tags.rename(B, (await store.tags.listFor(A))[0]?.id ?? 0, 'taken')).toBe('not_found');
      });

      it('refuses a call that names no user', async () => {
        await expect(store.documents.listFor(undefined as never, { limit: 1, offset: 0 })).rejects.toThrow();
        await expect(store.tags.listFor('' as never)).rejects.toThrow();
      });

      it('shares only the owner’s shown documents, by every kind of scope', async () => {
        const one = await document(A, { tags: ['labs'], date: '2026-03-01' });
        const two = await document(A, { tags: ['visit'], date: '2026-04-01' });
        const aside = await document(A, { tags: ['labs'], hidden: [true] });
        const other = await document(B, { tags: ['labs'] });
        const link = (scope: 'all' | 'tag' | 'document_ids' | 'date_range', value: unknown) => resolved(scope, value === null ? null : JSON.stringify(value));
        const shared = async (l: ReturnType<typeof link>) => (await store.documents.listForShare(l)).map(d => d.id).sort();

        expect(await shared(link('all', null))).toEqual([one.id, two.id].sort());
        expect(await shared(link('tag', 'labs'))).toEqual([one.id]);
        expect(await shared(link('document_ids', [one.id, aside.id, other.id]))).toEqual([one.id]);
        expect(await shared(link('date_range', { from: '2026-03-15', to: '2026-12-31' }))).toEqual([two.id]);
      });
    });

    describe('order', () => {
      it('lists the newest document date first and the undated last, and newest created first among equals', async () => {
        const old = await document(A, { date: '2025-01-01' });
        const undated = await document(A, { date: null });
        const first = await document(A, { date: '2026-06-01' });
        const second = await document(A, { date: '2026-06-01' });
        expect(await list(A)).toEqual([second.id, first.id, old.id, undated.id]);
      });

      it('pages the same way: no document is on two pages or none', async () => {
        const made = [];
        for (let i = 0; i < 5; i++) made.push((await document(A, { date: `2026-0${i + 1}-01` })).id);
        const pages = [...(await list(A, { limit: 2, offset: 0 })), ...(await list(A, { limit: 2, offset: 2 })), ...(await list(A, { limit: 2, offset: 4 }))];
        expect(pages).toEqual(made.reverse());
      });
    });

    describe('search', () => {
      it('finds by a word anywhere in a document, a title ahead of a page, with the matched words marked in a snippet', async () => {
        const inSummary = await document(A, { summary: 'notes on the cardiology visit', date: '2026-05-01' });
        const inTitle = await document(A, { title: 'Cardiology referral', summary: 'unrelated', date: '2026-01-01' });
        const rows = await store.documents.listFor(A, { q: 'cardiology', limit: 10, offset: 0 });
        expect(rows.map(d => d.id)).toEqual([inTitle.id, inSummary.id]);
        for (const row of rows) expect(row.snippet).toMatch(/\u0001cardiology\u0002/i);
      });

      it('finds nothing for a query with no word in it, and does not find across users', async () => {
        await document(A, { summary: 'hemoglobin' });
        await document(B, { summary: 'zinc' });
        expect(await list(A, { q: '"?!…' })).toEqual([]);
        expect(await list(A, { q: 'zinc' })).toEqual([]);
      });

      it('follows an edit: the old words stop matching and the new ones start', async () => {
        const doc = await document(A, { summary: 'alpha' });
        expect(await list(A, { q: 'alpha' })).toEqual([doc.id]);
        await store.documents.update(A, doc.id, { ai_summary: 'omega' });
        expect(await list(A, { q: 'alpha' })).toEqual([]);
        expect(await list(A, { q: 'omega' })).toEqual([doc.id]);
      });
    });

    describe('a visit a clinic corrected', () => {
      // The rule is store/visibility.ts (`replaced`): a later visit of the same inbox that names an earlier one replaces it while the later one has a document that is shown.
      const K = (n: number, inbox = 'aaaaaa') => `inbox-${inbox}/delivery-${String(n).padStart(3, '0')}`;
      const shown = async () => new Set(await list(A));

      it('does not show the documents of a replaced visit, as the rule says, and still lists them on their own upload', async () => {
        const old = await document(A, { deliveryId: K(1) });
        const now = await document(A, { deliveryId: K(2) });
        expect(await store.sourceFiles.retireVisit(A, K(1), K(2))).toBe(1);
        for (const options of [{}, { includeUnconfirmed: true }, { includeHidden: true }]) {
          for (const [made, replaced] of [[old, true], [now, false]] as const) {
            expect((await list(A, options)).includes(made.id)).toBe(isListed({ pages: [{ hidden: false }], groupingConfirmed: true, replaced }, options));
          }
        }
      });

      it('follows a chain to its latest version, names the earlier visits around a document, and changes nothing for another person, another inbox or itself', async () => {
        const v1 = await document(A, { deliveryId: K(1) });
        const v2 = await document(A, { deliveryId: K(2) });
        const v3 = await document(A, { deliveryId: K(3) });
        const other = await document(A, { deliveryId: K(1, 'bbbbbb') });
        expect(await store.sourceFiles.retireVisit(A, K(1), K(2))).toBe(1);
        // A correction that names the first version it saw, after that was replaced: the latest version is what it replaces.
        expect(await store.sourceFiles.retireVisit(A, K(1), K(3))).toBe(1);
        const now = await shown();
        expect([now.has(v3.id), now.has(other.id), now.has(v1.id), now.has(v2.id)]).toEqual([true, true, false, false]);
        expect(new Set((await store.sourceFiles.versionsAround(A, v3.sourceFileId)).earlier)).toEqual(new Set([v1.sourceFileId, v2.sourceFileId]));
        expect((await store.sourceFiles.versionsAround(A, v1.sourceFileId)).later).toEqual([v3.sourceFileId]);
        expect(await store.sourceFiles.versionsAround(A, other.sourceFileId)).toEqual({ earlier: [], later: [] });
        // Not another person's, not another inbox's, not its own.
        expect(await store.sourceFiles.retireVisit(B, K(3), K(9))).toBe(0);
        expect(await store.sourceFiles.retireVisit(A, K(3, 'zzzzzz'), K(9))).toBe(0);
        expect(await store.sourceFiles.retireVisit(A, K(3), K(3))).toBe(0);
        expect((await shown()).has(v3.id)).toBe(true);
      });

      it('names a later visit by its first shown document, in the order its files came, and a visit with several files is one visit', async () => {
        const old = await document(A, { deliveryId: K(1) });
        const first = await document(A, { deliveryId: K(2) });
        const second = await document(A, { deliveryId: K(2) });
        expect(await store.sourceFiles.retireVisit(A, K(1), K(2))).toBe(1);
        expect((await store.sourceFiles.versionsAround(A, old.sourceFileId)).later).toEqual([first.sourceFileId, second.sourceFileId]);
        expect(new Set((await store.sourceFiles.versionsAround(A, first.sourceFileId)).earlier)).toEqual(new Set([old.sourceFileId]));
        expect(new Set((await store.sourceFiles.versionsAround(A, second.sourceFileId)).earlier)).toEqual(new Set([old.sourceFileId]));
      });

      it('brings the earlier version back when the correcting visit is deleted, or has nothing shown: set aside, unconfirmed, or still being read', async () => {
        const old = await document(A, { deliveryId: K(1) });
        const fix = await document(A, { deliveryId: K(2) });
        await store.sourceFiles.retireVisit(A, K(1), K(2));
        expect((await shown()).has(old.id)).toBe(false);
        // Every page of the correction set aside: it shows nothing, so the earlier version is listed.
        await store.pages.setHidden(A, fix.pageIds[0], true);
        expect((await shown()).has(old.id)).toBe(true);
        await store.pages.setHidden(A, fix.pageIds[0], false);
        expect((await shown()).has(old.id)).toBe(false);
        // Its grouping waiting for the owner: nothing of it is shown.
        await store.sourceFiles.setGroupingConfirmed(A, fix.sourceFileId, false);
        expect((await shown()).has(old.id)).toBe(true);
        await store.sourceFiles.setGroupingConfirmed(A, fix.sourceFileId, true);
        // Deleted: the earlier version is back, and nothing names a visit that is gone.
        expect(await store.sourceFiles.delete(A, fix.sourceFileId)).toBe(true);
        expect((await shown()).has(old.id)).toBe(true);
      });

      it('keeps the earlier version while the correction is unread or blank, and hides it once the correction has something to show', async () => {
        const old = await document(A, { deliveryId: K(1) });
        const fix = await document(A, { deliveryId: K(2), needsReading: true, title: '   ' });
        await store.sourceFiles.retireVisit(A, K(1), K(2));
        // Nothing read from it, and nobody titled it: blank, so it shows nothing yet.
        expect((await shown()).has(old.id)).toBe(true);
        expect((await shown()).has(fix.id)).toBe(false);
        await store.documents.update(A, fix.id, { title: 'Nota corectată' });
        expect((await shown()).has(old.id)).toBe(false);
        expect((await shown()).has(fix.id)).toBe(true);
      });

      it('retires correctly when the visit that replaced an earlier one is gone and a later correction names the earlier', async () => {
        const a = await document(A, { deliveryId: K(1) });
        const b = await document(A, { deliveryId: K(2) });
        await store.sourceFiles.retireVisit(A, K(1), K(2));
        await store.sourceFiles.delete(A, b.sourceFileId);
        expect((await shown()).has(a.id)).toBe(true);
        const c = await document(A, { deliveryId: K(3) });
        // A names a head that no longer exists: A is what is replaced, and C stands for it.
        expect(await store.sourceFiles.retireVisit(A, K(1), K(3))).toBe(1);
        const now = await shown();
        expect([now.has(a.id), now.has(c.id)]).toEqual([false, true]);
      });

      it('shows nothing of a replaced document to a link made earlier for it, and does not widen the link to the visit that replaced it; a link for everything shows the latest', async () => {
        // A choice of documents is the person's: the visit that replaced one may hold documents they never chose, so a link made for the replaced one is not given them (it shows
        // nothing, and the page says so); a link for everything, a tag or a period holds the latest version, whichever visit it is in.
        const old = await document(A, { deliveryId: K(1) });
        const now = await document(A, { deliveryId: K(2) });
        await document(A, { deliveryId: K(2) });
        await store.sourceFiles.retireVisit(A, K(1), K(2));
        const forIds = async (...ids: string[]) => (await store.documents.listForShare(resolved('document_ids', JSON.stringify(ids)))).map(d => d.id);
        expect(await forIds(old.id)).toEqual([]);
        expect(await forIds(now.id)).toEqual([now.id]);
        const everything = (await store.documents.listForShare(resolved('all', null))).map(d => d.id);
        expect(everything).toContain(now.id);
        expect(everything).not.toContain(old.id);
      });

      it('hides nothing for a mark that names no visit the owner holds, as an import of one document leaves', async () => {
        const lone = await document(A, { deliveryId: K(1), replacedBy: K(7) });
        expect((await shown()).has(lone.id)).toBe(true);
        expect(await store.sourceFiles.holdsVisit(A, K(7))).toBe(false);
        expect(await store.sourceFiles.holdsVisit(A, K(1))).toBe(true);
        expect(await store.sourceFiles.holdsVisit(B, K(1))).toBe(false);
      });
    });

    describe('which documents are shown', () => {
      // The rule is store/visibility.ts; this is every store's rendering of it, over every case it names.
      const cases: Array<{ name: string; hidden?: boolean[]; pages?: number; confirmed: boolean }> = [];
      for (const confirmed of [true, false]) {
        cases.push({ name: `no page, ${confirmed ? 'confirmed' : 'unconfirmed'}`, pages: 0, confirmed });
        cases.push({ name: `one shown page, ${confirmed ? 'confirmed' : 'unconfirmed'}`, hidden: [false], confirmed });
        cases.push({ name: `one hidden page, ${confirmed ? 'confirmed' : 'unconfirmed'}`, hidden: [true], confirmed });
        cases.push({ name: `a hidden and a shown page, ${confirmed ? 'confirmed' : 'unconfirmed'}`, hidden: [true, false], pages: 2, confirmed });
        cases.push({ name: `every page hidden, ${confirmed ? 'confirmed' : 'unconfirmed'}`, hidden: [true, true], pages: 2, confirmed });
      }
      for (const options of [{}, { includeUnconfirmed: true }, { includeHidden: true }]) {
        for (const c of cases) {
          it(`${c.name}, asked for with ${JSON.stringify(options)}`, async () => {
            const made = await document(A, { pages: c.pages ?? c.hidden?.length ?? 1, hidden: c.hidden, confirmed: c.confirmed });
            const pages = (c.hidden ?? (c.pages === 0 ? [] : [false])).map(hidden => ({ hidden }));
            const shown = (await list(A, options)).includes(made.id);
            expect(shown).toBe(isListed({ pages: c.pages === 0 ? [] : pages, groupingConfirmed: c.confirmed }, options));
          });
        }
      }

      // A document nothing has been read from and nobody has titled is not shown: what would be shown of it is nothing. One read before, and read again after an edit, keeps its title and stays.
      for (const c of [
        { name: 'unread and untitled', needsReading: true, title: undefined },
        { name: 'unread and given a title by hand', needsReading: true, title: 'Typed by hand' },
        { name: 'unread, its title only blanks', needsReading: true, title: '   ' },
        { name: 'read', needsReading: false, title: undefined },
      ]) {
        for (const options of [{}, { includeUnconfirmed: true }]) {
          it(`${c.name}, asked for with ${JSON.stringify(options)}`, async () => {
            const made = await document(A, { needsReading: c.needsReading, ...(c.title === undefined ? {} : { title: c.title }), confirmed: true });
            const blank = isBlank({ needsReading: c.needsReading, title: c.title ?? null });
            expect((await list(A, options)).includes(made.id)).toBe(isListed({ pages: [{ hidden: false }], groupingConfirmed: true, blank }, options));
          });
        }
      }

      // Why a document is still unread is said of an unread document only: anything that sets it to be read, or says it was, forgets it.
      it('a document keeps why it could not be read until it is to be read again, or is read', async () => {
        const made = await document(A, { needsReading: true, confirmed: true });
        const why = async () => (await store.documents.findFor(A, made.id))!.read_failure;
        expect(await why()).toBeNull();
        await store.documents.update(A, made.id, { read_failure: 'runaway' });
        expect(await why()).toBe('runaway');
        await store.documents.update(A, made.id, { title: 'Typed by hand' });
        expect(await why()).toBe('runaway');
        await store.documents.update(A, made.id, { needs_reading: true });
        expect(await why()).toBeNull();
        await store.documents.update(A, made.id, { read_failure: 'runaway' });
        await store.documents.update(A, made.id, { needs_reading: false });
        expect(await why()).toBeNull();
        // Only a reason this code knows is kept, and nobody else's document is told one.
        await store.documents.update(A, made.id, { read_failure: 'a line of the document' as never });
        expect(await why()).toBeNull();
        await store.documents.update(B, made.id, { read_failure: 'refused' });
        expect(await why()).toBeNull();
      });

      it('bringing a hidden page back brings the document back', async () => {
        const made = await document(A, { hidden: [true] });
        expect(await list(A)).toEqual([]);
        await store.pages.setHidden(A, made.pageIds[0], false);
        expect(await list(A)).toEqual([made.id]);
      });
    });

    describe('what a document holds', () => {
      it('goes with it when it is deleted, whatever it holds', async () => {
        const doc = await document(A, { tags: ['cardio'] });
        await store.fields.create(A, { id: uuid(), documentId: doc.id, pageId: doc.pageIds[0]!, label: 'Patient', value: 'Example', sourceSnippet: null, bbox: null, confidence: 0.9 });
        const doctor = (await store.doctors.upsert(A, { name: 'Dr. Example' }, new Date().toISOString()))!;
        await store.doctors.link(A, doc.id, doctor, 'author');
        await store.documents.delete(A, doc.id);
        expect(await store.documents.findFor(A, doc.id)).toBeNull();
        expect(await store.fields.listForDocument(A, doc.id)).toEqual([]);
        expect(await store.tags.namesForDocument(A, doc.id)).toEqual([]);
      });

      it('moves what was read and its doctors when it is folded into another, and the rest goes with it', async () => {
        const into = await document(A, { title: 'kept' });
        const from = await document(A, { title: 'folded', tags: ['cardio'] });
        await store.fields.create(A, { id: uuid(), documentId: from.id, pageId: from.pageIds[0]!, label: 'Patient', value: 'Example', sourceSnippet: null, bbox: null, confidence: 0.9 });
        const doctor = (await store.doctors.upsert(A, { name: 'Dr. Example' }, new Date().toISOString()))!;
        await store.doctors.link(A, from.id, doctor, 'author');
        await store.documents.foldInto(A, from.id, into.id);
        expect(await store.documents.findFor(A, from.id)).toBeNull();
        expect((await store.fields.listForDocument(A, into.id)).map(f => f.label)).toEqual(['Patient']);
        expect((await store.doctors.forDocument(A, into.id)).map(d => d.id)).toEqual([doctor]);
        expect(await store.tags.namesForDocument(A, into.id)).toEqual([]);
        // Another user's ids fold nothing.
        const theirs = await document(B);
        await store.documents.foldInto(A, theirs.id, into.id);
        expect(await store.documents.findFor(B, theirs.id)).not.toBeNull();
      });
    });

    describe('tags', () => {
      it('renaming to a name that exists makes the two one, with no document carrying it twice', async () => {
        const x = await document(A, { tags: ['one'] });
        const y = await document(A, { tags: ['two', 'one'] });
        const tags = await store.tags.listFor(A);
        const two = tags.find(t => t.name === 'two')!;
        expect(await store.tags.rename(A, two.id, 'one')).toBe('merged');
        const names = (await store.tags.listFor(A)).map(t => t.name);
        expect(names.filter(n => n === 'one')).toHaveLength(1);
        expect(names).not.toContain('two');
        expect(await store.tags.namesForDocument(A, x.id)).toEqual(['one']);
        expect(await store.tags.namesForDocument(A, y.id)).toEqual(['one']);
      });

      it('keeps a share that is scoped to a tag pointing at it through a rename and a merge, and at nothing after a removal', async () => {
        await document(A, { tags: ['alpha', 'beta'] });
        const id = uuid();
        await store.shareLinks.create(A, { id, label: null, scope: 'tag', scopeValue: JSON.stringify('alpha'), createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86_400_000).toISOString(), includeScans: false, language: null, requireApproval: false, allowChat: false });
        const tags = await store.tags.listFor(A);
        const alpha = tags.find(t => t.name === 'alpha')!;
        const beta = tags.find(t => t.name === 'beta')!;
        const scope = async () => (await store.shareLinks.findFor(A, id))?.scope_value;

        expect(await store.tags.rename(A, alpha.id, 'gamma')).toBe('ok');
        expect(await scope()).toBe(JSON.stringify('gamma'));
        expect(await store.tags.merge(A, alpha.id, beta.id)).toBe('ok');
        expect(await scope()).toBe(JSON.stringify('beta'));
        expect(await store.tags.remove(A, beta.id)).toBe(true);
        expect(await scope()).toBe(JSON.stringify('beta')); // names a tag that no longer exists, so shares nothing
        expect(await store.documents.listForShare(resolved('tag', JSON.stringify('beta')))).toEqual([]);
      });

      it('does not create a tag in one user’s vocabulary for a document that is another’s', async () => {
        const mine = await document(A);
        await store.tags.setForDocument(B, mine.id, ['intruder']);
        expect((await store.tags.listFor(B)).map(t => t.name)).not.toContain('intruder');
        expect(await store.tags.namesForDocument(A, mine.id)).toEqual([]);
      });
    });

    describe('a share link', () => {
      it('is live until its end and until it is revoked, by the time it is asked at, and its list says so in true and false', async () => {
        const link = { id: uuid(), label: null, scope: 'all' as const, scopeValue: null, createdAt: '2026-01-01T00:00:00.000Z', expiresAt: '2026-02-01T00:00:00.000Z', includeScans: false, language: null, requireApproval: false, allowChat: false };
        await store.shareLinks.create(A, link);
        expect((await store.shareLinks.findLive(link.id, '2026-01-31T23:00:00.000Z'))?.userId).toBe(A);
        expect(await store.shareLinks.findLive(link.id, '2026-02-01T01:00:00.000Z')).toBeNull();
        expect((await store.shareLinks.listFor(A))[0]).toMatchObject({ revoked: false, include_scans: false, pending_requests: 0 });
        expect(await store.shareLinks.revoke(B, link.id, '2026-01-10T00:00:00.000Z')).toBe(false);
        expect(await store.shareLinks.revoke(A, link.id, '2026-01-10T00:00:00.000Z')).toBe(true);
        expect(await store.shareLinks.findLive(link.id, '2026-01-11T00:00:00.000Z')).toBeNull();
        expect((await store.shareLinks.listFor(A))[0]!.revoked).toBe(true);
        expect((await store.shareLinks.eventsFor(A, link.id, 10)).map(e => [e.kind, e.at])).toContainEqual(['revoked', '2026-01-10T00:00:00.000Z']);
      });
    });

    describe('what a share holds', () => {
      const slice = (documentIds: string[], over: { includeText?: boolean; overview?: string } = {}) => store.slice({
        userId: A, documentIds, includeText: over.includeText ?? false, includeScans: false,
        link: { id: 'link-1', label: null, createdAt: '2026-01-01T00:00:00.000Z', expiresAt: '2999-01-01T00:00:00.000Z', language: null, allowChat: false, overview: over.overview ?? null },
        imagePathOf: id => `/share/${id}.png`,
      });
      const rowsOf = (changes: Array<{ t: string; r: Record<string, unknown> | null }>, table: string) => changes.filter(c => c.t === table && c.r).map(c => c.r!);

      it('carries what the owner tells the doctor, so the recipient sees the name and the note', async () => {
        const shared = await document(A, { title: 'shared' });
        const overview = JSON.stringify({ by: 'Ana Exemplu', note: 'For the new endocrinologist', now: null });
        const { changes } = await slice([shared.id], { overview });
        expect(rowsOf(changes, 'share_links')[0]).toMatchObject({ overview });
      });

      it('carries the owner’s kept wording of the tags it shows, and of no other tag', async () => {
        const shared = await document(A, { title: 'shared', tags: ['lungs'] });
        await document(A, { title: 'not shared', tags: ['skin'] });
        await store.termTranslations.put(A, 'de', [{ kind: 'tag', sourceText: 'lungs', translated: 'Lunge' }, { kind: 'tag', sourceText: 'skin', translated: 'Haut' }], new Date().toISOString());
        const { changes } = await slice([shared.id]);
        expect(rowsOf(changes, 'term_translations').map(r => [r.source_text, r.translated])).toEqual([['lungs', 'Lunge']]);
      });

      it('holds the documents named and what belongs to them, and no other document of the owner', async () => {
        const shared = await document(A, { title: 'shared', tags: ['kept'] });
        const other = await document(A, { title: 'not shared' });
        const { changes } = await slice([shared.id]);
        expect(rowsOf(changes, 'documents').map(r => r.id)).toEqual([shared.id]);
        expect(rowsOf(changes, 'pages').map(r => r.id)).toEqual(shared.pageIds);
        expect(JSON.stringify(changes)).not.toContain(other.id);
      });

      it('leaves out what the share policy leaves out: the owner’s file names and address, and the page text unless the recipient may ask questions', async () => {
        const shared = await document(A, { title: 'shared' });
        const without = await slice([shared.id]);
        expect(rowsOf(without.changes, 'source_files')[0]).toMatchObject({ original_filename: 'shared', file_path: '' });
        expect(JSON.stringify(without.changes)).not.toContain('scan.pdf');
        expect(rowsOf(without.changes, 'pages')[0].raw_text).toBe('');
        expect(rowsOf(without.changes, 'users')).toEqual([]); // accounts do not travel: the recipient’s core makes its own owner
        expect(JSON.stringify(without.changes)).not.toContain('a@spine.test');
        const withText = await slice([shared.id], { includeText: true });
        expect(rowsOf(withText.changes, 'pages')[0].raw_text).toBe('page 1 text');
      });

      it('leaves the owner’s records as they were, and holds an owner and nothing else for no documents', async () => {
        const mine = await document(A, { title: 'mine' });
        await store.changes.drain();
        const empty = await slice([]);
        expect(rowsOf(empty.changes, 'documents')).toEqual([]);
        expect(empty.images).toEqual([]);
        await slice([mine.id]);
        expect(await store.changes.pending()).toBe(false); // building the copy wrote nothing to the owner's store
        expect((await list(A)).length).toBe(1);
      });
    });

    describe('transactions', () => {
      it('say whether one is open, which a save waits for', async () => {
        expect(await store.changes.busy()).toBe(false);
        await store.transaction(async () => { expect(await store.changes.busy()).toBe(true); });
        expect(await store.changes.busy()).toBe(false);
      });

      it('commit what the callback did, all of it', async () => {
        await store.transaction(async tx => { await document2(tx, 'in one'); await document2(tx, 'transaction'); });
        expect((await list(A)).length).toBe(2);
      });

      it('undo all of it when the callback throws, and rethrow', async () => {
        await expect(store.transaction(async tx => { await document2(tx, 'doomed'); throw new Error('stop'); })).rejects.toThrow('stop');
        expect(await list(A)).toEqual([]);
      });

      it('undo only the inner one when the outer catches its failure', async () => {
        await store.transaction(async tx => {
          await document2(tx, 'kept');
          await tx.transaction(async inner => { await document2(inner, 'dropped'); throw new Error('inner'); }).catch(() => undefined);
        });
        const titles = (await store.documents.listFor(A, { limit: 10, offset: 0 })).map(d => d.title);
        expect(titles).toEqual(['kept']);
      });

      async function document2(tx: Store, title: string) {
        const sourceFileId = uuid();
        await tx.sourceFiles.create(A, { id: sourceFileId, uploadedAt: new Date().toISOString(), originalFilename: 'scan.pdf', filePath: '/tmp/x.pdf', mimeType: 'application/pdf', checksum: uuid() });
        await tx.sourceFiles.setStatus(A, sourceFileId, 'done');
        await tx.documents.create(A, { id: uuid(), sourceFileId, pageStart: 1, pageEnd: 1, title, docDate: '2026-01-01', docType: 'lab_result' });
      }
    });

    describe('quotas', () => {
      it('counts up to the limit and then answers null without counting', async () => {
        expect([await store.usage.spend(A, '2026-10-24', 2), await store.usage.spend(A, '2026-10-24', 2), await store.usage.spend(A, '2026-10-24', 2)]).toEqual([1, 2, null]);
        expect(await store.usage.spend(A, '2026-10-25', 2)).toBe(1);
        expect(await store.usage.spend(B, '2026-10-24', 2)).toBe(1);
        expect(await store.usage.spend(A, '2026-10-26', 0)).toBeNull();
      });
    });

    describe('devices', () => {
      it('says whether writes wait to be sent: yes after a write, no once they are drained', async () => {
        await store.changes.drain();
        expect(await store.changes.pending()).toBe(false);
        await document(A, { title: 'waiting' });
        expect(await store.changes.pending()).toBe(true);
        await store.changes.drain();
        expect(await store.changes.pending()).toBe(false);
      });

      it('a second store given the first’s dump holds the same documents, and follows its later changes, edits and deletions', async () => {
        const other = await make();
        try {
          await other.users.create({ id: A, email: 'a@spine.test', passwordHash: 'x', createdAt: new Date().toISOString(), verifiedAt: new Date().toISOString(), consent: undefined });
          await other.changes.drain();
          const kept = await document(A, { title: 'kept', tags: ['t'] });
          const gone = await document(A, { title: 'gone' });
          await store.changes.drain();
          await other.changes.apply(await store.changes.dump());
          expect((await other.documents.listFor(A, { limit: 10, offset: 0 })).map(d => d.id).sort()).toEqual([kept.id, gone.id].sort());
          expect(await other.tags.namesForDocument(A, kept.id)).toEqual(['t']);

          await new Promise(r => setTimeout(r, 5));
          await store.documents.update(A, kept.id, { title: 'edited' });
          await store.documents.delete(A, gone.id);
          const later: Change[] = await store.changes.drain();
          expect(later.length).toBeGreaterThan(0);
          await other.changes.apply(later);
          expect((await other.documents.findFor(A, kept.id))?.title).toBe('edited');
          expect(await other.documents.findFor(A, gone.id)).toBeNull();
          expect(await list(A, { q: 'edited' })).toEqual([kept.id]);
        } finally { await other.close(); }
      });

      it('applying changes that were already applied changes nothing', async () => {
        await document(A);
        const dump = await store.changes.dump().catch(async () => { await store.changes.drain(); return store.changes.dump(); });
        await store.changes.drain();
        expect(await store.changes.apply(dump)).toBe(0);
      });
    });
  });
}
