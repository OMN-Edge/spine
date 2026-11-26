import { describe, expect, it } from 'vitest';
import { LOCK_DEFAULT, lockLines, lockStamp } from './lock-picture';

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
});
