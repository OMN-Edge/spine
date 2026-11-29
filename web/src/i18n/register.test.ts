import { describe, expect, it } from 'vitest';
import de from './de.json';

/** The screens address the reader as "Sie" in German (docs/design.md); one card in "du" beside the rest reads as two voices (T-99). */
describe('the German register', () => {
  it('never addresses the reader as du', () => {
    const informal = Object.entries(de as Record<string, string>).filter(([, v]) => /\b(du|dein|deine|deinen|deinem|deiner|dir|dich)\b/.test(v)).map(([k]) => k);
    expect(informal).toEqual([]);
  });
});
