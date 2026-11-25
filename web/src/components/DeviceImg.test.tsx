import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import DeviceImg, { pagePlace } from './DeviceImg';

vi.mock('../core/client', () => ({ deviceObjectUrl: () => new Promise<string>(() => undefined) }));

describe('the place kept for a page before its picture is here', () => {
  it('is the page’s own size when the stored one can be a page’s', () => {
    expect(pagePlace(1240, 1754)).toEqual({ width: 1240, height: 1754 });
    expect(pagePlace(1754, 1240)).toEqual({ width: 1754, height: 1240 });
  });

  it('is a sheet’s when it cannot: a size kept while a JPEG was measured as a PNG, none, or nonsense', () => {
    const sheet = { width: 210, height: 297 };
    expect(pagePlace(65536, 4293001688)).toEqual(sheet);
    expect(pagePlace(0, 0)).toEqual(sheet);
    expect(pagePlace(null, undefined)).toEqual(sheet);
    expect(pagePlace('wide', 1754)).toEqual(sheet);
  });

  it('is what the picture is drawn with: a grid of such pages is a grid of sheets, not boxes thousands of screens tall', () => {
    const html = renderToStaticMarkup(<DeviceImg src="/api/pages/p1/image" alt="" width={65536} height={4293001688} />);
    expect(html).toContain('width="210"');
    expect(html).toContain('height="297"');
    expect(html).not.toContain('65536');
  });

  it('leaves a picture given no size without one', () => {
    const html = renderToStaticMarkup(<DeviceImg src="/api/pages/p1/image" alt="" />);
    expect(html).not.toMatch(/width=|height=/);
  });
});
