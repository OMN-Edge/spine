import type { ExtractedField, Document, Measurement, Page } from './api';

/**
 * The values the model was unsure of (handwriting, a faded line), from every document not yet reviewed, as one queue to walk through one at a time, each beside the page it was read from,
 * instead of opening each document to find them. A value is a field (a dose, a diagnosis) or a result (a measurement); the review queue's count holds both, so this queue does too. A
 * value appears once: it leaves the queue when the owner keeps it or corrects it (either way it becomes theirs and is not flagged again).
 */
interface Item {
  documentId: string;
  documentTitle: string | null;
  docDate: string | null;
  /** The field's or the result's id. */
  id: string;
  /** As read; what Keep keeps and the correction replaces. */
  value: string;
  sourceSnippet: string | null;
  /** Where on its page it was read, for the page's highlight. */
  box: Pick<ExtractedField, 'page_id' | 'bbox_x0' | 'bbox_y0' | 'bbox_x1' | 'bbox_y1'>;
  page: Pick<Page, 'id' | 'page_number' | 'rotation' | 'extraction_source'> | null;
}
export type QueueItem = Item & ({ kind: 'field'; field: ExtractedField } | { kind: 'result'; result: Measurement });

type Detailed = Pick<Document, 'id' | 'title' | 'doc_date'> & {
  reviewed?: boolean | number;
  fields?: ExtractedField[];
  measurements?: Measurement[];
  pages?: Array<Pick<Page, 'id' | 'page_number' | 'rotation' | 'extraction_source'>>;
};

export function queueOf(documents: Detailed[]): QueueItem[] {
  const seen = new Set<string>();
  const items: QueueItem[] = [];
  for (const doc of documents) {
    if (doc.reviewed) continue;
    const common = (read: Item['box'] & { id: string; source_snippet: string | null }, value: string): Item => ({
      documentId: doc.id, documentTitle: doc.title, docDate: doc.doc_date, id: read.id, value, sourceSnippet: read.source_snippet,
      box: { page_id: read.page_id, bbox_x0: read.bbox_x0, bbox_y0: read.bbox_y0, bbox_x1: read.bbox_x1, bbox_y1: read.bbox_y1 },
      page: doc.pages?.find(p => p.id === read.page_id) ?? null,
    });
    for (const field of doc.fields ?? []) {
      if (!field.needs_check || seen.has(field.id)) continue;
      seen.add(field.id);
      items.push({ ...common(field, field.value), kind: 'field', field });
    }
    for (const result of doc.measurements ?? []) {
      if (!result.needs_check || seen.has(result.id)) continue;
      seen.add(result.id);
      items.push({ ...common(result, result.value_text), kind: 'result', result });
    }
  }
  // Newest document first, then in the order the values stand on the page.
  return items.sort((a, b) => (b.docDate ?? '').localeCompare(a.docDate ?? '') || a.documentId.localeCompare(b.documentId));
}
