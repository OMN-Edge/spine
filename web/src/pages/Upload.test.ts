import { describe, expect, it } from 'vitest';
import { beingRead, fromHistory, leftUnread, needsGrouping, outcomeOf } from './Upload';
import type { UploadSummary } from '../api';

/** When an upload's row asks the owner to check its grouping: not while its documents are being read after the owner confirmed it, and not for the moment before a first poll says so. */
const upload = (over: Partial<UploadSummary> = {}): UploadSummary => ({
  id: 'u1', uploaded_at: '2026-11-22T10:00:00.000Z', status: 'done', error_message: null, page_count: 4, grouping_confirmed: false,
  documents: [{ id: 'd1', title: null, doc_type: null, doc_date: null, provider: null, page_start: 1, page_end: 4, reviewed: false, needs_reading: true }],
  ...over,
});

describe('an upload row', () => {
  it('asks for the grouping while the owner has not confirmed it and nothing is being read', () => {
    expect(needsGrouping(fromHistory(upload()))).toBe(true);
  });

  it('does not ask again for a list drawn just after the owner confirmed: the list says the documents are being read, so the question does not come back until the first poll', () => {
    const job = fromHistory(upload({ reading_now: true, reading_progress: { read: 3, documents: 22 } }));
    expect(job).toMatchObject({ reading: true, readingProgress: { read: 3, documents: 22 } });
    expect(needsGrouping(job)).toBe(false);
  });

  it('does not ask for an upload that is confirmed, or still being read into pages', () => {
    expect(needsGrouping(fromHistory(upload({ grouping_confirmed: true })))).toBe(false);
    expect(needsGrouping(fromHistory(upload({ status: 'processing' })))).toBe(false);
  });

  it('is not done while its documents are read or wait to be, whatever the server says of its pages: it counts as being read once the grouping is confirmed, in a queue or not', () => {
    const unread = [{ id: 'd1', title: null, doc_type: null, doc_date: null, provider: null, page_start: 1, page_end: 4, reviewed: false, needs_reading: true }];
    // Confirmed and running, or confirmed with documents still unread (waiting behind another upload's reading, or for the reading service).
    expect(beingRead(fromHistory(upload({ grouping_confirmed: true, reading_now: true })))).toBe(true);
    expect(beingRead(fromHistory(upload({ grouping_confirmed: true, documents: unread })))).toBe(true);
    // Every document read: done. Not confirmed yet: the question, not a reading.
    expect(beingRead(fromHistory(upload({ grouping_confirmed: true, documents: [{ ...unread[0]!, needs_reading: false }] })))).toBe(false);
    expect(beingRead(fromHistory(upload()))).toBe(false);
  });

  it('is done, and says which of its documents could not be read, when the model was asked about them and gave nothing: it does not wait for them', () => {
    const one = { id: 'd1', title: null, doc_type: null, doc_date: null, provider: null, page_start: 1, page_end: 2, reviewed: false, needs_reading: true };
    const failed = { ...one, id: 'd2', page_start: 3, page_end: 4, read_failure: 'runaway' as const };
    const read = { ...one, id: 'd3', title: 'A letter', needs_reading: false };
    const row = fromHistory(upload({ grouping_confirmed: true, documents: [read, failed] }));
    expect(beingRead(row)).toBe(false);
    expect(leftUnread(row).map(d => d.id)).toEqual(['d2']);
    // With another still waiting to be read, the row is being read, and still names the one that could not be.
    const mixed = fromHistory(upload({ grouping_confirmed: true, documents: [one, failed] }));
    expect(beingRead(mixed)).toBe(true);
    expect(leftUnread(mixed).map(d => d.id)).toEqual(['d2']);
    // While a reading runs (the owner asked to read again), nothing is offered to be read again; nor before the grouping is confirmed.
    expect(leftUnread(fromHistory(upload({ grouping_confirmed: true, reading_now: true, documents: [read, failed] })))).toEqual([]);
    expect(leftUnread(fromHistory(upload({ documents: [read, failed] })))).toEqual([]);
    expect(needsGrouping(fromHistory(upload({ grouping_confirmed: true, documents: [failed] })))).toBe(false);
  });
});

/** A file that is already in the archive is not an upload: it was drawn as a card of its own that was gone at the next load. */
describe('the answer to an upload', () => {
  it('follows what was added, and says what was already there instead of drawing it', () => {
    const out = outcomeOf([{ id: 'a1', status: 'processing' }, { skipped: true, reason: 'duplicate', existing_id: 'x1', filename: 'Letter.pdf' }]);
    expect(out.followed.map(r => r.id)).toEqual(['a1']);
    expect(out.known).toEqual(['Letter.pdf']);
  });

  it('leaves the files of a zip to the zip, which counts them, and still follows the ones it added', () => {
    const out = outcomeOf([{ zip: { kind: 'plain', filename: 'a.zip', accepted: 1, duplicates: 2, refused: 0 } }, { id: 'a1', status: 'processing' }, { skipped: true, reason: 'duplicate', existing_id: 'x1' }, { skipped: true, reason: 'duplicate', existing_id: 'x2' }]);
    expect(out.followed.map(r => r.id)).toEqual(['a1']);
    expect(out.known).toEqual([]);
  });

  it('draws nothing for a file refused for another reason: that is said by its own notice', () => {
    expect(outcomeOf([{ skipped: true, reason: 'not_pdf', filename: 'x.exe' }]).followed).toEqual([]);
  });
});
