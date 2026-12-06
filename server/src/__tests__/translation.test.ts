import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { v4 as uuidv4 } from 'uuid';
import { buildTestApp, loginAs, loginSession } from './helpers/app.js';
import { OWNER_ID, createTestUser, seedPage, seedSourceFile, seedShareLink } from './helpers/seed.js';
import { getStore } from 'spine-core/store/index.js';
import { resetChatLlm, type ChatLlm, type TranslationBundle } from 'spine-core/llm/index.js';
import { LlmBlockedError } from 'spine-core/llm/types.js';
import { keptTerms, translateDocument, translationStopped } from 'spine-core/translation.js';
import { SUPPORTED_LANGUAGES } from 'spine-core/languages.js';

/**
 * Translating a document on demand and keeping it: what is sent, what is kept, when the kept copy stops being
 * used, who can ask, and that deleting a document with translations works. The model is a stand-in that marks
 * what it translated, so the tests can tell translated text from original.
 */
const calls: Array<{ bundle: TranslationBundle; target: string; source: string | null; forList?: boolean }> = [];
let answer: (bundle: TranslationBundle) => TranslationBundle | null = bundle => mark(bundle);

const tr = (text: string | null) => (text === null ? null : `EN[${text}]`);
const mark = (bundle: TranslationBundle): TranslationBundle => ({
  title: tr(bundle.title), summary: tr(bundle.summary), notes: tr(bundle.notes),
  fields: bundle.fields.map(f => ({ id: f.id, label: tr(f.label), value: `EN[${f.value}]` })),
  measurements: bundle.measurements.map(m => ({ id: m.id, name: `EN[${m.name}]` })),
  doctors: bundle.doctors.map(d => ({ id: d.id, specialty: tr(d.specialty) })),
});
const fakeLlm = {
  translate: async (bundle: TranslationBundle, target: string, source: string | null, meta?: { forList?: boolean }) => {
    calls.push({ bundle, target, source, forList: meta?.forList });
    return answer(bundle);
  },
} as unknown as ChatLlm;

let app: Awaited<ReturnType<typeof buildTestApp>>;
let cookie: string;
const saved = process.env.SPINE_TRANSLATION;
beforeAll(async () => { app = await buildTestApp(); cookie = await loginSession(app); });
afterAll(async () => { await app.close(); });
beforeEach(() => { calls.length = 0; answer = mark; resetChatLlm(fakeLlm); });
afterEach(() => {
  resetChatLlm();
  if (saved === undefined) delete process.env.SPINE_TRANSLATION; else process.env.SPINE_TRANSLATION = saved;
});

/** A Romanian document with a summary, notes, a known field, a field the interface has no label for, a result and a doctor. */
/** An account of its own, for a test that must see a title asked for: a heading translated in another test is otherwise reused (one heading, one name). */
const solo = async () => (await createTestUser(`solo-${uuidv4()}@spine.test`)).id;

async function romanian(userId = OWNER_ID) {
  const store = getStore();
  const sf = await seedSourceFile({ userId, status: 'done' });
  const pageId = await seedPage(sf, { userId, pageNumber: 1 });
  const id = uuidv4();
  await store.documents.create(userId, { id, sourceFileId: sf, pageStart: 1, pageEnd: 1, title: 'Buletin de analize', aiSummary: 'Rezumat', docType: 'lab_result', language: 'ro' });
  await store.documents.update(userId, id, { user_notes: 'Notele mele' });
  const field = (label: string, value: string) => ({ id: uuidv4(), documentId: id, pageId, label, value, sourceSnippet: 'secret source', bbox: null, confidence: 1 });
  const known = field('diagnosis', 'Anemie'); const custom = field('observatie speciala', 'Repaus');
  await store.fields.create(userId, known);
  await store.fields.create(userId, custom);
  const measurementId = uuidv4();
  await store.measurements.create(userId, { id: measurementId, documentId: id, pageId, name: 'Hemoglobina', canonical: 'hemoglobin', valueText: '13,5', valueNum: 13.5, unit: 'g/dL', refLow: 12, refHigh: 16, flag: null, takenOn: '2026-01-01', sourceSnippet: null, bbox: null, confidence: 1 });
  const doctor = (await store.doctors.upsert(userId, { name: 'Ion Popescu', specialty: 'medic primar' }, '2026-01-01'))!;
  await store.doctors.link(userId, id, doctor, 'author');
  return { id, sf, pageId, known: known.id, custom: custom.id, measurementId, doctor };
}

