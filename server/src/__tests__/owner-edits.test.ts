import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { v4 as uuidv4 } from 'uuid';
import { buildTestApp, loginSession } from './helpers/app.js';
import { OWNER_ID, seedDocument, seedPage, seedSourceFile } from './helpers/seed.js';
import { getStore } from 'spine-core/store/index.js';
import { resetChatLlm, type ChatLlm } from 'spine-core/llm/index.js';
import { rereadDocument } from 'spine-core/ingestion/document-reading.js';
import type { ExtractionResult } from 'spine-core/types.js';

/**
 * What the owner sets, adds, changes or removes stays through a new reading: the new reading fills in the rest. The model
 * is a stand-in that answers with whatever the test sets up.
 */
let app: Awaited<ReturnType<typeof buildTestApp>>;
let cookie: string;
let reading: ExtractionResult;
const field = (label: string, value: string, group: number | null = null) => ({ label, value, group, source_snippet: value, page_number: 1, confidence: 1 });
const result = (name: string, canonical: string, value: string, date: string | null = '2026-04-06') =>
  ({ name, canonical, value, unit: 'g/dL', ref_low: null, ref_high: null, flag: null, date, source_snippet: value, page_number: 1, confidence: 1 });
const fakeLlm = { extractFields: async () => reading } as unknown as ChatLlm;

beforeAll(async () => { app = await buildTestApp(); cookie = await loginSession(app); });
afterAll(async () => { await app.close(); });
beforeEach(() => {
  resetChatLlm(fakeLlm);
  reading = { language: 'ro', title: 'Model title', doc_date: '2026-04-06', provider: 'Model clinic', doc_type: 'lab_result', ai_summary: 'Model summary', suggested_tags: [], doctors: [], fields: [], measurements: [] };
});
afterEach(() => resetChatLlm());

const patch = (id: string, payload: unknown) => app.inject({ method: 'PATCH', url: `/api/documents/${id}`, payload: payload as object, headers: { cookie } });

async function readDoc() {
  const sf = await seedSourceFile({ status: 'done' });
  const pageId = await seedPage(sf, { pageNumber: 1, rawText: 'Buletin de analize' });
  const d = await seedDocument({ sourceFileId: sf, withPage: false, provider: null });
  return { id: d.id, pageId };
}
const fieldsOf = async (id: string) => (await getStore().fields.listForDocument(OWNER_ID, id)).map(f => `${f.label}=${f.value}`).sort();
const resultsOf = async (id: string) => (await getStore().measurements.listForDocument(OWNER_ID, id)).map(m => `${m.canonical}=${m.value_text}`).sort();

