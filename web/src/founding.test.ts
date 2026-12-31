import { describe, expect, it } from 'vitest';
import { foundingStage } from './founding';

/** The three things the founding offer says about its places (T-13). */
describe('the founding places', () => {
  it('say no number while fewer than a hundred are taken', () => {
    expect(foundingStage({ left: 500, total: 500 })).toBe('quiet');
    expect(foundingStage({ left: 478, total: 500 })).toBe('quiet');
    expect(foundingStage({ left: 401, total: 500 })).toBe('quiet');
  });

  it('say how many are taken from a hundred taken', () => {
    expect(foundingStage({ left: 400, total: 500 })).toBe('count');
    expect(foundingStage({ left: 350, total: 500 })).toBe('count');
    expect(foundingStage({ left: 101, total: 500 })).toBe('count');
  });

  it('say how many are left from a hundred left', () => {
    expect(foundingStage({ left: 100, total: 500 })).toBe('scarce');
    expect(foundingStage({ left: 80, total: 500 })).toBe('scarce');
    expect(foundingStage({ left: 1, total: 500 })).toBe('scarce');
  });
});
