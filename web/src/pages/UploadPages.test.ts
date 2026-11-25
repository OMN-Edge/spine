import { describe, expect, it } from 'vitest';
import { regroupsNow } from './UploadPages';

/** The grouping page asks one question: its controls are there while the grouping is asked about or being changed, and not while documents are read. */
describe('the controls that regroup', () => {
  const quiet = { unconfirmed: false, changing: false, changed: 0 };
  it('are offered while the grouping is asked about, once the person asked to change it, and while changed documents wait', () => {
    expect(regroupsNow({ ...quiet, unconfirmed: true })).toBe(true);
    expect(regroupsNow({ ...quiet, changing: true })).toBe(true);
    expect(regroupsNow({ ...quiet, changed: 2 })).toBe(true);
  });

  it('are not offered on a confirmed grouping nobody is changing, nor ever while the documents are being read', () => {
    expect(regroupsNow(quiet)).toBe(false);
    for (const state of [{ ...quiet, unconfirmed: true }, { ...quiet, changing: true }, { ...quiet, changed: 1 }]) expect(regroupsNow({ ...state, reading: 'running' })).toBe(false);
  });
});
