import { describe, expect, it } from 'vitest';
import { oneOf } from '../one-of.js';
import { isSupportedLanguage } from '../languages.js';

describe('one of a list', () => {
  it('takes a string on the list and nothing else', () => {
    const isColour = oneOf(['red', 'green'] as const);
    expect(isColour('red')).toBe(true);
    for (const other of ['Red', 'blue', '', ' red', null, undefined, 1, ['red'], { red: true }]) expect(isColour(other), String(other)).toBe(false);
    // The languages' guards are built on it.
    expect(isSupportedLanguage('ro')).toBe(true);
    expect(isSupportedLanguage('xx')).toBe(false);
    expect(isSupportedLanguage(undefined)).toBe(false);
  });
});
