import { describe, expect, it } from 'vitest';
import { KNOWN_FIELD_LABELS } from 'spine-core/llm/doc-types';
import { FIELD_NAMES, documentByline, documentTitle } from './titles';

describe('a document of no listed kind', () => {
  it('is "Other" where its kind is named, as on its card, and "Document" only where a title is wanted and there is none', () => {
    expect(documentByline({ provider: 'Farmacia Exemplu', doc_type: 'other', doc_date: '2025-06-10' })).toBe('Farmacia Exemplu · Other · 2025-06-10');
    expect(documentTitle({ title: null, doc_type: 'other', provider: null })).toBe('Document');
  });
});

describe('the names of fields', () => {
  it('are written for every field the reading of a document asks the model for, and for no other', () => {
    expect(Object.keys(FIELD_NAMES).sort()).toEqual([...KNOWN_FIELD_LABELS].sort());
  });
});
