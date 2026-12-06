import { afterEach, describe, expect, it, vi } from 'vitest';

/** A small stand-in for React's hooks, so the hook runs with no DOM: state by call order, an effect run when its inputs change. */
const h = vi.hoisted(() => {
  const rt = { slots: [] as any[], i: 0, effects: [] as Array<() => void> };
  const same = (a?: any[], b?: any[]) => !!a && !!b && a.length === b.length && a.every((x, i) => Object.is(x, b[i]));
  const slot = (make: () => any) => { const i = rt.i++; if (!(i in rt.slots)) rt.slots[i] = make(); return rt.slots[i]; };
  return {
    rt,
    hooks: {
      useState: (init: any) => { const s = slot(() => ({ v: typeof init === 'function' ? init() : init })); s.set ??= (n: any) => { s.v = typeof n === 'function' ? n(s.v) : n; }; return [s.v, s.set]; },
      useCallback: (f: any, d: any[]) => { const s = slot(() => ({})); if (!same(s.d, d)) { s.v = f; s.d = d; } return s.v; },
      useEffect: (f: any, d?: any[]) => { const s = slot(() => ({})); if (!same(s.d, d)) { s.d = d; rt.effects.push(f); } },
    },
  };
});
vi.mock('react', async o => ({ ...(await o<object>()), ...h.hooks }));

const { useRegroupPending } = await import('./useRegroupPending');

const draw = (id: string) => {
  h.rt.i = 0;
  const out = useRegroupPending(id, false);
  for (const run of h.rt.effects.splice(0)) run();
  return out;
};

describe('the documents of an upload waiting to be read again', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('are each upload’s own: going from one upload’s page to another’s reads the other’s, and never writes the first’s list under the second’s key', () => {
    const kept = new Map<string, string>([['spine.regroup.a', '["d1","d2"]'], ['spine.regroup.b', '["d9"]']]);
    vi.stubGlobal('sessionStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v) });
    h.rt.slots = [];
    expect(draw('a').pending).toEqual(['d1', 'd2']);
    expect(draw('b').pending).toEqual(['d9']);
    draw('b');
    expect(kept.get('spine.regroup.b')).toBe('["d9"]');
    expect(kept.get('spine.regroup.a')).toBe('["d1","d2"]');
    // A change on the second upload's page is the second's.
    draw('b').track(prev => [...prev, 'd10']);
    draw('b');
    expect(kept.get('spine.regroup.b')).toBe('["d9","d10"]');
    expect(kept.get('spine.regroup.a')).toBe('["d1","d2"]');
  });
});
