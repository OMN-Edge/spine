import { describe, expect, it } from 'vitest';
import { documentByline, documentTitle } from './titles';

describe('a document of no listed kind', () => {
  it('is "Other" where its kind is named, as on its card, and "Document" only where a title is wanted and there is none', () => {
    expect(documentByline({ provider: 'Farmacia Exemplu', doc_type: 'other', doc_date: '2025-06-10' })).toBe('Farmacia Exemplu · Other · 2025-06-10');
    expect(documentTitle({ title: null, doc_type: 'other', provider: null })).toBe('Document');
  });
});
