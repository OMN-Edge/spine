import { describe, expect, it } from 'vitest';
import { inPractice } from './practice';

describe('the pages of a practice', () => {
  it('are /practice and what is under it, and nothing else that starts with the same letters', () => {
    expect(inPractice('/practice')).toBe(true);
    expect(inPractice('/practice/conversations')).toBe(true);
    expect(inPractice('/practices')).toBe(false);
    expect(inPractice('/')).toBe(false);
  });
});
