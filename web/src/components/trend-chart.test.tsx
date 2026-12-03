import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import type { TrendPoint } from '../api';
import TrendChart from './TrendChart';

const point = (id: string, taken_on: string, value_num: number, flag: TrendPoint['flag']): TrendPoint => ({
  id, document_id: `doc-${id}`, document_title: null, taken_on, name: 'TSH', value_text: String(value_num), value_num, unit: 'mUI/L',
  ref_low: 0.4, ref_high: 4, flag, charted: true, repeat: false,
});

describe('the chart of a value', () => {
  it('draws a high value as a triangle up, a low one as a triangle down and one in range as a dot, so the shape says it and not the colour alone', () => {
    const html = renderToStaticMarkup(<MemoryRouter><TrendChart unit="mUI/L" points={[point('a', '2025-02-17', 9.8, 'high'), point('b', '2025-06-02', 0.2, 'low'), point('c', '2025-11-24', 2.3, 'normal'), point('d', '2025-12-15', 2.1, null)]} /></MemoryRouter>);
    const marks = [...html.matchAll(/<(path|circle) ([^>]*)>/g)].map(([, tag, attrs]) => {
      if (tag === 'circle') return 'dot';
      const ys = [...attrs.matchAll(/[ML]([\d.]+),([\d.]+)/g)].map(m => Number(m[2]));
      return ys[0] < ys[1] ? 'up' : 'down'; // the tip is the first corner: above the base for a high value
    });
    expect(marks).toEqual(['up', 'down', 'dot', 'dot']);
  });
});
