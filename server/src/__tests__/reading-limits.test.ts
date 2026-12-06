import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { v4 as uuidv4 } from 'uuid';
import { buildTestApp } from './helpers/app.js';
import { seedPage, seedSourceFile, OWNER_ID } from './helpers/seed.js';
import { getStore } from 'spine-core/store/index.js';
import { chunkPages, mergeExtractions, readDocument, readDocumentsOrWait, rereadDocument } from 'spine-core/ingestion/document-reading.js';
import { AnswerCutError, EXTRACTION_FALLBACK, LlmBlockedError } from 'spine-core/llm/types.js';
import type { PageSummary } from 'spine-core/store/index.js';

/**
 * What the model sees of a document, and where its answers land. No text is left out and nobody is asked to make a document shorter:
 * one whose answer would not fit the task's cap is read in parts of whole pages and put together. The pages are labelled with their
 * real numbers so a field lands on the right page even for a document that starts after page 1.
 */
const mockExtractFields = vi.hoisted(() => vi.fn());
const mockSummariseParts = vi.hoisted(() => vi.fn());
vi.mock('spine-core/ingestion/extraction.js', () => ({ extractFields: mockExtractFields, summariseParts: mockSummariseParts }));

let app: Awaited<ReturnType<typeof buildTestApp>>;
const savedBudget = process.env.SPINE_LLM_CONTEXT_CHARS;
const savedSlots = process.env.SPINE_LLM_CONCURRENCY;

beforeAll(async () => { app = await buildTestApp(); });
afterAll(async () => { await app.close(); });
// Braces: a function returned from beforeEach is run as a cleanup hook, and mockReset returns the mock.
beforeEach(() => { mockExtractFields.mockReset(); mockSummariseParts.mockReset(); });
afterEach(() => {
  if (savedBudget === undefined) delete process.env.SPINE_LLM_CONTEXT_CHARS;
  else process.env.SPINE_LLM_CONTEXT_CHARS = savedBudget;
  if (savedSlots === undefined) delete process.env.SPINE_LLM_CONCURRENCY;
  else process.env.SPINE_LLM_CONCURRENCY = savedSlots;
});

/** The pages a call was about (the file's own numbers), and the room it asked with. */
const pagesAsked = (call: unknown[]): number[] => [...String(call[0]).matchAll(/--- page (\d+) ---/g)].map(m => Number(m[1]));
const asks = () => mockExtractFields.mock.calls.map(c => `${pagesAsked(c).join(',')}${c[7] === 'whole' ? ' whole' : ''}`);

const page = (n: number, text: string): PageSummary =>
  ({ id: `p${n}`, page_number: n, source_page: n, raw_text: text, is_continuation: null, continuation_confidence: null, image_width: 1, image_height: 1, extraction_source: 'ocr', hidden: false, rotation: 0 });

const extraction = (title: string, fields: Array<{ label: string; page_number: number; value?: string }> = []) => ({
  title, doc_date: null, provider: null, doc_type: 'other' as const, ai_summary: `${title} summary`, suggested_tags: [title.toLowerCase()], doctors: [], measurements: [],
  fields: fields.map(f => ({ label: f.label, value: f.value ?? f.label, group: null, source_snippet: 'x', page_number: f.page_number, confidence: 1 })),
});

