import { describe, expect, it } from 'vitest';
import { askAgain } from './useListTitles';

describe('a list asking again for titles still being translated', () => {
  it('goes on while each round brings some, so a long queue is translated to its end, and stops after eight rounds that bring none', () => {
    let idle = 0;
    for (let round = 0; round < 30; round++) idle = askAgain(true, idle, true) ?? -1;
    expect(idle).toBe(0);
    const rounds: (number | null)[] = [];
    for (let n: number | null = 0; n !== null; ) { n = askAgain(true, n, false); rounds.push(n); }
    expect(rounds).toEqual([1, 2, 3, 4, 5, 6, 7, 8, null]);
    expect(askAgain(false, 0, true)).toBeNull();
  });
});
