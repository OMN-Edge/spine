import { describe, expect, it } from 'vitest';
import { fitting } from './ChoiceRow';

/** On a phone a row of choices keeps to its lines: the years to one, the types to two. What does not fit waits behind a button that takes one place. */
describe('how many choices a row shows', () => {
  it('is all of them when they take no more lines than the row has', () => {
    expect(fitting([0, 0, 0], 1)).toBeNull();
    expect(fitting([0, 0, 30, 30], 2)).toBeNull();
    expect(fitting([], 1)).toBeNull();
  });

  it('is one fewer than the lines hold, leaving a place for the button that says how many more', () => {
    // Years on one line: five fit, eight are there.
    expect(fitting([0, 0, 0, 0, 0, 30, 30, 30], 1)).toBe(4);
    // Types on two lines of three.
    expect(fitting([0, 0, 0, 30, 30, 30, 60], 2)).toBe(5);
  });

  it('is never none', () => {
    expect(fitting([0, 30, 60], 1)).toBe(1);
  });
});