describe('translating a document', () => {
  it('translates what is text, leaves the interface’s own field labels, and keeps numbers and names out of it', async () => {
    const d = await romanian();
    const result = await translateDocument(OWNER_ID, d.id, 'en');
    if (result === null || result === 'not_found') throw new Error('expected a translation');

    expect(result).toMatchObject({ status: 'translated', language: 'en', source_language: 'ro', title: 'EN[Buletin de analize]', ai_summary: 'EN[Rezumat]', user_notes: 'EN[Notele mele]' });
    expect(result.fields[d.known]).toEqual({ label: null, value: 'EN[Anemie]' }); // the interface has wording for "diagnosis"
    expect(result.fields[d.custom]).toEqual({ label: 'EN[observatie speciala]', value: 'EN[Repaus]' });
    expect(result.measurements[d.measurementId]).toBe('EN[Hemoglobina]');
    expect(Object.values(result.doctors)).toEqual(['EN[medic primar]']);

    // What was sent: no number, unit or doctor's name, no source text, and the languages named.
    expect(calls).toHaveLength(2); // the short parts, then the fields and results
    expect(calls[0]).toMatchObject({ target: 'English', source: 'Romanian' });
    expect(calls[0].bundle.fields).toEqual([]);
    expect(calls[1].bundle.title).toBeNull();
    const sent = JSON.stringify(calls.map(c => c.bundle));
    for (const absent of ['13,5', 'g/dL', 'Ion Popescu', 'secret source']) expect(sent).not.toContain(absent);
  });

  it('serves the kept translation without calling the model again', async () => {
    const d = await romanian();
    await translateDocument(OWNER_ID, d.id, 'en');
    const again = await translateDocument(OWNER_ID, d.id, 'en');
    expect(again).toMatchObject({ status: 'cached', title: 'EN[Buletin de analize]' });
    expect(calls).toHaveLength(2);
  });

  it('keeps one translation per language', async () => {
    const d = await romanian();
    await translateDocument(OWNER_ID, d.id, 'en');
    await translateDocument(OWNER_ID, d.id, 'fr');
    expect(calls.map(c => c.target)).toEqual(['English', 'English', 'French', 'French']);
  });

  it('needs none when the document is already in the language', async () => {
    const d = await romanian();
    const result = await translateDocument(OWNER_ID, d.id, 'ro');
    expect(result).toMatchObject({ status: 'same', title: 'Buletin de analize' });
    expect(calls).toHaveLength(0);
  });

  it('is stale the moment what was translated changes: a field, the summary, the notes, a measurement name', async () => {
    const d = await romanian();
    const store = getStore();
    await translateDocument(OWNER_ID, d.id, 'en');

    await store.fields.update(OWNER_ID, d.id, d.custom, { label: 'observatie speciala', value: 'Repaus la pat' });
    expect(await translateDocument(OWNER_ID, d.id, 'en')).toMatchObject({ status: 'translated' });
    expect(await translateDocument(OWNER_ID, d.id, 'en')).toMatchObject({ status: 'cached' });

    await store.documents.update(OWNER_ID, d.id, { ai_summary: 'Rezumat nou' });
    expect(await translateDocument(OWNER_ID, d.id, 'en')).toMatchObject({ status: 'translated', ai_summary: 'EN[Rezumat nou]' });

    await store.documents.update(OWNER_ID, d.id, { user_notes: 'Alte note' });
    expect(await translateDocument(OWNER_ID, d.id, 'en')).toMatchObject({ status: 'translated', user_notes: 'EN[Alte note]' });

    await store.measurements.update(OWNER_ID, d.id, d.measurementId, { name: 'Hb', canonical: 'hemoglobin', valueText: '13,5', valueNum: 13.5, unit: 'g/dL', refLow: 12, refHigh: 16, flag: null, takenOn: '2026-01-01' });
    expect(await translateDocument(OWNER_ID, d.id, 'en')).toMatchObject({ status: 'translated' });
  });

  it('translates again only the part that changed, and serves the others as they were kept', async () => {
    const d = await romanian();
    const store = getStore();
    await translateDocument(OWNER_ID, d.id, 'en');
    calls.length = 0;

    await store.documents.update(OWNER_ID, d.id, { user_notes: 'Alte note' });
    expect(await translateDocument(OWNER_ID, d.id, 'en')).toMatchObject({ status: 'translated', user_notes: 'EN[Alte note]', title: 'EN[Buletin de analize]', ai_summary: 'EN[Rezumat]' });
    expect(calls).toHaveLength(1);
    expect(calls[0].bundle).toMatchObject({ title: null, summary: null, notes: 'Alte note', fields: [], measurements: [], doctors: [] });

    calls.length = 0;
    await store.documents.update(OWNER_ID, d.id, { title: 'Alt buletin' });
    expect(await translateDocument(OWNER_ID, d.id, 'en')).toMatchObject({ title: 'EN[Alt buletin]', user_notes: 'EN[Alte note]' });
    expect(calls.map(c => c.bundle)).toEqual([expect.objectContaining({ title: 'Alt buletin', summary: null, notes: null })]);

    // A field changed: the details are asked for again, the title, summary and notes are not.
    calls.length = 0;
    await store.fields.update(OWNER_ID, d.id, d.custom, { label: 'observatie speciala', value: 'Repaus la pat' });
    expect(await translateDocument(OWNER_ID, d.id, 'en')).toMatchObject({ title: 'EN[Alt buletin]', ai_summary: 'EN[Rezumat]' });
    expect(calls.every(c => c.bundle.title === null && c.bundle.summary === null && c.bundle.notes === null)).toBe(true);
    expect(JSON.stringify(calls.map(c => c.bundle))).toContain('Repaus la pat');
  });

  it('with cachedOnly, shows the parts that are still good while another is stale', async () => {
    const d = await romanian();
    await translateDocument(OWNER_ID, d.id, 'en');
    await getStore().documents.update(OWNER_ID, d.id, { user_notes: 'Alte note' });
    calls.length = 0;
    expect(await translateDocument(OWNER_ID, d.id, 'en', { cachedOnly: true })).toMatchObject({ status: 'cached', title: 'EN[Buletin de analize]', user_notes: 'Alte note' });
    expect(calls).toHaveLength(0);
  });

  it('adopts a translation kept before the parts had digests, and no model is asked', async () => {
    const d = await romanian();
    await translateDocument(OWNER_ID, d.id, 'en');
    const store = getStore();
    const row = (await store.translations.get(OWNER_ID, d.id, 'en'))!;
    const { parts, ...old } = JSON.parse(row.content) as Record<string, unknown>;
    expect(parts).toBeTruthy();
    await store.translations.put(OWNER_ID, d.id, 'en', row.sourceHash, JSON.stringify(old), row.createdAt);
    calls.length = 0;

    expect(await translateDocument(OWNER_ID, d.id, 'en')).toMatchObject({ status: 'cached' });
    expect(calls).toHaveLength(0);
    expect(JSON.parse((await store.translations.get(OWNER_ID, d.id, 'en'))!.content).parts).toEqual(parts);
  });

  it('is stale after the document is read again, which replaces its fields', async () => {
    const d = await romanian();
    await translateDocument(OWNER_ID, d.id, 'en');
    await getStore().fields.deleteForDocument(OWNER_ID, d.id);
    await getStore().fields.create(OWNER_ID, { id: uuidv4(), documentId: d.id, pageId: d.pageId, label: 'diagnosis', value: 'Fara anemie', sourceSnippet: null, bbox: null, confidence: 1 });
    const result = await translateDocument(OWNER_ID, d.id, 'en');
    expect(result).toMatchObject({ status: 'translated' });
    expect(calls).toHaveLength(4);
  });

  it('is not stale when only the page order changes and nothing it holds does', async () => {
    const d = await romanian();
    await translateDocument(OWNER_ID, d.id, 'en');
    await getStore().documents.setRange(OWNER_ID, d.id, 1, 1);
    await getStore().documents.update(OWNER_ID, d.id, { reviewed: false });
    expect(await translateDocument(OWNER_ID, d.id, 'en')).toMatchObject({ status: 'cached' });
  });

  it('asks the model once however many readers ask at the same moment', async () => {
    const d = await romanian();
    answer = bundle => { return mark(bundle); };
    const [a, b, c] = await Promise.all([1, 2, 3].map(() => translateDocument(OWNER_ID, d.id, 'en')));
    expect([a, b, c].every(r => r !== null && r !== 'not_found' && r.title === 'EN[Buletin de analize]')).toBe(true);
    expect(calls).toHaveLength(2); // one translation (the short parts, then the rest), not three
  });

  it('keeps nothing, and says so, when the model gives no usable answer; asks again only once the pause has passed', async () => {
    const d = await romanian();
    answer = () => null;
    expect(await translateDocument(OWNER_ID, d.id, 'en')).toBeNull();
    expect(await getStore().translations.get(OWNER_ID, d.id, 'en')).toBeNull();
    // A list asks at every poll: within the pause the model is not asked, and the list is told to show the original.
    const before = calls.length;
    answer = mark;
    expect(await translateDocument(OWNER_ID, d.id, 'en')).toBeNull();
    expect(await translateDocument(OWNER_ID, d.id, 'en', { cachedOnly: true })).toMatchObject({ status: 'unavailable', title: 'Buletin de analize' });
    expect(calls).toHaveLength(before);
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(Date.now() + 11 * 60_000);
      expect(await translateDocument(OWNER_ID, d.id, 'en')).toMatchObject({ status: 'translated' });
    } finally { vi.useRealTimers(); }
  });

  it('keeps a share reader’s “already in this language”, so a document with no language is not asked about at every look', async () => {
    // A document read from no text has no language recorded; a share reader records none, so it was detected afresh each time.
    const d = await romanian();
    await getStore().documents.update(OWNER_ID, d.id, { language: null });
    answer = bundle => ({ ...mark(bundle), source_language: 'en' });
    expect(await translateDocument(OWNER_ID, d.id, 'en', { persistLanguage: false })).toMatchObject({ status: 'same' });
    expect((await getStore().documents.findFor(OWNER_ID, d.id))?.language).toBeNull(); // still not written by a reader
    const asked = calls.length;
    expect(await translateDocument(OWNER_ID, d.id, 'en', { cachedOnly: true })).toMatchObject({ status: 'same', title: 'Buletin de analize' });
    expect(await translateDocument(OWNER_ID, d.id, 'en', { persistLanguage: false })).toMatchObject({ status: 'same' });
    expect(calls).toHaveLength(asked);
  });

  it('when the provider refuses a reply, asks again in halves: one refused text costs that text, not the document', async () => {
    const d = await romanian();
    // The provider refuses anything that carries "Repaus" (a recitation block), in whatever company.
    answer = bundle => {
      if (bundle.fields.some(f => f.value === 'Repaus')) throw new LlmBlockedError('Finish reason: RECITATION');
      return mark(bundle);
    };
    const result = await translateDocument(OWNER_ID, d.id, 'en');
    if (result === null || result === 'not_found') throw new Error('expected a partial translation');
    expect(result.fields[d.known]).toEqual({ label: null, value: 'EN[Anemie]' });
    expect(result.fields[d.custom].value).toBe('Repaus'); // the original, since it was refused alone
    expect(result.measurements[d.measurementId]).toBe('EN[Hemoglobina]');
    // What was usable is kept, and says that it is not whole.
    expect(await translateDocument(OWNER_ID, d.id, 'en', { cachedOnly: true })).toMatchObject({ status: 'cached', incomplete: true });
  });

  it('asks again, for the missing part alone, once the pause has passed, and then the copy is whole', async () => {
    const d = await romanian();
    const get = (url: string) => app.inject({ method: 'GET', url, headers: { cookie } });
    let refuse = true;
    answer = bundle => {
      if (refuse && bundle.fields.some(f => f.value === 'Repaus')) throw new LlmBlockedError('Finish reason: RECITATION');
      return mark(bundle);
    };
    expect(await translateDocument(OWNER_ID, d.id, 'en')).toMatchObject({ status: 'translated', incomplete: true });
    expect((await get(`/api/documents/${d.id}/translation?lang=en&cached=1`)).statusCode).toBe(204); // not whole: the page goes on and asks
    const before = calls.length;

    // Within the pause nothing is asked, and what is kept is served.
    expect(await translateDocument(OWNER_ID, d.id, 'en')).toMatchObject({ status: 'cached', incomplete: true });
    expect(calls).toHaveLength(before);

    refuse = false;
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(Date.now() + 11 * 60_000);
      const whole = await translateDocument(OWNER_ID, d.id, 'en');
      if (whole === null || whole === 'not_found') throw new Error('expected a translation');
      expect(whole.incomplete).toBeUndefined();
      expect(whole.fields[d.custom].value).toBe('EN[Repaus]');
      expect(whole.fields[d.known].value).toBe('EN[Anemie]'); // kept from before
    } finally { vi.useRealTimers(); }
    const sent = calls.slice(before);
    expect(sent.flatMap(c => c.bundle.fields.map(f => f.value))).toEqual(['Repaus']); // only what was missing
    expect(sent.every(c => c.bundle.title === null && c.bundle.measurements.length === 0)).toBe(true);

    const kept = await translateDocument(OWNER_ID, d.id, 'en', { cachedOnly: true });
    expect(kept).toMatchObject({ status: 'cached' });
    expect((kept as { incomplete?: boolean }).incomplete).toBeUndefined();
    expect((await get(`/api/documents/${d.id}/translation?lang=en&cached=1`)).statusCode).toBe(200);
  });

  it('falls back to the original for anything the model left out', async () => {
    const d = await romanian();
    // The model leaves out the summary and the second field, and does so again when asked for just those.
    answer = bundle => ({ ...mark(bundle), summary: null, fields: bundle.fields.length > 1 ? mark(bundle).fields.slice(0, 1) : [] });
    const result = await translateDocument(OWNER_ID, d.id, 'en');
    if (result === null || result === 'not_found') throw new Error('expected a translation');
    expect(result.ai_summary).toBe('Rezumat');
    expect(result.fields[d.custom].value).toBe('Repaus');
    expect(result.fields[d.known].value).toBe('EN[Anemie]');
    expect(calls).toHaveLength(4); // head and body, and each asked again for what was missing
    // What was usable is kept, and the copy says that it is not whole, so it is not served as whole.
    expect(result.incomplete).toBe(true);
    expect(await getStore().translations.get(OWNER_ID, d.id, 'en')).not.toBeNull();
  });

  it('asks again for a value that rambles, and uses the original if it still does', async () => {
    const me = await solo();
    const d = await romanian(me);
    const ramble = (text: string) => `${text} -> ${text} (${text}) -> ${text}`.repeat(3);
    let first = true;
    answer = bundle => {
      const got = mark(bundle);
      if (first) { first = false; return { ...got, title: ramble(bundle.title ?? '') }; }
      return got;
    };
    const result = await translateDocument(me, d.id, 'en');
    if (result === null || result === 'not_found') throw new Error('expected a translation');
    expect(result.title).toBe('EN[Buletin de analize]');
    expect(calls).toHaveLength(3); // the head, the head's title again, the body
    expect(await getStore().translations.get(me, d.id, 'en')).not.toBeNull();
  });

  it('learns the language of a document that has none from the model, and does not translate it into itself', async () => {
    const d = await romanian();
    await getStore().documents.update(OWNER_ID, d.id, { language: null });
    answer = bundle => ({ ...mark(bundle), source_language: 'ro' });
    const same = await translateDocument(OWNER_ID, d.id, 'ro');
    expect(same).toMatchObject({ status: 'same' });
    expect((await getStore().documents.findFor(OWNER_ID, d.id))?.language).toBe('ro');
    expect(await getStore().translations.get(OWNER_ID, d.id, 'ro')).toBeNull();
    // Now that it is known, the other languages are translated from it.
    answer = mark;
    expect(await translateDocument(OWNER_ID, d.id, 'en')).toMatchObject({ status: 'translated', source_language: 'ro' });
    expect(calls.at(-1)?.source).toBe('Romanian');
  });

  it('delivers the title, summary and notes first, and the fields and results after', async () => {
    const me = await solo();
    const d = await romanian(me);
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    // The second call (fields and results) waits until the test lets it go.
    answer = bundle => mark(bundle);
    const llm = { translate: async (bundle: TranslationBundle, target: string, source: string | null) => {
      calls.push({ bundle, target, source });
      if (bundle.title === null) await gate;
      return mark(bundle);
    } } as unknown as ChatLlm;
    resetChatLlm(llm);

    const head = await translateDocument(me, d.id, 'en', { part: 'head' });
    if (head === null || head === 'not_found') throw new Error('expected a head');
    expect(head).toMatchObject({ part: 'head', title: 'EN[Buletin de analize]', ai_summary: 'EN[Rezumat]', user_notes: 'EN[Notele mele]' });
    expect(head.fields).toEqual({});
    expect(Object.values(head.doctors)).toEqual(['EN[medic primar]']);
    expect(await getStore().translations.get(me, d.id, 'en')).toBeNull(); // not kept until it is whole

    const whole = translateDocument(me, d.id, 'en'); // joins the run in progress
    release();
    const full = await whole;
    if (full === null || full === 'not_found') throw new Error('expected the whole');
    expect(full).toMatchObject({ part: 'full' });
    expect(full.fields[d.custom].value).toBe('EN[Repaus]');
    expect(calls).toHaveLength(2);
    expect(await getStore().translations.get(me, d.id, 'en')).not.toBeNull();
  });

  it('splits a long document into pieces so no reply has to carry all of it, and puts it back together', async () => {
    const d = await romanian();
    const store = getStore();
    for (let i = 0; i < 230; i++) {
      await store.fields.create(OWNER_ID, { id: uuidv4(), documentId: d.id, pageId: d.pageId, label: 'finding', value: `valoare ${i}`, sourceSnippet: null, bbox: null, confidence: 1 });
    }
    const result = await translateDocument(OWNER_ID, d.id, 'en');
    if (result === null || result === 'not_found') throw new Error('expected a translation');
    expect(calls.length).toBeGreaterThanOrEqual(3);
    expect(calls.every(c => c.bundle.fields.length <= 100)).toBe(true);
    expect(Object.keys(result.fields)).toHaveLength(232);
    expect(Object.values(result.fields).every(f => f.value.startsWith('EN['))).toBe(true);
  });

  it('does nothing when switched off, and never calls the model', async () => {
    process.env.SPINE_TRANSLATION = 'off';
    const d = await romanian();
    expect(await translateDocument(OWNER_ID, d.id, 'en')).toMatchObject({ status: 'off', title: 'Buletin de analize' });
    expect(calls).toHaveLength(0);
  });

  it('with cachedOnly, answers null until something has been kept, and never calls the model', async () => {
    const d = await romanian();
    expect(await translateDocument(OWNER_ID, d.id, 'en', { cachedOnly: true })).toBeNull();
    expect(calls).toHaveLength(0);
    await translateDocument(OWNER_ID, d.id, 'en');
    expect(await translateDocument(OWNER_ID, d.id, 'en', { cachedOnly: true })).toMatchObject({ status: 'cached' });
  });

  it('says not_found for a document that is another user’s', async () => {
    const other = await createTestUser('translator-else@spine.test');
    const theirs = await romanian(other.id);
    expect(await translateDocument(OWNER_ID, theirs.id, 'en')).toBe('not_found');
    expect(calls).toHaveLength(0);
  });
});

