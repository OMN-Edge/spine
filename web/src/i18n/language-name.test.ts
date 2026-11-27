import { describe, expect, it } from 'vitest';
import { languageName } from './useTranslation';

describe('a language named in a sentence', () => {
  it('is named in the reader’s language, not in its own', () => {
    expect(languageName('ro', 'de')).toBe('Rumänisch');
    expect(languageName('de', 'en')).toBe('German');
  });

  it('is its own name in a list to choose from, and the code where nothing is known', () => {
    expect(languageName('ro')).toBe('Română');
    expect(languageName('xx')).toBe('XX');
  });
});

describe('a language in a list to choose from', () => {
  it('is its own name, with the screen’s name for it in brackets, and its own name alone where the screen is in it', async () => {
    const { languageChoice } = await import('./index');
    expect(languageChoice('ro')).toBe('Română (Romanian)');
    expect(languageChoice('ro', 'ro')).toBe('Română');
    expect(languageChoice('de', 'ro')).toBe('Deutsch (germană)');
    expect(languageChoice('en')).toBe('English');
    // Written down, not asked of the browser, whose language data can lack one (the render's Chrome had "Albanian" alone).
    const { OWN_LANGUAGE_NAMES } = await import('spine-core/languages');
    expect(OWN_LANGUAGE_NAMES.sq).toBe('Shqip');
    expect(languageChoice('sq')).toBe('Shqip (Albanian)');
  });
});
