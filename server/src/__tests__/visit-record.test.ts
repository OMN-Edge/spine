import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { v4 as uuidv4 } from 'uuid';
import sharp from 'sharp';

// A visit a clinic sent with its record (docs/integrations.md, step 4): read from the record, the file kept as the original and not read by a
// model, the record's free text alone read and added where the clinic said nothing; a record alone made into pages. Invented clinic and values.

process.env.SPINE_DB_PATH = ':memory:';
process.env.ANTHROPIC_API_KEY = 'test';

const mockRasterizePdf = vi.hoisted(() => vi.fn());
const mockGetPageImageDimensions = vi.hoisted(() => vi.fn());
const mockParseDocument = vi.hoisted(() => vi.fn());
const mockCheckContinuation = vi.hoisted(() => vi.fn());
const mockExtractFields = vi.hoisted(() => vi.fn());
const mockReadSignatures = vi.hoisted(() => vi.fn());

vi.mock('spine-core/ingestion/rasterize.js', () => ({ rasterizePdf: mockRasterizePdf }));
vi.mock('spine-core/ingestion/image-size.js', () => ({ getPageImageDimensions: mockGetPageImageDimensions }));
vi.mock('spine-core/ingestion/pdf-text.js', () => ({ parseDocument: mockParseDocument }));
vi.mock('spine-core/ingestion/continuation.js', () => ({ checkContinuation: mockCheckContinuation }));
vi.mock('spine-core/ingestion/extraction.js', () => ({ extractFields: mockExtractFields, summariseParts: vi.fn() }));
vi.mock('spine-core/ingestion/signatures.js', () => ({ readSignatures: mockReadSignatures, readDigitalSigners: async () => [] }));

import { startIngestionJob, getJobStatus } from 'spine-core/ingestion/pipeline.js';
import { getReadingJob, isReadingUpload } from 'spine-core/ingestion/read-upload.js';
import { proposeEpisodes } from 'spine-core/episodes/index.js';
import { getStore } from 'spine-core/store/index.js';
import { buildTestApp, loginSession } from './helpers/app.js';
import { createTestUser, OWNER_ID } from './helpers/seed.js';

const RECORD = {
  doc_type: 'consultation_note',
  title: 'Control, dinte 36',
  date: '2026-11-20',
  provider: 'Clinica Exemplu Dent',
  doctors: [{ name: 'Ioana Exemplu', specialty: 'Stomatologie' }],
  fields: [{ label: 'Diagnostic', value: 'Carie simplă 36' }, { label: 'Tratament', value: 'Obturație compozit 36' }],
  measurements: [{ name: 'Tensiune sistolică', value: '120', unit: 'mmHg' }],
  follow_ups: [{ text: 'Control peste 6 luni', after_months: 6 }],
  tags: ['dentist'],
};

const pages = (n: number) => ({
  pages: Array.from({ length: n }, (_, i) => ({
    page_number: i + 1,
    elements: [{ type: 'NarrativeText', text: `page ${i + 1} of the clinic's PDF`, page_number: i + 1, bbox: { x0: 0, y0: 0, x1: 100, y1: 20 }, source: 'native_text' }],
    extraction_source: 'native_text', image_width: 800, image_height: 1100,
  })),
});

async function upload(record: object | null, extra: { mime?: string } = {}) {
  const id = uuidv4();
  await getStore().sourceFiles.create(OWNER_ID, {
    id, uploadedAt: new Date().toISOString(), originalFilename: 'vizita.pdf', filePath: '/tmp/vizita.pdf', mimeType: extra.mime ?? 'application/pdf', checksum: uuidv4(),
    clinicRecord: record ? JSON.stringify(record) : null, sentBy: record ? 'Exemplu Dent' : null,
  });
  return id;
}

async function readThrough(id: string) {
  startIngestionJob(id, OWNER_ID);
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const job = getJobStatus(id);
    if (job?.status === 'done' || job?.status === 'error') {
      while (getReadingJob(id) && isReadingUpload(id)) await new Promise(r => setTimeout(r, 20));
      return job;
    }
    await new Promise(r => setTimeout(r, 20));
  }
  throw new Error('the upload was not read in time');
}

async function theDocument(id: string) {
  const docs = (await getStore().documents.listFor(OWNER_ID, { limit: 100, offset: 0, includeUnconfirmed: true })).filter(d => d.source_file_id === id);
  expect(docs).toHaveLength(1);
  const doc = docs[0]!;
  return {
    doc,
    fields: (await getStore().fields.listForDocument(OWNER_ID, doc.id)).map(f => `${f.label}: ${f.value}`),
    measurements: (await getStore().measurements.listForDocument(OWNER_ID, doc.id)).map(m => `${m.name} ${m.value_text} ${m.unit ?? ''}`.trim()),
  };
}

