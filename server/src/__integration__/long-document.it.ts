import { expect, it } from 'vitest';
import { v4 as uuidv4 } from 'uuid';
import { describeLive } from './support/live.js';
import { OWNER_ID, startWorld } from './support/world.js';
import { seedPage, seedSourceFile } from '../__tests__/helpers/seed.js';
import { getStore } from 'spine-core/store/index.js';
import { readDocumentsOrWait } from 'spine-core/ingestion/document-reading.js';
import { partChars } from 'spine-core/llm/answer-room.js';
import { llmExtractionCap } from 'spine-core/config.js';

/**
 * One document of forty pages, read by the real model: a hospital file whose odd pages are ward notes and whose even pages are the day's
 * sheet of results, the same thirty tests on each. Its answer does not fit one request's cap, which the screen once put to its owner as
 * "too long to be read in one go". It is read in parts of whole pages (`ingestion/document-reading.ts`) and is one document afterwards.
 * Asserted, whatever the model says besides: it is read, nearly every row of every sheet is there once and on the page it was printed on,
 * and the summary is one. Everything is invented.
 *
 * The rows are the point. In parts of seven pages (a quarter of the cap in characters) the same document came back with 151 to 219 of its
 * six hundred rows, read without an error: the model gave the first sheet of a part and one or two rows of each sheet after it, the tests
 * being the same. Parts of half that size and a line in the prompt (a test printed again is another result) gave 600 of 600 three times
 * running, in a little under two minutes (2026-11-25, `llm/answer-room.ts`).
 */
const PAGES = 40;
/** Thirty tests a ward's daily sheet prints, with a unit and a range each. Every sheet has the same thirty: what tells two rows apart is the value. */
const TESTS: Array<[string, string, string]> = [
  ['Hemoglobin', 'g/dL', '12.0 - 16.0'], ['Hematocrit', '%', '36.0 - 46.0'], ['Erythrocytes', 'mil/uL', '4.0 - 5.2'], ['Leukocytes', '10^3/uL', '4.0 - 10.0'], ['Platelets', '10^3/uL', '150 - 400'],
  ['MCV', 'fL', '80.0 - 96.0'], ['MCH', 'pg', '27.0 - 33.0'], ['MCHC', 'g/dL', '32.0 - 36.0'], ['RDW', '%', '11.5 - 14.5'], ['Neutrophils', '%', '40.0 - 70.0'],
  ['Lymphocytes', '%', '20.0 - 45.0'], ['Monocytes', '%', '2.0 - 10.0'], ['Eosinophils', '%', '1.0 - 6.0'], ['Basophils', '%', '0.0 - 2.0'], ['Glucose', 'mg/dL', '70 - 105'],
  ['Urea', 'mg/dL', '15 - 45'], ['Creatinine', 'mg/dL', '0.6 - 1.1'], ['Uric acid', 'mg/dL', '2.5 - 6.0'], ['Sodium', 'mmol/L', '136 - 145'], ['Potassium', 'mmol/L', '3.5 - 5.1'],
  ['Chloride', 'mmol/L', '98 - 107'], ['Calcium', 'mg/dL', '8.6 - 10.2'], ['Magnesium', 'mg/dL', '1.6 - 2.6'], ['ALT', 'U/L', '0 - 35'], ['AST', 'U/L', '0 - 35'],
  ['GGT', 'U/L', '0 - 40'], ['Alkaline phosphatase', 'U/L', '35 - 105'], ['Total bilirubin', 'mg/dL', '0.2 - 1.2'], ['C-reactive protein', 'mg/L', '0.0 - 5.0'], ['Albumin', 'g/dL', '3.5 - 5.2'],
];
const ROWS = TESTS.length;
/** A value no other row of the document has: the row's place, then the sheet's as hundredths ("7.03" is the seventh row of the third sheet). */
const valueOf = (table: number, row: number) => `${row + 1}.${String(table + 1).padStart(2, '0')}`;
const tablePage = (table: number) => [
  'EXAMPLE CLINIC LABORATORY',
  `Patient: Test Person        Collected: 2026-03-${String(1 + (table % 20)).padStart(2, '0')}`,
  `Results sheet ${table + 1}`,
  ...TESTS.map(([name, unit, range], row) => `${name}   ${valueOf(table, row)} ${unit}   (${range})`),
].join('\n');
const notePage = (day: number) => [
  'EXAMPLE CLINIC, WARD 4',
  `Patient: Test Person        Day ${day + 1} of the stay, 2026-03-${String(1 + (day % 20)).padStart(2, '0')}`,
  'Ward round, Dr. Example Doctor.',
  ...Array.from({ length: 14 }, (_, i) =>
    `Note ${day + 1}.${i + 1}: the person slept ${5 + ((day + i) % 4)} hours, ate ${['all', 'half', 'most', 'little'][(day + i) % 4]} of the meal, walked ${20 + ((day * 7 + i * 3) % 60)} metres in the corridor with the physiotherapist and reported no new complaint. The dressing was changed and the wound was dry.`),
  `Plan for day ${day + 2}: the same treatment, results sheet ${day + 1} to be looked at on the next round.`,
].join('\n');

