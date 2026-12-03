import { describe, expect, it } from 'vitest';

/** The card's boxes are as tall as what they hold (the stage 6 render: the second language's boxes cut their last line). */
describe('a box on the card', () => {
  it('has a line for each entry and more for one that wraps, at least three', async () => {
    Object.assign(globalThis, { document: { documentElement: { getAttribute: () => null } }, window: { matchMedia: () => ({ matches: false }), location: { search: '' } } });
    const { rowsFor } = await import('./Emergency');
    expect(rowsFor('')).toBe(3);
    expect(rowsFor('Penicillina (eruzione cutanea, gonfiore del viso)\nArachidi')).toBe(3);
    expect(rowsFor('Levothyroxine 75 microgrammi, ogni mattina\nInalatore di Salbutamolo, al bisogno\nOmeprazolo 20 mg\nVitamina D3 2000 UI')).toBe(5);
  });
});
