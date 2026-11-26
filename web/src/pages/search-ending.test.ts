import { describe, expect, it } from 'vitest';
import { endingCut, fromTheWord } from './Search';

describe('a search that finds nothing tries the start of its words', () => {
  it('cuts each word of six letters or more by one letter, then two, and leaves short words', () => {
    expect(endingCut('pneumonie', 1)).toBe('pneumoni');
    expect(endingCut('pneumonie', 2)).toBe('pneumon');
    expect(endingCut('rețete tiroidei', 1)).toBe('rețet tiroide');
    expect(endingCut('TSH ficat', 1)).toBe('TSH ficat');
  });
});

describe('the line a word was found on', () => {
  it('starts at most four words before the word, so a phone shows the word', () => {
    expect(fromTheWord('Pacient: Ana Exemplu Data nasterii 12.03.1988 Analiza Rezultat Tirotropina (\u0001TSH\u0002) 2,40')).toBe('…Analiza Rezultat Tirotropina (\u0001TSH\u0002) 2,40');
    expect(fromTheWord('Total \u0001cholesterol\u0002 212 mg/dL')).toBe('Total \u0001cholesterol\u0002 212 mg/dL');
    expect(fromTheWord('no mark here')).toBe('no mark here');
  });
});
