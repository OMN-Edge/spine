import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import { v4 as uuidv4 } from 'uuid';
import { buildTestApp, loginSession } from './helpers/app.js';
import { OWNER_ID, seedPage, seedSourceFile } from './helpers/seed.js';
import { getAccountsStore, getStore } from 'spine-core/store/index.js';
import { getReadingJob, readUpload } from 'spine-core/ingestion/read-upload.js';
import { announceUpload } from 'spine-core/chat/notices.js';
import { AnswerCutError, EXTRACTION_FALLBACK } from 'spine-core/llm/types.js';

/**
 * A document the model was asked about twice and gave nothing for is kept unread and says why (`documents.read_failure`). It used to be
 * written as an empty "Document" in the timeline, or, when it was every document of an upload, the upload asked for its grouping again
 * with no word of what had happened. Now the upload's other documents are shown, this one says it could not be read, and only the
 * owner's "Read again" asks the model about it once more: a start-up, or a wait that ended, would ask the same thing for the same answer.
 */
const mockExtractFields = vi.hoisted(() => vi.fn());
vi.mock('spine-core/ingestion/extraction.js', () => ({ extractFields: mockExtractFields }));

let app: Awaited<ReturnType<typeof buildTestApp>>;
let cookie: string;
beforeAll(async () => { app = await buildTestApp(); cookie = await loginSession(app); });
afterAll(async () => { await app.close(); });
beforeEach(() => { mockExtractFields.mockReset(); });

const extraction = (title: string) => ({
  title, doc_date: '2026-03-02', provider: 'Clinica Exemplu', doc_type: 'other' as const, ai_summary: `${title} summary`, suggested_tags: [], doctors: [], measurements: [], fields: [],
});

/** An upload of one-page documents, each with its own text, waiting for the owner to confirm the grouping. */
async function upload(texts: string[]) {
  const id = await seedSourceFile({ status: 'done' });
  const documents: string[] = [];
  for (const [i, text] of texts.entries()) {
    await seedPage(id, { pageNumber: i + 1, rawText: text });
    const document = uuidv4();
    await getStore().documents.create(OWNER_ID, { id: document, sourceFileId: id, pageStart: i + 1, pageEnd: i + 1, needsReading: true });
    documents.push(document);
  }
  await getStore().sourceFiles.setGroupingConfirmed(OWNER_ID, id, false);
  return { id, documents };
}
/** The model reads every text but the ones named, for which it gives nothing that can be kept. */
const modelFailsOn = (...texts: string[]) => mockExtractFields.mockImplementation(async (text: string) => (texts.some(t => text.includes(t)) ? EXTRACTION_FALLBACK : extraction(text.split('\n').at(-1)!)));
const documentsOf = async (id: string) =>
  (await getStore().documents.listFor(OWNER_ID, { sourceFileId: id, includeUnconfirmed: true, limit: 50, offset: 0 })).sort((a, b) => a.page_start - b.page_start);
const get = (url: string) => app.inject({ method: 'GET', url, headers: { cookie } });
const readAgain = (id: string) => app.inject({ method: 'POST', url: `/api/source-files/${id}/read-again`, headers: { cookie }, payload: {} });
const askedAbout = (text: string) => mockExtractFields.mock.calls.filter(c => String(c[0]).includes(text)).length;