describe('what the model is sent', () => {
  it('is the whole document, each page under its real page number', async () => {
    const sf = await seedSourceFile({ status: 'done' });
    const pages: PageSummary[] = [];
    for (const n of [4, 5, 6]) pages.push({ ...page(n, `text of page ${n}`), id: await seedPage(sf, { pageNumber: n, rawText: `text of page ${n}` }) });
    mockExtractFields.mockResolvedValue(extraction('Doc'));

    await readDocument(OWNER_ID, uuidv4(), pages);

    expect(mockExtractFields).toHaveBeenCalledTimes(1);
    expect(mockExtractFields.mock.calls[0][0]).toBe(
      '--- page 4 ---\ntext of page 4\n\n--- page 5 ---\ntext of page 5\n\n--- page 6 ---\ntext of page 6',
    );
  });

  it('is not cut at any size under the window, even for a long document', async () => {
    const pages = Array.from({ length: 60 }, (_, i) => page(i + 1, 'x'.repeat(3000))); // 180,000 characters
    expect(chunkPages(pages, 300_000)).toHaveLength(1);
    expect(chunkPages(pages, 300_000)[0].text.length).toBeGreaterThan(180_000);
    expect(chunkPages(pages, 300_000)[0].pages).toBe(60);
  });

  // The screen once said such a document was "too long to be read in one go" and told its owner to split it. A document is as long as it is.
  it('is every page of a document of sixty, in parts whose answers fit the task’s cap, with one summary written from the parts’', async () => {
    const pages = Array.from({ length: 60 }, (_, i) => page(i + 1, `${i + 1} `.padEnd(3000, 'x')));
    mockExtractFields.mockImplementation(async (text: string) => extraction(`Pages from ${pagesAsked([text])[0]}`));
    mockSummariseParts.mockResolvedValue('  One summary of the whole document.  ');

    const { extraction: read } = await readDocument(OWNER_ID, uuidv4(), pages);

    // 8,192 characters to a part at the default cap (65,536 tokens, eight to a character): two pages of 3,000.
    expect(asks()).toEqual(Array.from({ length: 30 }, (_, part) => `${part * 2 + 1},${part * 2 + 2}`));
    // Whole pages, none cut: every character of the document is in one call or another.
    expect(mockExtractFields.mock.calls.reduce((n, c) => n + String(c[0]).length, 0)).toBeGreaterThan(180_000);
    for (const call of mockExtractFields.mock.calls) expect(String(call[0]).length).toBeLessThanOrEqual(8192);
    // The plan is told the pages of each part, so each page is counted once.
    expect(mockExtractFields.mock.calls.flatMap(c => (c[6] as { pages: number[] } | undefined)?.pages ?? [])).toEqual([]);
    expect(mockExtractFields.mock.calls.map(c => c[5])).toEqual(Array.from({ length: 30 }, () => 2));
    // The first part names the document; the summary is of all of it.
    expect(read.title).toBe('Pages from 1');
    expect(mockSummariseParts).toHaveBeenCalledTimes(1);
    expect(mockSummariseParts.mock.calls[0]![0]).toEqual(Array.from({ length: 30 }, (_, part) => `Pages from ${part * 2 + 1} summary`));
    expect(read.ai_summary).toBe('One summary of the whole document.');
    expect(read.suggested_tags).toHaveLength(30);
  });

  it('is asked for no summary of a document read in one part', async () => {
    mockExtractFields.mockResolvedValue(extraction('Doc'));
    const { extraction: read } = await readDocument(OWNER_ID, uuidv4(), [page(1, 'a short letter'), page(2, 'its second page')]);
    expect(mockSummariseParts).not.toHaveBeenCalled();
    expect(read.ai_summary).toBe('Doc summary');
  });

  it('keeps the first part’s summary when the one of the whole document could not be written, whatever the reason', async () => {
    const pages = Array.from({ length: 12 }, (_, i) => page(i + 1, 'x'.repeat(3000)));
    mockExtractFields.mockImplementation(async (text: string) => extraction(`Pages from ${pagesAsked([text])[0]}`));
    for (const answer of [async () => null, async () => '   ', async () => { throw Object.assign(new Error('the model service is not answering'), { status: 503 }); }]) {
      mockSummariseParts.mockReset();
      mockSummariseParts.mockImplementation(answer);
      const { extraction: read } = await readDocument(OWNER_ID, uuidv4(), pages);
      expect(mockSummariseParts).toHaveBeenCalledTimes(1);
      // Read and kept: a document is not held back, nor its parts read again, for want of two sentences.
      expect(read.ai_summary).toBe('Pages from 1 summary');
    }
  });
});

describe('where a field lands', () => {
  it('on the page the model names by its marker, for a document that starts after page 1', async () => {
    const sf = await seedSourceFile({ status: 'done' });
    const ids: Record<number, string> = {};
    for (const n of [4, 5, 6]) ids[n] = await seedPage(sf, { pageNumber: n, rawText: `text ${n}` });
    const pages = [4, 5, 6].map(n => ({ ...page(n, `text ${n}`), id: ids[n] }));
    // The model says what the marker says: this value is under "--- page 5 ---".
    mockExtractFields.mockResolvedValue(extraction('Doc', [{ label: 'on five', page_number: 5 }, { label: 'on six', page_number: 6 }, { label: 'on four', page_number: 4 }]));

    const { fields } = await readDocument(OWNER_ID, uuidv4(), pages);

    const where = Object.fromEntries(fields.map(f => [f.label, Object.entries(ids).find(([, id]) => id === f.pageId)![0]]));
    expect(where).toEqual({ 'on five': '5', 'on six': '6', 'on four': '4' });
  });

  it('on the nearest page when the model names one the document does not have', async () => {
    const sf = await seedSourceFile({ status: 'done' });
    const a = await seedPage(sf, { pageNumber: 4 });
    const b = await seedPage(sf, { pageNumber: 5 });
    mockExtractFields.mockResolvedValue(extraction('Doc', [{ label: 'low', page_number: 1 }, { label: 'high', page_number: 99 }]));
    const { fields } = await readDocument(OWNER_ID, uuidv4(), [{ ...page(4, 'a'), id: a }, { ...page(5, 'b'), id: b }]);
    expect(fields.map(f => [f.label, f.pageId])).toEqual([['low', a], ['high', b]]);
  });
});

