import type { Document } from '../types.js';
import type { DocumentFilter, Store } from '../store/types.js';
import type { PageGroup } from './move-page.js';

/**
 * An upload's documents and the pages each holds. A document is a run of consecutive pages of its upload, `page_start` to `page_end`, so
 * "the pages of a document" and "the document a page is in" are a comparison of numbers, written here once.
 */

/** Whether page number `n` is in the document's range. */
export const holds = (doc: { page_start: number; page_end: number }, n: number): boolean => n >= doc.page_start && n <= doc.page_end;

/** The pages of `pages` that are in the document's range, in the order given. */
export function pagesOf<P extends { page_number: number }>(doc: { page_start: number; page_end: number }, pages: readonly P[]): P[] {
  return pages.filter(p => holds(doc, p.page_number));
}

/**
 * No page: every row. A listing that passes it asks for all of the documents on purpose (an upload's, the whole archive's for an export or a search for links),
 * where a screen's list pages through them. Named, so a cap that is not meant as one cannot hide in a number.
 */
export const ALL = 1_000_000;

/**
 * Which of an upload's documents: `all` (set aside too: the regrouping screen's, and anything that rewrites the grouping), `unconfirmed`
 * (also before the owner has confirmed the grouping, not the set-aside ones: the upload screens'), `shown` (what the timeline shows), or the
 * listing's own filter where a caller needs another mix.
 */
export type UploadDocuments = 'all' | 'unconfirmed' | 'shown' | Pick<DocumentFilter, 'includeHidden' | 'includeUnconfirmed'>;

/** Every document of the upload that `which` names, in the order of their pages (or, with `inPageOrder` false, the store's: newest document date first). */
export async function documentsOfUpload(store: Store, userId: string, sourceFileId: string, which: UploadDocuments = 'shown', inPageOrder = true): Promise<Document[]> {
  const filter = typeof which === 'object' ? which : {
    includeHidden: which === 'all' || undefined,
    includeUnconfirmed: which === 'all' || which === 'unconfirmed' || undefined,
  };
  const docs = await store.documents.listFor(userId, { sourceFileId, ...filter, limit: ALL, offset: 0 });
  return inPageOrder ? docs.sort((a, b) => a.page_start - b.page_start) : docs;
}

/**
 * The upload's documents as groups of page ids, in order, or null when they do not cover its pages one for one (every page in exactly one
 * document): such ranges are not something to rewrite from a move or a regrouping.
 */
export async function currentGroups(tx: Store, userId: string, sourceFileId: string): Promise<PageGroup[] | null> {
  const documents = await documentsOfUpload(tx, userId, sourceFileId, 'all');
  const pages = await tx.pages.listForSourceFile(userId, sourceFileId);
  const groups = documents.map(d => ({ documentId: d.id, pageIds: pagesOf(d, pages).map(p => p.id) }));
  const covered = groups.flatMap(g => g.pageIds);
  return covered.length === pages.length && new Set(covered).size === pages.length ? groups : null;
}

/** After pages moved between documents: the pages numbered again in the groups' order, and each document's range the numbers its pages now have. */
export async function writeGroups(tx: Store, userId: string, sourceFileId: string, groups: readonly PageGroup[]): Promise<void> {
  await tx.pages.renumber(userId, sourceFileId, groups.flatMap(g => g.pageIds));
  let at = 1;
  for (const g of groups) {
    await tx.documents.setRange(userId, g.documentId, at, at + g.pageIds.length - 1);
    at += g.pageIds.length;
  }
}
