import { describe, expect, it, vi } from 'vitest';

/** A small stand-in for React's hooks, so the hook runs with no DOM: state by call order, an effect run (and the last one cleaned up) when its inputs change. */
const h = vi.hoisted(() => {
  const rt = { slots: [] as any[], i: 0, effects: [] as Array<() => void> };
  const same = (a?: any[], b?: any[]) => !!a && !!b && a.length === b.length && a.every((x, i) => Object.is(x, b[i]));
  const slot = (make: () => any) => { const i = rt.i++; if (!(i in rt.slots)) rt.slots[i] = make(); return rt.slots[i]; };
  return {
    rt,
    hooks: {
      useState: (init: any) => { const s = slot(() => ({ v: typeof init === 'function' ? init() : init })); s.set ??= (n: any) => { s.v = typeof n === 'function' ? n(s.v) : n; }; return [s.v, s.set]; },
      useCallback: (f: any, d: any[]) => { const s = slot(() => ({})); if (!same(s.d, d)) { s.v = f; s.d = d; } return s.v; },
      useRef: (v: any) => slot(() => ({ current: v })),
      useEffect: (f: any, d?: any[]) => { const s = slot(() => ({})); if (!same(s.d, d)) { s.d = d; rt.effects.push(() => { s.cleanup?.(); s.cleanup = f(); }); } },
    },
  };
});
vi.mock('react', async o => ({ ...(await o<object>()), ...h.hooks }));

const { useLoad } = await import('./useLoad');

/** Draws the hook as a page would, with the filter given, and runs its effects. */
const draw = (filter: string, load: (filter: string) => Promise<string>, keep = false) => {
  h.rt.i = 0;
  const out = useLoad(() => load(filter), [filter], { keep });
  for (const run of h.rt.effects.splice(0)) run();
  return out;
};
const settle = () => new Promise(r => setTimeout(r, 0));

describe('a page’s load from what it is given', () => {
  it('shows the answer to the latest filter, never a slower answer to an earlier one landing after it (the timeline had no guard)', async () => {
    h.rt.slots = [];
    const answers: Record<string, (v: string) => void> = {};
    const load = (filter: string) => new Promise<string>(resolve => { answers[filter] = resolve; });
    draw('cardiology', load, true);
    draw('lungs', load, true);
    answers.lungs!('lungs list');
    await settle();
    answers.cardiology!('cardiology list');
    await settle();
    expect(draw('lungs', load, true).data).toBe('lungs list');
  });

  it('says it is loading, keeps the last answer on screen while the next comes where asked, and says it failed', async () => {
    h.rt.slots = [];
    let fail = false;
    const load = async (filter: string) => { if (fail) throw new Error('gone'); return `${filter} list`; };
    draw('a', load, true);
    expect(draw('a', load, true).loading).toBe(true);
    await settle();
    expect(draw('a', load, true)).toMatchObject({ data: 'a list', loading: false });
    draw('b', load, true);
    expect(draw('b', load, true)).toMatchObject({ data: 'a list', loading: true });
    await settle();
    fail = true;
    draw('c', load, true);
    await settle();
    const failed = draw('c', load, true);
    expect(failed.error).toBeInstanceOf(Error);
    expect(failed.loading).toBe(false);
  });

  it('empties what it showed while another test’s chart loads, where the page does not keep it', async () => {
    h.rt.slots = [];
    const load = async (name: string) => `${name} chart`;
    draw('tsh', load);
    await settle();
    expect(draw('tsh', load).data).toBe('tsh chart');
    draw('ft4', load);
    expect(draw('ft4', load).data).toBeUndefined();
  });
});
