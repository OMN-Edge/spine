import { describe, expect, it } from 'vitest';
import { fitScale, LOCK_DEFAULT, lockLines, lockStamp, madeOf } from './lock-picture';

/** The lock-screen picture's lines (T-58): each the owner's tick, the allergies and whom to call ticked to begin with. Invented card. */
const card = { allergies: ['Penicillin', 'Peanuts'], medications: ['Levothyroxine 75 µg'], conditions: [], blood_type: 'A+', contacts: [{ name: 'Mihai Exemplu', relation: 'brother', phone: '+40 700 555 0142' }] };
const labels = { allergies: 'Allergies', contact: 'Contact', medications: 'Medicines', conditions: 'Conditions', blood: 'Blood' };

describe('the lock-screen picture', () => {
  it('starts with the allergies and the first contact', () => {
    expect(lockLines(card, LOCK_DEFAULT, labels)).toEqual([
      { label: 'Allergies', value: 'Penicillin · Peanuts', alert: true },
      { label: 'Contact', value: 'Mihai Exemplu (brother)\n+40 700 555 0142', alert: false },
    ]);
  });

  it('shows what is ticked and leaves out a ticked line with nothing in it', () => {
    expect(lockLines(card, ['medications', 'conditions', 'blood'], labels).map(l => l.label)).toEqual(['Medicines', 'Blood']);
  });

  it('knows when the card has changed since the picture was made', () => {
    const before = lockStamp('Ana', lockLines(card, LOCK_DEFAULT, labels), 'https://x.example/share/a#k');
    expect(lockStamp('Ana', lockLines({ ...card, allergies: ['Penicillin'] }, LOCK_DEFAULT, labels), 'https://x.example/share/a#k')).not.toBe(before);
    expect(lockStamp('Ana', lockLines(card, LOCK_DEFAULT, labels), 'https://x.example/share/a#k')).toBe(before);
  });

  it('keeps none of the card in the browser: only a mark of four characters, also from what an earlier version kept (S-86)', () => {
    expect(lockStamp('Ana', lockLines(card, LOCK_DEFAULT, labels), 'https://x.example/share/a#k')).toMatch(/^[0-9a-f]{4}$/);
    const lines = lockLines(card, LOCK_DEFAULT, labels);
    const inClear = ['Ana', ...lines.map(l => l.value), ''].join('\u0001');
    expect(madeOf({ on: '2026-12-01', stamp: inClear })).toEqual({ on: '2026-12-01', stamp: lockStamp('Ana', lines, null) });
  });

  it('is set at its own size where it fits above the code, smaller where it does not, and never under half', () => {
    expect(fitScale(() => 500, 600)).toBe(1);
    const scale = fitScale(k => 800 * k, 600);
    expect(scale).toBeLessThanOrEqual(0.75);
    expect(scale).toBeGreaterThan(0.69);
    expect(fitScale(() => 5000, 600)).toBe(0.5);
  });
});
