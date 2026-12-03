import { describe, expect, it } from 'vitest';
import { pagesReadShort } from '../ingestion/reading-completeness.js';

/**
 * A page the model passed over is found by the tests it prints, not by its lines: the reading's own results say what a test is called
 * in this document, and a page that prints many of those names and has few results was read short. Everything is invented.
 */
const TESTS = ['Hemoglobina', 'Hematocrit', 'Leucocite', 'Trombocite', 'Glicemie', 'Uree serica', 'Creatinina', 'Acid uric', 'Sodiu seric', 'Potasiu seric', 'TGO (AST)', 'TGP (ALT)'];
/** A sheet as a line to a row. */
const rows = (day: number) => TESTS.map((name, i) => `${name}   ${i + 1}.${day} mg/dL   (1 - 20)`).join('\n');
/** The same sheet as a PDF's text layer often gives it: a cell to a line, the columns one after another. */
const columns = (day: number) => [...TESTS, ...TESTS.map((_, i) => `${i + 1}.${day}`), ...TESTS.map(() => 'mg/dL'), ...TESTS.map(() => '1 - 20')].join('\n');
const results = (page: number, names: string[] = TESTS) => names.map(name => ({ name, page_number: page }));

describe('a page read short', () => {
  it('is one that prints the tests the reading named and has a row or two of them', () => {
    const pages = [{ page_number: 1, raw_text: rows(1) }, { page_number: 2, raw_text: 'Ward notes: slept 6 hours, walked 40 metres.' }, { page_number: 3, raw_text: rows(2) }, { page_number: 4, raw_text: rows(3) }];
    expect(pagesReadShort(pages, [...results(1), ...results(3, TESTS.slice(0, 2)), ...results(4)])).toEqual([3]);
    // Read whole, nothing is short; nor is the page with no result on it.
    expect(pagesReadShort(pages, [...results(1), ...results(3), ...results(4)])).toEqual([]);
    // Nothing at all for a sheet is short too.
    expect(pagesReadShort(pages, [...results(1), ...results(4)])).toEqual([3]);
  });

  it('is found in a text layer that gives a cell to a line with the values far from the names, in any case and spacing', () => {
    const pages = [{ page_number: 7, raw_text: columns(1) }, { page_number: 8, raw_text: columns(2).toUpperCase().replace(/ /g, '  ') }];
    expect(pagesReadShort(pages, [...results(7), ...results(8, TESTS.slice(0, 1))])).toEqual([8]);
  });

  it('is not a page with half of its tests read or more, nor one that names a few tests in passing', () => {
    const letter = 'At discharge the Hemoglobina and Leucocite were normal; Glicemie, Creatinina and Uree serica to be repeated in a month.';
    const pages = [{ page_number: 1, raw_text: rows(1) }, { page_number: 2, raw_text: rows(2) }, { page_number: 3, raw_text: letter }];
    expect(pagesReadShort(pages, [...results(1), ...results(2, TESTS.slice(0, 6))])).toEqual([]);
  });

  it('counts a name only as words of its own, and not the names of a letter or two', () => {
    // "Fier" is in none of these words, and "K" and "Na" are everywhere.
    const names = ['Fier', 'K', 'Na', 'Ca', 'Mg', 'Cl', 'P', 'Zn', 'Cu'];
    const prose = 'Fierbinte, infierat. K Na Ca Mg Cl P Zn Cu, a line of letters. Nasul, capul, mana.';
    expect(pagesReadShort([{ page_number: 1, raw_text: 'Fier 80\nK 4\nNa 140\nCa 9\nMg 2\nCl 100\nP 3\nZn 90\nCu 100' }, { page_number: 2, raw_text: prose }], results(1, names))).toEqual([]);
  });

  it('says nothing of a reading with fewer than eight tests, or of a page with no text', () => {
    const few = TESTS.slice(0, 7);
    const sheet = few.map(name => `${name} 5`).join('\n');
    expect(pagesReadShort([{ page_number: 1, raw_text: sheet }, { page_number: 2, raw_text: sheet }], results(1, few))).toEqual([]);
    expect(pagesReadShort([{ page_number: 1, raw_text: rows(1) }, { page_number: 2, raw_text: null }], results(1))).toEqual([]);
  });
});