describe('a document longer than the context window', () => {
  it('is split at page boundaries into chunks that each fit, with no page lost or repeated', () => {
    const pages = Array.from({ length: 10 }, (_, i) => page(i + 1, 'x'.repeat(1000)));
    const chunks = chunkPages(pages, 3500).map(c => c.text);
    expect(chunkPages(pages, 3500).reduce((n, c) => n + c.pages, 0)).toBe(10);

    for (const chunk of chunks) expect(chunk.length).toBeLessThanOrEqual(3500);
    expect(chunks.length).toBeGreaterThan(1);
    const markers = chunks.flatMap(c => [...c.matchAll(/--- page (\d+) ---/g)].map(m => Number(m[1])));
    expect(markers).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });

  it('cuts a single page that is itself larger than the window, and only that', () => {
    const chunks = chunkPages([page(1, 'x'.repeat(50)), page(2, 'y'.repeat(10_000)), page(3, 'z'.repeat(50))], 1000).map(c => c.text);
    expect(chunks.every(c => c.length <= 1000)).toBe(true);
    expect(chunks.join('')).toContain('x'.repeat(50));
    expect(chunks.join('')).toContain('z'.repeat(50));
    expect(chunks.join('').match(/y+/)![0].length).toBeLessThan(1000);
  });

  it('gives a page with more text than a part holds a part of its own, whole: a part’s size cuts nothing, only the window does', () => {
    const parts = chunkPages([page(1, 'x'.repeat(50)), page(2, 'y'.repeat(10_000)), page(3, 'z'.repeat(50)), page(4, 'w'.repeat(50))], 1000, 300_000);
    expect(parts.map(c => c.sourcePages)).toEqual([[1], [2], [3, 4]]);
    expect(parts[1]!.text.match(/y+/)![0]).toHaveLength(10_000);
  });

  it('is read in one call per chunk, in order, and merged', async () => {
    process.env.SPINE_LLM_CONTEXT_CHARS = '10000';
    const sf = await seedSourceFile({ status: 'done' });
    const pages: PageSummary[] = [];
    // About 4,000 characters a page: two fit in a 10,000-character window, three do not.
    for (let n = 1; n <= 6; n++) pages.push({ ...page(n, `page ${n} `.repeat(570)), id: await seedPage(sf, { pageNumber: n }) });
    mockExtractFields
      .mockResolvedValueOnce(extraction('First part', [{ label: 'a', page_number: 1 }, { label: 'shared', page_number: 3 }]))
      .mockResolvedValueOnce(extraction('Second part', [{ label: 'b', page_number: 4 }, { label: 'shared', page_number: 3 }]))
      .mockResolvedValue(extraction('Later part', [{ label: 'c', page_number: 6 }]));

    const { extraction: merged, fields } = await readDocument(OWNER_ID, uuidv4(), pages);

    expect(mockExtractFields).toHaveBeenCalledTimes(3);
    // Each call got whole pages, each page once.
    const seen = mockExtractFields.mock.calls.flatMap(c => [...(c[0] as string).matchAll(/--- page (\d+) ---/g)].map(m => Number(m[1])));
    expect(seen).toEqual([1, 2, 3, 4, 5, 6]);
    // The opening of the document gives its details; fields are gathered from every part, without duplicates.
    expect(merged.title).toBe('First part');
    expect(fields.map(f => f.label).sort()).toEqual(['a', 'b', 'c', 'shared']);
  });
});

describe('merging the parts of a long document', () => {
  it('takes details from the first part, unions the tags and drops a repeated field', () => {
    const merged = mergeExtractions([
      extraction('One', [{ label: 'x', page_number: 1 }, { label: 'dup', page_number: 2 }]),
      extraction('Two', [{ label: 'dup', page_number: 2 }, { label: 'y', page_number: 5 }]),
    ]);
    expect(merged.title).toBe('One');
    expect(merged.suggested_tags.sort()).toEqual(['one', 'two']);
    expect(merged.fields.map(f => f.label)).toEqual(['x', 'dup', 'y']);
  });

  it('keeps the results and the doctors of every part, not only the first one’s', () => {
    const result = (name: string, page_number: number) => ({ name, canonical: name, value: '5.1', unit: 'g/dL', ref_low: null, ref_high: null, flag: null, date: null, source_snippet: name, page_number, confidence: 1 });
    const merged = mergeExtractions([
      { ...extraction('One'), measurements: [result('Invented test A', 1), result('Invented test A', 1)], doctors: [{ name: 'Example Doctor', specialty: null, role: 'author' as const }] },
      {
        ...extraction('Two'),
        // The second part names a result of the first again (a page it was not given): that one is the repeat.
        measurements: [result('Invented test B', 9), result('Invented test A', 1)],
        doctors: [{ name: 'example doctor', specialty: 'cardiology', code: 'X00000', role: 'other' as const }, { name: 'Second Example', specialty: null, role: 'referrer' as const }],
      },
    ]);
    // What one part gave twice stays as one reading would have it; only what a later part repeats is dropped.
    expect(merged.measurements.map(m => [m.name, m.page_number])).toEqual([['Invented test A', 1], ['Invented test A', 1], ['Invented test B', 9]]);
    // A doctor named in two parts is one doctor, with what either part read of them.
    expect(merged.doctors).toEqual([{ name: 'Example Doctor', specialty: 'cardiology', code: 'X00000', role: 'author' }, { name: 'Second Example', specialty: null, role: 'referrer' }]);
  });

  it('keeps the rows of two parts apart: each part numbers its rows from one, and a row is not another part’s', () => {
    const row = (label: string, value: string, group: number | null, page_number: number) => ({ label, value, group, source_snippet: value, page_number, confidence: 1 });
    const merged = mergeExtractions([
      { ...extraction('One'), fields: [row('medication', 'Alpha', 1, 1), row('dose', '1 tablet', 1, 1), row('medication', 'Beta', 2, 1), row('dose', '1 tablet', 2, 1), row('diagnosis', 'Example', null, 1)] },
      { ...extraction('Two'), fields: [row('medication', 'Gamma', 1, 9), row('dose', '1 tablet', 1, 9), row('medication', 'Delta', 2, 9)] },
    ]);
    expect(merged.fields.map(f => [f.label, f.value, f.group])).toEqual([
      ['medication', 'Alpha', 1], ['dose', '1 tablet', 1], ['medication', 'Beta', 2], ['dose', '1 tablet', 2], ['diagnosis', 'Example', null],
      ['medication', 'Gamma', 3], ['dose', '1 tablet', 3], ['medication', 'Delta', 4],
    ]);
  });

  it('counts the whole document as failed if any part could not be read, rather than looking complete', () => {
    expect(mergeExtractions([extraction('One'), EXTRACTION_FALLBACK])).toBe(EXTRACTION_FALLBACK);
    expect(mergeExtractions([EXTRACTION_FALLBACK, extraction('Two')])).toBe(EXTRACTION_FALLBACK);
  });

  it('leaves a single part exactly as it was', () => {
    const one = extraction('Only');
    expect(mergeExtractions([one])).toBe(one);
  });
});

