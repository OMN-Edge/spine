import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import type { Document } from '../api';
import DocumentCard from './DocumentCard';

const doc = (over: Partial<Document>) => ({ id: 'd1', source_file_id: 'f', page_start: 1, page_end: 1, title: 'Lipid profile', doc_date: '2026-03-12', provider: 'Lab', doc_type: 'lab_result', ai_summary: 'Total cholesterol.', user_notes: null, reviewed: false, language: 'en', to_check: 0, ...over }) as unknown as Document;
const draw = (d: Document) => renderToStaticMarkup(<MemoryRouter><DocumentCard doc={d} to="/documents/d1" owner /></MemoryRouter>);

describe('a card on the timeline', () => {
  it('wears no mark for a document nobody has looked at yet, only for what Spine itself doubts', () => {
    expect(draw(doc({}))).not.toContain('Unreviewed');
    expect(draw(doc({ to_check: 2 }))).toContain('2 values to check');
  });
});