describe('the headline', () => {
  it('keeps what the owner set, fills in the rest, and gives a column back when it is cleared', async () => {
    const d = await readDoc();
    expect(await rereadDocument(OWNER_ID, d.id)).toBe(true);
    expect((await getStore().documents.findFor(OWNER_ID, d.id))).toMatchObject({ title: 'Model title', provider: 'Model clinic' });

    // Saving the form sends every headline field; only the title differs from what is stored.
    expect((await patch(d.id, { title: 'My title', provider: 'Model clinic', doc_date: '2026-04-06', doc_type: 'lab_result', ai_summary: 'Model summary', reviewed: true })).statusCode).toBe(200);
    expect(await getStore().documents.editedColumns(OWNER_ID, d.id)).toEqual(['title']);

    reading = { ...reading, title: 'Second title', provider: 'Other clinic', ai_summary: 'Second summary' };
    await rereadDocument(OWNER_ID, d.id);
    expect(await getStore().documents.findFor(OWNER_ID, d.id)).toMatchObject({ title: 'My title', provider: 'Other clinic', ai_summary: 'Second summary', reviewed: 0 });

    expect((await patch(d.id, { title: '' })).statusCode).toBe(200);
    expect(await getStore().documents.editedColumns(OWNER_ID, d.id)).toEqual([]);
    reading = { ...reading, title: 'Third title' };
    await rereadDocument(OWNER_ID, d.id);
    expect((await getStore().documents.findFor(OWNER_ID, d.id))!.title).toBe('Third title');
  });

  it('keeps the tags the owner set on the document through a new reading, and hands them back when all are taken off', async () => {
    const d = await readDoc();
    reading = { ...reading, suggested_tags: ['cardiology'] };
    await rereadDocument(OWNER_ID, d.id);
    expect(await getStore().tags.namesForDocument(OWNER_ID, d.id)).toEqual(['cardiology']);

    // Saved with the reading's own tags, nothing is the owner's yet.
    expect((await patch(d.id, { tags: ['cardiology'] })).statusCode).toBe(200);
    expect(await getStore().documents.editedColumns(OWNER_ID, d.id)).toEqual([]);

    expect((await patch(d.id, { tags: ['cardiology', 'for-the-insurer'] })).statusCode).toBe(200);
    reading = { ...reading, suggested_tags: ['lab'] };
    await rereadDocument(OWNER_ID, d.id);
    expect((await getStore().tags.namesForDocument(OWNER_ID, d.id)).sort()).toEqual(['cardiology', 'for-the-insurer']);

    expect((await patch(d.id, { tags: [] })).statusCode).toBe(200);
    await rereadDocument(OWNER_ID, d.id);
    expect(await getStore().tags.namesForDocument(OWNER_ID, d.id)).toEqual(['lab']);
  });

  it('keeps the doctors the owner set on the document through a new reading, and hands them back when all are taken off', async () => {
    const d = await readDoc();
    const read = (name: string) => ({ ...reading, doctors: [{ name, specialty: null, role: 'author', code: null }] } as unknown as ExtractionResult);
    const named = async () => (await getStore().doctors.forDocument(OWNER_ID, d.id)).map(x => x.name).sort();
    reading = read('Ioana Marin');
    await rereadDocument(OWNER_ID, d.id);
    expect(await named()).toEqual(['Ioana Marin']);
    const held = (await getStore().doctors.forDocument(OWNER_ID, d.id))[0];

    // Saved as they were read, nothing is the owner's yet.
    expect((await patch(d.id, { doctors: [{ id: held.id, name: 'Ioana Marin', specialty: null, role: 'author' }] })).statusCode).toBe(200);
    expect(await getStore().documents.editedColumns(OWNER_ID, d.id)).toEqual([]);

    expect((await patch(d.id, { doctors: [{ id: held.id, name: 'Ioana Marin', specialty: null, role: 'author' }, { name: 'Radu Ilie', specialty: null, role: 'other' }] })).statusCode).toBe(200);
    reading = read('Someone Else');
    await rereadDocument(OWNER_ID, d.id);
    expect(await named()).toEqual(['Ioana Marin', 'Radu Ilie']);

    expect((await patch(d.id, { doctors: [] })).statusCode).toBe(200);
    await rereadDocument(OWNER_ID, d.id);
    expect(await named()).toEqual(['Someone Else']);
  });

  it('does not take a column over just because the form was saved with it unchanged', async () => {
    const d = await readDoc();
    await rereadDocument(OWNER_ID, d.id);
    await patch(d.id, { title: 'Model title', provider: 'Model clinic', reviewed: true });
    expect(await getStore().documents.editedColumns(OWNER_ID, d.id)).toEqual([]);
  });
});