let dir: string;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'spine-visit-record-'));
  process.env.DATA_DIR = dir;
  mockGetPageImageDimensions.mockReturnValue({ width: 800, height: 1100 });
  await createTestUser();
});
afterAll(() => { rmSync(dir, { recursive: true, force: true }); });
beforeEach(() => { mockExtractFields.mockReset(); mockCheckContinuation.mockReset(); mockReadSignatures.mockReset(); mockReadSignatures.mockResolvedValue(new Map()); });

const MODEL_READING = (over: object = {}) => ({
  title: 'Buletin', doc_date: '2026-11-21', provider: 'Laborator Exemplu', doc_type: 'lab_result', ai_summary: 'Glicemie normală.', suggested_tags: [],
  doctors: [], fields: [], measurements: [{ name: 'Glicemie', canonical: 'Glucose', value: '92', unit: 'mg/dL', ref_low: '70', ref_high: '100', flag: null, date: null, source_snippet: 'x', page_number: 2, confidence: 0.9 }],
  ...over,
});

describe('a visit a clinic sent with its record', () => {
  it('is read from the record: no model reads its pages or looks for where a document ends, and the values are the clinic\'s', async () => {
    const id = await upload(RECORD);
    mockRasterizePdf.mockResolvedValueOnce([1, 2].map(n => ({ page_number: n, image_path: `/tmp/v-${n}.png` })));
    mockParseDocument.mockResolvedValueOnce(pages(2));

    expect((await readThrough(id)).status).toBe('done');
    expect(mockExtractFields).not.toHaveBeenCalled();
    expect(mockCheckContinuation).not.toHaveBeenCalled();
    const { doc, fields, measurements } = await theDocument(id);
    expect(doc).toMatchObject({ title: 'Control, dinte 36', doc_date: '2026-11-20', provider: 'Clinica Exemplu Dent', doc_type: 'consultation_note', page_start: 1, page_end: 2 });
    expect(fields).toEqual(['Diagnostic: Carie simplă 36', 'Tratament: Obturație compozit 36']);
    expect(measurements).toEqual(['Tensiune sistolică 120 mmHg']);
    // Its pages keep their text for search, read from the file on the device.
    expect((await getStore().pages.listForSourceFile(OWNER_ID, id)).map(p => p.raw_text)).toEqual(["page 1 of the clinic's PDF", "page 2 of the clinic's PDF"]);
    // The follow-up it asked for is proposed as a reminder, as one read from a paper is.
    expect((await getStore().reminders.list(OWNER_ID)).map(r => r.text)).toContain('Control peste 6 luni');
    // No stamp of it is sent to a model to read a doctor from: the clinic named its doctors.
    expect(mockReadSignatures).not.toHaveBeenCalled();
    // Its summary, absent here, is nobody's; who sent it is kept with the upload.
    expect(doc.summary_by ?? null).toBeNull();
    expect((await getStore().sourceFiles.findFor(OWNER_ID, id))!.sent_by).toBe('Exemplu Dent');
  });

  it('has its stamps read, as any upload\'s, when it came with no record', async () => {
    const id = await upload(null);
    mockRasterizePdf.mockResolvedValueOnce([{ page_number: 1, image_path: '/tmp/p-1.png' }]);
    mockParseDocument.mockResolvedValueOnce(pages(1));
    mockExtractFields.mockResolvedValueOnce(MODEL_READING());
    expect((await readThrough(id)).status).toBe('done');
    expect(mockReadSignatures).toHaveBeenCalledTimes(1);
  });

  it('marks a summary the clinic wrote as the clinic\'s, not a model\'s', async () => {
    const id = await upload({ ...RECORD, summary: 'Carie simplă pe 36, obturată.' });
    mockRasterizePdf.mockResolvedValueOnce([{ page_number: 1, image_path: '/tmp/s-1.png' }]);
    mockParseDocument.mockResolvedValueOnce(pages(1));
    expect((await readThrough(id)).status).toBe('done');
    const { doc } = await theDocument(id);
    expect(doc).toMatchObject({ ai_summary: 'Carie simplă pe 36, obturată.', summary_by: 'clinic' });
  });

  it('has only its free text read by the model, and what the model finds is added where the clinic said nothing; the clinic\'s values stand', async () => {
    const id = await upload({ ...RECORD, text: 'Pacienta acuză sensibilitate la rece. Se recomandă pastă desensibilizantă.' });
    mockRasterizePdf.mockResolvedValueOnce([{ page_number: 1, image_path: '/tmp/w-1.png' }]);
    mockParseDocument.mockResolvedValueOnce(pages(1));
    mockExtractFields.mockResolvedValueOnce({
      title: 'Consult stomatologic', doc_date: '2026-01-01', provider: 'Alt cabinet', doc_type: 'other', ai_summary: 'Sensibilitate la rece.', suggested_tags: ['dentist', 'sensibilitate'],
      doctors: [], measurements: [],
      fields: [
        { label: 'Diagnostic', value: 'Altceva', source_snippet: 'x', page_number: 1, confidence: 0.6 },
        { label: 'Recomandare', value: 'Pastă desensibilizantă', source_snippet: 'Se recomandă pastă desensibilizantă', page_number: 1, confidence: 0.9 },
      ],
    });

    expect((await readThrough(id)).status).toBe('done');
    expect(mockExtractFields).toHaveBeenCalledTimes(1);
    const sent = mockExtractFields.mock.calls[0]![0] as string;
    expect(sent).toContain('Pacienta acuză sensibilitate la rece.');
    expect(sent).not.toContain("clinic's PDF");
    const { doc, fields } = await theDocument(id);
    expect(doc).toMatchObject({ title: 'Control, dinte 36', doc_date: '2026-11-20', provider: 'Clinica Exemplu Dent', doc_type: 'consultation_note', ai_summary: 'Sensibilitate la rece.' });
    expect(fields).toEqual(['Diagnostic: Carie simplă 36', 'Tratament: Obturație compozit 36', 'Recomandare: Pastă desensibilizantă']);
  });

  it('keeps the record when the model cannot use its notes, rather than failing the document', async () => {
    const id = await upload({ ...RECORD, text: 'Note.' });
    mockRasterizePdf.mockResolvedValueOnce([{ page_number: 1, image_path: '/tmp/x-1.png' }]);
    mockParseDocument.mockResolvedValueOnce(pages(1));
    mockExtractFields.mockRejectedValueOnce(new Error('the provider turned the request down'));

    expect((await readThrough(id)).status).toBe('done');
    const { doc, fields } = await theDocument(id);
    expect(doc).toMatchObject({ title: 'Control, dinte 36' });
    expect(doc.needs_reading).toBeFalsy();
    expect(fields).toHaveLength(2);
  });

});

