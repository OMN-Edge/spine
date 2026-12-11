import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { GroupingWaits } from './Timeline';

Object.assign(globalThis, {
  document: { documentElement: { getAttribute: () => null } },
  window: { matchMedia: () => ({ matches: false }), location: { search: '' } },
});

describe('the timeline’s note on uploads waiting for their grouping', () => {
  it('leads to the first waiting upload on the upload page, which scrolls to it, not to the top of the list', () => {
    const html = renderToStaticMarkup(<MemoryRouter><GroupingWaits count={1} /></MemoryRouter>);
    expect(html).toContain('href="/upload#grouping"');
    expect(html).toContain('Check the grouping');
  });
});
