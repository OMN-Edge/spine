import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import KindFilter from './KindFilter';

/**
 * One row of types. A type that divides has an arrow and opens a list of what it divides into; what was chosen there is said on the button. There is no second row: the band of words,
 * and then the dropdown on it, were more controls than the owner could take in. The years are one button too.
 */
const types = [{ key: 'consultation', label: 'Consultations', count: 9, divides: true }, { key: 'prescription', label: 'Prescriptions', count: 3 }];
const subs = [{ key: 'cardiology', label: 'Cardiology', count: 4 }, { key: 'urology', label: 'Urology', count: 5 }];
const draw = (props: Partial<Parameters<typeof KindFilter>[0]> = {}) =>
  renderToStaticMarkup(<KindFilter types={types} subs={[]} kind={{ type: '', sub: '' }} total={12} onChange={() => undefined} {...props} />);
const buttons = (html: string) => [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map(m => m[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim());

describe('the row of types', () => {
  it('marks a type that divides with an arrow, and no other', () => {
    expect(buttons(draw())).toEqual(['All 12', 'Consultations 9▾', 'Prescriptions 3']);
    expect(draw()).toContain('aria-haspopup="listbox"');
  });

  it('says on the button what was chosen within the type, and draws nothing under the row', () => {
    const html = draw({ subs, kind: { type: 'consultation', sub: 'urology' } });
    expect(buttons(html)).toEqual(['All 12', 'Consultations: Urology▾', 'Prescriptions 3']);
    expect(html).not.toContain('bg-tint');
    expect(html).not.toContain('role="combobox"');
    // The list is closed until the button is pressed again.
    expect(html).not.toContain('Cardiology');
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
