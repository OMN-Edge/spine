import { describe, it, expect } from 'vitest';
import { limiter, mapLimit, perUserDebounce } from '../concurrency.js';
import { fuseByRank, LINK_WEIGHTS, relatednessScore, RELATED_WEIGHTS } from '../similarity/scoring.js';

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** Tracks how many of its calls are running at once. */
function gauge() {
  let now = 0;
  let peak = 0;
  return {
    peak: () => peak,
    async run<T>(work: () => Promise<T>): Promise<T> {
      now += 1; peak = Math.max(peak, now);
      try { return await work(); } finally { now -= 1; }
    },
  };
}

describe('mapLimit', () => {
  it('never has more than `limit` calls in flight, and does use the limit', async () => {
    const g = gauge();
    await mapLimit(Array.from({ length: 20 }, (_, i) => i), 4, i => g.run(() => sleep(5 + (i % 3))));
    expect(g.peak()).toBe(4);
  });

  it('returns results in the order of the items, whatever order they finish in', async () => {
    const out = await mapLimit([30, 5, 20, 1], 4, async ms => { await sleep(ms); return ms; });
    expect(out).toEqual([30, 5, 20, 1]);
  });

  it('starts items in order, so mocks and logs see them in order', async () => {
    const started: number[] = [];
    await mapLimit([0, 1, 2, 3, 4, 5], 3, async i => { started.push(i); await sleep(2); });
    expect(started).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it('with a limit of 1 is a plain sequential loop', async () => {
    const g = gauge();
    const order: number[] = [];
    await mapLimit([1, 2, 3], 1, i => g.run(async () => { order.push(i); await sleep(2); }));
    expect(g.peak()).toBe(1);
    expect(order).toEqual([1, 2, 3]);
  });

  it('throws the first error and starts nothing new after it', async () => {
    const started: number[] = [];
    await expect(mapLimit(Array.from({ length: 10 }, (_, i) => i), 2, async i => {
      started.push(i);
      await sleep(5);
      if (i === 1) throw new Error('page 1 failed');
      return i;
    })).rejects.toThrow('page 1 failed');
    // Two were in flight when it failed (0 and 1), and 2 and 3 may have been picked up as 0 finished; no more.
    expect(started.length).toBeLessThanOrEqual(4);
    expect(started).not.toContain(9);
  });

  it('copes with no items, and with a limit larger than the items', async () => {
    expect(await mapLimit([], 4, async () => 1)).toEqual([]);
    expect(await mapLimit([1, 2], 50, async i => i * 2)).toEqual([2, 4]);
  });

  it('treats a limit below 1 as 1 instead of doing nothing', async () => {
    expect(await mapLimit([1, 2, 3], 0, async i => i)).toEqual([1, 2, 3]);
  });
});

describe('limiter', () => {
  it('keeps at most `limit` calls running, however many are queued', async () => {
    const g = gauge();
    const run = limiter(2);
    await Promise.all(Array.from({ length: 12 }, () => run(() => g.run(() => sleep(4)))));
    expect(g.peak()).toBe(2);
  });

  it('serialises with a limit of 1, in the order asked', async () => {
    const run = limiter(1);
    const order: number[] = [];
    await Promise.all([3, 1, 2].map(n => run(async () => { order.push(n); await sleep(2); })));
    expect(order).toEqual([3, 1, 2]);
  });

  it('frees its slot when a call fails, so one failure does not block the queue', async () => {
    const run = limiter(1);
    const results = await Promise.allSettled([
      run(async () => { throw new Error('boom'); }),
      run(async () => 'next'),
    ]);
    expect(results.map(r => r.status)).toEqual(['rejected', 'fulfilled']);
  });
});

describe('perUserDebounce', () => {
  it('is idle again, and settles, after a timer that fires once its run has already taken what was asked', async () => {
    // Asked again during a run, which takes it before that ask's timer fires: the timer then finds nothing waiting. Its run ended before
    // it was recorded, so it stayed recorded: busy for ever, and a settle that spun on it at full CPU (the real-model linking flow hung).
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const work = perUserDebounce<string>(async (_user, items) => { if (items.includes('a')) await gate; }, 0, () => undefined);
    work.schedule('u', ['a']);
    await sleep(5); // its run has started, and waits at the gate
    work.schedule('u', ['b'], 30);
    release(); // the run takes 'b' as soon as 'a' is done, before its timer
    await sleep(60); // the timer has fired, with nothing waiting
    expect(work.isRunning('u')).toBe(false);
    const settled = await Promise.race([work.settle('u').then(() => 'settled'), sleep(200).then(() => 'stuck')]);
    expect(settled).toBe('settled');
  });

  it('runs once for many asks, with every item once, and one run of a person at a time', async () => {
    const runs: string[][] = [];
    let active = 0; let peak = 0;
    const work = perUserDebounce<string>(async (_user, items) => { active++; peak = Math.max(peak, active); runs.push(items); await sleep(10); active--; }, 5, () => undefined);
    work.schedule('u', ['a', 'b']);
    work.schedule('u', ['b', 'c']);
    expect(work.isRunning('u')).toBe(true);
    await sleep(12); // the first run is under way
    work.schedule('u', ['d'], 0);
    await work.settle('u');
    expect(runs).toEqual([['a', 'b', 'c'], ['d']]);
    expect(peak).toBe(1);
    expect(work.isRunning('u')).toBe(false);
  });

  it('gives a failed run to its handler, and the next ask runs again', async () => {
    const failed: unknown[] = [];
    let n = 0;
    const work = perUserDebounce(async () => { n++; if (n === 1) throw new Error('boom'); }, 60_000, err => failed.push(err));
    work.schedule('u');
    await work.settle('u');
    work.schedule('u');
    await work.settle('u');
    expect(n).toBe(2);
    expect(failed).toHaveLength(1);
  });
});

describe('scoring', () => {
  it('fuses ranked lists by reciprocal rank, an id two lists find above one only one finds', () => {
    const fused = fuseByRank([['a', 'b'], ['b', 'c']]);
    expect([...fused.keys()]).toEqual(['a', 'b', 'c']);
    expect(fused.get('b')).toBe(1 / 61 + 1 / 60);
    expect(fused.get('a')).toBe(1 / 60);
  });

  it('weighs a shared tag as each caller did: 0.3 for related documents, 0.2 for links, and a provider only for related documents', () => {
    const s = { document_id: 'x', shared_tests: ['a', 'b', 'c', 'd'], shared_doctors: ['d'], shared_tags: ['t'], same_provider: true };
    expect(relatednessScore(s, RELATED_WEIGHTS)).toBe(3 + 0.8 + 0.3 + 0.3);
    expect(relatednessScore(s, LINK_WEIGHTS)).toBe(3 + 0.8 + 0.2);
  });
});