describe('documents are read in parallel, bounded by the concurrency setting', () => {
  const savedConcurrency = process.env.SPINE_LLM_CONCURRENCY;
  afterEach(() => {
    if (savedConcurrency === undefined) delete process.env.SPINE_LLM_CONCURRENCY;
    else process.env.SPINE_LLM_CONCURRENCY = savedConcurrency;
  });

  async function documents(count: number) {
    const store = getStore();
    const sf = await seedSourceFile({ status: 'done' });
    const ids: string[] = [];
    for (let n = 1; n <= count; n++) {
      await seedPage(sf, { pageNumber: n, rawText: `text ${n}` });
      const id = uuidv4(); ids.push(id);
      await store.documents.create(OWNER_ID, { id, sourceFileId: sf, pageStart: n, pageEnd: n, title: `Doc ${n}` });
    }
    return ids;
  }

  function slowModel() {
    let now = 0; let peak = 0;
    mockExtractFields.mockImplementation(async () => {
      now += 1; peak = Math.max(peak, now);
      await new Promise(r => setTimeout(r, 15));
      now -= 1;
      return extraction('Again');
    });
    return () => peak;
  }

  it('does not take a fault of the store for the model being away: the others are read, and nothing is set to wait', async () => {
    const ids = await documents(2);
    mockExtractFields.mockResolvedValue(extraction('Read'));
    const store = getStore();
    const find = store.documents.findFor.bind(store.documents);
    const spy = vi.spyOn(store.documents, 'findFor').mockImplementation(async (userId, id) => {
      if (id === ids[0]) throw new Error('the disk is full');
      return find(userId, id);
    });
    try {
      const outcome = await readDocumentsOrWait(OWNER_ID, ids);
      expect(outcome.read).toEqual([false, true]);
      // A wait is for the model being away (a daily limit, an outage); a store's fault set as one was dropped by the caller with nothing said.
      expect(outcome.wait).toBeNull();
    } finally { spy.mockRestore(); }
  });

  it('asks about no more documents once the model could not be asked about one: they wait with it', async () => {
    process.env.SPINE_LLM_CONCURRENCY = '1';
    const ids = await documents(4);
    const limit = Object.assign(new Error('the daily limit is reached'), { status: 429, code: 'daily_limit' });
    mockExtractFields.mockImplementation(async () => { throw limit; });
    const outcome = await readDocumentsOrWait(OWNER_ID, ids);
    expect(outcome.wait).toBe(limit);
    expect(outcome.read).toEqual([false, false, false, false]);
    expect(mockExtractFields).toHaveBeenCalledTimes(1);
  });

  it('runs several at once but no more than the setting, and writes every one', async () => {
    process.env.SPINE_LLM_CONCURRENCY = '3';
    const ids = await documents(9);
    const peak = slowModel();
    const { rereadDocuments } = await import('spine-core/ingestion/document-reading.js');

    const worked = await rereadDocuments(OWNER_ID, ids);

    expect(worked.every(Boolean)).toBe(true);
    expect(peak()).toBe(3);
    for (const id of ids) expect((await getStore().documents.findFor(OWNER_ID, id))!.title).toBe('Again');
  });

  it('is one at a time when the setting is 1', async () => {
    process.env.SPINE_LLM_CONCURRENCY = '1';
    const ids = await documents(4);
    const peak = slowModel();
    const { rereadDocuments } = await import('spine-core/ingestion/document-reading.js');
    await rereadDocuments(OWNER_ID, ids);
    expect(peak()).toBe(1);
  });

  it('reports each document on its own, so one failure does not hide the others', async () => {
    const ids = await documents(3);
    mockExtractFields.mockImplementation(async (text: string) => {
      if (text.includes('text 2')) throw new Error('down for this one');
      return extraction('Again');
    });
    const { rereadDocuments } = await import('spine-core/ingestion/document-reading.js');
    expect(await rereadDocuments(OWNER_ID, ids)).toEqual([true, false, true]);
    expect((await getStore().documents.findFor(OWNER_ID, ids[1]))!.title).toBe('Doc 2');
  });
});

