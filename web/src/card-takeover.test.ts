import { describe, expect, it } from 'vitest';
import { cardStillToTake, takeCardOver } from './card-takeover';

/** A card that could not be moved to the account that took the records over is asked for again, and said, until it has moved. */
describe('moving a taken-over person’s emergency card', () => {
  const store = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) }; };

  it('remembers nothing when the card moved', async () => {
    const storage = store();
    expect(await takeCardOver('ana', { takeOver: async () => undefined, storage })).toBe(true);
    expect(await cardStillToTake('ana', { takeOver: async () => { throw new Error('not asked'); }, storage })).toBe('moved');
  });

  it('remembers a card that did not move, asks again on its page, and forgets it once it has', async () => {
    const storage = store();
    const failing = { takeOver: async () => { throw new Error('the card could not be taken over'); }, storage };
    expect(await takeCardOver('ana', failing)).toBe(false);
    expect(await cardStillToTake('ana', failing)).toBe('waiting');
    // Another person's card is not asked for.
    expect(await cardStillToTake('ion', failing)).toBe('moved');
    let asked = 0;
    expect(await cardStillToTake('ana', { takeOver: async () => { asked++; }, storage })).toBe('moved');
    expect(asked).toBe(1);
    expect(await cardStillToTake('ana', failing)).toBe('moved');
  });
});
