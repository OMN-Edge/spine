import { describe, expect, it } from 'vitest';
import { flagWords, rangeWords } from '../chat/screen.js';

describe('where a value stands, as the assistant is told it', () => {
  it('is a phrase about the printed range, not a bare "high" or "low" the answer would quote in English', () => {
    expect(flagWords('high')).toBe(' (above the printed range)');
    expect(flagWords('low')).toBe(' (below the printed range)');
    expect(flagWords('normal')).toBe(' (within the printed range)');
    expect(flagWords(null)).toBe('');
  });

  it('never speaks of a printed range a paper does not print: a value marked high with no range is said to be marked so', () => {
    expect(rangeWords({ ref_low: null, ref_high: null, flag: 'high' })).toBe(' (marked above normal on the paper, which prints no range for it)');
    expect(rangeWords({ ref_low: 12, ref_high: 15.5, flag: 'low' })).toBe(' (reference 12–15.5) (below the printed range)');
    expect(rangeWords({ ref_low: null, ref_high: 5, flag: 'high' })).toBe(' (reference < 5) (above the printed range)');
    expect(rangeWords({ ref_low: null, ref_high: null, flag: null })).toBe('');
  });
});