describe('what is kept goes with the document', () => {
  it('is removed when the document is, when the upload is, and when the user is', async () => {
    const store = getStore();
    // A document with nothing hanging off it, so that deleting it is only about the translation.
    const sf = await seedSourceFile({ status: 'done' });
    const bare = uuidv4();
    await store.documents.create(OWNER_ID, { id: bare, sourceFileId: sf, pageStart: 1, pageEnd: 1, title: 'Titlu', language: 'ro' });
    await translateDocument(OWNER_ID, bare, 'en');
    expect(await store.translations.get(OWNER_ID, bare, 'en')).not.toBeNull();
    await store.documents.delete(OWNER_ID, bare); // a foreign key would refuse this if the row stayed
    expect(await store.translations.get(OWNER_ID, bare, 'en')).toBeNull();

    const b = await romanian();
    await translateDocument(OWNER_ID, b.id, 'en');
    await store.sourceFiles.clearDerived(OWNER_ID, b.sf);
    expect(await store.translations.get(OWNER_ID, b.id, 'en')).toBeNull();

    const other = await createTestUser('translator-gone@spine.test');
    const c = await romanian(other.id);
    await translateDocument(other.id, c.id, 'fr');
    await expect(store.users.delete(other.id)).resolves.toBeUndefined();
  });

  it('is not read by anyone but the owner', async () => {
    const store = getStore();
    const d = await romanian();
    await translateDocument(OWNER_ID, d.id, 'en');
    const other = await createTestUser('translator-peek@spine.test');
    expect(await store.translations.get(other.id, d.id, 'en')).toBeNull();
    await store.translations.put(other.id, d.id, 'en', 'x', '{}', 'now'); // not their document: nothing written
    expect((await store.translations.get(OWNER_ID, d.id, 'en'))?.sourceHash).not.toBe('x');
  });
});

