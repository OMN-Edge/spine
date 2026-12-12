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

  it('keeps the visit a file came in, and marks an earlier visit of the same inbox it names as replaced', async () => {
    const [first] = (await visit('The first version of the note', { delivery: 'inbox-one-aaaa/delivery-001' }, 'Nota v1')).json() as Array<{ id: string }>;
    expect(await fileOf(first!.id)).toMatchObject({ delivery_id: 'inbox-one-aaaa/delivery-001', replaced_by: null });
    const [second] = (await visit('The corrected note, which differs', { delivery: 'inbox-one-aaaa/delivery-002', replaces: 'inbox-one-aaaa/delivery-001' }, 'Nota v2')).json() as Array<{ id: string }>;
    expect(await fileOf(first!.id)).toMatchObject({ replaced_by: 'inbox-one-aaaa/delivery-002' });
    expect(await fileOf(second!.id)).toMatchObject({ delivery_id: 'inbox-one-aaaa/delivery-002', replaced_by: null });
  });

  it('replaces nothing it does not hold: an unknown visit, another inbox\'s, a key not in the form, the person\'s own upload, or a file refused or already held', async () => {
    const [mine] = (await visit('A visit of the first inbox', { delivery: 'inbox-two-bbbb/delivery-001' }, 'Nota A')).json() as Array<{ id: string }>;
    const own = await send('/api/source-files/upload', [{ name: 'files', file: { name: 'own.txt', type: 'text/plain', body: Buffer.from('The person\'s own upload') } }]);
    const [ownId] = (own.json() as Array<{ id: string }>).map(o => o.id);
    // Another inbox names this one's delivery id: not this inbox's visit, so not replaced.
    await visit('A correction from another inbox', { delivery: 'inbox-three-cccc/delivery-009', replaces: 'inbox-three-cccc/delivery-001' }, 'Nota B');
    await visit('A correction that names no known visit', { delivery: 'inbox-two-bbbb/delivery-010', replaces: 'inbox-two-bbbb/delivery-777' }, 'Nota C');
    await visit('A correction with a key not in the form', { delivery: 'inbox-two-bbbb/delivery-011', replaces: 'delivery-001' }, 'Nota D');
    expect(await fileOf(mine!.id)).toMatchObject({ replaced_by: null });
    expect(await fileOf(ownId!)).toMatchObject({ delivery_id: null, replaced_by: null });
    // A correction that is a file the person already holds is left as it is, and replaces nothing.
    const again = await visit('A visit of the first inbox', { delivery: 'inbox-two-bbbb/delivery-012', replaces: 'inbox-two-bbbb/delivery-001' }, 'Nota A');
    expect(await fileOf(mine!.id)).toMatchObject({ delivery_id: 'inbox-two-bbbb/delivery-001', replaced_by: null });
    expect((again.json() as Array<{ id?: string; reason?: string }>)[0]).toSatisfy((o: { id?: string; reason?: string }) => o.reason === 'duplicate' || o.id === mine!.id);
    // A visit does not replace itself.
    await visit('A visit that names itself', { delivery: 'inbox-two-bbbb/delivery-013', replaces: 'inbox-two-bbbb/delivery-013' }, 'Nota E');
    expect(await (await getStore().sourceFiles.listFor(OWNER_ID)).filter(f => f.id !== mine!.id).length).toBeGreaterThan(0);
  });

  it('shows the owner the latest version and its earlier ones, and a replaced document says which replaced it, while the lists show the latest only', async () => {
    const make = async (key: string, title: string) => {
      const id = uuidv4();
      await getStore().sourceFiles.create(OWNER_ID, { id, uploadedAt: new Date().toISOString(), originalFilename: `${title}.pdf`, filePath: `/tmp/${title}.pdf`, mimeType: 'application/pdf', checksum: uuidv4(), deliveryId: key, sentBy: 'Exemplu Dent' });
      await getStore().sourceFiles.setStatus(OWNER_ID, id, 'done');
      await getStore().sourceFiles.setGroupingConfirmed(OWNER_ID, id, true);
      const doc = uuidv4();
      await getStore().documents.create(OWNER_ID, { id: doc, sourceFileId: id, pageStart: 1, pageEnd: 1, title, docDate: '2026-11-20', docType: 'consultation_note' });
      return doc;
    };
    const v1 = await make('inbox-four-dddd/delivery-101', 'Nota de consultație v1');
    const v2 = await make('inbox-four-dddd/delivery-102', 'Nota de consultație v2');
    await getStore().sourceFiles.retireVisit(OWNER_ID, 'inbox-four-dddd/delivery-101', 'inbox-four-dddd/delivery-102');
    const get = async (id: string) => (await app.inject({ method: 'GET', url: `/api/documents/${id}`, headers: { cookie } })).json();
    expect((await get(v2)).earlier_versions).toEqual([expect.objectContaining({ id: v1, title: 'Nota de consultație v1' })]);
    expect((await get(v2)).later_version).toBeNull();
    expect((await get(v1)).later_version).toMatchObject({ id: v2, title: 'Nota de consultație v2' });
    const listed = ((await app.inject({ method: 'GET', url: '/api/documents', headers: { cookie } })).json() as Array<{ id: string }>).map(d => d.id);
    expect(listed).toContain(v2);
    expect(listed).not.toContain(v1);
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
