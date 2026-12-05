import { describe, expect, it } from 'vitest';
import { keyedQueue } from '../keyed-queue.js';

const later = (ms: number) => new Promise(r => setTimeout(r, ms));

describe('one piece of work at a time for each key', () => {
  it('runs a key’s work in order, one after the other, and other keys alongside', async () => {
    const run = keyedQueue();
    const seen: string[] = [];
    const piece = (name: string, ms: number) => async () => { seen.push(`${name} starts`); await later(ms); seen.push(`${name} ends`); return name; };
    const results = await Promise.all([run('a', piece('a1', 20)), run('a', piece('a2', 1)), run('b', piece('b1', 5))]);
    expect(results).toEqual(['a1', 'a2', 'b1']);
    expect(seen.indexOf('a2 starts')).toBeGreaterThan(seen.indexOf('a1 ends'));
    expect(seen.indexOf('b1 starts')).toBeLessThan(seen.indexOf('a1 ends'));
  });

  it('answers a failure to its caller and goes on with the next piece', async () => {
    const run = keyedQueue();
    const failed = run('a', async () => { throw new Error('no'); });
    const next = run('a', async () => 'yes');
    await expect(failed).rejects.toThrow('no');
    await expect(next).resolves.toBe('yes');
  });
});
