import { describe, expect, it } from 'vitest';
import { blocksOf } from '../markdown-blocks';

/** An answer's lines into blocks: a line of dashes between its parts is a rule, never printed (T-67). */
describe('an answer’s blocks', () => {
  it('makes a line of dashes, stars or underscores a rule, and drops one at either end', () => {
    expect(blocksOf('---\nFirst part.\n\n---\n\nSecond part.\n***\n')).toEqual([{ kind: 'p', text: 'First part.' }, { kind: 'hr' }, { kind: 'p', text: 'Second part.' }]);
  });

  it('keeps a list item that starts with a dash, and a dash inside a sentence', () => {
    expect(blocksOf('- TSH 2.40\n- FT4 1.29\nA range of 0.27 - 4.2.')).toEqual([{ kind: 'ul', items: [{ text: 'TSH 2.40', indent: 0 }, { text: 'FT4 1.29', indent: 0 }] }, { kind: 'p', text: 'A range of 0.27 - 4.2.' }]);
  });
});
