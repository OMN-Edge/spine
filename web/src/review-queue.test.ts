import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { groupForReview, reviewRow } from './review-queue';
import { listTitle } from './titles';
import type { Document, UploadSummary } from './api';

const en = (s: string) => s;
const doc = (id: string, over: Partial<Document> = {}): Document => ({ id, source_file_id: 'u1', title: null, doc_type: 'prescription', provider: 'Dr. Ionescu', doc_date: null, page_start: 1, page_end: 1, reviewed: false, ...over } as Document);
const upload = (id: string, at: string, name: string, reviewed: number, total: number): UploadSummary =>
  ({ id, uploaded_at: at, original_filename: name, status: 'done', error_message: null, page_count: total, documents: Array.from({ length: total }, (_, i) => ({ id: `${id}-${i}`, reviewed: i < reviewed })) } as unknown as UploadSummary);

/** The review queue, grouped by the file each document came from, with rows that can be told apart. */
describe('the review queue', () => {
  it('groups by upload, newest first, each with how far its review is', () => {
    const groups = groupForReview([doc('a', { source_file_id: 'old' }), doc('b', { source_file_id: 'new' }), doc('c', { source_file_id: 'new' })], [upload('old', '2026-11-01T10:00:00Z', 'analize.pdf', 1, 2), upload('new', '2026-11-20T10:00:00Z', 'arhiva-clinica.pdf', 12, 41)]);
    expect(groups.map(g => [g.name, g.reviewed, g.total, g.docs.length])).toEqual([['arhiva-clinica.pdf', 12, 41, 2], ['analize.pdf', 1, 2, 1]]);
  });

  it('tells five prescriptions apart by their dates, the newest first, and says no title that repeats the kind', () => {
    const five = ['2025-01-10', '2025-03-02', '2024-11-20', '2025-06-15', '2024-12-01'].map((d, i) => doc(`p${i}`, { doc_date: d, title: 'REȚETĂ' }));
    const group = groupForReview(five, [upload('u1', '2026-11-20T10:00:00Z', 'retete.pdf', 0, 5)])[0]!;
    const rows = group.docs.map(d => `${d.doc_date} ${JSON.stringify(reviewRow(d, en))}`);
    expect(new Set(rows).size).toBe(5);
    expect(group.docs.map(d => d.doc_date)).toEqual(['2025-06-15', '2025-03-02', '2025-01-10', '2024-12-01', '2024-11-20']);
    expect(reviewRow(doc('x', { title: 'Prescription' }), en).title).toBeNull();
    expect(reviewRow(doc('x', { title: 'Document' }), en).title).toBeNull();
    expect(reviewRow(doc('x', { title: 'Rețetă compensată, diabet' }), en)).toEqual({ kind: 'Prescription', clinic: 'Dr. Ionescu', title: 'Rețetă compensată, diabet' });
  });

  it('shows a title printed in capitals in sentence case, and leaves a short acronym and a mixed title alone', () => {
    expect(listTitle('REȚETĂ MEDICALĂ', 'ro')).toBe('Rețetă medicală');
    expect(listTitle('RMN')).toBe('RMN');
    expect(listTitle('Bilet de externare')).toBe('Bilet de externare');
  });
});

describe('the review queue’s titles', () => {
  it('are translated as the queue is shown, and the queue says so while they are, as the timeline does (F-19)', () => {
    const page = fs.readFileSync(path.join(import.meta.dirname, 'pages/ReviewQueue.tsx'), 'utf8');
    expect(page).toMatch(/useListTitles\(docs\.map\(d => d\.id\)\)/);
    expect(page).toContain('<ListTranslationNote translating={translating} stopped={stopped}');
  });
});