describe('what a reading tells the plan, and what becomes of one that failed', () => {
  // `kept` is what the document holds already: a reading, or what a regrouped document kept of the one it was cut from. The pipeline's own has nothing.
  const documentOf = async (sourceFileId: string, needsReading: boolean, kept = false) => {
    const id = uuidv4();
    await getStore().documents.create(OWNER_ID, { id, sourceFileId, pageStart: 1, pageEnd: 2, ...(kept ? { title: 'Its old title', aiSummary: 'its old summary' } : {}), needsReading });
    return id;
  };

  it('names the pages of the file each part of a document reads, under the upload’s key', async () => {
    const pages = [4, 5, 6].map(n => page(n, 'x'.repeat(4000)));
    expect(chunkPages(pages, 10_000).map(c => c.sourcePages)).toEqual([[4, 5], [6]]);
    mockExtractFields.mockResolvedValue(extraction('Doc'));
    process.env.SPINE_LLM_CONTEXT_CHARS = '10000';
    await readDocument(OWNER_ID, uuidv4(), pages, undefined, 'upload-key-0001');
    expect(mockExtractFields.mock.calls.map(c => c[6])).toEqual([{ upload: 'upload-key-0001', pages: [4, 5] }, { upload: 'upload-key-0001', pages: [6] }]);
  });

  it('is under the upload’s own key for the first reading, and under a new one for a read the owner asked for again, which is charged', async () => {
    const sf = await seedSourceFile({ status: 'done' });
    await seedPage(sf, { pageNumber: 1, rawText: 'one' });
    await seedPage(sf, { pageNumber: 2, rawText: 'two' });
    const id = await documentOf(sf, true);
    mockExtractFields.mockResolvedValue(extraction('Doc'));
    await readDocumentsOrWait(OWNER_ID, [id]);
    expect(mockExtractFields.mock.calls[0]![6]).toEqual({ upload: sf, pages: [1, 2] });
    await rereadDocument(OWNER_ID, id);
    const again = mockExtractFields.mock.calls[1]![6] as { upload: string; pages: number[] };
    expect(again.upload).toMatch(new RegExp(`^${sf}-r[a-z0-9]+$`));
    expect(again.pages).toEqual([1, 2]);
  });

  // Each on its own upload, so the text the mock is given says which document is asked about.
  const unreadDocument = async (text: string, kept = false) => {
    const sf = await seedSourceFile({ status: 'done' });
    await seedPage(sf, { pageNumber: 1, rawText: text });
    await seedPage(sf, { pageNumber: 2, rawText: 'its second page' });
    return documentOf(sf, true, kept);
  };
  const askedAbout = (text: string) => mockExtractFields.mock.calls.filter(c => String(c[0]).includes(text));

  it('is never written as an empty document: one the model gave nothing for is asked about once more, then kept unread with why, and what a document held stays', async () => {
    const sf = await seedSourceFile({ status: 'done' });
    await seedPage(sf, { pageNumber: 1, rawText: 'one' });
    await seedPage(sf, { pageNumber: 2, rawText: 'two' });
    const fresh = await documentOf(sf, true);
    const had = await documentOf(sf, false, true);
    const regrouped = await documentOf(sf, true, true);
    mockExtractFields.mockResolvedValue(EXTRACTION_FALLBACK);
    const { read, wait, unread } = await readDocumentsOrWait(OWNER_ID, [fresh, had, regrouped]);
    expect(read).toEqual([false, false, false]);
    expect(wait).toBeNull();
    // Twice each, and no more.
    expect(mockExtractFields).toHaveBeenCalledTimes(6);
    // The one that holds a reading is told nothing: the owner asked for another and is answered that it did not work.
    expect(unread).toEqual([fresh, regrouped]);
    const store = getStore();
    expect(await store.documents.findFor(OWNER_ID, fresh)).toMatchObject({ needs_reading: 1, read_failure: 'unreadable', title: null, ai_summary: null });
    expect(await store.documents.findFor(OWNER_ID, had)).toMatchObject({ needs_reading: 0, read_failure: null, ai_summary: 'its old summary' });
    expect(await store.documents.findFor(OWNER_ID, regrouped)).toMatchObject({ needs_reading: 1, read_failure: 'unreadable', ai_summary: 'its old summary' });
  });

  it('tries the one that failed again alone, after the others are read and written, and counts it then', async () => {
    const texts = ['alpha letter', 'beta letter', 'gamma letter', 'delta letter', 'epsilon letter'];
    const ids: string[] = [];
    for (const text of texts) ids.push(await unreadDocument(text));
    const order: string[] = [];
    mockExtractFields.mockImplementation(async (text: string) => {
      const name = texts.find(t => text.includes(t))!;
      order.push(name);
      if (name === 'beta letter' && order.filter(o => o === name).length === 1) throw new AnswerCutError('runaway', true);
      return extraction(name);
    });
    const counted: Array<[number, boolean]> = [];
    const { read, unread } = await readDocumentsOrWait(OWNER_ID, ids, undefined, false, (index, ok) => { counted.push([index, ok]); });
    expect(read).toEqual([true, true, true, true, true]);
    expect(unread).toEqual([]);
    // Its second try is the last call, after every other document was asked about, and it is counted last and once.
    expect(order.at(-1)).toBe('beta letter');
    expect(order.filter(o => o === 'beta letter')).toHaveLength(2);
    expect(counted.at(-1)).toEqual([1, true]);
    expect(counted.filter(([index]) => index === 1)).toHaveLength(1);
    expect(counted).toHaveLength(5);
    // A runaway is asked again in the same room, never with the whole cap: more room is more of the same.
    expect(askedAbout('beta letter').map(c => c[7])).toEqual([undefined, undefined]);
    expect(await getStore().documents.findFor(OWNER_ID, ids[1]!)).toMatchObject({ needs_reading: 0, read_failure: null, title: 'beta letter' });
  });

  it('asks with the whole cap, at once, for an answer that was only longer than its room', async () => {
    const id = await unreadDocument('a long panel');
    mockExtractFields.mockImplementation(async (_text: string, ...rest: unknown[]) => {
      if (rest[6] !== 'whole') throw new AnswerCutError('long', true);
      return extraction('Panel');
    });
    const { read, unread } = await readDocumentsOrWait(OWNER_ID, [id]);
    expect(read).toEqual([true]);
    expect(unread).toEqual([]);
    // In the same try: it is not a failure to come back to after the others, and nothing is said of it.
    expect(asks()).toEqual(['1,2', '1,2 whole']);
    expect(await getStore().documents.findFor(OWNER_ID, id)).toMatchObject({ needs_reading: 0, read_failure: null, title: 'Panel' });
  });

  /** One unread document of these pages, on its own upload. */
  const unreadPages = async (texts: string[]) => {
    const sf = await seedSourceFile({ status: 'done' });
    for (const [i, text] of texts.entries()) await seedPage(sf, { pageNumber: i + 1, rawText: text });
    const id = uuidv4();
    await getStore().documents.create(OWNER_ID, { id, sourceFileId: sf, pageStart: 1, pageEnd: texts.length, needsReading: true });
    return id;
  };

  it('reads a part whose answer does not fit the whole cap as two halves of its pages, and those the same way, and nobody is told the document is long', async () => {
    const id = await unreadPages(['first page', 'second page', 'third page', 'fourth page']);
    // The answer about the first two pages together never fits; about one of them, or about the last two, it does.
    mockExtractFields.mockImplementation(async (text: string, ...rest: unknown[]) => {
      const pages = pagesAsked([text]);
      if (pages.includes(1) && pages.includes(2)) throw new AnswerCutError('long', rest[6] !== 'whole');
      return { ...extraction(`Pages ${pages.join(' and ')}`, [{ label: `read on ${pages[0]}`, page_number: pages[0]! }]) };
    });
    mockSummariseParts.mockResolvedValue('All four pages.');

    const { read, unread } = await readDocumentsOrWait(OWNER_ID, [id]);

    expect(read).toEqual([true]);
    expect(unread).toEqual([]);
    expect(asks().sort()).toEqual(['1', '1,2', '1,2 whole', '1,2,3,4', '1,2,3,4 whole', '2', '3,4']);
    // Put together in the pages' order, under the first page's title, with one summary of the three readings.
    const doc = await getStore().documents.findFor(OWNER_ID, id);
    expect(doc).toMatchObject({ needs_reading: 0, read_failure: null, title: 'Pages 1', ai_summary: 'All four pages.' });
    expect(mockSummariseParts.mock.calls[0]![0]).toEqual(['Pages 1 summary', 'Pages 2 summary', 'Pages 3 and 4 summary']);
    expect((await getStore().fields.listForDocument(OWNER_ID, id)).map(f => f.label)).toEqual(['read on 1', 'read on 2', 'read on 3']);
  });

  it('gives up only on a single page whose answer does not fit the cap: it could not be read, and the same is not asked again', async () => {
    const id = await unreadDocument('the page with too much');
    mockExtractFields.mockImplementation(async (text: string, ...rest: unknown[]) => {
      if (text.includes('the page with too much')) throw new AnswerCutError('long', rest[6] !== 'whole');
      return extraction('Second page');
    });
    const { read, unread } = await readDocumentsOrWait(OWNER_ID, [id]);
    expect(read).toEqual([false]);
    expect(unread).toEqual([id]);
    // Down to the page, with the whole cap, once: no second try, which would ask the same for the same.
    expect(asks().sort()).toEqual(['1', '1 whole', '1,2', '1,2 whole', '2']);
    // Never "long": there is nothing the owner is to do about a document's length.
    expect(await getStore().documents.findFor(OWNER_ID, id)).toMatchObject({ needs_reading: 1, read_failure: 'unreadable' });
  });

  describe('a document read in parts', () => {
    // 4,000 characters a page: two to a part when a request holds 10,000.
    const longDocument = async (name: string, pages = 6) => {
      process.env.SPINE_LLM_CONTEXT_CHARS = '10000';
      return unreadPages(Array.from({ length: pages }, (_, i) => `${name} page ${i + 1} `.padEnd(4000, 'x')));
    };

    it('is asked, on its second try, only about the part that failed: what the others gave is kept', async () => {
      const id = await longDocument('ledger');
      let failed = false;
      mockExtractFields.mockImplementation(async (text: string) => {
        const pages = pagesAsked([text]);
        if (pages.includes(3) && !failed) { failed = true; return EXTRACTION_FALLBACK; }
        return extraction(`Pages ${pages.join(' and ')}`, [{ label: `read on ${pages[0]}`, page_number: pages[0]! }]);
      });

      const { read, unread } = await readDocumentsOrWait(OWNER_ID, [id]);

      expect(read).toEqual([true]);
      expect(unread).toEqual([]);
      expect(asks()).toEqual(['1,2', '3,4', '5,6', '3,4']);
      expect((await getStore().fields.listForDocument(OWNER_ID, id)).map(f => f.label)).toEqual(['read on 1', 'read on 3', 'read on 5']);
    });

    it('stays unread, whole, when one of its parts gives nothing twice: a document missing some pages would look complete', async () => {
      const id = await longDocument('register');
      mockExtractFields.mockImplementation(async (text: string) => (pagesAsked([text]).includes(5) ? EXTRACTION_FALLBACK : extraction('Part')));
      const { read, unread } = await readDocumentsOrWait(OWNER_ID, [id]);
      expect(read).toEqual([false]);
      expect(unread).toEqual([id]);
      expect(asks()).toEqual(['1,2', '3,4', '5,6', '5,6']);
      expect(mockSummariseParts).not.toHaveBeenCalled();
      expect(await getStore().documents.findFor(OWNER_ID, id)).toMatchObject({ needs_reading: 1, read_failure: 'unreadable', title: null });
      expect(await getStore().fields.listForDocument(OWNER_ID, id)).toEqual([]);
    });

    it('shares the places for model calls with the other documents: the setting is the most in flight, parts and all', async () => {
      process.env.SPINE_LLM_CONCURRENCY = '2';
      const ids = [await longDocument('first'), await longDocument('second'), await longDocument('third')];
      let now = 0; let peak = 0;
      const one = async <T,>(answer: T): Promise<T> => {
        now += 1; peak = Math.max(peak, now);
        await new Promise(r => setTimeout(r, 10));
        now -= 1;
        return answer;
      };
      mockExtractFields.mockImplementation(() => one(extraction('Part')));
      mockSummariseParts.mockImplementation(() => one('A summary.'));

      const { read } = await readDocumentsOrWait(OWNER_ID, ids);

      expect(read).toEqual([true, true, true]);
      expect(mockExtractFields).toHaveBeenCalledTimes(9);
      expect(mockSummariseParts).toHaveBeenCalledTimes(3);
      expect(peak).toBe(2);
    });

    it('waits whole once the model cannot be asked: the parts not yet asked about are not, and nothing is said of the document', async () => {
      process.env.SPINE_LLM_CONCURRENCY = '1';
      const id = await longDocument('journal');
      const outage = Object.assign(new Error('the model service is not answering'), { status: 503 });
      mockExtractFields.mockImplementation(async (text: string) => {
        if (pagesAsked([text]).includes(3)) throw outage;
        return extraction('Part');
      });
      const { read, wait, unread } = await readDocumentsOrWait(OWNER_ID, [id]);
      expect(read).toEqual([false]);
      expect(wait).toBe(outage);
      expect(unread).toEqual([]);
      expect(asks()).toEqual(['1,2', '3,4']);
      expect(await getStore().documents.findFor(OWNER_ID, id)).toMatchObject({ needs_reading: 1, read_failure: null });
    });
  });

  it('does not ask again about a text the model refused, and says a runaway of one that ran away twice', async () => {
    const refused = await unreadDocument('a refused text');
    const runaway = await unreadDocument('a text that runs away');
    mockExtractFields.mockImplementation(async (text: string) => {
      if (text.includes('a refused text')) throw new LlmBlockedError('the model declined');
      throw new AnswerCutError('runaway', true);
    });
    const { read, wait, unread } = await readDocumentsOrWait(OWNER_ID, [refused, runaway]);
    expect(read).toEqual([false, false]);
    expect(wait).toBeNull();
    expect(unread).toEqual([refused, runaway]);
    expect(askedAbout('a refused text')).toHaveLength(1);
    expect(askedAbout('a text that runs away')).toHaveLength(2);
    expect(await getStore().documents.findFor(OWNER_ID, refused)).toMatchObject({ needs_reading: 1, read_failure: 'refused' });
    expect(await getStore().documents.findFor(OWNER_ID, runaway)).toMatchObject({ needs_reading: 1, read_failure: 'runaway' });
  });

  it('gives up on nothing while the model cannot be asked: the document that failed waits with the one that could not be asked about', async () => {
    const failed = await unreadDocument('a text with no answer');
    const waiting = await unreadDocument('a text not asked about');
    const outage = Object.assign(new Error('the model service is not answering'), { status: 503 });
    mockExtractFields.mockImplementation(async (text: string) => {
      if (text.includes('a text not asked about')) throw outage;
      return EXTRACTION_FALLBACK;
    });
    const { read, wait, unread } = await readDocumentsOrWait(OWNER_ID, [failed, waiting]);
    expect(read).toEqual([false, false]);
    expect(wait).toBe(outage);
    expect(unread).toEqual([]);
    // No second try, and no mark: the upload is read again when the model answers, and these with it.
    expect(askedAbout('a text with no answer')).toHaveLength(1);
    for (const id of [failed, waiting]) expect(await getStore().documents.findFor(OWNER_ID, id)).toMatchObject({ needs_reading: 1, read_failure: null });
  });

  it('forgets why a document could not be read when it is read after all', async () => {
    const id = await unreadDocument('a text read at last');
    await getStore().documents.update(OWNER_ID, id, { read_failure: 'runaway' });
    mockExtractFields.mockResolvedValue(extraction('Read at last'));
    expect((await readDocumentsOrWait(OWNER_ID, [id])).read).toEqual([true]);
    expect(await getStore().documents.findFor(OWNER_ID, id)).toMatchObject({ needs_reading: 0, read_failure: null, title: 'Read at last' });
  });
});

