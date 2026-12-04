import { describe, expect, it } from 'vitest';
import { askAgain, namesListed } from './useListTitles';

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

describe('what a list shows of specialties, by which their names are asked for again', () => {
  it('changes when a specialty the list did not have appears, and not when another document of one it has does', () => {
    const before = namesListed([{ specialty: 'Cardiologie' }, { specialty: null }]);
    expect(namesListed([{ specialty: 'Cardiologie' }, { specialty: ' Cardiologie ' }, {}])).toBe(before);
    expect(namesListed([{ specialty: 'Cardiologie' }, { specialty: 'Urologie' }])).not.toBe(before);
    expect(namesListed([])).toBe('');
  });
});