describe('a visit the owner splits', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  let cookie: string;
  beforeAll(async () => { app = await buildTestApp(); cookie = await loginSession(app); });
  afterAll(async () => { await app.close(); });

  it('keeps the record on the part holding the file\'s first page, and reads a part split off from its own pages: no result is on two documents', async () => {
    const id = await upload(RECORD);
    mockRasterizePdf.mockResolvedValueOnce([1, 2].map(n => ({ page_number: n, image_path: `/tmp/sp-${n}.png` })));
    mockParseDocument.mockResolvedValueOnce(pages(2));
    expect((await readThrough(id)).status).toBe('done');
    const { doc } = await theDocument(id);
    mockExtractFields.mockResolvedValue(MODEL_READING());

    const res = await app.inject({ method: 'POST', url: `/api/documents/${doc.id}/boundary`, headers: { cookie }, payload: { action: 'split', at_page: 2 } });
    expect(res.json()).toMatchObject({ reread: 'done' });
    // The part split off was read from its page, not from the record.
    expect(mockExtractFields).toHaveBeenCalledTimes(1);
    expect(mockExtractFields.mock.calls[0]![0]).toContain("page 2 of the clinic's PDF");
    const docs = (await getStore().documents.listFor(OWNER_ID, { limit: 100, offset: 0, includeUnconfirmed: true })).filter(d => d.source_file_id === id).sort((a, b) => a.page_start - b.page_start);
    expect(docs.map(d => d.title)).toEqual(['Control, dinte 36', 'Buletin']);
    const results = await Promise.all(docs.map(async d => (await getStore().measurements.listForDocument(OWNER_ID, d.id)).map(m => m.name)));
    expect(results).toEqual([['Tensiune sistolică'], ['Glicemie']]);
  });
});