/**
 * A reading that leaves out most of a sheet raises no error, so the pages are looked at afterwards (`ingestion/reading-completeness.ts`):
 * one that prints the tests the reading named and has a row or two of them is asked about once more, alone.
 */
describe('a page whose results the model passed over', () => {
  const TESTS = ['Hemoglobina', 'Hematocrit', 'Leucocite', 'Trombocite', 'Glicemie', 'Uree serica', 'Creatinina', 'Acid uric', 'Sodiu seric', 'Potasiu seric', 'TGO (AST)', 'TGP (ALT)'];
  const value = (sheet: number, row: number) => `${row + 1}.${String(sheet).padStart(2, '0')}`;
  const sheet = (n: number, size = 0) => page(n, TESTS.map((name, row) => `${name}   ${value(n, row)} mg/dL   (1 - 20)`).join('\n').padEnd(size, ' '));
  const rowsOf = (n: number, rows = TESTS.length) => TESTS.slice(0, rows).map((name, row) => ({
    name, canonical: name.toLowerCase(), value: value(n, row), unit: 'mg/dL', ref_low: '1', ref_high: '20', flag: null, source_snippet: `${name}   ${value(n, row)}`, page_number: n, confidence: 1,
  }));
  /** The model asked about several sheets at once: the first and the last whole, a row of each one between. Alone, a sheet is read whole. */
  const sampling = (alone: (n: number) => unknown) => async (text: string) => {
    const pages = pagesAsked([text]);
    if (pages.length === 1) return alone(pages[0]!);
    return { ...extraction('Results'), measurements: pages.flatMap((n, i) => rowsOf(n, i === 0 || i === pages.length - 1 ? TESTS.length : 1)) };
  };
  const perPage = (read: { measurements: Array<{ page_number: number }> }) => [1, 2, 3, 4].map(n => read.measurements.filter(m => m.page_number === n).length);

  it('is asked about once more, alone, and its results are what that gave, each once and in the pages’ order', async () => {
    mockExtractFields.mockImplementation(sampling(n => ({ ...extraction('One sheet'), measurements: rowsOf(n) })));

    const { extraction: read } = await readDocument(OWNER_ID, uuidv4(), [1, 2, 3, 4].map(n => sheet(n)));

    expect(asks()).toEqual(['1,2,3,4', '2', '3']);
    expect(perPage(read)).toEqual([12, 12, 12, 12]);
    expect(new Set(read.measurements.map(m => m.value)).size).toBe(48);
    expect(read.measurements.map(m => m.page_number)).toEqual([...read.measurements.map(m => m.page_number)].sort((a, b) => a - b));
    // The document is the first reading's: the page asked about again gives its results and nothing else.
    expect(read.title).toBe('Results');
    expect(mockSummariseParts).not.toHaveBeenCalled();
  });

  it('keeps what it had when asking again gave no more, nothing, or could not be done: the document is read all the same', async () => {
    mockExtractFields.mockImplementation(sampling(n => {
      if (n === 2) throw new LlmBlockedError('the model could not be asked');
      return n === 3 ? EXTRACTION_FALLBACK : { ...extraction('One sheet'), measurements: rowsOf(n, 1) };
    }));

    const { extraction: read } = await readDocument(OWNER_ID, uuidv4(), [1, 2, 3, 4].map(n => sheet(n)));

    expect(perPage(read)).toEqual([12, 1, 1, 12]);
    expect(read.title).toBe('Results');
  });

  it('is not asked again when it was already asked about alone, and a document read whole is asked about once', async () => {
    // 5,000 characters a page: each is a part of its own.
    mockExtractFields.mockImplementation(async (text: string) => {
      const n = pagesAsked([text])[0]!;
      return { ...extraction(`Sheet ${n}`), measurements: rowsOf(n, n === 2 ? 1 : TESTS.length) };
    });
    const { extraction: read } = await readDocument(OWNER_ID, uuidv4(), [1, 2, 3].map(n => sheet(n, 5000)));
    expect(asks()).toEqual(['1', '2', '3']);
    expect(perPage(read)).toEqual([12, 1, 12, 0]);

    mockExtractFields.mockClear();
    mockExtractFields.mockImplementation(async (text: string) => ({ ...extraction('Results'), measurements: pagesAsked([text]).flatMap(n => rowsOf(n)) }));
    await readDocument(OWNER_ID, uuidv4(), [1, 2, 3, 4].map(n => sheet(n)));
    expect(asks()).toEqual(['1,2,3,4']);
  });
});
