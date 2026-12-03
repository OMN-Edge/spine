import { expect, it } from 'vitest';
import { describeLive } from './support/live.js';
import { translateCardWords } from 'spine-core/translation.js';
import { OWNER_ID, startWorld } from './support/world.js';

/**
 * The emergency card's words in a second language, asked of the real model: the allergies, conditions, medicines and notes of a card written in Romanian come back in English,
 * one line for each line given, and not left out. A line the app judges unsound is dropped and the owner sees an empty box, so what has to hold is that the model's answer survives that.
 */
describeLive('the emergency card in a second language', () => {
  it('gives back every line of a Romanian card in English', async () => {
    await startWorld();
    const done = await translateCardWords(
      OWNER_ID,
      { allergies: ['penicilină', 'alune'], conditions: ['hipotiroidism', 'diabet zaharat tip 2'], medications: ['Levotiroxină 50 µg dimineața', 'Metformin 1000 mg de două ori pe zi'], notes: 'Port stimulator cardiac. Nu administrați AINS.' },
      'en',
    );
    expect(done).not.toBeNull();
    expect(done).not.toBe('off');
    const card = done as Exclude<typeof done, null | 'off'>;
    console.log('card translation:', JSON.stringify(card));
    expect(card.missing).toBe(0);
    expect(card.allergies).toHaveLength(2);
    expect(card.conditions).toHaveLength(2);
    expect(card.medications).toHaveLength(2);
    expect(card.notes).not.toBe('');
    // The doses and the drug names are kept as they are.
    expect(card.medications.join(' ')).toMatch(/50\s?µg/);
    expect(card.medications.join(' ')).toMatch(/1000\s?mg/);
    // A medicine's name is left as the owner wrote it, in its own spelling: a helper reads the box, a pharmacist the name (T-70).
    expect(card.medications[0]).toContain('Levotiroxină');
    expect(card.medications[1]).toContain('Metformin');
    // An allergy named alone is translated: the helper reads it in their language.
    expect(card.allergies[0]).toMatch(/^penicillin$/i);
  });
});
