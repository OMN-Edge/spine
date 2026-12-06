import { describe, expect, it, vi } from 'vitest';

/** A small stand-in for React's hooks, so the hook runs with no DOM: state by call order. */
const h = vi.hoisted(() => {
  const rt = { slots: [] as any[], i: 0 };
  const slot = (make: () => any) => { const i = rt.i++; if (!(i in rt.slots)) rt.slots[i] = make(); return rt.slots[i]; };
  return {
    rt,
    hooks: {
      useState: (init: any) => { const s = slot(() => ({ v: typeof init === 'function' ? init() : init })); s.set ??= (n: any) => { s.v = typeof n === 'function' ? n(s.v) : n; }; return [s.v, s.set]; },
      useRef: (v: any) => slot(() => ({ current: v })),
    },
  };
});
vi.mock('react', async o => ({ ...(await o<object>()), ...h.hooks }));

const { useRowKeys } = await import('./useRowKeys');
const draw = (count: number) => { h.rt.i = 0; return useRowKeys(count); };

describe('the keys of rows that can be removed (the card’s official details)', () => {
  it('stay with their rows: removing the second leaves the third its own key, where a row’s place gave the third the second’s', () => {
    h.rt.slots = [];
    const [a, b, c] = draw(3).keys;
    draw(3).removed(1);
    expect(draw(2).keys).toEqual([a, c]);
    expect(b).not.toBe(c);
  });

  it('give a new row a key no row had, and rows that came loaded keys of their own', () => {
    h.rt.slots = [];
    expect(draw(0).keys).toEqual([]);
    const loaded = draw(2).keys;
    expect(new Set(loaded).size).toBe(2);
    draw(2).added();
    const after = draw(3).keys;
    expect(after.slice(0, 2)).toEqual(loaded);
    expect(loaded).not.toContain(after[2]);
  });
});
