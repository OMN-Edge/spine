import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import type { UploadSummary } from '../api';

vi.mock('../billing', () => ({ useBilling: () => null, requestUpgrade: () => undefined }));
const { UploadRow, fromHistory, rowName, rowState } = await import('./Upload');

const doc = { id: 'd1', title: 'Discharge letter', doc_type: null, doc_date: null, provider: null, page_start: 1, page_end: 2, reviewed: false, needs_reading: false };
const upload = (over: Partial<UploadSummary> = {}): UploadSummary => ({
  id: 'u1', uploaded_at: '2026-11-22T10:00:00.000Z', status: 'done', error_message: null, page_count: 60, grouping_confirmed: true,
  original_filename: 'clinic-archive.pdf', documents: [doc, { ...doc, id: 'd2', page_start: 3, page_end: 4 }], ...over,
});
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const draw = (u: UploadSummary) => renderToStaticMarkup(<MemoryRouter><UploadRow job={fromHistory(u)} trial={false} onRetry={() => {}} onReadAgain={() => {}} onDeleted={() => {}} /></MemoryRouter>);
const toGrouping = (html: string) => html.match(/href="\/uploads\/u1"/g)?.length ?? 0;

const unread = { ...doc, needs_reading: true };
const STATES: Array<[string, UploadSummary]> = [
  ['check', upload({ grouping_confirmed: false, documents: [unread, { ...unread, id: 'd2' }] })],
  ['reading', upload({ reading_now: true, reading_progress: { read: 12, documents: 41 }, documents: [unread, { ...unread, id: 'd2' }] })],
  ['waiting', upload({ documents: [unread], waiting: { reason: 'limit', retry_at: '2026-11-23T00:05:00.000Z' } })],
  // Its pages could not be prepared for want of the model: `pending`, and waiting, not "Being prepared…".
  ['waiting', upload({ status: 'pending', documents: [], waiting: { reason: 'unavailable', retry_at: '2026-11-23T00:05:00.000Z' } })],
  ['unread', upload({ documents: [doc, { ...unread, id: 'd2', read_failure: 'runaway' }] })],
  ['read', upload()],
  ['failed', upload({ status: 'error', error_message: 'InvalidPDFException: Invalid PDF structure.', documents: [] })],
];

/** An upload's row: the file's name, what it holds, one state in words, and one way to its grouping page. */
describe('an upload’s row', () => {
  it('is named by the file chosen, and a scan, whose file name says nothing, by its first document', () => {
    const t = (s: string) => s;
    expect(rowName(fromHistory(upload()), t)).toBe('clinic-archive.pdf');
    expect(rowName(fromHistory(upload({ original_filename: 'scan 2026-11-25 p1.jpg' })), t)).toBe('Discharge letter');
    // The photos of a scan are kept as one PDF under a name made from the first photo's.
    expect(rowName(fromHistory(upload({ original_filename: 'scan 2026-11-25 p1 (2 photos).pdf' })), t)).toBe('Discharge letter');
    // Before it has a document, a scan is "A scan", in the screen's language, not the English name its file was kept under (F-10).
    for (const name of ['scan 2026-11-30 p1 (2 photos).pdf', 'scan 2026-11-30 p1.jpg']) expect(rowName(fromHistory(upload({ original_filename: name, status: 'processing', documents: [] })), t)).toBe('A scan');
  });

  it('says one state in words, never the pipeline’s own (“done”, “processing”, “queued”)', () => {
    expect(STATES.map(([, u]) => rowState(fromHistory(u)))).toEqual(STATES.map(([s]) => s));
    expect(text(draw(upload({ status: 'processing', documents: [] })))).toBe('clinic-archive.pdf 60 pages, uploaded 22 Nov 2026 Being prepared…');
    expect(text(draw(STATES[1]![1]))).toContain('Being read… 12 of 41');
    for (const [, u] of STATES) expect(text(draw(u))).not.toMatch(/\b(done|processing|queued|parsing|detecting boundaries)\b/);
  });

  it('leads to its grouping page one way only in each state: the filled button while the check waits, the quiet link otherwise', () => {
    for (const [state, u] of STATES.filter(([s, u]) => s !== 'failed' && u.documents.length > 0)) expect([state, toGrouping(draw(u))]).toEqual([state, 1]);
    expect(text(draw(STATES[0]![1]))).toContain('Check the grouping');
    expect(text(draw(STATES[0]![1]))).not.toContain('Pages and grouping');
  });

  it('lists its documents only once they are read, behind one button', () => {
    expect(text(draw(STATES[1]![1]))).not.toContain('Discharge letter');
    expect(text(draw(upload()))).toContain('Show the 2 documents');
  });

  it('says what went wrong with a damaged file, and offers to try again', () => {
    expect(text(draw(STATES[6]![1]))).toContain('Could not be read: The file is damaged or is not a PDF. Try again');
  });

  it('says a restore from an export that failed is kept, and offers to restore it again; one kept by nothing is tried again as any upload is', () => {
    const failed = upload({ status: 'error', error_message: 'the file has 2 pages but the export describes 3', documents: [] });
    expect(text(draw({ ...failed, restorable: true }))).toContain('Could not be restored: Nothing is lost: Spine kept what your export holds for this file, so it can be restored again without AI and without the ZIP. Restore again');
    expect(text(draw(failed))).toContain('Could not be read: This upload could not be read. Try again in a moment. Try again');
    // The plan's limit is said as it is for any upload, with the plan that gives more; the button restores.
    const limited = text(draw({ ...failed, restorable: true, error_message: 'more pages are not part of the account’s plan' }));
    expect(limited).toContain('This is not part of your plan.');
    expect(limited).toContain('Restore again');
  });
});
