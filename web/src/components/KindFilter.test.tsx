import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import KindFilter from './KindFilter';

/**
 * What a type divides into is words on the band while the list is short and fixed (the kinds of investigation), and one dropdown when it
 * grows with the archive (a specialty for every doctor): as words, the specialties filled the screen.
 */
const subs = (n: number) => Array.from({ length: n }, (_, i) => ({ key: `s${i}`, label: `Specialty ${i}`, count: i + 1 }));
const draw = (n: number, sub = '') =>
  renderToStaticMarkup(<KindFilter types={[{ key: 'consultation', label: 'Consultations', count: 9 }]} subs={subs(n)} kind={{ type: 'consultation', sub }} total={12} onChange={() => undefined} />);

describe('what a type divides into', () => {
  it('is words on the band up to six', () => {
    const html = draw(6);
    expect(html).not.toContain('role="combobox"');
    expect(html).toContain('Specialty 5');
  });

  it('is one dropdown above six, closed on All or on what is chosen', () => {
    const html = draw(7);
    expect(html).toContain('role="combobox"');
    expect(html).toContain('Consultations:');
    expect(html).not.toContain('Specialty 3');
    expect(draw(7, 's3')).toContain('Specialty 3');
  });
});
