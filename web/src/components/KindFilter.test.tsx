import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import KindFilter from './KindFilter';

/**
 * One row of types, any number of them chosen. A type that divides has an arrow and opens a list of what it divides into; what was chosen there is said on the button. There is no
 * second row: the band of words, and then the dropdown on it, were more controls than the owner could take in. The years are one button too.
 */
const types = [{ key: 'consultation', label: 'Consultations', count: 9, divides: true }, { key: 'prescription', label: 'Prescriptions', count: 3 }, { key: 'lab', label: 'Lab results', count: 2 }];
const subs = { consultation: [{ key: 'cardiology', label: 'Cardiology', count: 4 }, { key: 'urology', label: 'Urology', count: 3 }, { key: 'neurology', label: 'Neurology', count: 2 }] };
const draw = (props: Partial<Parameters<typeof KindFilter>[0]> = {}) =>
  renderToStaticMarkup(<KindFilter types={types} subs={subs} kind={{}} total={14} showing={14} onChange={() => undefined} {...props} />);
const buttons = (html: string) => [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map(m => m[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim());
const pressed = (html: string) => [...html.matchAll(/<button[^>]*aria-pressed="true"[^>]*>(.*?)<\/button>/g)].map(m => m[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim());

describe('the row of types', () => {
  it('marks a type that divides with an arrow, and no other', () => {
    expect(buttons(draw())).toEqual(['All 14', 'Consultations 9▾', 'Prescriptions 3', 'Lab results 2']);
    expect(draw().match(/aria-haspopup="listbox"/g)).toHaveLength(1);
    expect(pressed(draw())).toEqual(['All 14']);
  });

  it('shows several types as chosen at once, and All as not', () => {
    expect(pressed(draw({ kind: { prescription: [], lab: [] } }))).toEqual(['Prescriptions 3', 'Lab results 2']);
  });

  it('says on the button what was chosen within the type (of several, the first in the list and how many more: a bare number read as a count of documents), and draws nothing under the row', () => {
    const one = draw({ kind: { consultation: ['urology'] } });
    expect(pressed(one)).toEqual(['Consultations: Urology▾']);
    expect(pressed(draw({ kind: { consultation: ['urology', 'cardiology'], lab: [] } }))).toEqual(['Consultations: Cardiology +1▾', 'Lab results 2']);
    expect(pressed(draw({ kind: { consultation: [] } }))).toEqual(['Consultations 9▾']);
    expect(one).not.toContain('bg-tint');
    expect(one).not.toContain('role="combobox"');
    // The list is closed until the button is pressed.
    expect(one).not.toContain('Cardiology');
  });

  it('has the years as one button, where there is more than one', () => {
    expect(buttons(draw({ years: ['2026', '2025'], year: '', onYear: () => undefined })).at(-1)).toBe('All years▾');
    expect(buttons(draw({ years: ['2026', '2025'], year: '2025', onYear: () => undefined })).at(-1)).toBe('2025▾');
    expect(draw({ years: ['2026'], onYear: () => undefined })).not.toContain('All years');
  });

  it('keeps the years where the list has one type only', () => {
    expect(buttons(draw({ types: [], years: ['2026', '2025'], onYear: () => undefined }))).toEqual(['All years▾']);
  });
});
