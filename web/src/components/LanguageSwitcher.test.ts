import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { INTERFACE_LANGUAGES, SUPPORTED_LANGUAGES } from 'spine-core/languages';
import { deviceLanguage, languageRows, listSide, markedFirst, offersMore, opensOn } from './LanguageSwitcher';
import { readerLanguage } from '../pages/NewShareLink';

/**
 * The language list is wider than its button. Opened from the button's right edge, it runs off the screen where the button starts a row
 * at the screen's left (the phone menu, a share's page: the list was cut off and the languages could not be read), so it opens to the right there, by where the button is.
 */
const source = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

describe('the language list', () => {
  it('opens back from the button’s right edge where there is room for it, and forward from the left edge where the button starts a row at the left of a phone’s screen', () => {
    expect(listSide({ left: 900, right: 1032 })).toBe('left');
    expect(listSide({ left: 13, right: 131 })).toBe('right');
    expect(listSide({ left: 16, right: 148 })).toBe('right');
  });

  it('is not told which side by the place it is put in, which was wrong on the share page', () => {
    for (const file of ['../App.tsx', './PublicPage.tsx', '../pages/PublicShareView.tsx']) expect(source(file)).not.toContain('opens=');
  });
});

/**
 * A language is chosen from four, the ones the screens are written in, where there is nothing to translate. Where there are documents the
 * short list ends in a row that opens every language, and where the reader is someone a link was sent to, every language is there at once.
 */
describe('the languages a place offers', () => {
  it('are the four the screens are written in on the pages before an account and at sign-in, with no way to the rest', () => {
    expect(languageRows('short').map(l => l.code)).toEqual([...INTERFACE_LANGUAGES]);
    expect(opensOn('screens')).toBe('short');
    expect(offersMore('screens', 'short')).toBe(false);
    for (const file of ['./PublicPage.tsx', './AuthCard.tsx']) {
      expect(source(file)).toContain('<LanguageSwitcher list="screens" />');
      expect(source(file)).not.toMatch(/<LanguageSwitcher(?! list="screens")/);
    }
  });

  it('are the four and a row that opens every language where there are documents to translate', () => {
    expect(opensOn('more')).toBe('short');
    expect(offersMore('more', 'short')).toBe(true);
    expect(offersMore('more', 'long')).toBe(false);
    expect(languageRows('long').map(l => l.code).sort()).toEqual([...SUPPORTED_LANGUAGES].sort());
    for (const file of ['../App.tsx', './TopBarMenus.tsx']) expect(source(file)).toMatch(/<LanguageSwitcher \/>/);
  });

  it('are every language at once for someone a share link or a card was sent to', () => {
    expect(opensOn('all')).toBe('long');
    expect(offersMore('all', 'long')).toBe(false);
    // The share's list and its ways in (a link that does not open, approval), and the card's page.
    for (const file of ['../pages/PublicShareView.tsx', '../pages/CardView.tsx', './LinkUnavailable.tsx', './ShareApproval.tsx']) {
      expect(source(file)).toMatch(/<LanguageSwitcher list="all"/);
      expect(source(file)).not.toMatch(/<LanguageSwitcher(?! list="all")/);
    }
  });

  it('are found by a language’s own name or its English one, without accents, and by the mark of one the screens are not written in', () => {
    expect(languageRows('long', 'ital').map(l => l.code)).toEqual(['it']);
    expect(languageRows('long', 'romana').map(l => l.code)).toEqual(['ro']);
    expect(languageRows('long', 'german').map(l => l.code)).toEqual(['de']);
    const marked = languageRows('long', 'documents only', 'documents only');
    expect(marked.length).toBe(SUPPORTED_LANGUAGES.length - INTERFACE_LANGUAGES.length);
    expect(marked.some(l => l.screens)).toBe(false);
    expect(languageRows('long', 'zzzz')).toEqual([]);
  });

  it('is its own name and an arrow, not a field', () => {
    const switcher = source('./LanguageSwitcher.tsx');
    expect(switcher).toContain('aria-haspopup="listbox"');
    expect(switcher).not.toMatch(/<button[^>]*className=\{?TOP_BAR_CONTROL/);
  });
});

describe('the account\'s language', () => {
  it('is taken at load and on sign-in, and a choice is kept on the account except on a share link\'s page', () => {
    const app = source('../App.tsx');
    expect(app.match(/takeLanguage\(r\.language\)/g)).toHaveLength(2);
    expect(app).toContain("if (window.location.pathname.startsWith('/share/')) return;");
    expect(app).toContain('api.auth.setLanguage(language)');
  });

  it('is where a new share link starts, and what the sign-up sends', () => {
    expect(readerLanguage(undefined, 'ro')).toBe('ro');
    expect(readerLanguage({ language: 'it' }, 'ro')).toBe('it');
    expect(readerLanguage({ language: null }, 'ro')).toBe('');
    expect(source('../pages/Register.tsx')).toContain("params.get('ref') ?? undefined, lang, params.get('by') ?? undefined)");
  });
});

/** The list marks the device's own language and the documents', and puts them first, as a doctor abroad looks for theirs (the owner, 2026-12-05). */
describe('the languages a reader most likely wants', () => {
  it('reads the device\u2019s language from the browser, where the list has it', () => {
    expect(deviceLanguage('de-AT')).toBe('de');
    expect(deviceLanguage('RO')).toBe('ro');
    expect(deviceLanguage('xx-YY')).toBeNull();
    expect(deviceLanguage('')).toBeNull();
  });

  it('come first in the long list: the device\u2019s, then the documents\u2019, then the rest as they were', () => {
    const rows = ['de', 'en', 'es', 'fr', 'it', 'ro'].map(code => ({ code }));
    expect(markedFirst(rows, 'it', ['ro']).map(l => l.code)).toEqual(['it', 'ro', 'de', 'en', 'es', 'fr']);
    expect(markedFirst(rows, null, []).map(l => l.code)).toEqual(['de', 'en', 'es', 'fr', 'it', 'ro']);
    // A device in the documents' own language is one row, first.
    expect(markedFirst(rows, 'ro', ['ro']).map(l => l.code)[0]).toBe('ro');
  });
});
