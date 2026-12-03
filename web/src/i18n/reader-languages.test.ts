import { describe, expect, it } from 'vitest';
import { loadReaderLanguage, readerBrowserLanguage, readerScreensIn, screensIn } from './index';

/** A share's reader's pages are written in Italian and Spanish too; the owner's screens stay in four (T-64). */
describe('the reader’s languages', () => {
  it('are used on a reader’s page once their file has loaded, and never on the owner’s screens', async () => {
    expect(screensIn('it')).toBe('en');
    expect(readerScreensIn('es')).toBe('en'); // not loaded yet: English, as before
    expect(await loadReaderLanguage('es')).toBe(true);
    expect(readerScreensIn('es')).toBe('es');
    expect(screensIn('es')).toBe('en');
  });

  it('leave every other language as it was', async () => {
    expect(readerScreensIn('ro')).toBe('ro');
    expect(await loadReaderLanguage('pl')).toBe(false);
    expect(readerScreensIn('pl')).toBe('en');
  });

  it('start from an Italian or Spanish browser on a reader’s page', () => {
    expect(readerBrowserLanguage('it-IT')).toBe('it');
    expect(readerBrowserLanguage('es')).toBe('es');
    expect(readerBrowserLanguage('pl-PL')).toBeNull();
    expect(readerBrowserLanguage(undefined)).toBeNull();
  });
});
