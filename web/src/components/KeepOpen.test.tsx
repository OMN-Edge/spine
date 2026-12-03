import { describe, expect, it } from 'vitest';
import { stillSaving } from './KeepOpen';

/** The bar over a zip that was saved went back to 'Keep Spine open' every time reading wrote a page, for a moment, until the next save. */
describe('the bar that asks to keep Spine open', () => {
  it('says saved once the files are, and stays so while they are read', () => {
    let saving = true;
    const step = (keeping: boolean, unsaved: boolean) => (saving = stillSaving(saving, keeping, unsaved));
    expect(step(true, false)).toBe(true); // the files are being kept
    expect(step(false, true)).toBe(true); // the last of them is on its way
    expect(step(false, false)).toBe(false); // saved
    expect(step(false, true)).toBe(false); // reading wrote a page: still saved
    expect(step(false, false)).toBe(false);
    expect(step(true, true)).toBe(true); // more files chosen
  });
});
