import { describe, expect, it } from 'vitest';
import { scrollTarget } from './SharedChat';

/** An answer on a share is read from its first line: it arrived scrolled to its last ones (T-67). */
describe('where the share’s assistant scrolls', () => {
  it('to the start of an answer that has come', () => {
    expect(scrollTarget([{ role: 'user' }, { role: 'assistant' }], false)).toBe('answer');
  });

  it('to the end while one is on its way, after a question, and for a note that is not an answer', () => {
    expect(scrollTarget([{ role: 'user' }], true)).toBe('end');
    expect(scrollTarget([{ role: 'user' }, { role: 'assistant', note: 'failed' }], false)).toBe('end');
    expect(scrollTarget([], false)).toBe('end');
  });
});