describe('the routes', () => {
  const get = (url: string, c: string | null = cookie) => app.inject({ method: 'GET', url, headers: c ? { cookie: c } : {} });
  const link = async (scope: 'all' | 'document_ids', value: unknown, extra: object = {}) => {
    const res = await app.inject({ method: 'POST', url: '/api/share-links', headers: { cookie }, payload: { scope, scope_value: value, expires_days: 7, ...extra } });
    expect(res.statusCode).toBe(201);
    return res.json() as { id: string };
  };
  const settle = async (check: () => Promise<boolean>) => {
    for (let i = 0; i < 100; i++) { if (await check()) return; await new Promise(r => setTimeout(r, 10)); }
    throw new Error('did not settle');
  };

  it('GET /api/documents/:id/translation?cached=1 looks only at what is kept: 204 and no model call when nothing is, the kept copy once there is one', async () => {
    const d = await romanian();
    const miss = await get(`/api/documents/${d.id}/translation?lang=en&cached=1`);
    expect(miss.statusCode).toBe(204);
    expect(calls).toHaveLength(0);
    await get(`/api/documents/${d.id}/translation?lang=en`);
    const calledFor = calls.length;
    const hit = await get(`/api/documents/${d.id}/translation?lang=en&cached=1`);
    expect(hit.statusCode).toBe(200);
    expect(hit.json()).toMatchObject({ status: 'cached', title: 'EN[Buletin de analize]' });
    expect(calls).toHaveLength(calledFor);
    expect((await get(`/api/documents/${d.id}/translation?lang=en&cached=1`, null)).statusCode).toBe(401);
  });

  it('GET /api/documents/:id/translation: the owner reads a document in a language; bad language 400, not theirs 404, no session 401', async () => {
    const d = await romanian();
    const ok = await get(`/api/documents/${d.id}/translation?lang=en`);
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ status: 'translated', title: 'EN[Buletin de analize]' });
    expect((await get(`/api/documents/${d.id}/translation?lang=xx`)).statusCode).toBe(400);
    // A language the screens are not written in is still one documents are translated into, named to the model from the list.
    expect((await get(`/api/documents/${d.id}/translation?lang=it`)).json()).toMatchObject({ status: 'translated', language: 'it' });
    expect(calls.at(-1)?.target).toBe('Italian');
    expect((await get(`/api/documents/${d.id}/translation`)).statusCode).toBe(400);
    expect((await get(`/api/documents/${uuidv4()}/translation?lang=en`)).statusCode).toBe(404);
    expect((await get(`/api/documents/${d.id}/translation?lang=en`, null)).statusCode).toBe(401);
    answer = () => null;
    const d2 = await romanian();
    expect((await get(`/api/documents/${d2.id}/translation?lang=fr`)).statusCode).toBe(502);
  });

  it('GET /api/share/:shareId/documents/:id/translation: only a document the link covers, only the languages offered', async () => {
    const inside = await romanian();
    const outside = await romanian();
    const { id: shareId } = await link('document_ids', [inside.id]);
    const ok = await get(`/api/share/${shareId}/documents/${inside.id}/translation?lang=en`, null);
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ status: 'translated', title: 'EN[Buletin de analize]' });
    expect((await get(`/api/share/${shareId}/documents/${outside.id}/translation?lang=en`, null)).statusCode).toBe(404);
    expect((await get(`/api/share/${shareId}/documents/${inside.id}/translation?lang=xx`, null)).statusCode).toBe(400);
    expect((await get(`/api/share/${uuidv4()}/documents/${inside.id}/translation?lang=en`, null)).statusCode).toBe(410);
    const text = ok.body;
    for (const forbidden of ['user_id', OWNER_ID, 'secret source', 'source_snippet']) expect(text).not.toContain(forbidden);
  });

  it('a second reader of the same language is served what the first caused to be kept', async () => {
    const d = await romanian();
    const { id: shareId } = await link('document_ids', [d.id]);
    await get(`/api/share/${shareId}/documents/${d.id}/translation?lang=en`, null);
    const second = await get(`/api/share/${shareId}/documents/${d.id}/translation?lang=en`, null);
    expect(second.json()).toMatchObject({ status: 'cached' });
    expect(calls).toHaveLength(2);
  });

  it('the share list in a language: pending at first, translating in the background, then ready', async () => {
    const d = await romanian();
    const { id: shareId } = await link('document_ids', [d.id]);
    const first = (await get(`/api/share/${shareId}/documents?lang=en`, null)).json() as Array<{ id: string; translation: { title: string } | null; translation_pending: boolean }>;
    expect(first[0]).toMatchObject({ id: d.id, translation: null, translation_pending: true });

    await settle(async () => ((await get(`/api/share/${shareId}/documents?lang=en`, null)).json() as Array<{ translation_pending: boolean }>)[0].translation_pending === false);
    const ready = (await get(`/api/share/${shareId}/documents?lang=en`, null)).json() as Array<{ translation: { title: string; status: string } }>;
    expect(ready[0].translation).toMatchObject({ status: 'cached', title: 'EN[Buletin de analize]' });
    expect(calls).toHaveLength(2);
  });

  it('the share list records no language on a document that had none: a share\'s reader writes nothing, so what it keeps is made as the owner would make it', async () => {
    const d = await romanian();
    await getStore().documents.update(OWNER_ID, d.id, { language: null });
    answer = bundle => ({ ...mark(bundle), source_language: 'ro' });
    const { id: shareId } = await link('document_ids', [d.id]);
    await get(`/api/share/${shareId}/documents?lang=en`, null);
    await settle(async () => ((await get(`/api/share/${shareId}/documents?lang=en`, null)).json() as Array<{ translation_pending: boolean }>)[0].translation_pending === false);
    // The list asked again once the translation was kept: that is when it used to record the language the model named.
    expect(((await get(`/api/share/${shareId}/documents?lang=en`, null)).json() as Array<{ translation: { title: string } }>)[0].translation).toMatchObject({ title: 'EN[Buletin de analize]' });
    expect((await getStore().documents.findFor(OWNER_ID, d.id))!.language).toBeNull();
  });

  it('the share list shows a document that could not be translated in its original, and stops saying it is translating', async () => {
    const d = await romanian();
    const { id: shareId } = await link('document_ids', [d.id]);
    answer = () => null;
    expect(((await get(`/api/share/${shareId}/documents?lang=en`, null)).json() as Array<{ translation_pending: boolean }>)[0].translation_pending).toBe(true);
    await settle(async () => ((await get(`/api/share/${shareId}/documents?lang=en`, null)).json() as Array<{ translation_pending: boolean }>)[0].translation_pending === false);
    const shown = (await get(`/api/share/${shareId}/documents?lang=en`, null)).json() as Array<{ translation: { status: string; title: string } }>;
    expect(shown[0].translation).toMatchObject({ status: 'unavailable', title: 'Buletin de analize' });
  });

  it('the share list without a language is as it was, and a language the page cannot offer is ignored', async () => {
    const d = await romanian();
    const { id: shareId } = await link('document_ids', [d.id]);
    for (const url of [`/api/share/${shareId}/documents`, `/api/share/${shareId}/documents?lang=xx`]) {
      const body = (await get(url, undefined)).json() as Array<Record<string, unknown>>;
      expect(body[0]).not.toHaveProperty('translation');
    }
    expect(calls).toHaveLength(0);
  });

  it('a link made in a language has its documents translated already, and its page starts in that language', async () => {
    const d = await romanian();
    const { id: shareId } = await link('document_ids', [d.id], { language: 'en' });
    await settle(async () => (await getStore().translations.get(OWNER_ID, d.id, 'en')) !== null);
    expect((await get(`/api/share/${shareId}/documents/${d.id}/translation?lang=en`, null)).json()).toMatchObject({ status: 'cached' });

    const meta = (await get(`/api/share/${shareId}/meta`, null)).json();
    expect(meta).toMatchObject({ language: 'en', languages: [...SUPPORTED_LANGUAGES], translation: true, chat: false, landing_url: '/', overview: null });
    const plain = await link('document_ids', [d.id]);
    expect((await get(`/api/share/${plain.id}/meta`, null)).json().language).toBeNull();
    expect((await get(`/api/share/${uuidv4()}/meta`, null)).statusCode).toBe(410);
  });

  it('refuses a language that is not offered when making a link, and lists the choice for the owner', async () => {
    const d = await romanian();
    for (const language of ['xx', 7, 'EN', 'Italian']) {
      const res = await app.inject({ method: 'POST', url: '/api/share-links', headers: { cookie }, payload: { scope: 'document_ids', scope_value: [d.id], language } });
      expect(res.statusCode, String(language)).toBe(400);
    }
    const made = await link('all', undefined, { language: 'fr' });
    const listed = (await get('/api/share-links')).json() as Array<{ id: string; language: string | null }>;
    expect(listed.find(l => l.id === made.id)?.language).toBe('fr');
  });

  it('PATCH can correct the language a document is written in', async () => {
    const d = await romanian();
    const res = await app.inject({ method: 'PATCH', url: `/api/documents/${d.id}`, headers: { cookie }, payload: { language: 'HU' } });
    expect(res.statusCode).toBe(200);
    expect((await getStore().documents.findFor(OWNER_ID, d.id))?.language).toBe('hu');
    expect((await app.inject({ method: 'PATCH', url: `/api/documents/${d.id}`, headers: { cookie }, payload: { language: 'not a code' } })).statusCode).toBe(400);
    await app.inject({ method: 'PATCH', url: `/api/documents/${d.id}`, headers: { cookie }, payload: { language: '' } });
    expect((await getStore().documents.findFor(OWNER_ID, d.id))?.language).toBeNull();
    void vi; void seedShareLink;
  });
});

