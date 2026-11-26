import { describe, expect, it } from 'vitest';
import { ASK_AGAIN_MS, asksAgain } from './ShareLinks';

/** Someone asking to open a link appears on the open Share page without leaving it (T-61): the review waited 45 s twice and saw nothing. */
describe('the Share page asking who is waiting', () => {
  const now = new Date('2026-11-26T12:00:00Z');
  const link = (over: Partial<{ require_approval: boolean; revoked: boolean; expires_at: string }> = {}) => ({ require_approval: true, revoked: false, expires_at: '2026-12-03T12:00:00Z', ...over });

  it('asks again, every few seconds, while a live link needs approval', () => {
    expect(asksAgain([link({ require_approval: false }), link()], now)).toBe(true);
    expect(ASK_AGAIN_MS).toBeLessThanOrEqual(10_000);
  });

  it('does not when no live link could have anyone asking', () => {
    expect(asksAgain([], now)).toBe(false);
    expect(asksAgain([link({ require_approval: false })], now)).toBe(false);
    expect(asksAgain([link({ revoked: true }), link({ expires_at: '2026-11-25T12:00:00Z' })], now)).toBe(false);
  });
});
