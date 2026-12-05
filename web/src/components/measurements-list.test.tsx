import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { MeasurementsList } from './MeasurementsPanel';

const tsh = { id: 'm1', name: 'TSH', canonical: 'tsh', value_num: 2.1, value_text: '2.1', unit: 'mIU/L', ref_low: 0.4, ref_high: 4, flag: null };

/** A result chosen to be shown on its page, whose name links to its trend (the review of 2026-12-06: the link sat inside a row that was a button). */
describe('a result that can be chosen', () => {
  it('is chosen by a button of its own, and its name is a link beside it, not inside it', () => {
    const html = renderToStaticMarkup(<MemoryRouter><MeasurementsList items={[tsh]} onSelect={() => undefined} selectedId="m1" /></MemoryRouter>);
    expect(html).not.toContain('role="button"');
    expect(html).toMatch(/<a [^>]*href="\/trends\?name=tsh"/);
    expect(html).toMatch(/<button type="button" aria-pressed="true" aria-label="TSH"/);
    // The link is not within the button.
    const button = /<button[\s\S]*?<\/button>/.exec(html)![0];
    expect(button).not.toContain('<a ');
  });

  it('is only words where nothing can be chosen (a link without the scans)', () => {
    expect(renderToStaticMarkup(<MemoryRouter><MeasurementsList items={[tsh]} plain /></MemoryRouter>)).not.toContain('<button');
  });
});
