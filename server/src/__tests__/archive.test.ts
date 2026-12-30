import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { ZipFile } from 'yazl';
import { buildTestApp, loginAs, loginSession } from './helpers/app.js';
import { createTestUser, OWNER_ID, seedSourceFile } from './helpers/seed.js';
import { getStore } from 'spine-core/store/index.js';
import { ZipReader } from 'spine-core/archive/zip-read.js';
import { documentFingerprint, manifestSchema, type Manifest } from 'spine-core/archive/manifest.js';
import { LIMITS } from 'spine-core/limits.js';
import { getJobStatus } from 'spine-core/ingestion/jobs.js';
import { getReadingJob } from 'spine-core/ingestion/read-upload.js';
import { pairKey } from 'spine-core/matching/index.js';
import { exportArchive } from 'spine-core/archive/export.js';

// A plain zip hands its PDFs to the ordinary upload path, which would read them with a model.
const mockStartJob = vi.hoisted(() => vi.fn());
vi.mock('spine-core/ingestion/pipeline.js', () => ({ startIngestionJob: mockStartJob, getJobStatus: vi.fn().mockReturnValue(null) }));

import { hasPoppler } from 'spine-core/testing/tools.js';

/** A small valid PDF with one line of text on each page. */
function makePdf(lines: string[]): Buffer {
  const objects: string[] = [];
  const kids = lines.map((_, i) => `${4 + i * 2} 0 R`).join(' ');
  objects.push('<< /Type /Catalog /Pages 2 0 R >>');
  objects.push(`<< /Type /Pages /Kids [${kids}] /Count ${lines.length} >>`);
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  lines.forEach((line, i) => {
    const content = `BT /F1 14 Tf 72 700 Td (${line}) Tj ET`;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${5 + i * 2} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`);
    objects.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  });
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((body, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${body}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

function zipOf(entries: Array<{ name: string; data: Buffer }>): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const zip = new ZipFile();
    for (const e of entries) zip.addBuffer(e.data, e.name);
    zip.end();
    const chunks: Buffer[] = [];
    zip.outputStream.on('data', c => chunks.push(c)).on('end', () => resolve(Buffer.concat(chunks))).on('error', reject);
  });
}

/**
 * A zip as a Mac's Finder writes it: the name's UTF-8 bytes in decomposed form ("s" then a comma below), and the flag that says they are UTF-8 not set. yazl always sets
 * it, so the zip is made with an ASCII name of the same length, and the name and the flag (bit 11, in each local and central header) are written over.
 */
function asFinderZip(zip: Buffer, placeholder: string, name: string): Buffer {
  const bytes = Buffer.from(name.normalize('NFD'), 'utf8');
  if (bytes.length !== placeholder.length) throw new Error('the placeholder must be as long as the name in bytes');
  const out = Buffer.from(zip);
  for (let at = out.indexOf(placeholder); at >= 0; at = out.indexOf(placeholder, at + 1)) bytes.copy(out, at);
  for (const [signature, flagAt] of [[0x04034b50, 6], [0x02014b50, 8]] as const) {
    for (let at = 0; at + 4 <= out.length; at++) if (out.readUInt32LE(at) === signature) out.writeUInt16LE(out.readUInt16LE(at + flagAt) & ~0x0800, at + flagAt);
  }
  return out;
}

function multipart(filename: string, content: Buffer) {
  const boundary = 'ArchiveBoundary777';
  const head = `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="${filename}"\r\nContent-Type: application/octet-stream\r\n\r\n`;
  return { boundary, payload: Buffer.concat([Buffer.from(head), content, Buffer.from(`\r\n--${boundary}--`)]) };
}

let app: Awaited<ReturnType<typeof buildTestApp>>;
let cookie: string;
let otherCookie: string;
let otherId: string;
const dir = mkdtempSync(path.join(tmpdir(), 'spine-archive-'));

beforeAll(async () => {
  process.env.DATA_DIR = dir;
  app = await buildTestApp();
  cookie = await loginSession(app);
  const other = await createTestUser('other@spine.test');
  otherId = other.id;
  otherCookie = await loginAs(app, other.email, other.password);
});
afterAll(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });

const upload = (who: string, filename: string, content: Buffer) => {
  const { boundary, payload } = multipart(filename, content);
  return app.inject({ method: 'POST', url: '/api/source-files/upload', headers: { cookie: who, 'content-type': `multipart/form-data; boundary=${boundary}` }, payload });
};

/** An upload of three pages, read as two documents: pages 1-2, then page 3. The first has everything a document can hold. */
async function archive(userId = OWNER_ID, tag = '', visit?: { clinicRecord?: string; sentBy?: string; deliveryId?: string; replacedBy?: string; uploadedAt?: string; originalFilename?: string; secondPageGoesOn?: { confidence: number } }) {
  const store = getStore();
  const file = path.join(dir, `${uuidv4()}.pdf`);
  const pdf = makePdf(['First page of the lab report from the clinic', 'Second page continues the lab report results', 'Third page is a different prescription document'].map(t => `${t}${tag}`));
  writeFileSync(file, pdf);
  const { secondPageGoesOn, ...seed } = visit ?? {};
  const sf = await seedSourceFile({ userId, status: 'done', filePath: file, ...seed });
  await store.sourceFiles.setPageCount(userId, sf, 3);

  const ids: string[] = [];
  for (const [i, text] of ['First page of the lab report from the clinic', 'Second page continues the lab report results', 'Third page is a different prescription document'].map(t => `${t}${tag}`).entries()) {
    const id = uuidv4(); ids.push(id);
    await store.pages.create(userId, { id, sourceFileId: sf, pageNumber: i + 1, imagePath: '/tmp/none.png', imageWidth: 800, imageHeight: 1100, rawText: text, elements: [], extractionSource: 'native_text',
      isContinuation: i === 1 && secondPageGoesOn ? true : null, continuationConfidence: i === 1 && secondPageGoesOn ? secondPageGoesOn.confidence : null, continuationReasoning: null });
  }
  const a = uuidv4(); const b = uuidv4();
  await store.documents.create(userId, { id: a, sourceFileId: sf, pageStart: 1, pageEnd: 2, title: 'Lab report', docDate: '2026-03-01', provider: 'Clinic', docType: 'lab_result', aiSummary: 'Blood tests', language: 'en' });
  await store.documents.update(userId, a, { user_notes: 'My note', reviewed: true });
  await store.documents.create(userId, { id: b, sourceFileId: sf, pageStart: 3, pageEnd: 3, title: 'Prescription', docType: 'prescription', language: 'en' });
  await store.tags.setForDocument(userId, a, ['blood']);
  await store.fields.create(userId, { id: uuidv4(), documentId: a, pageId: ids[1], label: 'diagnosis', value: 'Anaemia', groupNo: null, sourceSnippet: 'Anaemia', bbox: { x0: 0.1, y0: 0.1, x1: 0.4, y1: 0.2 }, confidence: 0.9 });
  await store.measurements.create(userId, { id: uuidv4(), documentId: a, pageId: ids[0], name: 'Hemoglobin', canonical: 'hemoglobin', valueText: '13.5', valueNum: 13.5, unit: 'g/dL', refLow: 12, refHigh: 16, flag: null, takenOn: '2026-03-01', sourceSnippet: null, bbox: null, confidence: 1 });
  const doctor = (await store.doctors.upsert(userId, { name: 'Ion Popescu', specialty: 'hematology' }, '2026-03-01'))!;
  await store.doctors.link(userId, a, doctor, 'author');
  return { sf, a, b, pageIds: ids };
}

async function unzip(body: Buffer): Promise<{ manifest: Manifest; reader: ZipReader; names: string[]; file: string }> {
  const file = path.join(dir, `${uuidv4()}.zip`);
  writeFileSync(file, body);
  const reader = await ZipReader.open(file);
  const manifest = manifestSchema.parse(JSON.parse((await reader.readBuffer('manifest.json', 50_000_000)).toString()));
  return { manifest, reader, names: reader.entries.map(e => e.name), file };
}

async function untilDone(userId: string, id: string) {
  for (let i = 0; i < 100; i++) {
    const row = await getStore().sourceFiles.findFor(userId, id);
    if (row && row.status !== 'processing' && row.status !== 'pending') return row;
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error('the restore did not finish');
}

describe('export', () => {
  it('needs a session, and another user\'s document is not found', async () => {
    const d = await archive();
    expect((await app.inject({ method: 'GET', url: `/api/documents/${d.a}/export` })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/export' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: `/api/documents/${d.a}/export`, headers: { cookie: otherCookie } })).statusCode).toBe(404);
  });

  it('says there is nothing to export when there is nothing', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/export', headers: { cookie: otherCookie } });
    expect(res.statusCode).toBe(404);
  });

  it.skipIf(!hasPoppler)('gives one document as its own pages with what was read from it', async () => {
    const d = await archive();
    const res = await app.inject({ method: 'GET', url: `/api/documents/${d.b}/export`, headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/zip');
    expect(res.headers['content-disposition']).toMatch(/^attachment; filename="spine-prescription-\d{4}-\d{2}-\d{2}\.zip"$/);

    const { manifest, reader, names } = await unzip(res.rawPayload);
    expect(names.sort()).toEqual(['files/1.pdf', 'manifest.json']);
    expect(manifest.kind).toBe('document');
    expect(manifest.files).toHaveLength(1);
    expect(manifest.files[0].page_count).toBe(1);
    expect(manifest.files[0].documents[0]).toMatchObject({ title: 'Prescription', page_start: 1, page_end: 1, doc_type: 'prescription' });
    // Only its own page: the other document's text is nowhere in the zip.
    const pdf = path.join(dir, 'trimmed.pdf');
    await reader.extractTo('files/1.pdf', pdf, 10_000_000);
    expect(execFileSync('pdfinfo', [pdf]).toString()).toMatch(/Pages:\s+1/);
    expect(execFileSync('pdftotext', [pdf, '-']).toString()).toContain('Third page');
    expect(execFileSync('pdftotext', [pdf, '-']).toString()).not.toContain('First page');
    expect(JSON.stringify(manifest)).not.toContain('Blood tests');
    reader.close();
  });

  it.skipIf(!hasPoppler)('gives one document’s own pages as a PDF, for the file export, to its owner alone', async () => {
    const d = await archive();
    const res = await app.inject({ method: 'GET', url: `/api/documents/${d.b}/pdf`, headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['cache-control']).toBe('no-store');
    const file = path.join(dir, 'own-pages.pdf');
    writeFileSync(file, res.rawPayload);
    expect(execFileSync('pdfinfo', [file]).toString()).toMatch(/Pages:\s+1/);
    expect(execFileSync('pdftotext', [file, '-']).toString()).toContain('Third page');
    expect(execFileSync('pdftotext', [file, '-']).toString()).not.toContain('First page');
    expect((await app.inject({ method: 'GET', url: `/api/documents/${d.b}/pdf` })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: `/api/documents/${uuidv4()}/pdf`, headers: { cookie } })).statusCode).toBe(404);
  });

  it.skipIf(!hasPoppler)('gives the whole archive with every upload as it is, and no ids, paths or share links', async () => {
    await archive();
    const res = await app.inject({ method: 'GET', url: '/api/export', headers: { cookie } });
    expect(res.statusCode).toBe(200);
    const { manifest, reader } = await unzip(res.rawPayload);
    expect(manifest.kind).toBe('archive');
    const file = manifest.files.find(f => f.documents.length === 2)!;
    expect(file.pages).toHaveLength(3);
    const lab = file.documents.find(d => d.title === 'Lab report')!;
    expect(lab).toMatchObject({ user_notes: 'My note', reviewed: true, tags: ['blood'], page_start: 1, page_end: 2 });
    expect(lab.fields[0]).toMatchObject({ label: 'diagnosis', value: 'Anaemia', page: 2, bbox: { x0: 0.1, y0: 0.1, x1: 0.4, y1: 0.2 } });
    expect(lab.measurements[0]).toMatchObject({ canonical: 'hemoglobin', value_num: 13.5, page: 1 });
    expect(lab.doctors[0]).toMatchObject({ name: 'Ion Popescu', specialty: 'hematology', role: 'author' });
    const text = JSON.stringify(manifest);
    expect(text).not.toContain(OWNER_ID);
    expect(text).not.toContain(dir);
    reader.close();
  });
});

describe.skipIf(!hasPoppler)('import of a Spine export', () => {
  it('restores a document into another account without a model, and a second time it is a duplicate', async () => {
    const d = await archive();
    const exported = (await app.inject({ method: 'GET', url: `/api/documents/${d.a}/export`, headers: { cookie } })).rawPayload;

    const first = await upload(otherCookie, 'spine-lab-report.zip', exported);
    const results = first.json() as Array<Record<string, any>>;
    expect(results[0].zip).toMatchObject({ kind: 'spine', files: 1, documents: 1, restored: 1, duplicates: 0 });
    const restored = results[1];
    expect(restored).toMatchObject({ status: 'processing', restored: true });
    expect(mockStartJob).not.toHaveBeenCalled(); // nothing was read by a model

    const row = await untilDone(otherId, restored.id);
    expect(row.status).toBe('done');
    const store = getStore();
    const docs = await store.documents.listFor(otherId, { sourceFileId: restored.id, limit: 10, offset: 0 });
    expect(docs).toHaveLength(1);
    const doc = docs[0];
    expect(doc).toMatchObject({ title: 'Lab report', doc_date: '2026-03-01', user_notes: 'My note', language: 'en' });
    expect(!!doc.reviewed).toBe(true);
    expect(doc.id).not.toBe(d.a); // ids are made again
    expect(await store.tags.namesForDocument(otherId, doc.id)).toEqual(['blood']);
    const fields = await store.fields.listForDocument(otherId, doc.id);
    expect(fields).toHaveLength(1);
    expect(fields[0]).toMatchObject({ label: 'diagnosis', value: 'Anaemia', bbox_x0: 0.1 });
    expect((await store.measurements.listForDocument(otherId, doc.id))[0]).toMatchObject({ canonical: 'hemoglobin', value_num: 13.5 });
    expect((await store.doctors.forDocument(otherId, doc.id))[0]).toMatchObject({ name: 'Ion Popescu', role: 'author' });
    const pages = await store.pages.listForSourceFile(otherId, restored.id);
    expect(pages.map(p => p.raw_text)).toEqual(['First page of the lab report from the clinic', 'Second page continues the lab report results']);
    expect(await store.pages.findImagePathFor(otherId, pages[0].id)).toMatch(/page-1\.png$/);
    // It is the other account's alone.
    expect(await store.documents.findFor(OWNER_ID, doc.id)).toBeNull();

    const again = (await upload(otherCookie, 'spine-lab-report.zip', exported)).json() as Array<Record<string, any>>;
    expect(again[0].zip).toMatchObject({ documents: 1, restored: 0, duplicates: 1 });
    expect(again[1]).toMatchObject({ skipped: true, reason: 'duplicate', existing_id: restored.id });
  });

  it('carries a clinic\'s visit through: its record, who sent it, and that its summary is the clinic\'s', async () => {
    const record = { title: 'Control, dinte 36', date: '2026-11-20', summary: 'Carie simplă pe 36.', fields: [{ label: 'Diagnostic', value: 'Carie simplă 36' }] };
    const d = await archive(OWNER_ID, ' visit', { clinicRecord: JSON.stringify(record), sentBy: 'Exemplu Dent' });
    await getStore().documents.update(OWNER_ID, d.a, { summary_by: 'clinic' });
    const exported = (await app.inject({ method: 'GET', url: `/api/documents/${d.a}/export`, headers: { cookie } })).rawPayload;
    const results = (await upload(otherCookie, 'visit.zip', exported)).json() as Array<Record<string, any>>;
    const restored = results.find(r => r.restored)!;
    await untilDone(otherId, restored.id);
    const row = await getStore().sourceFiles.findFor(otherId, restored.id);
    expect(row).toMatchObject({ sent_by: 'Exemplu Dent' });
    expect(JSON.parse(row!.clinic_record!)).toEqual(record);
    const [doc] = await getStore().documents.listFor(otherId, { sourceFileId: restored.id, limit: 10, offset: 0 });
    expect(doc).toMatchObject({ summary_by: 'clinic' });
  });

  it('restores a document exported on its own with the visit it came in, and without the mark of a visit the archive does not hold, so it is listed where it is restored', async () => {
    const d = await archive(OWNER_ID, ' corrected', { deliveryId: 'inbox-aaaaaa/delivery-001', replacedBy: 'inbox-aaaaaa/delivery-002' });
    const exported = (await app.inject({ method: 'GET', url: `/api/documents/${d.a}/export`, headers: { cookie } })).rawPayload;
    const results = (await upload(otherCookie, 'corrected.zip', exported)).json() as Array<Record<string, any>>;
    const restored = results.find(r => r.restored)!;
    await untilDone(otherId, restored.id);
    expect(await getStore().sourceFiles.findFor(otherId, restored.id)).toMatchObject({ delivery_id: 'inbox-aaaaaa/delivery-001', replaced_by: null });
    const shown = await getStore().documents.listFor(otherId, { sourceFileId: restored.id, limit: 10, offset: 0 });
    expect(shown.length).toBeGreaterThan(0);
  });

  it('restores a whole archive with the same latest versions: the earlier visit is still replaced where the visit that replaced it came too, and a malformed mark is dropped', async () => {
    const from = await createTestUser('visits-from@spine.test');
    const to = await createTestUser('visits-to@spine.test');
    const fromCookie = await loginAs(app, from.email, from.password);
    const toCookie = await loginAs(app, to.email, to.password);
    await archive(from.id, ' v1', { deliveryId: 'inbox-aaaaaa/delivery-001', replacedBy: 'inbox-aaaaaa/delivery-002' });
    await archive(from.id, ' v2', { deliveryId: 'inbox-aaaaaa/delivery-002' });
    await archive(from.id, ' odd', { deliveryId: 'not a key', replacedBy: 'also not a key' });
    const exported = (await app.inject({ method: 'GET', url: '/api/export', headers: { cookie: fromCookie } })).rawPayload;
    const results = (await upload(toCookie, 'visits.zip', exported)).json() as Array<Record<string, any>>;
    for (const r of results.filter(x => x.restored)) await untilDone(to.id, r.id);
    const rows = (await getStore().sourceFiles.listFor(to.id)).map(f => f.id);
    const full = await Promise.all(rows.map(id => getStore().sourceFiles.findFor(to.id, id)));
    expect(full.map(f => [f!.delivery_id, f!.replaced_by]).sort()).toEqual([[null, null], ['inbox-aaaaaa/delivery-001', 'inbox-aaaaaa/delivery-002'], ['inbox-aaaaaa/delivery-002', null]].sort());
    // The earlier visit is not listed (its replacement is), the other two are.
    const listed = await getStore().documents.listFor(to.id, { limit: 50, offset: 0 });
    expect(new Set(listed.map(d => d.source_file_id)).size).toBe(2);
  });

  it('puts a page that was turned back as it was turned, so its highlights are where its text is', async () => {
    const d = await archive(OWNER_ID, ' turned');
    await getStore().pages.rotate(OWNER_ID, d.pageIds[0], 90, { width: 1100, height: 800 });
    const exported = (await app.inject({ method: 'GET', url: `/api/documents/${d.a}/export`, headers: { cookie } })).rawPayload;
    const restored = ((await upload(otherCookie, 'spine-turned.zip', exported)).json() as Array<Record<string, any>>)[1];
    expect((await untilDone(otherId, restored.id)).status).toBe('done');
    const [first, second] = await getStore().pages.listForSourceFile(otherId, restored.id);
    expect(first.rotation).toBe(90);
    expect(first.image_width).toBeGreaterThan(first.image_height); // an upright page, turned
    expect(second.rotation).toBe(0);
    expect(second.image_width).toBeLessThan(second.image_height);
  });

  it('checks on the file what an export says of a signature, and joins no test the person already has (S-129, S-131)', async () => {
    const d = await archive(OWNER_ID, ' unsigned');
    const { manifest, reader } = await unzip((await app.inject({ method: 'GET', url: `/api/documents/${d.a}/export`, headers: { cookie } })).rawPayload);
    const entry = manifest.files[0].path; const data = await reader.readBuffer(entry, 50_000_000); reader.close();
    manifest.files[0].documents[0].doctors[0].source = 'verified_signature';
    manifest.test_aliases = [{ alias: 'potassium', canonical: 'sodium' }, { alias: 'hemoglobin', canonical: 'sodium' }];
    manifest.hidden_tests = ['hemoglobin', 'body temperature'];
    const store = getStore();
    const zipped = (kind: 'document' | 'archive', bytes = data) => zipOf([{ name: 'manifest.json', data: Buffer.from(JSON.stringify({ ...manifest, kind })) }, { name: entry, data: bytes }]);

    const one = await createTestUser('given-a-document@spine.test');
    const oneCookie = await loginAs(app, one.email, one.password);
    const made = ((await upload(oneCookie, 'a.zip', await zipped('document'))).json() as Array<Record<string, any>>).find(r => r.restored)!;
    await untilDone(one.id, made.id);
    const [doc] = await store.documents.listFor(one.id, { limit: 10, offset: 0 });
    expect((await store.doctors.forDocument(one.id, doc.id)).map(x => !!x.signature_verified)).toEqual([false]);
    expect((await store.doctors.linkInfo(one.id, doc.id)).map(l => l.source)).toEqual(['signature']);
    expect(await store.measurements.aliases(one.id)).toEqual([]); // a single document joins nothing
    expect([...await store.measurements.hiddenTests(one.id)]).toEqual([]); // and hides nothing

    // The archive kind, given to someone who now has hemoglobin: only the join of two tests they do not have is taken.
    await upload(oneCookie, 'b.zip', await zipped('archive'));
    expect(await store.measurements.aliases(one.id)).toEqual([{ alias: 'potassium', canonical: 'sodium' }]);
    // Nor is a test they have on their list taken off it.
    expect([...await store.measurements.hiddenTests(one.id)]).toEqual(['body temperature']);
  });

  it('carries that a document waits to be read again, and nothing of a page set aside in a document handed over (S-45)', async () => {
    const d = await archive(OWNER_ID, ' aside');
    const store = getStore();
    await store.pages.setHidden(OWNER_ID, d.pageIds[1], true); // the page the diagnosis is on
    await store.documents.update(OWNER_ID, d.a, { needs_reading: true });
    const { manifest, reader } = await unzip((await app.inject({ method: 'GET', url: `/api/documents/${d.a}/export`, headers: { cookie } })).rawPayload);
    reader.close();
    const [handed] = manifest.files[0].documents;
    expect(handed).toMatchObject({ title: null, ai_summary: null, tags: [], doctors: [], fields: [], needs_reading: true, user_notes: 'My note' });
    expect(handed.measurements.map(m => m.canonical)).toEqual(['hemoglobin']);
    expect(manifest.people).toEqual([]);

    const made = await exportArchive(OWNER_ID);
    if (made === 'empty') throw new Error('nothing to export');
    const chunks: Buffer[] = [];
    for await (const chunk of made.stream) chunks.push(chunk as Buffer);
    const person = await createTestUser('set-aside@spine.test');
    const results = (await upload(await loginAs(app, person.email, person.password), 'all.zip', Buffer.concat(chunks))).json() as Array<Record<string, any>>;
    for (const r of results.filter(x => x.restored)) await untilDone(person.id, r.id);
    const back = await store.documents.listFor(person.id, { limit: 1000, offset: 0, includeHidden: true });
    expect(back.filter(x => x.needs_reading).map(x => x.ai_summary)).toEqual(['Blood tests']); // kept, and held out of shares until it is read again
    // It is read after the restore, not at the next start: with no title it would be out of sight until then. Nothing else is read.
    const waiting = back.find(x => x.needs_reading)!.source_file_id;
    expect(results.filter(r => r.restored && getReadingJob(r.id)).map(r => r.id)).toEqual([waiting]);
  });

  it('recognises a document that is already there by its words, though its file is a new, smaller one', async () => {
    const d = await archive();
    const exported = (await app.inject({ method: 'GET', url: `/api/documents/${d.a}/export`, headers: { cookie } })).rawPayload;
    const before = (await getStore().sourceFiles.listFor(OWNER_ID)).length;
    const results = (await upload(cookie, 'mine-again.zip', exported)).json() as Array<Record<string, any>>;
    expect(results[0].zip).toMatchObject({ restored: 0, duplicates: 1 });
    expect(results[1]).toMatchObject({ skipped: true, reason: 'duplicate' });
    expect((await getStore().sourceFiles.listFor(OWNER_ID)).map(u => u.id)).toContain(results[1].existing_id);
    expect((await getStore().sourceFiles.listFor(OWNER_ID)).length).toBe(before); // nothing was added
    void d;
  });

  it('restores the whole archive with its grouping, and sets aside only the documents that were already there', async () => {
    const d = await archive(OWNER_ID, ' kept hidden');
    await getStore().pages.setHidden(OWNER_ID, d.pageIds[2], true); // a hidden page stays hidden
    const exported = (await app.inject({ method: 'GET', url: '/api/export', headers: { cookie } })).rawPayload;
    const third = await createTestUser('third@spine.test');
    const thirdCookie = await loginAs(app, third.email, third.password);
    const results = (await upload(thirdCookie, 'everything.zip', exported)).json() as Array<Record<string, any>>;
    const made = results.filter(r => r.restored);
    expect(made.length).toBeGreaterThan(0);
    for (const r of made) await untilDone(third.id, r.id);
    const store = getStore();
    const withThree = (await Promise.all(made.map(async r => ({ r, pages: await store.pages.listForSourceFile(third.id, r.id) })))).find(x => x.pages.some(p => p.raw_text?.endsWith(' kept hidden')))!;
    expect(withThree.pages.map(p => !!p.hidden)).toEqual([false, false, true]);
    expect(await store.documents.listFor(third.id, { sourceFileId: withThree.r.id, limit: 10, offset: 0, includeHidden: true })).toHaveLength(2);

    // Into an account that already holds one of the documents, that one is kept out of sight and the other is not.
    const again = (await upload(otherCookie, 'everything.zip', exported)).json() as Array<Record<string, any>>;
    expect(again[0].zip.duplicates).toBeGreaterThan(0);
  });

  it('refuses a manifest that is not valid, or from a newer version, and a file it names that is not there', async () => {
    const bad = await zipOf([{ name: 'manifest.json', data: Buffer.from(JSON.stringify({ format: 'spine-export', version: 1, files: 'no' })) }]);
    expect((await upload(cookie, 'bad.zip', bad)).json()).toEqual([{ skipped: true, reason: 'export_invalid', filename: 'bad.zip', report: expect.any(String) }]);
    const newer = await zipOf([{ name: 'manifest.json', data: Buffer.from(JSON.stringify({ format: 'spine-export', version: 99 })) }]);
    expect((await upload(cookie, 'newer.zip', newer)).json()).toEqual([{ skipped: true, reason: 'export_version', filename: 'newer.zip', report: expect.any(String) }]);

    const d = await archive();
    const { manifest } = await unzip((await app.inject({ method: 'GET', url: `/api/documents/${d.a}/export`, headers: { cookie } })).rawPayload);
    manifest.files[0].path = '../../../etc/passwd';
    const slip = await zipOf([{ name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest)) }]);
    const results = (await upload(cookie, 'slip.zip', slip)).json() as Array<Record<string, any>>;
    expect(results.at(-1)).toMatchObject({ skipped: true, reason: 'export_file_missing' });
  });

  it('keeps nothing when the manifest does not fit its file', async () => {
    const d = await archive();
    const exported = (await app.inject({ method: 'GET', url: `/api/documents/${d.b}/export`, headers: { cookie } })).rawPayload;
    const { manifest, reader } = await unzip(exported);
    const pdf = path.join(dir, 'one-page.pdf');
    await reader.extractTo('files/1.pdf', pdf, 10_000_000);
    reader.close();
    manifest.files[0].page_count = 2; // claims a page the file does not have
    manifest.files[0].pages.push({ ...manifest.files[0].pages[0], number: 2, source_page: 2 });
    manifest.files[0].documents[0].title = 'Never restored';
    const zip = await zipOf([{ name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest)) }, { name: 'files/1.pdf', data: readFileSync(pdf) }]);
    const results = (await upload(otherCookie, 'wrong.zip', zip)).json() as Array<Record<string, any>>;
    const row = await untilDone(otherId, results.at(-1)!.id);
    expect(row.status).toBe('error');
    expect(await getStore().documents.listFor(otherId, { sourceFileId: row.id, limit: 10, offset: 0 })).toEqual([]);
    expect(getJobStatus(row.id)?.status).toBe('error');
  });
});

describe.skipIf(!hasPoppler)('links in the whole export', () => {
  /** Two uploads whose documents are linked: within one upload, across the two, and one pair the owner turned down. */
  async function chain() {
    const store = getStore();
    const one = await archive(OWNER_ID, ' alpha');
    const two = await archive(OWNER_ID, ' beta');
    await store.documents.update(OWNER_ID, one.a, { title: 'Chain consultation' });
    await store.documents.update(OWNER_ID, one.b, { title: 'Chain tests' });
    await store.documents.update(OWNER_ID, two.a, { title: 'Chain later visit' });
    const now = '2026-04-01T00:00:00.000Z';
    await store.links.add(OWNER_ID, { from_document_id: one.a, to_document_id: one.b, kind: 'requests', source: 'owner', state: 'confirmed', reason: 'asked for the tests' }, now);
    await store.links.add(OWNER_ID, { from_document_id: one.a, to_document_id: two.a, kind: 'follow_up', source: 'auto', state: 'proposed', reason: 'a later visit', confidence: 0.8 }, now);
    await store.links.add(OWNER_ID, { from_document_id: one.b, to_document_id: two.a, kind: 'same_episode', source: 'owner', state: 'confirmed', reason: null }, now);
    await store.links.setState(OWNER_ID, one.b, two.a, 'same_episode', 'dismissed'); // the owner's own decision, to turn it down
    await store.episodes.create(OWNER_ID, { id: crypto.randomUUID(), title: 'Chain episode', state: 'confirmed', source: 'owner', documentIds: [one.a, one.b] }, now);
    return { one, two };
  }
  const exportOf = async () => (await app.inject({ method: 'GET', url: '/api/export', headers: { cookie } })).rawPayload;

  it('carries every link between exported documents, whatever its state, by where the documents are in the export', async () => {
    await chain();
    const { manifest, reader } = await unzip(await exportOf());
    reader.close();
    const titled = (end: { file: number; document: number }) => manifest.files[end.file].documents[end.document].title;
    const mine = manifest.links.filter(l => (titled(l.from) ?? '').startsWith('Chain'));
    expect(mine.map(l => [titled(l.from), titled(l.to), l.kind, l.source, l.state]).sort()).toEqual([
      ['Chain consultation', 'Chain later visit', 'follow_up', 'auto', 'proposed'],
      ['Chain consultation', 'Chain tests', 'requests', 'owner', 'confirmed'],
      ['Chain tests', 'Chain later visit', 'same_episode', 'owner', 'dismissed'],
    ]);
    expect(mine.find(l => l.kind === 'follow_up')).toMatchObject({ reason: 'a later visit', confidence: 0.8 });
    const episode = manifest.episodes.find(e => e.title === 'Chain episode')!;
    expect(episode).toMatchObject({ state: 'confirmed', source: 'owner' });
    expect(episode.documents.map(titled).sort()).toEqual(['Chain consultation', 'Chain tests']);
  });

  it('writes them back, with the owner\'s decisions as they were, once every file is restored', async () => {
    await chain();
    const exported = await exportOf();
    const person = await createTestUser('links@spine.test');
    const personCookie = await loginAs(app, person.email, person.password);
    const results = (await upload(personCookie, 'everything.zip', exported)).json() as Array<Record<string, any>>;
    for (const r of results.filter(x => x.restored)) await untilDone(person.id, r.id);

    const store = getStore();
    const docs = await store.documents.listFor(person.id, { limit: 100, offset: 0, includeHidden: true });
    const byTitle = (title: string) => docs.find(d => d.title === title)!;
    const [consult, tests, later] = [byTitle('Chain consultation'), byTitle('Chain tests'), byTitle('Chain later visit')];
    expect([consult.id, tests.id, later.id].every(Boolean)).toBe(true);

    // The links are written in the background after the last file; wait for them.
    let found: Awaited<ReturnType<typeof store.links.all>> = [];
    for (let i = 0; i < 50 && found.length < 3; i++) { found = await store.links.all(person.id); if (found.length < 3) await new Promise(r => setTimeout(r, 100)); }
    const shape = found.map(l => [l.from_document_id === consult.id ? 'consult' : l.from_document_id === tests.id ? 'tests' : 'later', l.to_document_id === tests.id ? 'tests' : 'later', l.kind, l.source, l.state]).sort();
    expect(shape).toEqual([
      ['consult', 'later', 'follow_up', 'auto', 'proposed'],
      ['consult', 'tests', 'requests', 'owner', 'confirmed'],
      ['tests', 'later', 'same_episode', 'owner', 'dismissed'], // not turned into a confirmation by being restored
    ]);
    expect(found.find(l => l.kind === 'requests')!.reason).toBe('asked for the tests');
    let restored: Awaited<ReturnType<typeof store.episodes.list>> = [];
    for (let i = 0; i < 50 && restored.length < 1; i++) { restored = await store.episodes.list(person.id); if (restored.length < 1) await new Promise(r => setTimeout(r, 100)); }
    expect(restored).toHaveLength(1);
    expect(restored[0]).toMatchObject({ title: 'Chain episode', state: 'confirmed', source: 'owner' });
    expect(restored[0].document_ids.sort()).toEqual([consult.id, tests.id].sort());
    // They are that account's alone, and the exporter's are as they were.
    expect(await store.links.all(otherId)).toEqual([]);
    expect((await store.links.all(OWNER_ID)).length).toBeGreaterThanOrEqual(3);
  });

  it('puts back no document twice and no link twice, and a single document\'s export has no links', async () => {
    const { one } = await chain();
    const single = await unzip((await app.inject({ method: 'GET', url: `/api/documents/${one.a}/export`, headers: { cookie } })).rawPayload);
    expect(single.manifest.links).toEqual([]);
    single.reader.close();

    // Back into the account that has everything: no document anyone can see comes twice, and no link doubles. (A file that holds a document the
    // owner set aside is brought in with everything in it set aside, because a document with no visible page has no words to be matched by.)
    const visible = async () => (await getStore().documents.listFor(OWNER_ID, { limit: 1000, offset: 0 })).length;
    const [docsBefore, linksBefore] = [await visible(), (await getStore().links.all(OWNER_ID)).length];
    await upload(cookie, 'mine.zip', await exportOf());
    await new Promise(r => setTimeout(r, 500));
    expect(await visible()).toBe(docsBefore);
    expect((await getStore().links.all(OWNER_ID)).length).toBe(linksBefore);
  });

  it('reads an export from before links were kept, and refuses a link to a document that is not in it', async () => {
    const d = await archive(OWNER_ID, ' gamma');
    const { manifest, reader } = await unzip((await app.inject({ method: 'GET', url: `/api/documents/${d.a}/export`, headers: { cookie } })).rawPayload);
    reader.close();
    const { links, ...old } = manifest;
    void links;
    expect(manifestSchema.parse(old).links).toEqual([]);
    const end = { file: 0, document: 0 };
    const bad = { ...manifest, links: [{ from: end, to: { file: 0, document: 5 }, kind: 'requests', source: 'auto', state: 'proposed', reason: null, confidence: null }] };
    expect(manifestSchema.safeParse(bad).success).toBe(false);
  });

  it('takes a tag as long as one is kept, and none longer', async () => {
    const d = await archive(OWNER_ID, ' delta');
    const { manifest, reader } = await unzip((await app.inject({ method: 'GET', url: `/api/documents/${d.a}/export`, headers: { cookie } })).rawPayload);
    reader.close();
    const withTag = (tag: string) => ({ ...manifest, tags: [tag], files: manifest.files.map(f => ({ ...f, documents: f.documents.map(doc => ({ ...doc, tags: [tag] })) })) });
    expect(manifestSchema.safeParse(withTag('t'.repeat(LIMITS.tag))).success).toBe(true);
    expect(manifestSchema.safeParse(withTag('t'.repeat(LIMITS.tag + 1))).success).toBe(false);
  });
});

describe.skipIf(!hasPoppler)('what the owner keeps beside the documents', () => {
  /** A document with everything an owner can change on it, two people of one name, and a directory, tag, alias and answers no document holds. */
  async function kept() {
    const store = getStore();
    const d = await archive(OWNER_ID, ' kept');
    await store.documents.update(OWNER_ID, d.a, { title: 'Kept report' });
    await store.documents.setEditedColumns(OWNER_ID, d.a, ['title', 'user_notes']);
    const [field] = await store.fields.listForDocument(OWNER_ID, d.a);
    await store.fields.update(OWNER_ID, d.a, field.id, { label: 'diagnosis', value: 'Iron deficiency anaemia' });
    await store.measurements.create(OWNER_ID, { id: uuidv4(), documentId: d.a, pageId: d.pageIds[0], name: 'Ferritin', canonical: 'ferritin', valueText: '8', valueNum: 8, unit: 'ng/mL', refLow: 15, refHigh: 150, flag: 'low', takenOn: '2026-03-01', sourceSnippet: null, bbox: null, confidence: 1 });
    const ferritin = (await store.measurements.listForDocument(OWNER_ID, d.a)).find(m => m.canonical === 'ferritin')!;
    await store.measurements.remove(OWNER_ID, d.a, ferritin.id); // what the owner took away stays away
    const now = '2026-03-01T00:00:00.000Z';
    const first = (await store.doctors.upsert(OWNER_ID, { name: 'Ana Marin', licenseCode: 'AM111' }, now))!;
    const second = (await store.doctors.upsert(OWNER_ID, { name: 'Ana Marin', licenseCode: 'AM222', newPerson: true }, now))!;
    await store.doctors.upsert(OWNER_ID, { name: 'Unused Doctor', specialty: 'neurology' }, now);
    await store.doctors.link(OWNER_ID, d.a, first, 'prescriber', 'stamp', 'AM999');
    await store.doctors.link(OWNER_ID, d.b, second, 'author');
    await store.tags.ensure(OWNER_ID, ['lonely tag', 'pair one', 'pair two']);
    await store.measurements.addAlias(OWNER_ID, 'hb', 'hemoglobin');
    const tags = await store.tags.listFor(OWNER_ID);
    const tagId = (name: string) => String(tags.find(t => t.name === name)!.id);
    await store.matchDecisions.add(OWNER_ID, 'doctor', pairKey(first, second), now);
    await store.matchDecisions.add(OWNER_ID, 'code', `${first}|AM999`, now);
    await store.matchDecisions.add(OWNER_ID, 'tag', pairKey(tagId('pair one'), tagId('pair two')), now);
    await store.matchDecisions.add(OWNER_ID, 'test', pairKey('ferritin', 'transferrin'), now);
    await store.matchDecisions.add(OWNER_ID, 'provider', pairKey('clinic one', 'clinic two'), now);
    return d;
  }

  /** The whole archive built directly: the route's limit of six a minute is for people, not for a suite. */
  async function wholeArchive(): Promise<Buffer> {
    const made = await exportArchive(OWNER_ID);
    if (made === 'empty') throw new Error('nothing to export');
    const chunks: Buffer[] = [];
    for await (const chunk of made.stream) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks);
  }

  async function restoreInto(email: string, exported: Buffer) {
    const person = await createTestUser(email);
    const personCookie = await loginAs(app, person.email, person.password);
    const results = (await upload(personCookie, 'everything.zip', exported)).json() as Array<Record<string, any>>;
    for (const r of results.filter(x => x.restored)) await untilDone(person.id, r.id);
    return person;
  }

  it('is in the manifest: what was edited and removed, each doctor\'s source and code, the directory, every tag, merged test names and the answers', async () => {
    await kept();
    const { manifest, reader } = await unzip(await wholeArchive());
    reader.close();
    expect(manifest.version).toBe(4);
    const doc = manifest.files.flatMap(f => f.documents).find(x => x.title === 'Kept report')!;
    expect(doc.owner_edited).toEqual(['title', 'user_notes']);
    expect(doc.fields.map(f => f.owner_edited)).toEqual([true]);
    expect(doc.measurements.map(m => m.owner_edited)).toEqual([false]);
    expect(doc.removed_measurements).toEqual(['ferritin|8|2026-03-01']);
    expect(doc.doctors.find(x => x.name === 'Ana Marin')).toMatchObject({ license_code: 'AM111', role: 'prescriber', source: 'stamp', printed_code: 'AM999' });
    expect(manifest.people.filter(p => p.name === 'Ana Marin').map(p => p.license_code).sort()).toEqual(['AM111', 'AM222']);
    expect(manifest.people.find(p => p.name === 'Unused Doctor')).toMatchObject({ specialty: 'neurology' });
    expect(doc.doctors.find(x => x.name === 'Ana Marin')!.person).toBe(manifest.people.findIndex(p => p.license_code === 'AM111'));
    expect(manifest.tags).toEqual(expect.arrayContaining(['lonely tag', 'pair one', 'pair two']));
    expect(manifest.test_aliases).toContainEqual({ alias: 'hb', canonical: 'hemoglobin' });
    expect(manifest.decisions.map(d => d.kind).sort()).toEqual(expect.arrayContaining(['code', 'doctor', 'provider', 'tag', 'test']));
    expect(manifest.decisions.find(d => d.kind === 'tag')).toMatchObject({ a: expect.stringMatching(/^pair /), b: expect.stringMatching(/^pair /) });
  });

  it('is put back by a restore: edits stay edited, removals stay removed, two people of one name stay two, and the directory, tags and answers come too', async () => {
    await kept();
    const person = await restoreInto('keeper@spine.test', await wholeArchive());
    const store = getStore();
    const docs = await store.documents.listFor(person.id, { limit: 1000, offset: 0, includeHidden: true });
    const doc = docs.find(x => x.title === 'Kept report')!;
    expect(await store.documents.editedColumns(person.id, doc.id)).toEqual(['title', 'user_notes']);
    const [field] = await store.fields.listForDocument(person.id, doc.id);
    expect(await store.fields.editedIds(person.id, doc.id)).toEqual(new Set([field.id]));
    expect(await store.measurements.removedKeys(person.id, doc.id)).toEqual(new Set(['ferritin|8|2026-03-01']));
    expect(await store.measurements.editedIds(person.id, doc.id)).toEqual(new Set());

    const directory = await store.doctors.listFor(person.id);
    const anas = directory.filter(x => x.name === 'Ana Marin');
    expect(anas.map(x => x.license_code).sort()).toEqual(['AM111', 'AM222']);
    expect(directory.find(x => x.name === 'Unused Doctor')).toMatchObject({ specialty: 'neurology', document_count: 0 });
    const link = (await store.doctors.linkInfo(person.id, doc.id)).find(l => l.source === 'stamp')!;
    expect(link).toMatchObject({ role: 'prescriber', source: 'stamp', printed_code: 'AM999', doctor_id: anas.find(x => x.license_code === 'AM111')!.id });

    const tags = await store.tags.listFor(person.id);
    expect(tags.map(t => t.name)).toEqual(expect.arrayContaining(['lonely tag', 'pair one', 'pair two']));
    expect(await store.measurements.aliases(person.id)).toContainEqual({ alias: 'hb', canonical: 'hemoglobin' });
    const [x, y] = anas.map(a => a.id);
    expect(await store.matchDecisions.has(person.id, 'doctor', pairKey(x, y))).toBe(true);
    expect(await store.matchDecisions.has(person.id, 'code', `${link.doctor_id}|AM999`)).toBe(true);
    const tagId = (name: string) => String(tags.find(t => t.name === name)!.id);
    expect(await store.matchDecisions.has(person.id, 'tag', pairKey(tagId('pair one'), tagId('pair two')))).toBe(true);
    expect(await store.matchDecisions.has(person.id, 'test', pairKey('ferritin', 'transferrin'))).toBe(true);
    expect(await store.matchDecisions.has(person.id, 'provider', pairKey('clinic one', 'clinic two'))).toBe(true);
    // Nothing leaked the other way: the exporter's answers and the restorer's are two sets.
    expect(await store.matchDecisions.has(otherId, 'test', pairKey('ferritin', 'transferrin'))).toBe(false);
  });

  it('still reads a version 1 export, which has none of it', async () => {
    const d = await archive(OWNER_ID, ' old');
    const { manifest, reader } = await unzip((await app.inject({ method: 'GET', url: `/api/documents/${d.a}/export`, headers: { cookie } })).rawPayload);
    const old: Record<string, unknown> = { ...manifest, version: 1 };
    for (const key of ['people', 'tags', 'test_aliases', 'hidden_tests', 'decisions']) delete old[key];
    for (const f of old.files as Array<{ documents: Array<Record<string, any>> }>) for (const x of f.documents) {
      for (const key of ['owner_edited', 'removed_fields', 'removed_measurements']) delete x[key];
      for (const doctor of x.doctors) { delete doctor.person; delete doctor.source; delete doctor.printed_code; }
    }
    const entry = (old.files as Array<{ path: string }>)[0].path;
    const zip = await zipOf([{ name: 'manifest.json', data: Buffer.from(JSON.stringify(old)) }, { name: entry, data: await reader.readBuffer(entry, 50_000_000) }]);
    reader.close();
    const person = await restoreInto('old-export@spine.test', zip);
    const store = getStore();
    const [doc] = await store.documents.listFor(person.id, { limit: 10, offset: 0 });
    expect(doc.title).toBe('Lab report');
    expect((await store.doctors.forDocument(person.id, doc.id))[0]).toMatchObject({ name: 'Ion Popescu' });
    expect(await store.documents.editedColumns(person.id, doc.id)).toEqual([]);
  });
});

describe.skipIf(!hasPoppler)('a whole archive, there and back', () => {
  /** Everything a whole export carries for one person, put into an account of its own and restored into another, then compared. */
  it('comes back with the same files, names, dates and order, a grouping still waiting, a file not read yet, and episodes in each state', async () => {
    const store = getStore();
    const from = await createTestUser('roundtrip-from@spine.test');
    const to = await createTestUser('roundtrip-to@spine.test');
    const toCookie = await loginAs(app, to.email, to.password);

    // Two uploads read and confirmed, with Romanian names in both forms of ș and ț (comma below, and the older cedilla), the later one uploaded first in the list.
    const older = await archive(from.id, ' rt-older', { uploadedAt: '2025-01-10T08:00:00.000Z', originalFilename: 'Adeverință vaccinare școală.pdf' });
    const newer = await archive(from.id, ' rt-newer', { uploadedAt: '2025-06-02T09:30:00.000Z', originalFilename: 'Bilet de ieşire ţesut.pdf' });
    await store.documents.update(from.id, older.a, { title: 'Bilet de ieșire, secția interne' });
    // A third, read but waiting for the owner to confirm its grouping: blank documents, and how sure the reading was that page 2 goes on from page 1.
    const waiting = await archive(from.id, ' rt-waiting', { uploadedAt: '2025-09-15T12:00:00.000Z', originalFilename: 'Analize în așteptare.pdf', secondPageGoesOn: { confidence: 0.55 } });
    await store.sourceFiles.setGroupingConfirmed(from.id, waiting.sf, false);
    for (const id of [waiting.a, waiting.b]) await store.documents.update(from.id, id, { needs_reading: true, title: null });
    // A fourth, never read (it waits for the reading service): its file alone.
    const unreadFile = path.join(dir, `${uuidv4()}.pdf`);
    writeFileSync(unreadFile, makePdf(['A page nobody has read yet rt-unread']));
    await seedSourceFile({ userId: from.id, status: 'pending', filePath: unreadFile, uploadedAt: '2025-11-20T10:00:00.000Z', originalFilename: 'Scrisoare medicală.pdf' });
    // Episodes in each state: one the owner confirmed and named, one the app suggested, one the owner turned down.
    const at = '2025-12-01T00:00:00.000Z';
    await store.episodes.create(from.id, { id: uuidv4(), title: 'Internarea din ianuarie', state: 'confirmed', source: 'owner', documentIds: [older.a, older.b] }, at);
    await store.episodes.create(from.id, { id: uuidv4(), title: '', state: 'proposed', source: 'auto', documentIds: [newer.a, newer.b] }, at);
    await store.episodes.create(from.id, { id: uuidv4(), title: '', state: 'dismissed', source: 'auto', documentIds: [older.b, newer.a] }, at);

    const made = await exportArchive(from.id);
    if (made === 'empty') throw new Error('nothing exported');
    const chunks: Uint8Array[] = [];
    for await (const c of made.stream) chunks.push(c);
    mockStartJob.mockClear();
    const results = (await upload(toCookie, 'spine-archive.zip', Buffer.concat(chunks))).json() as Array<Record<string, any>>;
    expect(results[0].zip).toMatchObject({ kind: 'spine', files: 4, failed: 0 });
    for (const r of results.filter(x => x.restored)) await untilDone(to.id, r.id);

    // The same uploads, names and dates, in the same order (newest first, as the list shows them).
    const listed = async (userId: string) => (await store.sourceFiles.listFor(userId)).map(u => [u.original_filename, u.uploaded_at]);
    expect(await listed(to.id)).toEqual(await listed(from.id));
    const restored = await store.sourceFiles.listFor(to.id);
    const named = (name: string) => restored.find(u => u.original_filename === name)!;

    // The file not read yet is kept and handed to the ordinary reading, as an upload is.
    const unread = named('Scrisoare medicală.pdf');
    expect(results.find(r => r.id === unread.id)).toMatchObject({ restored: false });
    expect(mockStartJob).toHaveBeenCalledWith(unread.id, to.id);

    // The waiting grouping still waits, with nothing read from its documents and nothing started that would read them.
    const back = await store.sourceFiles.findFor(to.id, named('Analize în așteptare.pdf').id);
    expect(back?.grouping_confirmed).toBe(false);
    const blank = await store.documents.listFor(to.id, { sourceFileId: back!.id, includeHidden: true, limit: 10, offset: 0 });
    expect(blank.map(d => [d.title, !!d.needs_reading])).toEqual([[null, true], [null, true]]);
    expect(getReadingJob(back!.id)).toBeUndefined();
    const pages = await store.pages.listForSourceFile(to.id, back!.id);
    const second = pages.find(p => p.page_number === 2)!;
    expect([!!second.is_continuation, second.continuation_confidence]).toEqual([true, 0.55]);

    // The documents' titles, Romanian letters and all.
    const docs = await store.documents.listFor(to.id, { includeHidden: true, limit: 100, offset: 0 });
    expect(docs.map(d => d.title)).toContain('Bilet de ieșire, secția interne');

    // Each episode in its own state, with its title and its documents (by title: ids are made again).
    let episodes: Awaited<ReturnType<typeof store.episodes.list>> = [];
    for (let i = 0; i < 50 && episodes.length < 3; i++) { episodes = await store.episodes.list(to.id); if (episodes.length < 3) await new Promise(r => setTimeout(r, 100)); }
    const titleOf = new Map(docs.map(d => [d.id, d.title]));
    const shape = (list: typeof episodes) => list.map(e => [e.state, e.source, e.title, e.document_ids.map(id => titleOf.get(id) ?? fromTitles.get(id)).sort()]).sort();
    const fromTitles = new Map((await store.documents.listFor(from.id, { includeHidden: true, limit: 100, offset: 0 })).map(d => [d.id, d.title]));
    expect(shape(episodes)).toEqual(shape(await store.episodes.list(from.id)));
  });
});

describe.skipIf(!hasPoppler)('an export restored into an archive that already has records', () => {
  const zipOfExport = async (userId: string) => {
    const made = await exportArchive(userId);
    if (made === 'empty') throw new Error('nothing exported');
    const chunks: Uint8Array[] = [];
    for await (const c of made.stream) chunks.push(c);
    return Buffer.concat(chunks);
  };
  const withField = (filename: string, content: Buffer, field: Record<string, string>) => {
    const boundary = 'ArchiveBoundary778';
    const fields = Object.entries(field).map(([k, v]) => `--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`).join('');
    const head = `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="${filename}"\r\nContent-Type: application/octet-stream\r\n\r\n`;
    return { boundary, payload: Buffer.concat([Buffer.from(fields + head), content, Buffer.from(`\r\n--${boundary}--`)]) };
  };

  it('keeps the archive’s own documents and episodes as they are, ties what the export says of them to them, and brings an episode that meets one of theirs back as a suggestion', async () => {
    const store = getStore();
    const from = await createTestUser('merge-from@spine.test');
    const to = await createTestUser('merge-to@spine.test');
    const toCookie = await loginAs(app, to.email, to.password);
    // The export: a stay (two documents of one file) and a later letter in another file, linked, and an episode of the first and the letter.
    const stay = await archive(from.id, ' merge-stay', { uploadedAt: '2025-03-01T08:00:00.000Z' });
    const later = await archive(from.id, ' merge-later', { uploadedAt: '2025-04-01T08:00:00.000Z' });
    await store.links.add(from.id, { from_document_id: stay.a, to_document_id: later.a, kind: 'follow_up', source: 'owner', state: 'confirmed', reason: 'the check after the stay' }, '2025-04-02T00:00:00.000Z');
    await store.episodes.create(from.id, { id: uuidv4(), title: 'Internarea din martie', state: 'confirmed', source: 'owner', documentIds: [stay.a, later.a] }, '2025-04-02T00:00:00.000Z');
    // And an episode of the stay's prescription alone, which the archive holds in its own episode while it is being read again (not shown).
    await store.episodes.create(from.id, { id: uuidv4(), title: 'Rețeta', state: 'confirmed', source: 'owner', documentIds: [stay.b] }, '2025-04-02T00:00:00.000Z');
    // A translation kept for the letter, and the wording of a specialty.
    await store.translations.put(from.id, later.a, 'fr', 'digest-of-its-words', '{"title":"Rapport de laboratoire"}', '2025-04-03T00:00:00.000Z');
    await store.termTranslations.put(from.id, 'fr', [{ kind: 'specialty', sourceText: 'hematology', translated: 'hématologie' }], '2025-04-03T00:00:00.000Z');

    // The archive it goes into already holds the stay (the same words) in an episode of its own, and its own wording of the specialty.
    const mine = await archive(to.id, ' merge-stay');
    await store.documents.update(to.id, mine.a, { user_notes: 'My own note' });
    const spital = uuidv4();
    await store.episodes.create(to.id, { id: spital, title: 'Spitalul', state: 'confirmed', source: 'owner', documentIds: [mine.a, mine.b] }, '2025-05-01T00:00:00.000Z');
    await store.documents.update(to.id, mine.b, { needs_reading: true, title: null });
    await store.termTranslations.put(to.id, 'fr', [{ kind: 'specialty', sourceText: 'hematology', translated: 'hématologie (la mienne)' }], '2025-05-01T00:00:00.000Z');

    const results = (await upload(toCookie, 'spine-archive.zip', await zipOfExport(from.id))).json() as Array<Record<string, any>>;
    expect(results[0].zip).toMatchObject({ kind: 'spine', duplicates: 2, restored: 2 });
    for (const r of results.filter(x => x.restored)) await untilDone(to.id, r.id);
    const docs = await store.documents.listFor(to.id, { includeHidden: true, limit: 100, offset: 0 });
    const letter = docs.find(d => d.source_file_id !== mine.sf && d.page_start === 1 && d.title === 'Lab report')!;

    // The archive's own: its note and its episode as they were.
    expect((await store.documents.findFor(to.id, mine.a))!.user_notes).toBe('My own note');
    let episodes: Awaited<ReturnType<typeof store.episodes.list>> = [];
    for (let i = 0; i < 50 && episodes.length < 2; i++) { episodes = await store.episodes.list(to.id); if (episodes.length < 2) await new Promise(r => setTimeout(r, 100)); }
    const theirs = episodes.find(e => e.title === 'Spitalul')!;
    expect(theirs).toMatchObject({ state: 'confirmed' });
    // Both its documents are still in it, the one being read again (not shown, so not listed) too: no episode of the export took it.
    expect((await store.episodes.heldDocuments(to.id)).filter(m => [mine.a, mine.b].includes(m.document_id)).map(m => m.episode_id)).toEqual([spital, spital]);
    expect(episodes.find(e => e.title === 'Rețeta')).toBeUndefined();
    // The export's episode met theirs: a suggestion with its title, of what is not in theirs, never merged into it.
    expect(episodes.find(e => e.title === 'Internarea din martie')).toMatchObject({ state: 'proposed', source: 'owner', document_ids: [letter.id] });
    // The link from the stay to the letter is kept, from the archive's own copy of the stay.
    expect((await store.links.all(to.id)).filter(l => l.kind === 'follow_up').map(l => [l.from_document_id, l.to_document_id, l.state])).toEqual([[mine.a, letter.id, 'confirmed']]);
    // The letter's translation came with it; the archive's own wording of the specialty stays its own.
    expect((await store.translations.get(to.id, letter.id, 'fr'))?.content).toBe('{"title":"Rapport de laboratoire"}');
    expect((await store.termTranslations.forLanguage(to.id, 'fr')).find(t => t.sourceText === 'hematology')?.translated).toBe('hématologie (la mienne)');
  });

  it('waits, when an export is asked for while an import is still being restored, so the restored pages go with it and not the file alone', async () => {
    const from = await createTestUser('restoring-from@spine.test');
    const to = await createTestUser('restoring-to@spine.test');
    await archive(from.id, ' rs-one', { uploadedAt: '2025-03-01T08:00:00.000Z', originalFilename: 'Bilet de externare.pdf' });
    await archive(from.id, ' rs-two', { uploadedAt: '2025-04-01T08:00:00.000Z', originalFilename: 'Analize martie.pdf' });
    const first = (await unzip(await zipOfExport(from.id))).manifest;
    const results = (await upload(await loginAs(app, to.email, to.password), 'spine-archive.zip', await zipOfExport(from.id))).json() as Array<Record<string, any>>;
    expect(results.filter(r => r.restored)).toHaveLength(2);
    // Asked for at once, as a person who exports right after an import would: no waiting for the restores here.
    const again = (await unzip(await zipOfExport(to.id))).manifest;
    const pagesBy = (m: Manifest) => m.files.map(f => [f.original_filename, f.page_count, f.documents.length]);
    expect(pagesBy(again)).toEqual(pagesBy(first));
  });

  it('leaves out a translation that does not fit, not the whole archive', () => {
    const doc = { page_start: 1, page_end: 1, title: 'x', doc_date: null, provider: null, doc_type: null, ai_summary: null, user_notes: null, language: 'ro', reviewed: false, tags: [], doctors: [], fields: [], measurements: [],
      translations: [{ language: 'fr', source_hash: 'h', content: '{}' }, { language: 'fr', source_hash: 'h', content: 'x'.repeat(500_001) }, { language: 'xx', source_hash: 'h', content: '{}' }] };
    const parsed = manifestSchema.parse({ format: 'spine-export', version: 4, exported_at: '2026-12-13', kind: 'archive',
      files: [{ path: 'files/1.pdf', original_filename: 'a.pdf', sha256: '0'.repeat(64), page_count: 1, pages: [{ number: 1, source_page: 1, hidden: false, extraction_source: null, raw_text: null, elements: [] }], documents: [doc] }],
      term_translations: [{ kind: 'specialty', language: 'fr', source_text: 'a', translated: 'b' }, { kind: 'overview', language: 'fr', source_text: 'a', translated: 'b' }] });
    expect(parsed.files[0].documents[0].translations).toEqual([{ language: 'fr', source_hash: 'h', content: '{}' }]);
    expect(parsed.term_translations).toEqual([{ kind: 'specialty', language: 'fr', source_text: 'a', translated: 'b' }]);
  });

  it('asks before restoring an export of another person’s records into these, and restores it once told to', async () => {
    const { useIdentity } = await import('spine-core/identity.js');
    const from = await createTestUser('person-from@spine.test');
    const to = await createTestUser('person-to@spine.test');
    const toCookie = await loginAs(app, to.email, to.password);
    await archive(from.id, ' person-check');
    try {
      useIdentity(() => ({ name: 'Ana Exemplu', born: '1990-04-02' }));
      const zip = await zipOfExport(from.id);
      useIdentity(() => ({ name: 'Ion Exemplu', born: '1988-01-01' }));
      const asked = (await upload(toCookie, 'ana.zip', zip)).json();
      expect(asked).toEqual([{ skipped: true, reason: 'export_other_person', filename: 'ana.zip', person: 'Ana Exemplu', here: 'Ion Exemplu' }]);
      expect(await getStore().sourceFiles.listFor(to.id)).toEqual([]);
      const { boundary, payload } = withField('ana.zip', zip, { import_anyway: '1' });
      const told = (await app.inject({ method: 'POST', url: '/api/source-files/upload', headers: { cookie: toCookie, 'content-type': `multipart/form-data; boundary=${boundary}` }, payload })).json() as Array<Record<string, any>>;
      expect(told[0].zip).toMatchObject({ kind: 'spine', restored: 2 });
      // The same name, written another way, is the same person.
      useIdentity(() => ({ name: 'ana  exemplu', born: '' }));
      expect((await upload(toCookie, 'ana-again.zip', zip)).json()[0].zip).toMatchObject({ kind: 'spine' });
    } finally { useIdentity(null); }
  });
});

describe.skipIf(!hasPoppler)('a restored upload in an archive that already has doctors', () => {
  it('asks "the same doctor?" only of doctors new with the restore, though the file was first uploaded long before', async () => {
    const store = getStore();
    const from = await createTestUser('arrived-from@spine.test');
    const to = await createTestUser('arrived-to@spine.test');
    const toCookie = await loginAs(app, to.email, to.password);
    await archive(from.id, ' arrived', { uploadedAt: '2025-02-01T08:00:00.000Z' });
    // The archive it goes into already knows the doctor the file names, and one whose name is close to it: both made before the restore, after the file was first uploaded.
    await store.doctors.upsert(to.id, { name: 'Ion Popescu', specialty: 'hematology' }, '2026-01-01T00:00:00.000Z');
    await store.doctors.upsert(to.id, { name: 'I. Popescu', specialty: 'hematology' }, '2026-01-01T00:00:00.000Z');
    const made = await exportArchive(from.id);
    if (made === 'empty') throw new Error('nothing exported');
    const chunks: Uint8Array[] = [];
    for await (const c of made.stream) chunks.push(c);
    const results = (await upload(toCookie, 'spine-archive.zip', Buffer.concat(chunks))).json() as Array<Record<string, any>>;
    const restored = results.find(r => r.restored)!;
    const row = await untilDone(to.id, restored.id);
    expect(row.uploaded_at).toBe('2025-02-01T08:00:00.000Z');
    expect(row.received_at! > '2026-12-01').toBe(true);
    const { openQuestions } = await import('spine-core/matching/index.js');
    expect((await openQuestions(to.id, restored.id)).filter(q => q.kind === 'doctor')).toEqual([]);
  });
});

describe('import of an ordinary zip', () => {
  it('hands each PDF to the ordinary upload, skips what is not one, and says what the zip was', async () => {
    mockStartJob.mockClear();
    const one = makePdf(['one']); const two = makePdf(['two']);
    const zip = await zipOf([
      { name: 'folder/one.pdf', data: one }, { name: 'two.pdf', data: two },
      { name: 'notes.txt', data: Buffer.from([0, 1, 2, 3, 255]) }, { name: '__MACOSX/._one.pdf', data: Buffer.from('junk') },
    ]);
    const results = (await upload(cookie, 'scans.zip', zip)).json() as Array<Record<string, any>>;
    expect(results[0].zip).toMatchObject({ kind: 'plain', files: 3, accepted: 2, refused: 1 });
    expect(results.filter(r => r.status === 'processing')).toHaveLength(2);
    expect(results).toContainEqual({ skipped: true, reason: 'not_pdf', filename: 'notes.txt' });
    expect(mockStartJob).toHaveBeenCalledTimes(2);

    // The same zip again: both are duplicates now.
    const again = (await upload(cookie, 'scans.zip', zip)).json() as Array<Record<string, any>>;
    expect(again[0].zip).toMatchObject({ kind: 'plain', accepted: 0, duplicates: 2 });
  });

  it('keeps every file of the zip and saves them to the vault before any is read, so a page closed in the middle loses nothing saved', async () => {
    mockStartJob.mockClear();
    const { useSaveNow } = await import('spine-core/work.js');
    const atSave: Array<{ started: number; kept: number }> = [];
    useSaveNow(async () => {
      const kept = (await getStore().sourceFiles.listFor(OWNER_ID)).filter(f => ['held-a.pdf', 'held-b.pdf'].includes(f.original_filename ?? '')).length;
      atSave.push({ started: mockStartJob.mock.calls.length, kept });
    });
    try {
      const zip = await zipOf([{ name: 'held-a.pdf', data: makePdf(['held a']) }, { name: 'held-b.pdf', data: makePdf(['held b']) }]);
      expect((await upload(cookie, 'held.zip', zip)).statusCode).toBe(200);
      // Both were kept when the save was asked for, and none had started to be read; both start after.
      expect(atSave).toEqual([{ started: 0, kept: 2 }]);
      expect(mockStartJob).toHaveBeenCalledTimes(2);
    } finally { useSaveNow(null); }
  });

  it('keeps a file name from a zip made on a Mac as it was typed: UTF-8 without its flag, in decomposed form', async () => {
    mockStartJob.mockClear();
    const name = 'Bilet de ieșire 2019.pdf';
    const zip = asFinderZip(await zipOf([{ name: 'Bilet de iesXXire 2019.pdf', data: makePdf(['a letter from the ward']) }]), 'Bilet de iesXXire 2019.pdf', name);
    const results = (await upload(cookie, 'acte.zip', zip)).json() as Array<Record<string, any>>;
    expect(results[0].zip).toMatchObject({ kind: 'plain', accepted: 1 });
    const kept = await getStore().sourceFiles.findFor(OWNER_ID, results[1].id);
    // The composed form, the one a keyboard types: the same name, not "iesÌ¦ire" or "ies╠ªire".
    expect(kept?.original_filename).toBe(name.normalize('NFC'));
  });

  it('treats a manifest.json that is not an export as an ordinary file, and an empty zip as empty', async () => {
    const odd = await zipOf([{ name: 'manifest.json', data: Buffer.from('{"name":"a web app"}') }, { name: 'x.pdf', data: makePdf(['x']) }]);
    const results = (await upload(cookie, 'app.zip', odd)).json() as Array<Record<string, any>>;
    expect(results[0].zip).toMatchObject({ kind: 'plain' });
    const empty = await zipOf([{ name: '.DS_Store', data: Buffer.from('junk') }]);
    expect((await upload(cookie, 'empty.zip', empty)).json()).toEqual([{ skipped: true, reason: 'zip_empty', filename: 'empty.zip', report: expect.any(String) }]);
  });

  it('does not take a Word document for a folder of files, or a broken zip for anything', async () => {
    const docx = await zipOf([{ name: '[Content_Types].xml', data: Buffer.from('<x/>') }, { name: 'word/document.xml', data: Buffer.from('<x/>') }]);
    expect((await upload(cookie, 'report.docx', docx)).json()).toEqual([{ skipped: true, reason: 'not_pdf', filename: 'report.docx' }]);
    expect((await upload(cookie, 'broken.zip', Buffer.from('PK\u0003\u0004 truncated'))).json()).toEqual([{ skipped: true, reason: 'zip_unreadable', filename: 'broken.zip', report: expect.any(String) }]);
  });
});

describe('document fingerprint', () => {
  it('ignores spacing and case, and says nothing about too little text', () => {
    expect(documentFingerprint(['Hello   World of  medicine and more text here', 'x'])).toBe(documentFingerprint(['hello world of medicine and more text here', ' x ']));
    expect(documentFingerprint(['short'])).toBeNull();
    expect(documentFingerprint([null, null])).toBeNull();
  });
});

describe.skipIf(!hasPoppler)('what the Upload page says of a zip until it is ticked', () => {
  const exported = async (userId: string) => {
    const made = await exportArchive(userId);
    if (made === 'empty') throw new Error('nothing exported');
    const chunks: Uint8Array[] = [];
    for await (const c of made.stream) chunks.push(c);
    return unzip(Buffer.concat(chunks));
  };
  const reports = async (cookie: string) => (await app.inject({ method: 'GET', url: '/api/imports', headers: { cookie } })).json().reports as Array<Record<string, any>>;

  it('lists what the archive already had apart from what the zip holds twice, marks a restore that fails later, and keeps it until it is ticked', async () => {
    const from = await createTestUser('report-from@spine.test');
    const to = await createTestUser('report-to@spine.test');
    const other = await createTestUser('report-other@spine.test');
    const toCookie = await loginAs(app, to.email, to.password);
    await archive(from.id, ' rp-a', { originalFilename: 'Analize aprilie.pdf', uploadedAt: '2025-04-01T08:00:00.000Z' });
    await archive(from.id, ' rp-b', { originalFilename: 'Bilet de externare.pdf', uploadedAt: '2025-05-01T08:00:00.000Z' });
    // The archive it goes into already holds the second file's documents.
    await archive(to.id, ' rp-b');
    const { manifest, reader } = await exported(from.id);
    const [a, b] = manifest.files;
    const bytesOf = async (p: string) => reader.readBuffer(p, 50_000_000);
    // The zip also holds the first file twice more: once as it is, once with its bytes changed but the same documents in it.
    const rescanned = Buffer.concat([await bytesOf(a!.path), Buffer.from('\n% scanned again\n')]);
    const copy = { ...a!, path: 'files/3.pdf', original_filename: 'Analize aprilie (copie).pdf' };
    const changed = { ...a!, path: 'files/4.pdf', original_filename: 'Analize aprilie scanat.pdf', sha256: createHash('sha256').update(rescanned).digest('hex') };
    const zip = await zipOf([
      { name: 'manifest.json', data: Buffer.from(JSON.stringify({ ...manifest, files: [a, b, copy, changed], links: [], episodes: [] })) },
      { name: a!.path, data: await bytesOf(a!.path) }, { name: b!.path, data: await bytesOf(b!.path) },
      { name: 'files/3.pdf', data: await bytesOf(a!.path) }, { name: 'files/4.pdf', data: rescanned },
    ]);
    const results = (await upload(toCookie, 'arhiva.zip', zip)).json() as Array<Record<string, any>>;
    for (const r of results.filter(x => x.restored)) await untilDone(to.id, r.id);

    const [report] = await reports(toCookie);
    expect(results[0].zip.report).toBe(report!.id);
    expect([report!.kind, report!.filename, report!.seen_at]).toEqual(['spine', 'arhiva.zip', null]);
    expect(report!.items.map((i: Record<string, unknown>) => [i.file, i.outcome, i.documents, i.document ?? null, i.also ?? null])).toEqual([
      ['Analize aprilie.pdf', 'restored', 2, null, null],
      ['Bilet de externare.pdf', 'already', 2, null, null],
      ['Analize aprilie (copie).pdf', 'repeated', 2, null, 'Analize aprilie.pdf'],
      ['Analize aprilie scanat.pdf', 'repeated', 1, 'Lab report', 'Analize aprilie.pdf'],
      ['Analize aprilie scanat.pdf', 'repeated', 1, 'Prescription', 'Analize aprilie.pdf'],
    ]);

    // A restore that fails after the zip was answered is marked on its line, and counted.
    await getStore().importReports.fileFailed(to.id, report!.id, 0);
    const [after] = await reports(toCookie);
    expect(after!.items[0]).toMatchObject({ outcome: 'failed', documents: 2 });
    expect([after!.summary.restored, after!.summary.failed]).toEqual([report!.summary.restored - 2, report!.summary.failed + 2]);

    // Another person cannot tick it; the person can, and then it is gone.
    const otherCookie = await loginAs(app, other.email, other.password);
    expect((await app.inject({ method: 'POST', url: `/api/imports/${report!.id}/seen`, headers: { cookie: otherCookie } })).statusCode).toBe(404);
    expect(await reports(toCookie)).toHaveLength(1);
    expect((await app.inject({ method: 'POST', url: `/api/imports/${report!.id}/seen`, headers: { cookie: toCookie } })).statusCode).toBe(200);
    expect(await reports(toCookie)).toEqual([]);
  });

  it('says of a plain zip what was added, what was already there and what was skipped, and keeps a report of a zip refused as a whole', async () => {
    const who = await createTestUser('report-plain@spine.test');
    const cookie = await loginAs(app, who.email, who.password);
    const one = makePdf(['A plain zip page rp-one']);
    expect((await upload(cookie, 'one.pdf', one)).statusCode).toBe(200);
    const zip = await zipOf([{ name: 'one.pdf', data: one }, { name: 'two.pdf', data: makePdf(['A plain zip page rp-two']) }, { name: 'notes.txt', data: Buffer.from([0, 1, 2, 3, 255]) }]);
    const results = (await upload(cookie, 'dosar.zip', zip)).json() as Array<Record<string, any>>;
    const [report] = await reports(cookie);
    expect(results[0].zip.report).toBe(report!.id);
    expect(report!.kind).toBe('plain');
    expect(report!.items.map((i: Record<string, unknown>) => [i.file, i.outcome, i.reason ?? null])).toEqual([['one.pdf', 'already', null], ['two.pdf', 'added', null], ['notes.txt', 'skipped', 'not_pdf']]);

    const refused = (await upload(cookie, 'stricat.zip', Buffer.from('PK\u0003\u0004 not really a zip'))).json() as Array<Record<string, any>>;
    expect(refused[0]).toMatchObject({ skipped: true, reason: 'zip_unreadable' });
    const listed = await reports(cookie);
    expect(listed.map(r => [r.kind, r.filename, r.summary.reason ?? null])).toEqual([['refused', 'stricat.zip', 'zip_unreadable'], ['plain', 'dosar.zip', null]]);
    expect(refused[0].report).toBe(listed[0]!.id);
  });
});

describe.skipIf(!hasPoppler)('a restore that fails, run again', () => {
  /** Two uploads of three pages, a link and an episode joining their first documents, exported whole. */
  async function twoFiles(email: string) {
    const from = await createTestUser(email);
    const one = await archive(from.id, ` ${email} one`, { originalFilename: 'Analize.pdf', uploadedAt: '2025-04-01T08:00:00.000Z' });
    const two = await archive(from.id, ` ${email} two`, { originalFilename: 'Externare.pdf', uploadedAt: '2025-05-01T08:00:00.000Z' });
    const store = getStore();
    const now = new Date().toISOString();
    await store.links.add(from.id, { from_document_id: one.a, to_document_id: two.a, kind: 'requests', source: 'owner', state: 'confirmed', reason: 'asked for it', confidence: null }, now, true);
    await store.episodes.create(from.id, { id: uuidv4(), title: 'Spring care', state: 'confirmed', source: 'owner', documentIds: [one.a, two.a] }, now);
    const made = await exportArchive(from.id);
    if (made === 'empty') throw new Error('nothing exported');
    const chunks: Uint8Array[] = [];
    for await (const c of made.stream) chunks.push(c);
    return Buffer.concat(chunks);
  }

  /** Imports with room for the first file's three pages only, so the second file's restore fails. */
  async function importFailingSecond(email: string) {
    const zip = await twoFiles(`from-${email}`);
    const to = await createTestUser(email);
    const toCookie = await loginAs(app, to.email, to.password);
    const { usePlanLimits } = await import('spine-core/plan-limits.js');
    usePlanLimits({ pages: 3 });
    try {
      const results = (await upload(toCookie, 'arhiva.zip', zip)).json() as Array<Record<string, any>>;
      for (const r of results.filter(x => x.restored)) await untilDone(to.id, r.id);
      await new Promise(r => setTimeout(r, 300)); // the links are written, and handed back for the failed file, after the last restore
    } finally {
      usePlanLimits({ pages: null });
    }
    const uploads = await getStore().sourceFiles.listFor(to.id);
    const failed = uploads.find(u => u.original_filename === 'Externare.pdf')!;
    expect(failed.status).toBe('error');
    return { to, toCookie, zip, failed };
  }

  const titles = async (userId: string, sourceFileId: string) =>
    (await getStore().documents.listFor(userId, { limit: 100, offset: 0, includeHidden: true })).filter(d => d.source_file_id === sourceFileId).map(d => [d.title, d.user_notes]).sort();
  const reports = async (cookie: string) => (await app.inject({ method: 'GET', url: '/api/imports', headers: { cookie } })).json().reports as Array<Record<string, any>>;

  it('keeps what the export said of the file, and "Restore again" restores it from that with no model, its link, its episode and its report line too', async () => {
    const { to, toCookie, failed } = await importFailingSecond('again-row@spine.test');
    const listed = (await app.inject({ method: 'GET', url: '/api/source-files', headers: { cookie: toCookie } })).json() as Array<Record<string, any>>;
    expect(listed.find(u => u.id === failed.id)).toMatchObject({ status: 'error', restorable: true });
    expect((await reports(toCookie))[0]!.items.find((i: Record<string, unknown>) => i.file === 'Externare.pdf')).toMatchObject({ outcome: 'failed' });

    mockStartJob.mockClear();
    const again = await app.inject({ method: 'POST', url: `/api/source-files/${failed.id}/retry`, headers: { cookie: toCookie } });
    expect(again.statusCode).toBe(202);
    expect(again.json()).toMatchObject({ restoring: true });
    expect((await untilDone(to.id, failed.id)).status).toBe('done');
    expect(mockStartJob).not.toHaveBeenCalled();
    expect(await titles(to.id, failed.id)).toEqual([['Lab report', 'My note'], ['Prescription', null]]);

    const store = getStore();
    let links: Awaited<ReturnType<typeof store.links.all>> = [];
    for (let i = 0; i < 50 && links.length < 1; i++) { links = await store.links.all(to.id); if (links.length < 1) await new Promise(r => setTimeout(r, 100)); }
    const docs = await store.documents.listFor(to.id, { limit: 100, offset: 0, includeHidden: true });
    const labOf = (sf: string) => docs.find(d => d.source_file_id === sf && d.title === 'Lab report')!.id;
    const first = (await store.sourceFiles.listFor(to.id)).find(u => u.original_filename === 'Analize.pdf')!;
    expect(links.map(l => [l.from_document_id, l.to_document_id, l.kind, l.state])).toEqual([[labOf(first.id), labOf(failed.id), 'requests', 'confirmed']]);
    const [episode] = await store.episodes.list(to.id);
    expect(episode).toMatchObject({ title: 'Spring care', state: 'confirmed' });
    expect(episode!.document_ids.sort()).toEqual([labOf(first.id), labOf(failed.id)].sort());

    expect((await reports(toCookie))[0]!.items.find((i: Record<string, unknown>) => i.file === 'Externare.pdf')).toMatchObject({ outcome: 'restored' });
    expect(await store.exportRestores.uploads(to.id)).toEqual([]);
    const after = (await app.inject({ method: 'GET', url: '/api/source-files', headers: { cookie: toCookie } })).json() as Array<Record<string, any>>;
    expect(after.find(u => u.id === failed.id)!.restorable).toBe(false);
  });

  it('restores the file into the upload that failed when the same zip is added again, instead of calling it already held', async () => {
    const { to, toCookie, zip, failed } = await importFailingSecond('again-zip@spine.test');
    const results = (await upload(toCookie, 'arhiva.zip', zip)).json() as Array<Record<string, any>>;
    expect(results.filter(r => r.restored).map(r => r.id)).toEqual([failed.id]);
    expect((await untilDone(to.id, failed.id)).status).toBe('done');
    expect(await titles(to.id, failed.id)).toEqual([['Lab report', 'My note'], ['Prescription', null]]);
    expect((await getStore().sourceFiles.listFor(to.id)).map(u => u.original_filename).sort()).toEqual(['Analize.pdf', 'Externare.pdf']);
    const [second, first] = await reports(toCookie);
    expect(second!.items.map((i: Record<string, unknown>) => [i.file, i.outcome])).toEqual([['Analize.pdf', 'already'], ['Externare.pdf', 'restored']]);
    // The first import's line for it no longer says it failed.
    await new Promise(r => setTimeout(r, 100));
    expect((await reports(toCookie))[1]!.items.find((i: Record<string, unknown>) => i.file === 'Externare.pdf')).toMatchObject({ outcome: 'restored' });
    expect(first!.id).not.toBe(second!.id);
  });

  it('refuses to restore again from a description this version cannot read, and never reads the file with a model in its place', async () => {
    const { to, toCookie, failed } = await importFailingSecond('again-unreadable@spine.test');
    await getStore().exportRestores.replace(to.id, failed.id, JSON.stringify({ written_by: 'a newer build' }));
    mockStartJob.mockClear();
    const again = await app.inject({ method: 'POST', url: `/api/source-files/${failed.id}/retry`, headers: { cookie: toCookie } });
    expect(again.statusCode).toBe(409);
    expect(mockStartJob).not.toHaveBeenCalled();
    expect((await getStore().sourceFiles.findFor(to.id, failed.id))!.status).toBe('error');
  });

  it('keeps nothing of a file once it is restored, nor of an upload that is deleted', async () => {
    const zip = await twoFiles('from-again-clean@spine.test');
    const to = await createTestUser('again-clean@spine.test');
    const toCookie = await loginAs(app, to.email, to.password);
    const results = (await upload(toCookie, 'arhiva.zip', zip)).json() as Array<Record<string, any>>;
    for (const r of results.filter(x => x.restored)) await untilDone(to.id, r.id);
    await new Promise(r => setTimeout(r, 100));
    expect(await getStore().exportRestores.uploads(to.id)).toEqual([]);

    const { to: other, failed } = await importFailingSecond('again-delete@spine.test');
    expect(await getStore().exportRestores.uploads(other.id)).toEqual([failed.id]);
    await getStore().sourceFiles.delete(other.id, failed.id);
    expect(await getStore().exportRestores.uploads(other.id)).toEqual([]);
  });
});

describe.skipIf(!hasPoppler)('two files of one export that both failed', () => {
  it('get back the link between them and one episode, whichever is restored again first', async () => {
    const from = await createTestUser('from-two-failed@spine.test');
    await archive(from.id, ' tf one', { originalFilename: 'Prima.pdf', uploadedAt: '2025-03-01T08:00:00.000Z' });
    const two = await archive(from.id, ' tf two', { originalFilename: 'A doua.pdf', uploadedAt: '2025-04-01T08:00:00.000Z' });
    const three = await archive(from.id, ' tf three', { originalFilename: 'A treia.pdf', uploadedAt: '2025-05-01T08:00:00.000Z' });
    const store = getStore();
    const now = new Date().toISOString();
    await store.links.add(from.id, { from_document_id: two.a, to_document_id: three.a, kind: 'follow_up', source: 'owner', state: 'confirmed', reason: 'the next visit', confidence: null }, now, true);
    await store.episodes.create(from.id, { id: uuidv4(), title: 'Summer care', state: 'confirmed', source: 'owner', documentIds: [two.a, three.a] }, now);
    const made = await exportArchive(from.id);
    if (made === 'empty') throw new Error('nothing exported');
    const chunks: Uint8Array[] = [];
    for await (const c of made.stream) chunks.push(c);

    const to = await createTestUser('two-failed@spine.test');
    const toCookie = await loginAs(app, to.email, to.password);
    const { usePlanLimits } = await import('spine-core/plan-limits.js');
    usePlanLimits({ pages: 3 });
    try {
      const results = (await upload(toCookie, 'arhiva.zip', Buffer.concat(chunks))).json() as Array<Record<string, any>>;
      for (const r of results.filter(x => x.restored)) await untilDone(to.id, r.id);
      await new Promise(r => setTimeout(r, 300));
    } finally {
      usePlanLimits({ pages: null });
    }
    const uploads = await store.sourceFiles.listFor(to.id);
    const second = uploads.find(u => u.original_filename === 'A doua.pdf')!;
    const third = uploads.find(u => u.original_filename === 'A treia.pdf')!;
    expect([second.status, third.status]).toEqual(['error', 'error']);

    // The third first: the link waits for the second; the episode is made, with the third's document.
    for (const failed of [third, second]) {
      expect((await app.inject({ method: 'POST', url: `/api/source-files/${failed.id}/retry`, headers: { cookie: toCookie } })).statusCode).toBe(202);
      expect((await untilDone(to.id, failed.id)).status).toBe('done');
      await new Promise(r => setTimeout(r, 200));
      if (failed === third) expect(await store.links.all(to.id)).toEqual([]);
    }
    const docs = await store.documents.listFor(to.id, { limit: 100, offset: 0, includeHidden: true });
    const labOf = (sf: string) => docs.find(d => d.source_file_id === sf && d.title === 'Lab report')!.id;
    expect((await store.links.all(to.id)).map(l => [l.from_document_id, l.to_document_id, l.kind, l.state])).toEqual([[labOf(second.id), labOf(third.id), 'follow_up', 'confirmed']]);
    const episodes = await store.episodes.list(to.id);
    expect(episodes.map(e => e.title)).toEqual(['Summer care']);
    expect(episodes[0]!.document_ids.sort()).toEqual([labOf(second.id), labOf(third.id)].sort());
    expect(await store.exportRestores.uploads(to.id)).toEqual([]);
  });

  it('are not restored a second time by the zip added while one is being restored again, and the report does not call it failed', async () => {
    const zip = await (async () => {
      const from = await createTestUser('from-busy@spine.test');
      await archive(from.id, ' busy one', { originalFilename: 'Prima.pdf', uploadedAt: '2025-03-01T08:00:00.000Z' });
      await archive(from.id, ' busy two', { originalFilename: 'A doua.pdf', uploadedAt: '2025-04-01T08:00:00.000Z' });
      const made = await exportArchive(from.id);
      if (made === 'empty') throw new Error('nothing exported');
      const chunks: Uint8Array[] = [];
      for await (const c of made.stream) chunks.push(c);
      return Buffer.concat(chunks);
    })();
    const to = await createTestUser('busy@spine.test');
    const toCookie = await loginAs(app, to.email, to.password);
    const { usePlanLimits } = await import('spine-core/plan-limits.js');
    usePlanLimits({ pages: 3 });
    try {
      const results = (await upload(toCookie, 'arhiva.zip', zip)).json() as Array<Record<string, any>>;
      for (const r of results.filter(x => x.restored)) await untilDone(to.id, r.id);
    } finally {
      usePlanLimits({ pages: null });
    }
    const failed = (await getStore().sourceFiles.listFor(to.id)).find(u => u.original_filename === 'A doua.pdf')!;
    // A restore of it is running (held here as the job its row started would be).
    const { beginJob } = await import('spine-core/ingestion/jobs.js');
    const job = beginJob(failed.id)!;
    try {
      const results = (await upload(toCookie, 'arhiva.zip', zip)).json() as Array<Record<string, any>>;
      expect(results.filter(r => r.restored)).toEqual([]);
      const [latest] = (await app.inject({ method: 'GET', url: '/api/imports', headers: { cookie: toCookie } })).json().reports as Array<Record<string, any>>;
      expect(latest!.items.find((i: Record<string, unknown>) => i.file === 'A doua.pdf')!.outcome).not.toBe('failed');
    } finally {
      job.status = 'error';
    }
  });
});

describe('the build an export was made by', () => {
  it('is named in the manifest when the device registered it, and an export with none, or with one that does not read as a build, still reads', async () => {
    const { useBuildStamp } = await import('spine-core/build-stamp.js');
    const d = await archive(OWNER_ID, ' made-by');
    const manifestOf = async () => {
      const { manifest, reader } = await unzip((await app.inject({ method: 'GET', url: `/api/documents/${d.a}/export`, headers: { cookie } })).rawPayload);
      reader.close();
      return manifest;
    };
    useBuildStamp({ version: '9.8.7', commit: '0123456789abcdef0123456789abcdef01234567' });
    try {
      expect((await manifestOf()).made_by).toEqual({ version: '9.8.7', commit: '0123456789abcdef0123456789abcdef01234567' });
    } finally {
      useBuildStamp(null);
    }
    const manifest = await manifestOf();
    expect(manifest.made_by).toBeNull();
    const { made_by, ...older } = manifest;
    void made_by;
    expect(manifestSchema.parse(older).made_by).toBeNull();
    expect(manifestSchema.parse({ ...manifest, made_by: { version: 7 } }).made_by).toBeNull();
  });
});
