import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import PageStrip from './PageStrip';

const page = { id: 'p1', rotation: 0, page_number: 1 };
describe('the band of the paper under a pressed value', () => {
  it('shows the page where the value was read, and a way to the page where the reading found no place for it', () => {
    const placed = renderToStaticMarkup(<PageStrip page={page} highlight={{ id: 'm', page_id: 'p1', bbox_x0: 0.1, bbox_y0: 0.4, bbox_x1: 0.6, bbox_y1: 0.43 }} onSeePage={() => undefined} />);
    expect(placed).toContain('data-testid="page-strip"');
    expect(placed).toContain('As it is on the paper:');
    const nowhere = renderToStaticMarkup(<PageStrip page={page} highlight={{ id: 'm', page_id: 'p1', bbox_x0: null, bbox_y0: null, bbox_x1: null, bbox_y1: null }} onSeePage={() => undefined} />);
    expect(nowhere).not.toContain('page-strip');
    expect(nowhere).toContain('See the page');
  });
});