describe('the device\'s door for a visit\'s files', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  let cookie: string;
  beforeAll(async () => { app = await buildTestApp(); cookie = await loginSession(app); });
  afterAll(async () => { await app.close(); });

  const form = (parts: Array<{ name: string; value?: string; file?: { name: string; type: string; body: Buffer } }>) => {
    const boundary = 'VisitBoundary7';
    const chunks = parts.map(p => p.file
      ? Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${p.name}"; filename="${p.file.name}"\r\nContent-Type: ${p.file.type}\r\n\r\n`), p.file.body, Buffer.from('\r\n')])
      : Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${p.name}"\r\n\r\n${p.value}\r\n`));
    return { payload: Buffer.concat([...chunks, Buffer.from(`--${boundary}--`)]), headers: { cookie, 'content-type': `multipart/form-data; boundary=${boundary}` } };
  };
  const send = (url: string, parts: Parameters<typeof form>[0]) => app.inject({ method: 'POST', url, ...form(parts) });

  it('keeps a record alone as pages made from its text, with the record kept beside them', async () => {
    const text = 'Control, dinte 36\nClinica Exemplu Dent, 2026-11-20\n\nDiagnostic: Carie simplă 36';
    const res = await send('/api/source-files/upload-visit', [
      { name: 'record', value: JSON.stringify({ title: 'Control, dinte 36', date: '2026-11-20', fields: [{ label: 'Diagnostic', value: 'Carie simplă 36' }] }) },
      { name: 'files', file: { name: 'Control, dinte 36.txt', type: 'text/plain', body: Buffer.from(text) } },
    ]);
    const [outcome] = res.json() as Array<{ id: string; status: string }>;
    expect(outcome).toMatchObject({ status: 'processing' });
    const kept = await getStore().sourceFiles.findFor(OWNER_ID, outcome!.id);
    expect(kept!.mime_type).toBe('application/pdf');
    expect(JSON.parse(kept!.clinic_record!)).toEqual({ title: 'Control, dinte 36', date: '2026-11-20', fields: [{ label: 'Diagnostic', value: 'Carie simplă 36' }] });
  });

  it('refuses a file whose record does not check, and keeps nothing of it', async () => {
    const before = (await getStore().sourceFiles.listFor(OWNER_ID)).length;
    const res = await send('/api/source-files/upload-visit', [
      { name: 'record', value: JSON.stringify({ title: 'Control', date: '2026-02-30' }) },
      { name: 'files', file: { name: 'a.txt', type: 'text/plain', body: Buffer.from('Some visit text') } },
    ]);
    expect(res.json()).toEqual([{ skipped: true, reason: 'bad_record', why: 'date: not a calendar date', filename: 'a.txt' }]);
    const unknown = await send('/api/source-files/upload-visit', [
      { name: 'record', value: JSON.stringify({ title: 'Control', diagnosis: 'not a field of the guide' }) },
      { name: 'files', file: { name: 'b.txt', type: 'text/plain', body: Buffer.from('Other visit text') } },
    ]);
    expect((unknown.json() as Array<{ reason: string }>)[0]!.reason).toBe('bad_record');
    expect((await getStore().sourceFiles.listFor(OWNER_ID)).length).toBe(before);
  });

  it('takes a picture with its record where the operator has not allowed pictures to be read: no model is asked about it', async () => {
    const jpeg = await sharp({ create: { width: 40, height: 30, channels: 3, background: { r: 90, g: 90, b: 90 } } }).jpeg().toBuffer();
    const plain = await send('/api/source-files/upload', [{ name: 'files', file: { name: 'rx.jpg', type: 'image/jpeg', body: jpeg } }]);
    expect((plain.json() as Array<{ reason?: string }>)[0]!.reason).toBe('photo_needs_ai');
    const res = await send('/api/source-files/upload-visit', [
      { name: 'record', value: JSON.stringify({ title: 'Radiografie retroalveolară 36', date: '2026-11-20' }) },
      { name: 'files', file: { name: 'rx.jpg', type: 'image/jpeg', body: jpeg } },
    ]);
    expect((res.json() as Array<{ status?: string }>)[0]).toMatchObject({ status: 'processing' });
  });

  it('keeps who sent every file of a visit, one with no record too, on one line', async () => {
    const res = await send('/api/source-files/upload-visit', [
      { name: 'sent_by', value: 'Exemplu\u202e Dent\n' },
      { name: 'files', file: { name: 'd.txt', type: 'text/plain', body: Buffer.from('A visit file with no record') } },
    ]);
    const [outcome] = res.json() as Array<{ id: string }>;
    const kept = await getStore().sourceFiles.findFor(OWNER_ID, outcome!.id);
    expect(kept).toMatchObject({ sent_by: 'Exemplu Dent', clinic_record: null });
  });

  /** A visit's file sent as the device sends it: with the key of the visit it came in and, if it corrects one, the key of that. */
  const visit = (text: string, version: { delivery?: string; replaces?: string }, title = 'Control, dinte 36') => send('/api/source-files/upload-visit', [
    ...(version.delivery ? [{ name: 'delivery', value: version.delivery }] : []),
    ...(version.replaces ? [{ name: 'replaces', value: version.replaces }] : []),
    { name: 'record', value: JSON.stringify({ title, date: '2026-11-20' }) },
    { name: 'files', file: { name: `${title}.txt`, type: 'text/plain', body: Buffer.from(text) } },
  ]);
  const fileOf = async (id: string) => (await getStore().sourceFiles.findFor(OWNER_ID, id))!;
  const sent = async (r: Awaited<ReturnType<typeof visit>>) => (r.json() as Array<{ id: string }>)[0]!.id;

  it('keeps the visit a file came in, and marks an earlier visit of the same inbox it names as replaced', async () => {
    const first = await sent(await visit('The first version of the note', { delivery: 'inbox-one-aaaa/delivery-001' }, 'Nota v1'));
    expect(await fileOf(first)).toMatchObject({ delivery_id: 'inbox-one-aaaa/delivery-001', replaced_by: null });
    const second = await sent(await visit('The corrected note, which differs', { delivery: 'inbox-one-aaaa/delivery-002', replaces: 'inbox-one-aaaa/delivery-001' }, 'Nota v2'));
    expect(await fileOf(first)).toMatchObject({ replaced_by: 'inbox-one-aaaa/delivery-002' });
    expect(await fileOf(second)).toMatchObject({ delivery_id: 'inbox-one-aaaa/delivery-002', replaced_by: null });
  });

  it('retires every file of the earlier visit, and a visit of several files is one visit', async () => {
    const a1 = await sent(await visit('First file of the first visit', { delivery: 'inbox-five-eeee/delivery-001' }, 'Fișier A1'));
    const a2 = await sent(await visit('Second file of the first visit', { delivery: 'inbox-five-eeee/delivery-001' }, 'Fișier A2'));
    const b1 = await sent(await visit('First file of the correction', { delivery: 'inbox-five-eeee/delivery-002', replaces: 'inbox-five-eeee/delivery-001' }, 'Fișier B1'));
    const b2 = await sent(await visit('Second file of the correction', { delivery: 'inbox-five-eeee/delivery-002', replaces: 'inbox-five-eeee/delivery-001' }, 'Fișier B2'));
    expect([(await fileOf(a1)).replaced_by, (await fileOf(a2)).replaced_by]).toEqual(['inbox-five-eeee/delivery-002', 'inbox-five-eeee/delivery-002']);
    expect([(await fileOf(b1)).replaced_by, (await fileOf(b2)).replaced_by]).toEqual([null, null]);
    const around = await getStore().sourceFiles.versionsAround(OWNER_ID, a1);
    expect(around.later).toEqual([b1, b2]);
    expect(new Set((await getStore().sourceFiles.versionsAround(OWNER_ID, b2)).earlier)).toEqual(new Set([a1, a2]));
  });

  it('replaces nothing it does not hold: another inbox\'s real visit, an unknown one, a key not in the form, the person\'s own upload, a file already held, or its own visit', async () => {
    // A real visit of another inbox, whose delivery id a visit of this inbox names: the device builds the key from the inbox the visit came to, so it names this inbox's.
    const elsewhere = await sent(await visit('A visit of another inbox', { delivery: 'inbox-three-cccc/delivery-001' }, 'Nota alt'));
    const mine = await sent(await visit('A visit of the first inbox', { delivery: 'inbox-two-bbbb/delivery-001' }, 'Nota A'));
    const own = await send('/api/source-files/upload', [{ name: 'files', file: { name: 'own.txt', type: 'text/plain', body: Buffer.from('The person\'s own upload') } }]);
    const ownId = (own.json() as Array<{ id: string }>)[0]!.id;
    await visit('A correction naming the other inbox\'s delivery id', { delivery: 'inbox-two-bbbb/delivery-020', replaces: 'inbox-two-bbbb/delivery-001-x' }, 'Nota B');
    await visit('A correction that names no known visit', { delivery: 'inbox-two-bbbb/delivery-010', replaces: 'inbox-two-bbbb/delivery-777' }, 'Nota C');
    await visit('A correction with a key not in the form', { delivery: 'inbox-two-bbbb/delivery-011', replaces: 'delivery-001' }, 'Nota D');
    expect(await fileOf(elsewhere)).toMatchObject({ delivery_id: 'inbox-three-cccc/delivery-001', replaced_by: null });
    expect(await fileOf(mine)).toMatchObject({ replaced_by: null });
    expect(await fileOf(ownId)).toMatchObject({ delivery_id: null, replaced_by: null });
    // A correction made of a file the person already holds is left as it is, and replaces nothing: one outcome, the old upload's.
    const again = (await visit('A visit of the first inbox', { delivery: 'inbox-two-bbbb/delivery-012', replaces: 'inbox-two-bbbb/delivery-001' }, 'Nota A')).json() as Array<{ id?: string; reason?: string }>;
    expect(again).toHaveLength(1);
    expect(again[0]!.reason === 'duplicate' || again[0]!.id === mine).toBe(true);
    expect(await fileOf(mine)).toMatchObject({ delivery_id: 'inbox-two-bbbb/delivery-001', replaced_by: null });
    // A visit does not replace itself.
    const itself = await sent(await visit('A visit that names itself', { delivery: 'inbox-two-bbbb/delivery-013', replaces: 'inbox-two-bbbb/delivery-013' }, 'Nota E'));
    expect(await fileOf(itself)).toMatchObject({ delivery_id: 'inbox-two-bbbb/delivery-013', replaced_by: null });
  });

  /** A document of a visit, made as the pipeline makes it once read: a file in the visit with a document, a title and its pages confirmed. */
  const make = async (key: string, title: string | null, over: { needsReading?: boolean } = {}) => {
    const id = uuidv4();
    await getStore().sourceFiles.create(OWNER_ID, { id, uploadedAt: new Date().toISOString(), originalFilename: `${title ?? 'unread'}.pdf`, filePath: `/tmp/${id}.pdf`, mimeType: 'application/pdf', checksum: uuidv4(), deliveryId: key, sentBy: 'Exemplu Dent' });
    await getStore().sourceFiles.setStatus(OWNER_ID, id, 'done');
    await getStore().sourceFiles.setGroupingConfirmed(OWNER_ID, id, true);
    const doc = uuidv4();
    await getStore().documents.create(OWNER_ID, { id: doc, sourceFileId: id, pageStart: 1, pageEnd: 1, title: title ?? undefined, docDate: '2026-11-20', docType: 'consultation_note', needsReading: over.needsReading });
    return { doc, file: id };
  };
  const listed = async () => ((await app.inject({ method: 'GET', url: '/api/documents', headers: { cookie } })).json() as Array<{ id: string }>).map(d => d.id);
  const get = async (id: string) => (await app.inject({ method: 'GET', url: `/api/documents/${id}`, headers: { cookie } })).json();

  it('shows the owner the latest version and the earlier visit\'s documents, and a replaced document names the first shown document of the visit that replaced it', async () => {
    const v1 = await make('inbox-four-dddd/delivery-101', 'Nota de consultație v1');
    const v2a = await make('inbox-four-dddd/delivery-102', 'Nota de consultație v2, partea 1');
    const v2b = await make('inbox-four-dddd/delivery-102', 'Nota de consultație v2, partea 2');
    await getStore().sourceFiles.retireVisit(OWNER_ID, 'inbox-four-dddd/delivery-101', 'inbox-four-dddd/delivery-102');
    expect((await get(v2a.doc)).earlier_versions).toEqual([expect.objectContaining({ id: v1.doc, title: 'Nota de consultație v1' })]);
    expect((await get(v2b.doc)).earlier_versions).toEqual([expect.objectContaining({ id: v1.doc })]);
    expect((await get(v2a.doc)).later_version).toBeNull();
    // By visit, not by document: the first shown document of the replacing visit, whichever of its documents is asked about.
    expect((await get(v1.doc)).later_version).toMatchObject({ id: v2a.doc });
    const now = await listed();
    expect([now.includes(v2a.doc), now.includes(v2b.doc), now.includes(v1.doc)]).toEqual([true, true, false]);
  });

  it('makes a scan a visit sent an entry of its own, read by no model, whose page names the scan, proposed as one episode with the visit\'s letter; removing one removes the other', async () => {
    const offer = (id: string, delivery: string, record?: object) => app.inject({ method: 'POST', url: '/api/kept-files', headers: { cookie }, payload: {
      id, name: `${id}.dcmpack`, type: 'application/vnd.scan-kit.dicom-series', size: 4096, sent_by: 'Exemplu Dent', sent_at: '2026-11-20T09:00:00.000Z',
      offer: { inbox: 'inbox-nine-iiiiiiii', study: id, key: 'k'.repeat(43), hash: 'h'.repeat(43), chunks: 1, sealed: 5000, delivery }, ...(record ? { record } : {}),
    } });
    /** The entry's upload, read through as the pipeline reads a record alone: one page, from the record. */
    const entryOf = async (study: string) => {
      const kept = await getStore().keptFiles.get(OWNER_ID, study);
      expect(kept?.source_file_id).toBeTruthy();
      const deadline = Date.now() + 5000;
      while (getJobStatus(kept!.source_file_id!)?.status !== 'done' || isReadingUpload(kept!.source_file_id!)) {
        if (Date.now() > deadline) throw new Error('the entry was not read in time');
        await new Promise(r => setTimeout(r, 20));
      }
      const docs = (await getStore().documents.listFor(OWNER_ID, { limit: 100, offset: 0 })).filter(d => d.source_file_id === kept!.source_file_id);
      expect(docs).toHaveLength(1);
      return { file: kept!.source_file_id!, doc: docs[0]! };
    };
    const letter = await make('inbox-nine-iiiiiiii/delivery-00000301', 'Plan de tratament cu CBCT');
    const elsewhere = await make('inbox-nine-iiiiiiii/delivery-00000303', 'Altă vizită');
    mockRasterizePdf.mockResolvedValueOnce([{ page_number: 1, image_path: '/tmp/scan-entry-1.png' }]);
    mockParseDocument.mockResolvedValueOnce(pages(1));
    expect((await offer('study-cbct-0000000301', 'delivery-00000301', { title: 'Tomografie CBCT, dinte 36', date: '2026-11-20', provider: 'Clinica Exemplu Dent', text: 'not for a model' })).statusCode).toBe(200);
    const entry = await entryOf('study-cbct-0000000301');
    // What the visit said of it, with no model asked (its free text, which only a model would read, is not kept), and the scan named on its page.
    expect(entry.doc).toMatchObject({ title: 'Tomografie CBCT, dinte 36', doc_date: '2026-11-20', provider: 'Clinica Exemplu Dent', doc_type: 'imaging' });
    // It carries its visit's key, as the visit's other files do, so a correction of the visit replaces it too.
    expect((await getStore().sourceFiles.findFor(OWNER_ID, entry.file))?.delivery_id).toBe('inbox-nine-iiiiiiii/delivery-00000301');
    expect(mockExtractFields).not.toHaveBeenCalled();
    expect((await get(entry.doc.id)).scan).toEqual({ id: 'study-cbct-0000000301', name: 'study-cbct-0000000301.dcmpack', type: 'application/vnd.scan-kit.dicom-series', size: 4096, state: 'offered' });
    expect((await get(letter.doc)).scan).toBeNull();
    // Offered again (the page reloaded): the same entry.
    expect((await offer('study-cbct-0000000301', 'delivery-00000301')).statusCode).toBe(200);
    expect((await entryOf('study-cbct-0000000301')).file).toBe(entry.file);
    // One visit, one episode: the letter and the scan, and not the other visit's document.
    await proposeEpisodes(OWNER_ID);
    const episode = (await getStore().episodes.list(OWNER_ID)).find(e => e.document_ids.includes(entry.doc.id));
    expect(new Set(episode?.document_ids)).toEqual(new Set([entry.doc.id, letter.doc]));
    expect(episode?.document_ids).not.toContain(elsewhere.doc);
    // Removing the scan removes its entry, and deleting an entry removes its scan.
    expect((await app.inject({ method: 'DELETE', url: '/api/kept-files/study-cbct-0000000301', headers: { cookie } })).statusCode).toBe(200);
    expect(await getStore().sourceFiles.findFor(OWNER_ID, entry.file)).toBeNull();
    mockRasterizePdf.mockResolvedValueOnce([{ page_number: 1, image_path: '/tmp/scan-entry-2.png' }]);
    mockParseDocument.mockResolvedValueOnce(pages(1));
    expect((await offer('study-cbct-0000000302', 'delivery-00000303')).statusCode).toBe(200);
    const second = await entryOf('study-cbct-0000000302');
    // With nothing said of it, it is named by its file, its sender and its day.
    expect(second.doc).toMatchObject({ title: 'study-cbct-0000000302.dcmpack', doc_date: '2026-11-20', provider: 'Exemplu Dent', doc_type: 'imaging' });
    // Not while the scan waits for the person: declined on its page, the clinic's app is told; deleted here, it would not be.
    expect((await app.inject({ method: 'DELETE', url: `/api/source-files/${second.file}`, headers: { cookie } })).json()).toMatchObject({ code: 'kept_file' });
    expect(await getStore().keptFiles.get(OWNER_ID, 'study-cbct-0000000302')).not.toBeNull();
    await getStore().keptFiles.accept(OWNER_ID, 'study-cbct-0000000302');
    await getStore().keptFiles.ready(OWNER_ID, 'study-cbct-0000000302', null);
    expect((await app.inject({ method: 'DELETE', url: `/api/source-files/${second.file}`, headers: { cookie } })).statusCode).toBe(200);
    expect(await getStore().keptFiles.get(OWNER_ID, 'study-cbct-0000000302')).toBeNull();
  });

  it('makes the entry of a scan kept before each had one, in its visit while the visit is still known, and changes nothing else of the file', async () => {
    const row = (id: string, over: object) => ({ id, name: `${id}.dcmpack`, type: 'application/vnd.scan-kit.dicom-series', size: 4096, pieces: 1, sent_by: 'Exemplu Dent', sent_at: '2026-11-20T09:00:00.000Z', created_at: '2026-11-20T09:05:00.000Z', offer: null, delivery_id: null, ...over });
    const offered = JSON.stringify({ inbox: 'inbox-ten-jjjjjjjjj', study: 'study-before-00000401', key: 'k'.repeat(43), hash: 'h'.repeat(43), chunks: 1, sealed: 5000, delivery: 'delivery-00000401' });
    await getStore().keptFiles.add(OWNER_ID, row('study-before-00000401', { state: 'offered', offer: offered }) as never);
    await getStore().keptFiles.add(OWNER_ID, row('study-before-00000402', { state: 'ready' }) as never);
    for (const [id, visit] of [['study-before-00000401', 'inbox-ten-jjjjjjjjj/delivery-00000401'], ['study-before-00000402', null]] as const) {
      mockRasterizePdf.mockResolvedValueOnce([{ page_number: 1, image_path: `/tmp/${id}.png` }]);
      mockParseDocument.mockResolvedValueOnce([{ page_number: 1, raw_text: 'x', elements: [] }] as never);
      const before = await getStore().keptFiles.get(OWNER_ID, id);
const ask = (title: string) => app.inject({ method: 'POST', url: `/api/kept-files/${id}/entry`, headers: { cookie }, payload: { record: { title, date: '2026-11-20' } } });
      const res = await ask('CBCT exemplu');
      expect(res.statusCode).toBe(200);
      const after = await getStore().keptFiles.get(OWNER_ID, id);
      expect(after?.source_file_id).toBeTruthy();
      expect({ ...after, source_file_id: null }).toEqual({ ...before, source_file_id: null });
      expect((await getStore().sourceFiles.findFor(OWNER_ID, after!.source_file_id!))?.delivery_id ?? null).toBe(visit);
      // Stopped before the file was tied to it, and asked again in other words: the same entry, not a second.
      await getStore().keptFiles.setSource(OWNER_ID, id, null as never);
      expect((await ask('Un alt titlu')).json().file.source_file_id).toBe(after!.source_file_id);
    }
    // A file these records do not hold is not made one.
    expect((await app.inject({ method: 'POST', url: '/api/kept-files/study-not-held-0000001/entry', headers: { cookie }, payload: {} })).statusCode).toBe(404);
    expect(await getStore().keptFiles.get(OWNER_ID, 'study-not-held-0000001')).toBeNull();
  });

  it('brings the earlier version back when the correcting visit is deleted, and does not hide it for a correction not read yet', async () => {
    const v1 = await make('inbox-six-ffff/delivery-201', 'Plan de tratament v1');
    const v2 = await make('inbox-six-ffff/delivery-202', 'Plan de tratament v2');
    await getStore().sourceFiles.retireVisit(OWNER_ID, 'inbox-six-ffff/delivery-201', 'inbox-six-ffff/delivery-202');
    expect(await listed()).not.toContain(v1.doc);
    expect((await app.inject({ method: 'DELETE', url: `/api/source-files/${v2.file}`, headers: { cookie } })).statusCode).toBeLessThan(300);
    expect(await listed()).toContain(v1.doc);
    expect((await get(v1.doc)).later_version).toBeNull();
    // A correction still being read, or one the model could not read, shows nothing: the earlier version stays.
    const v3 = await make('inbox-six-ffff/delivery-203', null, { needsReading: true });
    await getStore().sourceFiles.retireVisit(OWNER_ID, 'inbox-six-ffff/delivery-201', 'inbox-six-ffff/delivery-203');
    expect(await listed()).toContain(v1.doc);
    expect(await listed()).not.toContain(v3.doc);
    expect((await get(v1.doc)).later_version).toBeNull();
  });

  it('is the only door: a record sent to the ordinary upload is not kept', async () => {
    const res = await send('/api/source-files/upload', [
      { name: 'record', value: JSON.stringify({ title: 'Control, dinte 36' }) },
      { name: 'files', file: { name: 'c.txt', type: 'text/plain', body: Buffer.from('An ordinary upload of text') } },
    ]);
    const [outcome] = res.json() as Array<{ id: string }>;
    expect((await getStore().sourceFiles.findFor(OWNER_ID, outcome!.id))!.clinic_record).toBeNull();
  });
});
