import { describe, expect, it } from 'vitest';
import { previewOf, suggestionsOf } from './regroup-preview';
import type { RegroupPlanView, UploadDocument, UploadLayout } from './api';

/** The suggested grouping drawn before it is applied: six pages cut into six documents, two letters mixed among them. */
const page = (n: number) => ({ id: `p${n}`, page_number: n, image_width: 10, image_height: 14, extraction_source: null, hidden: false, source_page: n, rotation: 0 });
const doc = (n: number): UploadDocument => ({ id: `d${n}`, title: null, doc_type: null, doc_date: null, provider: null, page_start: n, page_end: n, reviewed: false });
const layout: Pick<UploadLayout, 'pages' | 'documents'> = { pages: [1, 2, 3, 4, 5, 6].map(page), documents: [1, 2, 3, 4, 5, 6].map(doc) };
const group = (ids: string[], status: 'validated' | 'uncertain' | 'unchecked'): RegroupPlanView['groups'][number] =>
  ({ page_ids: ids, page_numbers: ids.map(i => Number(i.slice(1))), status, confidence: status === 'validated' ? 0.95 : 0.5, title: null, reason: '', from_documents: [] });
const plan: RegroupPlanView = { created_at: '', pages_considered: 6, pages_unreadable: 0, unchanged_groups: 0, model_calls: 2, groups: [group(['p5', 'p2'], 'validated'), group(['p3', 'p6'], 'uncertain')] };

describe('the suggested grouping', () => {
  it('starts with what the model confirmed and leaves out what it was unsure of', () => {
    const s = suggestionsOf(plan);
    expect(s.map(x => x.on)).toEqual([true, false]);
    const preview = previewOf(layout, s);
    expect(preview.before).toBe(6);
    expect(preview.after).toBe(5);
    expect(preview.groups).toEqual([['p5', 'p2']]);
    expect(preview.left).toHaveLength(1);
  });

  it('puts the new document where its first page was, keeps the model’s page order, and drops the documents whose pages all left', () => {
    const preview = previewOf(layout, suggestionsOf(plan));
    expect(preview.items.map(i => (i.kind === 'new' ? `new:${i.pages.map(p => p.id).join('+')}` : `${i.kind}:${i.doc.id}`)))
      .toEqual(['unchanged:d1', 'new:p5+p2', 'unchanged:d3', 'unchanged:d4', 'unchanged:d6']);
    const made = preview.items.find(i => i.kind === 'new');
    expect(made?.kind === 'new' && made.from.map(d => d.id)).toEqual(['d5', 'd2']);
  });

  it('shows a document that loses some pages as changed, and a page taken out of a suggestion stays where it is', () => {
    const two: Pick<UploadLayout, 'pages' | 'documents'> = { pages: layout.pages, documents: [{ ...doc(1), page_end: 3 }, { ...doc(4), page_end: 6 }] };
    const s = suggestionsOf({ ...plan, groups: [group(['p3', 'p4'], 'validated')] });
    const preview = previewOf(two, s);
    expect(preview.items.map(i => i.kind)).toEqual(['changed', 'new', 'changed']);
    const first = preview.items[0];
    expect(first.kind === 'changed' && first.lost.map(p => p.id)).toEqual(['p3']);
    // The owner takes page 4 out: the suggestion is one page, and page 4 stays in its document.
    const edited = previewOf(two, [{ ...s[0]!, pages: ['p3'] }]);
    expect(edited.items.map(i => i.kind)).toEqual(['changed', 'new', 'unchanged']);
  });

  it('leaves everything as it is when nothing is included', () => {
    const preview = previewOf(layout, suggestionsOf(plan).map(x => ({ ...x, on: false })));
    expect(preview.after).toBe(6);
    expect(preview.groups).toEqual([]);
    expect(preview.items.every(i => i.kind === 'unchanged')).toBe(true);
  });
});
