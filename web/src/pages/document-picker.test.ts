import { describe, expect, it } from 'vitest';
import { pickerFinds, previewPages, rowsReached } from './ShareLinks';

describe('picking the documents a link shares', () => {
  it('finds a document by the translated title it is shown with, and by its own words with or without their accents', () => {
    const words = ['Ecografie renală', 'Renal ultrasound', 'Clinica Exemplu', null];
    expect(pickerFinds('ultrasound', words)).toBe(true);
    expect(pickerFinds('renala', words)).toBe(true);
    expect(pickerFinds('ECOGRAFIE', words)).toBe(true);
    expect(pickerFinds('thyroid', words)).toBe(false);
    expect(pickerFinds('  ', words)).toBe(true);
  });

  it('asks for the titles of the rows scrolled to and a few more, not of the whole archive', () => {
    expect(rowsReached({ scrollTop: 0, clientHeight: 288, scrollHeight: 5700 }, 100)).toBe(11);
    expect(rowsReached({ scrollTop: 2850, clientHeight: 288, scrollHeight: 5700 }, 100)).toBe(61);
    expect(rowsReached({ scrollTop: 0, clientHeight: 120, scrollHeight: 120 }, 2)).toBe(2);
  });

  it('numbers the pages looked at within the document, not within the file they came in', () => {
    const page = (id: string, n: number) => ({ id, page_number: n, rotation: 90 }) as NonNullable<Parameters<typeof previewPages>[0]>[number];
    expect(previewPages([page('a', 7), page('b', 8)])).toEqual([{ id: 'a', page_number: 1, rotation: 90 }, { id: 'b', page_number: 2, rotation: 90 }]);
    expect(previewPages(undefined)).toEqual([]);
  });
});