describe('one heading, one name', () => {
  it('gives a second paper with the same printed title the first one’s translation, without asking for it again', async () => {
    const me = await solo();
    const first = await romanian(me);
    const second = await romanian(me);
    answer = bundle => ({ ...mark(bundle), title: bundle.title ? `Lab report ${calls.length}` : null });
    const one = await translateDocument(me, first.id, 'en');
    calls.length = 0;
    const two = await translateDocument(me, second.id, 'en');
    if (!one || one === 'not_found' || !two || two === 'not_found') throw new Error('expected translations');
    expect(two.title).toBe(one.title);
    expect(calls.some(c => c.bundle.title !== null)).toBe(false);
  });
});

describe('one heading, one name, when what follows it differs', () => {
  /** Two papers under one printed heading, each with its own subject, and a model that names the heading differently each time. */
  async function twoUnderOneHeading() {
    const me = await solo();
    const first = await romanian(me);
    const second = await romanian(me);
    await getStore().documents.update(me, first.id, { title: 'BULETIN DE ANALIZE MEDICALE: Funcție tiroidiană' });
    await getStore().documents.update(me, second.id, { title: 'Buletin de analize medicale: Profil lipidic' });
    const names = ['Medical test report', 'MEDICAL LABORATORY REPORT'];
    let n = 0;
    answer = bundle => ({ ...mark(bundle), title: bundle.title ? `${names[n++ % 2]}: ${bundle.title.split(':')[1].trim()} (en)` : null });
    return { me, first, second };
  }
  const titleOf = (d: Awaited<ReturnType<typeof translateDocument>>) => { if (!d || d === 'not_found') throw new Error('expected a translation'); return d.title; };

  it('gives the second paper the heading the first one was given, and its own subject', async () => {
    const { me, first, second } = await twoUnderOneHeading();
    expect(titleOf(await translateDocument(me, first.id, 'en'))).toBe('Medical test report: Funcție tiroidiană (en)');
    expect(titleOf(await translateDocument(me, second.id, 'en'))).toBe('Medical test report: Profil lipidic (en)');
  });

  it('gives two papers translated at the same time one heading', async () => {
    const { me, first, second } = await twoUnderOneHeading();
    const [one, two] = await Promise.all([translateDocument(me, first.id, 'en'), translateDocument(me, second.id, 'en')]);
    expect(titleOf(one)?.split(':')[0]).toBe(titleOf(two)?.split(':')[0]);
  });
});

