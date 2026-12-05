import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import PickList from './PickList';

const options = [{ value: '', label: 'All', hint: '9' }, { value: 'cardiology', label: 'Cardiology', hint: '4' }, { value: 'urology', label: 'Urology', hint: '5' }];
const draw = (props: Partial<Parameters<typeof PickList>[0]> = {}) =>
  renderToStaticMarkup(<PickList title="Consultations" options={options} values={[]} onChange={() => undefined} onClose={() => undefined} {...props} />);
const selected = (html: string) => [...html.matchAll(/<li[^>]*aria-selected="true"[^>]*>(.*?)<\/li>/g)].map(m => m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());

/** The owner asked to choose several specialties at once (2026-12-05), and expected a phone's list to leave the page in sight, as the mock-up had it, not to take the whole screen. */
describe('a list a button opens', () => {
  it('ticks every chosen line of a list of several, and says it is one', () => {
    const html = draw({ several: true, values: ['cardiology', 'urology'] });
    expect(selected(html)).toEqual(['✓ Cardiology 4', '✓ Urology 5']);
    expect(html).toContain('aria-multiselectable="true"');
  });

  it('ticks the one chosen of a list of one', () => {
    const html = draw({ values: [''] });
    expect(selected(html)).toEqual(['✓ All 9']);
    expect(html).not.toContain('aria-multiselectable');
  });

  it('is a sheet from the bottom on a phone, over a dimmed page, and not the whole screen', () => {
    const html = draw();
    expect(html).toMatch(/data-pick-list[^>]*class="[^"]*\bbottom-0\b[^"]*max-h-\[85dvh\]/);
    expect(html).not.toMatch(/data-pick-list[^>]*class="[^"]*\binset-0\b/);
    expect(html).toMatch(/aria-hidden="true" class="[^"]*bg-black\/50[^"]*sm:hidden/);
  });

  // On a phone a line that was touched stayed tinted, and the owner took it for chosen (2026-12-05).
  it('tints a line under a pointer only where there is one', () => {
    expect(draw()).toContain('[@media(hover:hover)]:hover:bg-brand-50');
    expect(draw()).not.toMatch(/[" ]hover:bg-brand-50/);
  });

  it('closes with a button that says what it will show, or Done', () => {
    expect(draw({ done: 'Show 4 documents' })).toContain('>Show 4 documents</button>');
    expect(draw()).toContain('>Done</button>');
  });
});
