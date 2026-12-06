import { describe, it, expect, afterEach, vi } from 'vitest';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { FixedWindows, windowLimiter } from '../rate-limit.js';

/** SECURITY.md S-53: the limiter that keys on an address or a user dropped expired keys by walking the whole map on every request. */
const req = (key: string) => ({ key, ip: '10.0.0.1', log: { warn: () => undefined } }) as unknown as FastifyRequest & { key: string };
const reply = () => { const r = { code: 0, status(c: number) { r.code = c; return r; }, send() { return r; } }; return r as unknown as FastifyReply & { code: number }; };
const limiter = (max: number, windowMs: number) => windowLimiter({ max, windowMs }, r => (r as unknown as { key: string }).key, 'too many requests, try again later', 'test limiter');

afterEach(() => vi.useRealTimers());

describe('the per-key window limiter', () => {
  it('allows up to the maximum in a window, refuses the next, and starts again when the window has passed', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(1_000_000);
    const enforce = limiter(2, 60_000);
    const codes: number[] = [];
    for (let i = 0; i < 3; i++) { const r = reply(); await enforce(req('a'), r); codes.push(r.code); }
    expect(codes).toEqual([0, 0, 429]);
    vi.setSystemTime(1_000_000 + 60_000);
    const r = reply();
    await enforce(req('a'), r);
    expect(r.code).toBe(0);
  });

  it('keeps windows that are running, drops those that ended, and holds no more than its most', () => {
    const windows = new FixedWindows(() => ({ n: 0 }), 2);
    const hit = (key: string, at: number) => { const w = windows.current(key, at, 1000); w.n += 1; windows.keep(key, w); return w.n; };
    expect([hit('a', 0), hit('a', 10), hit('b', 20)]).toEqual([1, 2, 1]);
    // A third key past the most of two ends the oldest window early.
    expect(hit('c', 30)).toBe(1);
    expect(hit('a', 40)).toBe(1);
    // A window that ended is a new one.
    expect(hit('c', 1031)).toBe(1);
  });

  it('names itself in the line it logs on a refusal, as the limiter counted in the database does', async () => {
    const lines: Array<Record<string, unknown>> = [];
    const logged = { key: 'a', ip: '10.0.0.1', log: { warn: (detail: Record<string, unknown>) => { lines.push(detail); } } } as unknown as FastifyRequest;
    const enforce = limiter(1, 60_000);
    await enforce(logged, reply());
    await enforce(logged, reply());
    expect(lines).toEqual([expect.objectContaining({ limiter: 'test limiter' })]);
  });

  it('does not let keys that have not expired go, and lets the ones that have', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(1_000_000);
    const enforce = limiter(1, 60_000);
    await enforce(req('old'), reply());
    vi.setSystemTime(1_030_000);
    await enforce(req('newer'), reply());
    vi.setSystemTime(1_061_000); // old's window is over, newer's is not
    const [a, b] = [reply(), reply()];
    await enforce(req('old'), a);
    await enforce(req('newer'), b);
    expect([a.code, b.code]).toEqual([0, 429]);
  });

  it('does not make a request slow however many keys are in the window', async () => {
    const enforce = limiter(1000, 3_600_000);
    for (let i = 0; i < 120_000; i++) await enforce(req(`address-${i}`), reply());
    const started = performance.now();
    for (let i = 0; i < 2000; i++) await enforce(req(`address-${i % 100}`), reply());
    // A walk of every key on each of these would be a hundred million steps or more.
    expect(performance.now() - started).toBeLessThan(500);
  }, 60_000);
});