describe('a heading the model left as printed', () => {
  it('is not kept, so the next paper under it does not start in the paper’s language and end in the reader’s', async () => {
    const me = await solo();
    const first = await romanian(me);
    const second = await romanian(me);
    await getStore().documents.update(me, first.id, { title: 'Buletin de analize: hematologie' });
    await getStore().documents.update(me, second.id, { title: 'Buletin de analize: profil lipidic' });
    // The first time the heading comes back untranslated, the second time translated.
    const headings = ['Buletin de analize', 'Analysis report'];
    let n = 0;
    answer = bundle => ({ ...mark(bundle), title: bundle.title ? `${headings[n++ % 2]}: ${bundle.title.split(':')[1].trim()} (en)` : null });
    const titleOf = (d: Awaited<ReturnType<typeof translateDocument>>) => { if (!d || d === 'not_found') throw new Error('expected a translation'); return d.title; };
    await translateDocument(me, first.id, 'en');
    expect(titleOf(await translateDocument(me, second.id, 'en'))).toBe('Analysis report: profil lipidic (en)');
  });
});

describe('titles of the owner’s documents in a language (the chat’s sources)', () => {
  const titles = (ids: string[], lang = 'en', who = cookie) =>
    app.inject({ method: 'GET', url: `/api/translations/titles?lang=${lang}&ids=${ids.join(',')}`, headers: { cookie: who } });

  it('gives a translated title once it is cached, and asks again until then', async () => {
    const d = await romanian();
    const first = await titles([d.id]);
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual({ titles: {}, summaries: {}, pending: true }); // translating has started in the background

    await translateDocument(OWNER_ID, d.id, 'en');
    expect((await titles([d.id])).json()).toEqual({ titles: { [d.id]: 'EN[Buletin de analize]' }, summaries: { [d.id]: 'EN[Rezumat]' }, pending: false });
  });

  it('asks a list’s call for the title and the summary only, and the document’s own translation then asks only for the rest', async () => {
    const account = await createTestUser(`list-${uuidv4()}@spine.test`);
    const me = account.id;
    const who = await loginAs(app, account.email, account.password);
    const d = await romanian(me);
    await titles([d.id], 'en', who);
    for (let i = 0; i < 50 && !(await titles([d.id], 'en', who)).json().titles[d.id]; i++) await new Promise(r => setTimeout(r, 10));
    expect((await titles([d.id], 'en', who)).json()).toEqual({ titles: { [d.id]: 'EN[Buletin de analize]' }, summaries: { [d.id]: 'EN[Rezumat]' }, pending: false });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ forList: true, bundle: { title: 'Buletin de analize', summary: 'Rezumat', notes: null, fields: [], measurements: [], doctors: [] } });
    calls.length = 0;
    const whole = await translateDocument(me, d.id, 'en');
    if (whole === null || whole === 'not_found') throw new Error('expected a translation');
    expect(calls.every(c => !c.forList && c.bundle.title === null && c.bundle.summary === null)).toBe(true);
    expect(whole).toMatchObject({ title: 'EN[Buletin de analize]', user_notes: 'EN[Notele mele]' });
    expect(whole.fields[d.known]).toEqual({ label: null, value: 'EN[Anemie]' });
  });

  it('says why a list’s translation stopped, starts nothing more while it is stopped, and forgets it once one works', async () => {
    const other = await createTestUser(`stop-${uuidv4()}@spine.test`);
    const who = await loginAs(app, other.email, other.password);
    const d = await romanian(other.id);
    answer = () => { throw new Error('the relay answered 402: this is not part of the account’s plan'); };
    await titles([d.id], 'en', who);
    for (let i = 0; i < 50 && calls.length === 0; i++) await new Promise(r => setTimeout(r, 10));
    await new Promise(r => setTimeout(r, 20));
    expect((await titles([d.id], 'en', who)).json()).toEqual({ titles: {}, summaries: {}, pending: false, stopped: 'plan' });
    const asked = calls.length;
    await titles([d.id], 'en', who);
    expect(calls).toHaveLength(asked);
    // A document's own translation failing does not stop the lists: a plan can give one and not the other.
    expect(translationStopped(other.id, 'en', 'document')).toBeNull();
  });

  it('says null for a document already in that language, and nothing for one that is not theirs', async () => {
    const d = await romanian();
    expect((await titles([d.id], 'ro')).json().titles[d.id] ?? null).toBeNull();

    const stranger = await createTestUser('stranger@spine.test');
    const theirs = await romanian(stranger.id);
    const res = await titles([theirs.id]);
    expect(res.json()).toEqual({ titles: {}, summaries: {}, pending: false });
    expect(calls).toHaveLength(0);
  });

  it('does nothing when translating is off or the language is unknown, and caps the list', async () => {
    const d = await romanian();
    expect((await titles([d.id], 'xx')).json()).toEqual({ titles: {}, summaries: {}, pending: false });
    process.env.SPINE_TRANSLATION = 'off';
    expect((await titles([d.id])).json()).toEqual({ titles: {}, summaries: {}, pending: false });
    expect(calls).toHaveLength(0);
    process.env.SPINE_TRANSLATION = 'on';
    const many = Array.from({ length: 40 }, (_, i) => `id-${i}`);
    expect((await titles(many)).statusCode).toBe(200);
  });

  it('gives the title while it still matches the document, whatever else on it changed, and not after the title itself changed', async () => {
    const d = await romanian();
    await translateDocument(OWNER_ID, d.id, 'en');
    const store = getStore();

    await store.documents.update(OWNER_ID, d.id, { user_notes: 'Alte note', ai_summary: 'Rezumat nou' });
    await store.fields.update(OWNER_ID, d.id, d.custom, { label: 'observatie speciala', value: 'Repaus la pat' });
    calls.length = 0;
    // the summary was changed too, so it is not given (and is made again in the background); the title still is
    const changed = (await titles([d.id])).json();
    expect(changed).toEqual({ titles: { [d.id]: 'EN[Buletin de analize]' }, summaries: {}, pending: true });

    await store.documents.update(OWNER_ID, d.id, { title: 'Alt buletin' });
    const renamed = (await titles([d.id])).json();
    expect(renamed.titles[d.id] ?? null).toBeNull(); // never the old title for the new one
    expect(renamed.pending).toBe(true);
    await vi.waitFor(async () => expect((await titles([d.id])).json().titles[d.id]).toBe('EN[Alt buletin]'));
  });

  it('gives the title of a translation kept before the parts had digests, once it is checked against the whole document', async () => {
    const d = await romanian();
    await translateDocument(OWNER_ID, d.id, 'en');
    const store = getStore();
    const row = (await store.translations.get(OWNER_ID, d.id, 'en'))!;
    const { parts: _parts, ...old } = JSON.parse(row.content) as Record<string, unknown>;
    await store.translations.put(OWNER_ID, d.id, 'en', row.sourceHash, JSON.stringify(old), row.createdAt);
    expect((await titles([d.id])).json().titles[d.id]).toBe('EN[Buletin de analize]');
    expect(JSON.parse((await store.translations.get(OWNER_ID, d.id, 'en'))!.content).parts).toBeTruthy();

    await store.documents.update(OWNER_ID, d.id, { ai_summary: 'Rezumat nou' }); // the whole is stale; the title is not, and now says so on its own
    expect((await titles([d.id])).json().titles[d.id]).toBe('EN[Buletin de analize]');
  });

  it('gives a kept title when translating is off (a sample’s, or one made earlier), and asks for no other', async () => {
    const d = await romanian();
    await translateDocument(OWNER_ID, d.id, 'en');
    const other = await romanian();
    process.env.SPINE_TRANSLATION = 'off';
    expect((await titles([d.id, other.id])).json()).toEqual({ titles: { [d.id]: 'EN[Buletin de analize]' }, summaries: { [d.id]: 'EN[Rezumat]' }, pending: false });
  });

  it('gives the summary on its own digest too: a changed title keeps the summary, a changed summary keeps the title', async () => {
    const d = await romanian();
    await translateDocument(OWNER_ID, d.id, 'en');
    const store = getStore();
    await store.documents.update(OWNER_ID, d.id, { title: 'Alt buletin' });
    calls.length = 0;
    const res = (await titles([d.id])).json();
    expect(res.summaries).toEqual({ [d.id]: 'EN[Rezumat]' });
    expect(res.titles[d.id] ?? null).toBeNull();
    expect(res.pending).toBe(true);
  });

  it('needs a session', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/translations/titles?lang=en&ids=x' })).statusCode).toBe(401);
  });
});

