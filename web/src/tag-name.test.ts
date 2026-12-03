import { describe, expect, it } from 'vitest';
import { tagName, tagOptions } from './titles';

/**
 * A tag on the owner's screens is in the screen's language: a starter tag by the interface's word, a tag the model or the owner wrote by its
 * kept translation (the same one a doctor's shared page shows). Its stored name stays the value a list filters and saves by.
 */
const t = (english: string) => ({ Allergy: 'Alergie' } as Record<string, string>)[english] ?? english;
const kept: Record<string, string> = { 'kidney stones': 'litiază renală' };
const term = (text: string) => kept[text] ?? text;

describe('a tag in the screen’s language', () => {
  it('names a starter tag by the interface, and any other by its kept translation', () => {
    expect(tagName('allergy', t, term)).toBe('Alergie');
    expect(tagName('kidney stones', t, term)).toBe('litiază renală');
    expect(tagName('tiroidă', t, term)).toBe('tiroidă');
  });

  it('offers tags under their translated names, sorted by them, with the stored name as the value', () => {
    expect(tagOptions(['kidney stones', 'allergy'], t, term)).toEqual([
      { value: 'allergy', label: 'Alergie' },
      { value: 'kidney stones', label: 'litiază renală' },
    ]);
  });
});
