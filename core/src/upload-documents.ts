import { getStore, type DocumentFilter } from './store/index.js';
import type { Document } from './types.js';

/**
 * No page: every row. A listing that passes it asks for all of the documents on purpose (an upload's, the whole archive's for an export or a search for links),
 * where a screen's list pages through them. Named, so a cap that is not meant as one cannot hide in a number.
 */
export const ALL = 1_000_000;

/**
 * The documents of one upload, in the order of their pages. As `documents.listFor` filters them: only those shown by default, `includeUnconfirmed` those set aside
 * excepted, `includeHidden` every one.
 */
export async function documentsOfUpload(userId: string, sourceFileId: string, options: Pick<DocumentFilter, 'includeHidden' | 'includeUnconfirmed'> = {}): Promise<Document[]> {
  const documents = await getStore().documents.listFor(userId, { sourceFileId, limit: ALL, offset: 0, ...options });
  return documents.sort((a, b) => a.page_start - b.page_start);
}
