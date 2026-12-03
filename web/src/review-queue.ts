import type { Document, UploadSummary } from './api';
import { DOC_TYPE_NAMES, listTitle } from './titles';

/** The documents waiting for review from one upload, headed by the file and how far its review is. */
export interface ReviewGroup {
  uploadId: string;
  name: string | null;
  uploadedAt: string | null;
  reviewed: number;
  total: number;
  docs: Document[];
}

/**
 * The queue grouped by the upload each document came from, newest upload first, each group's documents by date (undated last): a Sunday's
 * file stays together and can be put down and picked up ("12 of 41 reviewed"). A document whose upload is not listed is grouped on its own.
 */
export function groupForReview(docs: Document[], uploads: UploadSummary[]): ReviewGroup[] {
  const byId = new Map(uploads.map(u => [u.id, u]));
  const groups = new Map<string, ReviewGroup>();
  for (const doc of docs) {
    const upload = byId.get(doc.source_file_id);
    let group = groups.get(doc.source_file_id);
    if (!group) {
      const all = upload?.documents ?? [];
      group = { uploadId: doc.source_file_id, name: upload?.original_filename ?? null, uploadedAt: upload?.uploaded_at ?? null, reviewed: all.filter(d => d.reviewed).length, total: all.length, docs: [] };
      groups.set(doc.source_file_id, group);
    }
    group.docs.push(doc);
  }
  for (const g of groups.values()) {
    if (g.total < g.docs.length) g.total = g.docs.length;
    g.docs.sort((a, b) => (a.doc_date && b.doc_date ? b.doc_date.localeCompare(a.doc_date) : a.doc_date ? -1 : b.doc_date ? 1 : a.page_start - b.page_start));
  }
  return [...groups.values()].sort((a, b) => (b.uploadedAt ?? '').localeCompare(a.uploadedAt ?? ''));
}

/** What a row of the queue says: the date first, then the kind and the clinic, and the title only when it adds something to them. */
export function reviewRow(doc: Pick<Document, 'title' | 'doc_type' | 'provider' | 'doc_date'>, t: (english: string) => string): { kind: string; clinic: string | null; title: string | null } {
  const kind = t((doc.doc_type && DOC_TYPE_NAMES[doc.doc_type]) || 'Document');
  const title = doc.title?.trim() ? listTitle(doc.title.trim()) : null;
  const same = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base' }) === 0;
  return { kind, clinic: doc.provider, title: title && !same(title, kind) && !same(title, t('Document')) && !(doc.provider && same(title, doc.provider)) ? title : null };
}
