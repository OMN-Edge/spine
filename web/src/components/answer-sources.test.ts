import { describe, expect, it } from 'vitest';
import type { ChatSource } from '../api';
import { oneCitationEach } from './AnswerSources';

const source = (label: string, id: string) => ({ label, id, title: null, doc_date: null }) as unknown as ChatSource;

describe('the numbers in an answer', () => {
  it('shows citations side by side to one source once, and keeps two to different sources', () => {
    // "D1.results" is not a source of its own here, so it is the document's: the same number as "D1".
    const sources = [source('D1', 'a'), source('D2', 'b')];
    expect(oneCitationEach('TSH 4.8 [D1] [D1.results].', sources)).toBe('TSH 4.8 [D1].');
    expect(oneCitationEach('TSH 4.8 [D1][D1].', sources)).toBe('TSH 4.8 [D1].');
    expect(oneCitationEach('FT4 1.1 [D1.results][D2].', sources)).toBe('FT4 1.1 [D1.results] [D2].');
    expect(oneCitationEach('One [D1] and later [D1].', sources)).toBe('One [D1] and later [D1].');
  });
});
