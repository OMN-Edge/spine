import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * The card keeps the language it is written in: the page's when it has none yet. Without it a card's printed front took its four headings from
 * a language it did not have (English) and its other words from the screens' (Romanian), and a second language could be the first.
 */
describe('the emergency card page', () => {
  const page = readFileSync(new URL('./Emergency.tsx', import.meta.url), 'utf8');
  it('saves the card with its language, the page’s when it has none, and offers a second language other than it', () => {
    expect(page).toContain('const cardLanguage = card.language || screensIn(lang);');
    expect(page).toMatch(/const current = \(\): CardContent => \(\{\s*\.\.\.card, language: cardLanguage,/);
    expect(page).toContain('LANGUAGES.filter(l => l.code !== cardLanguage)');
  });

  it('lets the owner choose the card’s language among the screens’ four, starting from the account’s, and drops a second language that would be the same', () => {
    expect(page).toMatch(/ariaLabel=\{t\('Language of the card'\)\} value=\{cardLanguage\}/);
    expect(page).toContain("onChange={v => { set('language', v); if (second?.language === v) setSecond(null); }}");
    expect(page).toContain('options={LANGUAGES.filter(l => l.screens).map(');
  });
});
