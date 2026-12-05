import { describe, it, expect } from 'vitest';
import { documentRanges } from '../ingestion/pipeline.js';

/** How the page-to-page step's answers cut an upload into documents. */
const page = (n: number, is_continuation: boolean | null) => ({ id: `p${n}`, page_number: n, is_continuation });

describe('documentRanges', () => {
  it('joins a page that continues the one before to its document, and starts one at any other', () => {
    expect(documentRanges([page(1, null), page(2, true), page(3, false), page(4, true), page(5, null)])).toEqual([
      { start: 1, end: 2, pageIds: ['p1', 'p2'] },
      { start: 3, end: 4, pageIds: ['p3', 'p4'] },
      { start: 5, end: 5, pageIds: ['p5'] },
    ]);
  });

  it('starts a document at a first page that says it continues, since there is nothing before it', () => {
    expect(documentRanges([page(1, true), page(2, true)])).toEqual([{ start: 1, end: 2, pageIds: ['p1', 'p2'] }]);
  });

  it('makes none of no pages', () => {
    expect(documentRanges([])).toEqual([]);
  });
});
