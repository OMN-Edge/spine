import { describe, expect, it } from 'vitest';
import { normaliseCard } from 'spine-core/emergency';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CardBody, cardHalves } from './CardView';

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

describe('the preview of the card before it is turned on', () => {
  it('is the card as whoever opens its address reads it, not the plain text the offline code holds (the owner saw the offline text there)', () => {
    const preview = renderToStaticMarkup(<CardBody card={card} heading="h3" />);
    expect(preview).toContain('<h3');
    expect(preview).toContain('Ana Exemplu');
    expect(preview).toContain('Penicillin (rash, swollen face)');
    expect(preview).toContain('Emergency card');
    const page = readFileSync(join(__dirname, 'Emergency.tsx'), 'utf8');
    expect(page).toMatch(/function CardPreview[\s\S]*<CardBody card=\{card\}/);
    expect(page).not.toContain('cardText(');
  });
});
