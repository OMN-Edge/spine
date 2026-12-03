import { describe, expect, it } from 'vitest';
import type { ChatSource } from '../api';
import { alsoRead, numbered, numberOf, oneCitationEach } from './AnswerSources';

const source = (label: string, id: string) => ({ label, id, title: null, doc_date: null }) as unknown as ChatSource;

describe('the numbers in an answer', () => {
  it('shows citations side by side to one source once, and keeps two to different sources', () => {
    // "D1.results" is not a source of its own here, so it is the document's: the same number as "D1".
    const sources = [source('D1', 'a'), source('D2', 'b')];
    expect(oneCitationEach('TSH 4.8 [D1] [D1.results].', sources)).toBe('TSH 4.8 [D1].');
    expect(oneCitationEach('TSH 4.8 [D1][D1].', sources)).toBe('TSH 4.8 [D1].');
    expect(oneCitationEach('FT4 1.1 [D1.results][D2].', sources)).toBe('FT4 1.1 [D1.results] [D2].');
    expect(oneCitationEach('One [D1] and later [D1].', sources)).toBe('One [D1] and later [D1].');
    expect(oneCitationEach('pain [D1], [D1].', sources)).toBe('pain [D1].');
    expect(oneCitationEach('both [D1], [D2].', sources)).toBe('both [D1] [D2].');
  });

  it('gives a paper one number, whatever parts of it are cited, and lists only the papers the answer cites', () => {
    const part = (label: string, id: string, section?: string) => ({ ...source(label, id), section }) as ChatSource;
    const sources = [part('D1', 'a'), part('D1.results', 'a', 'results'), part('D2.summary', 'b', 'summary'), part('D3', 'c')];
    const papers = numbered('TSH 4.8 [D1.results], earlier 2.1 [D2.summary]; the letter [D1].', sources);
    expect(papers.map(p => p.id)).toEqual(['a', 'b']);
    expect(papers[0].section).toBeUndefined(); // two parts of one paper: named as the paper
    expect(papers[1].section).toBe('summary');
    expect(numberOf(papers, sources[0])).toBe(1);
    expect(numberOf(papers, sources[1])).toBe(1);
    // An answer that cites nothing lists what it was given.
    expect(numbered('No citation.', sources).map(p => p.id)).toEqual(['a', 'b', 'c']);
  });

  it('lists every paper the assistant was given and the answer does not cite under "Also read", once each', () => {
    const read = (label: string, id: string) => ({ ...source(label, id), read: true }) as ChatSource;
    const sources = [source('D1', 'a'), read('D2', 'b'), read('D3', 'c'), read('D1', 'a')];
    expect(numbered('TSH 4.8 [D1].', sources).map(p => p.id)).toEqual(['a']);
    expect(alsoRead('TSH 4.8 [D1].', sources).map(p => p.id)).toEqual(['b', 'c']);
    // Nothing cited: every paper is numbered, so none is left to list apart.
    expect(alsoRead('No citation.', sources)).toEqual([]);
  });
});