describeLive('a document of forty pages', () => {
  it('is read in parts and is one document afterwards, with nearly every result once and on its page', async () => {
    await startWorld();
    const upload = await seedSourceFile({ status: 'done' });
    const texts = Array.from({ length: PAGES }, (_, i) => (i % 2 === 0 ? notePage(i / 2) : tablePage((i - 1) / 2)));
    for (const [i, text] of texts.entries()) await seedPage(upload, { pageNumber: i + 1, rawText: text });
    const id = uuidv4();
    await getStore().documents.create(OWNER_ID, { id, sourceFileId: upload, pageStart: 1, pageEnd: PAGES, needsReading: true });
    const characters = texts.reduce((n, t) => n + t.length, 0);
    // The point of the flow: this is more text than one answer can account for.
    expect(characters).toBeGreaterThan(3 * partChars(llmExtractionCap()));

    const started = Date.now();
    const { read, unread, wait } = await readDocumentsOrWait(OWNER_ID, [id]);
    const seconds = (Date.now() - started) / 1000;

    const document = await getStore().documents.findFor(OWNER_ID, id);
    const results = await getStore().measurements.listForDocument(OWNER_ID, id);
    const fields = await getStore().fields.listForDocument(OWNER_ID, id);
    const pages = await getStore().pages.listForDocument(OWNER_ID, id);
    const pageOf = new Map(pages.map(p => [p.id, p.page_number]));
    // A row is known by its value, which no other row has; the page it is stored on says whether it kept its place.
    const sheets = PAGES / 2;
    const at = new Map<string, number[]>();
    for (const r of results) at.set(r.value_text.trim(), [...(at.get(r.value_text.trim()) ?? []), pageOf.get(r.page_id) ?? 0]);
    const rows = Array.from({ length: sheets * ROWS }, (_, n) => ({ table: Math.floor(n / ROWS), value: valueOf(Math.floor(n / ROWS), n % ROWS) }));
    const found = rows.filter(r => at.has(r.value));
    const twice = found.filter(r => at.get(r.value)!.length > 1).length;
    const misplaced = found.filter(r => !at.get(r.value)!.includes(2 * r.table + 2)).length;
    const perSheet = Array.from({ length: sheets }, (_, table) => found.filter(r => r.table === table).length);
    const thin = perSheet.flatMap((n, table) => (n < ROWS ? [`sheet ${table + 1} (page ${2 * table + 2}): ${n}`] : []));
    console.info(`${PAGES} pages, ${characters} characters (${Math.ceil(characters / partChars(llmExtractionCap()))} parts at least) read in ${seconds.toFixed(1)} s: ${results.length} results, ${found.length} of ${rows.length} table rows, ${twice} of them twice, ${misplaced} on another page, ${fields.length} fields, a summary of ${document?.ai_summary?.length ?? 0} characters; sheets not read whole: ${thin.length ? thin.join(', ') : 'none'}`);

    expect(wait).toBeNull();
    expect(unread).toEqual([]);
    expect(read).toEqual([true]);
    expect(document).toMatchObject({ needs_reading: 0, read_failure: null });
    expect(document!.title).toBeTruthy();
    expect(document!.ai_summary).toBeTruthy();
    expect(document!.ai_summary).not.toMatch(/Extraction failed|\[part \d+\]/);
    expect(found.length).toBeGreaterThanOrEqual(Math.floor(rows.length * 0.9));
    // A row read by two parts would be there twice: the parts are of whole pages and share none.
    expect(twice).toBeLessThanOrEqual(Math.floor(rows.length * 0.02));
    expect(misplaced).toBeLessThanOrEqual(Math.floor(rows.length * 0.05));
  }, 1_800_000);
});
