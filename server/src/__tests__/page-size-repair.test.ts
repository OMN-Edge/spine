import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { v4 as uuidv4 } from 'uuid';
import { buildTestApp, loginSession } from './helpers/app.js';
import { seedSourceFile, OWNER_ID } from './helpers/seed.js';
import { getStore } from 'spine-core/store/index.js';

/**
 * Pages stored while a PDF's JPEG pages were measured as PNGs are 65536 pixels wide and four thousand million tall in their rows. They are
 * measured again when they are next handed out, and what was placed by the wrong size is placed again: the upload's grid then draws,
 * and a mark is on its value.
 */
const WRONG = { width: 65536, height: 4293001688 };
const TRUE = { width: 1240, height: 1754 };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spine-page-size-'));

const u16 = (n: number) => Buffer.from([n >> 8, n & 0xff]);
const segment = (marker: number, body: Buffer) => Buffer.concat([Buffer.from([0xff, marker]), u16(body.length + 2), body]);
/** The head of a JPEG of that size: enough to be measured, which is all that is done to it here. */
const jpeg = ({ width, height }: { width: number; height: number }) =>
  Buffer.concat([Buffer.from([0xff, 0xd8]), segment(0xe0, Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0', 'latin1')), segment(0xc0, Buffer.concat([Buffer.from([8]), u16(height), u16(width), Buffer.from([3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1])])), Buffer.from([0xff, 0xd9])]);

// One line of a page, in the picture's own pixels, and the same as a fraction of the page.
const LINE = { x0: 124, y0: 175.4, x1: 620, y1: 350.8 };
const FRACTION = { x0: 0.1, y0: 0.1, x1: 0.5, y1: 0.2 };
const scaled = (box: typeof LINE, kx: number, ky: number) => ({ x0: box.x0 * kx, y0: box.y0 * ky, x1: box.x1 * kx, y1: box.y1 * ky });
const near = (box: { x0: number; y0: number; x1: number; y1: number } | null | undefined, want: typeof LINE) => {
  expect(box).toBeTruthy();
  for (const key of ['x0', 'y0', 'x1', 'y1'] as const) expect(box![key]).toBeCloseTo(want[key], 4);
};

let app: Awaited<ReturnType<typeof buildTestApp>>;
let cookie: string;
let upload: string;
let documentId: string;
const [textPage, scannedPage, lostPage] = [uuidv4(), uuidv4(), uuidv4()];

beforeAll(async () => {
  app = await buildTestApp();
  cookie = await loginSession(app);
  upload = await seedSourceFile({ status: 'done' });
  const store = getStore();
  const picture = (name: string) => { const file = path.join(dir, name); fs.writeFileSync(file, jpeg(TRUE)); return file; };
  const page = (id: string, pageNumber: number, imagePath: string, extractionSource: 'native_text' | 'ocr', bbox: typeof LINE) =>
    store.pages.create(OWNER_ID, {
      id, sourceFileId: upload, pageNumber, imagePath, imageWidth: WRONG.width, imageHeight: WRONG.height, rawText: 'Hemoglobina 13.9 g/dL',
      elements: [{ type: 'NarrativeText', text: 'Hemoglobina 13.9 g/dL', page_number: pageNumber, bbox, source: extractionSource }],
      extractionSource, isContinuation: null, continuationConfidence: null, continuationReasoning: null,
    });
  // A page with a text layer: its boxes were scaled to the size its picture was said to have, so what was read from them is placed right.
  await page(textPage, 1, picture('page-1.png'), 'native_text', scaled(LINE, WRONG.width / TRUE.width, WRONG.height / TRUE.height));
  // A scanned page: OCR's boxes are the picture's own pixels, and what was read from them was placed against the wrong size.
  await page(scannedPage, 2, picture('page-2.png'), 'ocr', LINE);
  // A page whose picture is not here.
  await page(lostPage, 3, path.join(dir, 'gone.png'), 'ocr', LINE);

  documentId = uuidv4();
  await store.documents.create(OWNER_ID, { id: documentId, sourceFileId: upload, pageStart: 1, pageEnd: 3, docDate: '2026-01-15', provider: 'Clinica Exemplu', docType: 'lab_result', aiSummary: 'A lab result.' });
  await store.fields.create(OWNER_ID, { id: uuidv4(), documentId, pageId: textPage, label: 'Laboratory', value: 'Clinica Exemplu', groupNo: null, sourceSnippet: 'Hemoglobina', bbox: FRACTION, confidence: 0.9 });
  await store.measurements.create(OWNER_ID, {
    id: uuidv4(), documentId, pageId: scannedPage, name: 'Hemoglobina', canonical: 'hemoglobin', valueText: '13.9', valueNum: 13.9, unit: 'g/dL', refLow: null, refHigh: null, flag: null,
    takenOn: '2026-01-15', sourceSnippet: 'Hemoglobina 13.9', bbox: scaled(LINE, 1 / WRONG.width, 1 / WRONG.height), confidence: 0.9,
  });
});
afterAll(async () => { await app.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const layout = async () => (await app.inject({ method: 'GET', url: `/api/source-files/${upload}`, headers: { cookie } })).json() as { pages: Array<{ id: string; image_width: number; image_height: number }> };
const sizeOf = (pages: Array<{ id: string; image_width: number; image_height: number }>, id: string) => { const p = pages.find(x => x.id === id)!; return { width: p.image_width, height: p.image_height }; };

describe('an upload whose pages were stored with a size that is not their picture’s', () => {
  it('is handed out with the true sizes, which are kept, and a page whose picture is not here keeps what it had', async () => {
    const { pages } = await layout();
    expect(sizeOf(pages, textPage)).toEqual(TRUE);
    expect(sizeOf(pages, scannedPage)).toEqual(TRUE);
    expect(sizeOf(pages, lostPage)).toEqual(WRONG);

    const kept = await getStore().pages.listForSourceFile(OWNER_ID, upload);
    expect(kept.map(p => [p.image_width, p.image_height])).toEqual([[1240, 1754], [1240, 1754], [WRONG.width, WRONG.height]]);
  });

  it('has its boxes where the words are: the text layer’s follow the size, OCR’s were the picture’s already', async () => {
    const [text, scanned] = await Promise.all([textPage, scannedPage].map(id => getStore().pages.findGroundingContext(OWNER_ID, id)));
    expect([text!.imageWidth, text!.imageHeight]).toEqual([1240, 1754]);
    near(text!.elements[0].bbox, LINE);
    near(scanned!.elements[0].bbox, LINE);
  });

  it('shows a mark on its value: one placed from the text layer stays, one placed from a scan against the wrong size is placed again', async () => {
    const doc = (await app.inject({ method: 'GET', url: `/api/documents/${documentId}`, headers: { cookie } })).json() as {
      fields: Array<{ bbox_x0: number; bbox_y0: number; bbox_x1: number; bbox_y1: number }>; measurements: Array<{ bbox_x0: number; bbox_y0: number; bbox_x1: number; bbox_y1: number }>;
    };
    const box = (row: { bbox_x0: number; bbox_y0: number; bbox_x1: number; bbox_y1: number }) => ({ x0: row.bbox_x0, y0: row.bbox_y0, x1: row.bbox_x1, y1: row.bbox_y1 });
    near(box(doc.fields[0]), FRACTION);
    near(box(doc.measurements[0]), FRACTION);
  });

  it('is measured once: asked for again, nothing moves', async () => {
    await layout();
    await app.inject({ method: 'GET', url: `/api/documents/${documentId}`, headers: { cookie } });
    near((await getStore().pages.findGroundingContext(OWNER_ID, textPage))!.elements[0].bbox, LINE);
    const [m] = await getStore().measurements.listForDocument(OWNER_ID, documentId);
    near({ x0: m.bbox_x0!, y0: m.bbox_y0!, x1: m.bbox_x1!, y1: m.bbox_y1! }, FRACTION);
  });
});
