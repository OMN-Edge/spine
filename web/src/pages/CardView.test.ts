import { describe, expect, it } from 'vitest';
import { normaliseCard } from 'spine-core/emergency';
import { cardHalves } from './CardView';

/** The card opens in its reader's language where it has one, and each half keeps its own notes (T-53). Invented card. */
const card = normaliseCard({
  name: 'Ana Exemplu', language: 'en', allergies: ['Penicillin (rash, swollen face)'], notes: 'Wears contact lenses.',
  second: { language: 'ro', allergies: ['Penicilină (erupție, umflarea feței)'], medications: [], conditions: [], notes: 'Poartă lentile de contact.' },
});
const order = (reader: string) => cardHalves(card, reader).map(h => [h.language, h.notes]);

describe('the card’s halves, for its reader', () => {
  it('puts first the half in the reader’s language, its notes with it', () => {
    expect(order('ro')).toEqual([['ro', 'Poartă lentile de contact.'], ['en', 'Wears contact lenses.']]);
  });

  it('puts the card as written first for a reader of its first language, or of neither', () => {
    expect(order('en')).toEqual([['en', 'Wears contact lenses.'], ['ro', 'Poartă lentile de contact.']]);
    expect(order('de')).toEqual([['en', 'Wears contact lenses.'], ['ro', 'Poartă lentile de contact.']]);
  });

  it('heads each half in its own language, and a card in one language is one half', () => {
    expect(cardHalves(card, 'ro').map(h => h.heading?.notes)).toEqual(['Notițe', 'Notes']);
    expect(cardHalves(normaliseCard({ name: 'x', language: 'en', allergies: ['a'] }), 'ro')).toHaveLength(1);
  });
});

describe('the age beside a birth date (T-55)', () => {
  it('is worked out from a whole date, on the day, and not from a year alone', async () => {
    const { ageOn } = await import('./CardView');
    expect(ageOn('1988-03-12', new Date('2026-11-26T12:00:00Z'))).toBe(38);
    expect(ageOn('1988-12-31', new Date('2026-11-26T12:00:00Z'))).toBe(37);
    expect(ageOn('1988', new Date('2026-11-26T12:00:00Z'))).toBeNull();
    expect(ageOn('not a date')).toBeNull();
  });
});