describe('specialties and test names in a language (the doctors and the trends)', () => {
  const names = (lang = 'en', who = cookie) => app.inject({ method: 'GET', url: `/api/translations/terms?lang=${lang}`, headers: { cookie: who } });

  /** Names no other test of this file has, so what the route gives for them is this test's alone. */
  async function uniquely(d: Awaited<ReturnType<typeof romanian>>, tag: string) {
    const store = getStore();
    await store.measurements.update(OWNER_ID, d.id, d.measurementId, { name: `Hb-${tag}`, canonical: `hemoglobin-${tag}`, valueText: '13,5', valueNum: 13.5, unit: 'g/dL', refLow: 12, refHigh: 16, flag: null, takenOn: '2026-01-01' });
    const doctor = (await store.doctors.upsert(OWNER_ID, { name: `Dr ${tag}`, specialty: `chirurg-${tag}` }, '2026-01-01'))!;
    await store.doctors.link(OWNER_ID, d.id, doctor, 'author');
    return { test: `Hb-${tag}`, specialty: `chirurg-${tag}`, doctor };
  }

  it('translates what has none in one call, in the background, keeps it by the text, and then asks no model', async () => {
    const d = await romanian();
    const { test, specialty } = await uniquely(d, uuidv4().slice(0, 8));
    calls.length = 0;
    const first = (await names()).json();
    expect(first.pending).toBe(true);
    expect(first.specialties[specialty]).toBeUndefined(); // the original shows until it is ready
    await vi.waitFor(async () => expect((await names()).json().specialties[specialty]).toBe(`EN[${specialty}]`));
    const done = (await names()).json();
    expect(done.tests[test]).toBe(`EN[${test}]`);
    expect(done.pending).toBe(false);

    const asked = calls.filter(c => c.bundle.doctors.some(x => x.specialty === specialty));
    expect(asked).toHaveLength(1); // the specialties and the tests together, not one call each
    expect(JSON.stringify(asked[0].bundle)).toContain(test);
    expect(asked[0].bundle).toMatchObject({ title: null, summary: null, notes: null, fields: [] });

    calls.length = 0;
    await names(); await names();
    expect(calls).toHaveLength(0);
  });

  it('one translation for a text, whoever has it, and an edited name is a new text with nothing stale', async () => {
    const tag = uuidv4().slice(0, 8);
    const [a, b] = [await romanian(), await romanian()];
    const { specialty, doctor } = await uniquely(a, tag);
    await getStore().doctors.link(OWNER_ID, b.id, doctor, 'author'); // two documents name the same doctor
    await names();
    await vi.waitFor(async () => expect((await names()).json().specialties[specialty]).toBe(`EN[${specialty}]`));

    await getStore().doctors.update(OWNER_ID, doctor, { specialty: `chirurg-nou-${tag}` });
    const edited = (await names()).json();
    expect(edited.specialties[specialty]).toBeUndefined(); // the old words are not shown for the new text
    expect(edited.pending).toBe(true);
    await vi.waitFor(async () => expect((await names()).json().specialties[`chirurg-nou-${tag}`]).toBe(`EN[chirurg-nou-${tag}]`));
  });

  it('translates a reminder’s words as a sentence (where a field’s value goes), and a share is never given them', async () => {
    const tag = uuidv4().slice(0, 8);
    const d = await romanian();
    const words = `Control la endocrinolog peste 3 luni ${tag}`;
    await getStore().reminders.propose(OWNER_ID, d.id, [{ id: uuidv4(), text: words, dueOn: '2027-03-01', sourcePage: 1 }], '2026-12-01T00:00:00Z');
    calls.length = 0;
    await names();
    await vi.waitFor(async () => expect((await names()).json().reminders[words]).toBe(`EN[${words}]`));
    const asked = calls.find(c => c.bundle.fields.some(f => f.value === words));
    expect(asked).toBeDefined();
    expect(JSON.stringify(asked!.bundle.measurements)).not.toContain(words);
  });

  it('translates the words the owner wrote, a tag and an episode title, as terms too, and never a tag the app made', async () => {
    const tag = uuidv4().slice(0, 8);
    const d = await romanian();
    const store = getStore();
    await store.tags.setForDocument(OWNER_ID, d.id, [`plamani-${tag}`, 'cardiology']);
    await store.episodes.create(OWNER_ID, { id: uuidv4(), title: `Pneumonie din martie ${tag}`, state: 'confirmed', source: 'owner', documentIds: [d.id] }, '2026-03-01');
    calls.length = 0;
    await names();
    await vi.waitFor(async () => expect((await names()).json().tags[`plamani-${tag}`]).toBe(`EN[plamani-${tag}]`));
    const done = (await names()).json();
    expect(done.episodes[`Pneumonie din martie ${tag}`]).toBe(`EN[Pneumonie din martie ${tag}]`);
    // The tags an account starts with are the interface's own words: the model is not asked for them.
    expect(done.tags.cardiology).toBeUndefined();
    expect(JSON.stringify(calls.map(c => c.bundle))).not.toContain('"cardiology"');
  });

  it('gives a share’s reader the tags and episode titles of what it shares, and of nothing else', async () => {
    const tag = uuidv4().slice(0, 8);
    const [shared, other] = [await romanian(), await romanian()];
    const store = getStore();
    await store.tags.setForDocument(OWNER_ID, shared.id, [`partajat-${tag}`]);
    await store.tags.setForDocument(OWNER_ID, other.id, [`privat-${tag}`]);
    const made = await app.inject({ method: 'POST', url: '/api/share-links', headers: { cookie }, payload: { scope: 'document_ids', scope_value: [shared.id] } });
    const id = made.json().id as string;
    const get = () => app.inject({ method: 'GET', url: `/api/share/${id}/terms?lang=en` });
    await get();
    await vi.waitFor(async () => expect((await get()).json().tags[`partajat-${tag}`]).toBe(`EN[partajat-${tag}]`));
    expect((await get()).json().tags[`privat-${tag}`]).toBeUndefined();
    expect((await app.inject({ method: 'GET', url: '/api/share/nonexistent/terms?lang=en' })).statusCode).toBe(410);
    expect((await app.inject({ method: 'GET', url: `/api/share/${id}/terms?lang=xx` })).json()).toEqual({ specialties: {}, tests: {}, tags: {}, episodes: {}, overview: {}, pending: false });
  });

  // The owner met "Primary care physician G.P." as a specialty of its own on a shared link (2026-12-05): the grade had gone to the model with the specialty.
  it('translates a specialty without the grade before it, once for every way it is written', async () => {
    const tag = uuidv4().slice(0, 8);
    const [a, b] = [await romanian(), await romanian()];
    const store = getStore();
    const graded = `medic primar ortopedie-${tag}`;
    await store.doctors.link(OWNER_ID, a.id, (await store.doctors.upsert(OWNER_ID, { name: `Dr A ${tag}`, specialty: graded }, '2026-01-01'))!, 'author');
    await store.doctors.link(OWNER_ID, b.id, (await store.doctors.upsert(OWNER_ID, { name: `Dr B ${tag}`, specialty: `ortopedie-${tag}` }, '2026-01-01'))!, 'author');
    calls.length = 0;
    await names();
    await vi.waitFor(async () => expect((await names()).json().specialties[graded]).toBe(`EN[ortopedie-${tag}]`));
    expect((await names()).json().specialties[`ortopedie-${tag}`]).toBe(`EN[ortopedie-${tag}]`);
    const sent = calls.flatMap(c => c.bundle.doctors.map(d => d.specialty)).filter(x => x?.includes(tag));
    expect(sent, 'the grade is not sent, and the specialty once').toEqual([`ortopedie-${tag}`]);
  });

  it('uses a wording from the model only where it is a translation, and asks again after the pause', async () => {
    const d = await romanian();
    const { specialty } = await uniquely(d, uuidv4().slice(0, 8));
    answer = bundle => ({ ...mark(bundle), doctors: bundle.doctors.map(x => ({ id: x.id, specialty: `${x.specialty} -> ${'x'.repeat(200)}` })) });
    await names();
    await vi.waitFor(() => expect(calls.length).toBeGreaterThan(0));
    await new Promise(r => setTimeout(r, 50));
    expect((await names()).json().specialties[specialty]).toBeUndefined(); // a ramble is not kept; the original shows
  });

  it('asks nothing when translating is off, and is the owner’s alone for a language that is offered, with a session', async () => {
    const d = await romanian();
    const { specialty } = await uniquely(d, uuidv4().slice(0, 8));
    process.env.SPINE_TRANSLATION = 'off';
    calls.length = 0;
    expect((await names()).json()).toMatchObject({ pending: false });
    expect(calls).toHaveLength(0);
    process.env.SPINE_TRANSLATION = 'on';

    const stranger = await createTestUser('names-stranger@spine.test');
    expect(await keptTerms(stranger.id, 'en')).toEqual({ specialties: {}, tests: {}, tags: {}, episodes: {}, reminders: {}, pending: false });
    expect((await names('xx')).json()).toEqual({ specialties: {}, tests: {}, tags: {}, episodes: {}, pending: false });
    expect((await app.inject({ method: 'GET', url: '/api/translations/terms?lang=en' })).statusCode).toBe(401);
    expect(specialty).toBeTruthy();
  });
});