describe('fields and results', () => {
  it('keeps a field the owner added or changed, takes the new reading’s other fields, and does not repeat the owner’s', async () => {
    const d = await readDoc();
    reading = { ...reading, fields: [field('diagnosis', 'Anemie'), field('observatii', 'Repaus')] };
    await rereadDocument(OWNER_ID, d.id);
    const [diagnosis] = (await getStore().fields.listForDocument(OWNER_ID, d.id)).filter(f => f.label === 'diagnosis');

    expect((await patch(d.id, { fields: {
      update: [{ id: diagnosis.id, label: 'diagnosis', value: 'Anemie feripriva' }],
      add: [{ label: 'my remark', value: 'Ask about iron', page_id: d.pageId }],
    } })).statusCode).toBe(200);

    reading = { ...reading, fields: [field('diagnosis', 'Anemie'), field('observatii', 'Repaus la pat'), field('my remark', 'something else'), field('recomandare', 'Fier')] };
    await rereadDocument(OWNER_ID, d.id);
    expect(await fieldsOf(d.id)).toEqual(['diagnosis=Anemie feripriva', 'my remark=Ask about iron', 'observatii=Repaus la pat', 'recomandare=Fier']);
  });

  it('does not bring back a field or a result the owner removed, but would bring back a different reading', async () => {
    const d = await readDoc();
    reading = { ...reading, fields: [field('observatii', 'Repaus'), field('diagnosis', 'Anemie')], measurements: [result('Hb', 'hemoglobin', '13.5'), result('Fe', 'iron', '40')] };
    await rereadDocument(OWNER_ID, d.id);
    const store = getStore();
    const observatii = (await store.fields.listForDocument(OWNER_ID, d.id)).find(f => f.label === 'observatii')!;
    const hb = (await store.measurements.listForDocument(OWNER_ID, d.id)).find(m => m.canonical === 'hemoglobin')!;
    expect((await patch(d.id, { fields: { remove: [observatii.id] }, measurements: { remove: [hb.id] } })).statusCode).toBe(200);

    await rereadDocument(OWNER_ID, d.id);
    expect(await fieldsOf(d.id)).toEqual(['diagnosis=Anemie']);
    expect(await resultsOf(d.id)).toEqual(['iron=40']);

    reading = { ...reading, fields: [field('observatii', 'Repaus absolut')], measurements: [result('Hb', 'hemoglobin', '11.0')] };
    await rereadDocument(OWNER_ID, d.id);
    expect(await fieldsOf(d.id)).toEqual(['observatii=Repaus absolut']);
    expect(await resultsOf(d.id)).toEqual(['hemoglobin=11.0']);
  });

  it('keeps a result the owner changed and does not add the new reading’s value for the same test and day', async () => {
    const d = await readDoc();
    reading = { ...reading, measurements: [result('Hb', 'hemoglobin', '13.5'), result('Fe', 'iron', '40')] };
    await rereadDocument(OWNER_ID, d.id);
    const hb = (await getStore().measurements.listForDocument(OWNER_ID, d.id)).find(m => m.canonical === 'hemoglobin')!;
    expect((await patch(d.id, { measurements: { update: [{ id: hb.id, name: 'Hb', canonical: 'hemoglobin', value: '13.9', unit: 'g/dL', ref_low: null, ref_high: null, taken_on: '2026-04-06' }] } })).statusCode).toBe(200);

    reading = { ...reading, measurements: [result('Hb', 'hemoglobin', '13.5'), result('Fe', 'iron', '44')] };
    await rereadDocument(OWNER_ID, d.id);
    expect(await resultsOf(d.id)).toEqual(['hemoglobin=13.9', 'iron=44']);
  });

  describe('the date of a result that has none of its own', () => {
    const datesOf = async (id: string) => Object.fromEntries((await getStore().measurements.listForDocument(OWNER_ID, id)).map(m => [m.canonical, m.taken_on]));
    const misdated = async () => {
      const d = await readDoc();
      reading = { ...reading, doc_date: '2057-04-06', measurements: [result('Hb', 'hemoglobin', '13.5', null), result('Fe', 'iron', '40', null), result('TSH', 'tsh', '2.1', '2025-11-02')] };
      await rereadDocument(OWNER_ID, d.id);
      return d;
    };
    const idOf = async (id: string, canonical: string) => (await getStore().measurements.listForDocument(OWNER_ID, id)).find(m => m.canonical === canonical)!.id;

    it('follows the document’s date when the owner corrects it, on the trend too, and a result with its own date keeps it', async () => {
      const d = await misdated();
      expect(await datesOf(d.id)).toEqual({ hemoglobin: '2057-04-06', iron: '2057-04-06', tsh: '2025-11-02' });
      expect((await patch(d.id, { doc_date: '2026-04-06' })).statusCode).toBe(200);
      expect(await datesOf(d.id)).toEqual({ hemoglobin: '2026-04-06', iron: '2026-04-06', tsh: '2025-11-02' });
      const series = (await app.inject({ url: '/api/measurements/series?name=iron', headers: { cookie } })).json() as { points: Array<{ document_id: string; taken_on: string }> };
      expect(series.points.filter(p => p.document_id === d.id).map(p => p.taken_on)).toEqual(['2026-04-06']);
      // The values are still the reading's, not the owner's.
      expect((await getStore().measurements.editedIds(OWNER_ID, d.id)).size).toBe(0);
    });

    it('stays corrected when the document is read again with the wrong date, and a removed result stays removed', async () => {
      const d = await misdated();
      expect((await patch(d.id, { measurements: { remove: [await idOf(d.id, 'iron')] } })).statusCode).toBe(200);
      expect((await patch(d.id, { doc_date: '2026-04-06' })).statusCode).toBe(200);
      await rereadDocument(OWNER_ID, d.id);
      expect(await datesOf(d.id)).toEqual({ hemoglobin: '2026-04-06', tsh: '2025-11-02' });
    });

    it('follows for a result changed or added in the same edit, but not for one given another date in it', async () => {
      const d = await misdated();
      const row = (name: string, canonical: string, value: string, taken_on: string) => ({ name, canonical, value, unit: 'g/dL', ref_low: null, ref_high: null, taken_on });
      expect((await patch(d.id, { doc_date: '2026-04-06', measurements: {
        update: [{ id: await idOf(d.id, 'hemoglobin'), ...row('Hb', 'hemoglobin', '13.9', '2057-04-06') }, { id: await idOf(d.id, 'iron'), ...row('Fe', 'iron', '40', '2026-04-01') }],
        add: [{ ...row('CRP', 'crp', '3', '2057-04-06'), page_id: d.pageId }],
      } })).statusCode).toBe(200);
      expect(await datesOf(d.id)).toEqual({ hemoglobin: '2026-04-06', iron: '2026-04-01', tsh: '2025-11-02', crp: '2026-04-06' });
    });

    it('is given when a document with no date gets one', async () => {
      const d = await readDoc();
      reading = { ...reading, doc_date: null, measurements: [result('Hb', 'hemoglobin', '13.5', null)] };
      await rereadDocument(OWNER_ID, d.id);
      // `readDoc` seeds the document with a date; cleared, it is undated as one read with none.
      await patch(d.id, { doc_date: '' });
      expect(await datesOf(d.id)).toEqual({ hemoglobin: null });
      await patch(d.id, { doc_date: '2026-04-06' });
      expect(await datesOf(d.id)).toEqual({ hemoglobin: '2026-04-06' });
    });
  });

  it('forgets what was removed when the document goes', async () => {
    const d = await readDoc();
    reading = { ...reading, fields: [field('observatii', 'Repaus')] };
    await rereadDocument(OWNER_ID, d.id);
    const f = (await getStore().fields.listForDocument(OWNER_ID, d.id))[0];
    await patch(d.id, { fields: { remove: [f.id] } });
    expect((await getStore().fields.removedKeys(OWNER_ID, d.id)).size).toBe(1);
    await getStore().documents.delete(OWNER_ID, d.id);
    expect((await getStore().fields.removedKeys(OWNER_ID, d.id)).size).toBe(0);
    void uuidv4;
  });
});