describe('a document that could not be read', () => {
  it('stays unread and says why, beside the upload’s documents that were read, and is in no list of documents', async () => {
    const { id, documents } = await upload(['first letter', 'second letter', 'third letter']);
    modelFailsOn('second letter');

    const job = await readUpload(OWNER_ID, id, true);

    expect(job.status).toBe('done');
    expect((await getStore().sourceFiles.findFor(OWNER_ID, id))!.grouping_confirmed).toBe(true);
    expect((await documentsOf(id)).map(d => [d.title, !!d.needs_reading, d.read_failure])).toEqual([['first letter', false, null], [null, true, 'unreadable'], ['third letter', false, null]]);
    // Asked about twice, the second time after the others.
    expect(askedAbout('second letter')).toBe(2);
    expect(String(mockExtractFields.mock.calls.at(-1)![0])).toContain('second letter');

    // The upload's screens are told; the timeline holds the two that were read and no empty document.
    const status = (await get(`/api/source-files/${id}/status`)).json() as { reading: boolean; documents: Array<{ id: string; needs_reading: number; read_failure: string | null }> };
    expect(status.reading).toBe(false);
    expect(status.documents.map(d => d.read_failure)).toEqual([null, 'unreadable', null]);
    const listed = ((await get('/api/source-files')).json() as Array<{ id: string; documents: Array<{ read_failure: string | null }> }>).find(u => u.id === id)!;
    expect(listed.documents.map(d => d.read_failure)).toEqual([null, 'unreadable', null]);
    const timeline = (await get('/api/documents?limit=100')).json() as Array<{ id: string }>;
    const shown = timeline.map(d => d.id).filter(d => documents.includes(d));
    expect(shown.sort()).toEqual([documents[0], documents[2]].sort());
    // Opened by its address, the document says so itself.
    expect((await get(`/api/documents/${documents[1]}`)).json()).toMatchObject({ needs_reading: 1, read_failure: 'unreadable' });
  });

  it('is not asked about again by a start-up or a reading that was not the owner’s', async () => {
    const { id } = await upload(['a letter read', 'a letter not read']);
    modelFailsOn('a letter not read');
    await readUpload(OWNER_ID, id, true);
    expect(askedAbout('a letter not read')).toBe(2);

    expect(await getAccountsStore().maintenance.uploadsWithUnreadDocuments()).not.toContainEqual(expect.objectContaining({ id }));
    const again = await readUpload(OWNER_ID, id, false);
    expect(again).toMatchObject({ status: 'done', documents: 0 });
    expect(askedAbout('a letter not read')).toBe(2);
  });

  it('does not undo the owner’s confirmation when it is every document of the upload: each says it could not be read', async () => {
    const { id } = await upload(['one text', 'another text']);
    mockExtractFields.mockRejectedValue(new AnswerCutError('runaway', true));

    const job = await readUpload(OWNER_ID, id, true);

    expect(job).toMatchObject({ status: 'done' });
    expect(job.error).toBeUndefined();
    expect((await getStore().sourceFiles.findFor(OWNER_ID, id))!.grouping_confirmed).toBe(true);
    expect((await documentsOf(id)).map(d => [!!d.needs_reading, d.read_failure])).toEqual([[true, 'runaway'], [true, 'runaway']]);
  });

  it('is read when the owner asks for it again: only it, in the background, and it is forgotten that it could not be', async () => {
    const { id, documents } = await upload(['kept letter', 'stubborn letter']);
    modelFailsOn('stubborn letter');
    await readUpload(OWNER_ID, id, true);
    mockExtractFields.mockReset();
    mockExtractFields.mockImplementation(async (text: string) => extraction(`${text.split('\n').at(-1)!} at last`));

    const res = await readAgain(id);

    expect(res.statusCode).toBe(202);
    expect(res.json()).toMatchObject({ documents: 1, reading: { status: 'running' } });
    await vi.waitFor(() => expect(getReadingJob(id)?.status).toBe('done'));
    expect(mockExtractFields).toHaveBeenCalledTimes(1);
    expect(await getStore().documents.findFor(OWNER_ID, documents[1]!)).toMatchObject({ needs_reading: 0, read_failure: null, title: 'stubborn letter at last' });
    expect(await getStore().documents.findFor(OWNER_ID, documents[0]!)).toMatchObject({ title: 'kept letter' });

    // Nothing left to read again: nothing is started.
    const nothing = await readAgain(id);
    expect(nothing.statusCode).toBe(200);
    expect(nothing.json()).toEqual({ documents: 0, reading: null });
    expect(mockExtractFields).toHaveBeenCalledTimes(1);
  });

  it('says so again when the second asking gives nothing either', async () => {
    const { id, documents } = await upload(['a letter', 'a letter that never reads']);
    modelFailsOn('a letter that never reads');
    await readUpload(OWNER_ID, id, true);
    let release = (): void => undefined;
    mockExtractFields.mockImplementation(async () => { await new Promise<void>(resolve => { release = resolve; }); return EXTRACTION_FALLBACK; });

    expect((await readAgain(id)).statusCode).toBe(202);
    // Waiting to be read while the reading runs, not "could not be read".
    await vi.waitFor(() => expect(askedAbout('a letter that never reads')).toBe(3));
    expect(await getStore().documents.findFor(OWNER_ID, documents[1]!)).toMatchObject({ needs_reading: 1, read_failure: null });
    expect((await get(`/api/source-files/${id}/status`)).json()).toMatchObject({ reading: true });
    release();
    await vi.waitFor(() => expect(askedAbout('a letter that never reads')).toBe(4));
    release();
    await vi.waitFor(() => expect(getReadingJob(id)?.status).toBe('done'));
    expect(await getStore().documents.findFor(OWNER_ID, documents[1]!)).toMatchObject({ needs_reading: 1, read_failure: 'unreadable' });
    expect(askedAbout('a letter that never reads')).toBe(4);
  });

  it('is not started twice, and is nobody else’s to start', async () => {
    const { id } = await upload(['a quick letter', 'a slow letter']);
    modelFailsOn('a slow letter');
    await readUpload(OWNER_ID, id, true);
    let release = (): void => undefined;
    mockExtractFields.mockReset();
    mockExtractFields.mockImplementation(async () => { await new Promise<void>(resolve => { release = resolve; }); return extraction('Slow letter'); });

    expect((await readAgain(id)).statusCode).toBe(202);
    await vi.waitFor(() => expect(mockExtractFields).toHaveBeenCalledTimes(1));
    expect((await readAgain(id)).statusCode).toBe(409);
    release();
    await vi.waitFor(() => expect(getReadingJob(id)?.status).toBe('done'));
    expect(mockExtractFields).toHaveBeenCalledTimes(1);

    expect((await readAgain(uuidv4())).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: `/api/source-files/${id}/read-again`, payload: {} })).statusCode).toBe(401);
  });

  it('is read with the others when the owner confirms a grouping they changed since', async () => {
    const { id, documents } = await upload(['plain letter', 'letter read on the second confirmation']);
    modelFailsOn('letter read on the second confirmation');
    await readUpload(OWNER_ID, id, true);
    // The owner changed the grouping, which asks for it to be confirmed again.
    await getStore().sourceFiles.setGroupingConfirmed(OWNER_ID, id, false);
    mockExtractFields.mockReset();
    mockExtractFields.mockResolvedValue(extraction('Read on confirmation'));

    const confirm = await app.inject({ method: 'POST', url: `/api/source-files/${id}/grouping/confirm`, headers: { cookie }, payload: {} });

    expect(confirm.statusCode).toBe(202);
    await vi.waitFor(() => expect(getReadingJob(id)?.status).toBe('done'));
    expect(await getStore().documents.findFor(OWNER_ID, documents[1]!)).toMatchObject({ needs_reading: 0, read_failure: null, title: 'Read on confirmation' });
  });

  it('is counted in what the app tells the owner about the upload, apart from the documents that were read', async () => {
    const { id } = await upload(['a result', 'a page of noise']);
    modelFailsOn('a page of noise');
    await readUpload(OWNER_ID, id, true);
    await getStore().conversations.removeAll(OWNER_ID);

    await announceUpload(OWNER_ID, id, 'read');

    const [conversation] = (await get('/api/chat/conversations')).json() as Array<{ id: string }>;
    const { messages } = (await get(`/api/chat/conversations/${conversation!.id}`)).json() as { messages: Array<{ content: string; data: { documents: Array<{ title: string }>; unread_documents?: number; reading_pending?: boolean } }> };
    expect(messages[0]!.data).toMatchObject({ unread_documents: 1, reading_pending: false });
    expect(messages[0]!.data.documents.map(d => d.title)).toEqual(['a result']);
    // For the model that answers in that conversation: one could not be read, and where to read it again. Nothing is "not read yet".
    expect(messages[0]!.content).toMatch(/1 more document \(pages 2-2\) could not be read[^]*read again from the Upload page/);
    expect(messages[0]!.content).not.toMatch(/Nothing has been read/);
  });
});
