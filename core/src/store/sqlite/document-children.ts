import type { Database } from './driver.js';

/**
 * Every table whose rows belong to one document, with the columns that name it: what deleting a document removes first (foreign keys are
 * enforced), and what clearing an upload removes of its documents. `episode_documents` goes by itself (ON DELETE CASCADE). A new table of
 * a document's is named here once, and both deletes take it.
 */
export const DOCUMENT_CHILDREN: ReadonlyArray<readonly [table: string, columns: readonly string[]]> = [
  ['extracted_fields', ['document_id']],
  ['measurements', ['document_id']],
  ['document_doctors', ['document_id']],
  ['document_tags', ['document_id']],
  ['document_translations', ['document_id']],
  ['document_embeddings', ['document_id']],
  ['document_links', ['from_document_id', 'to_document_id']],
  ['reminders', ['document_id']],
  ['removed_readings', ['document_id']],
];

/**
 * One DELETE for each child table, of the user's rows whose document is among those `documents` selects (a `?` for one id, or a
 * subquery). The function runs them all: the user's id, then the parameters of `documents`, given once and repeated for each column.
 */
export function childDeletes(db: Database, documents: string): (userId: string, ...documentParams: unknown[]) => void {
  const deletes = DOCUMENT_CHILDREN.map(([table, columns]) => ({
    statement: db.prepare(`DELETE FROM ${table} WHERE user_id = ? AND (${columns.map(c => `${c} IN (${documents})`).join(' OR ')})`),
    columns: columns.length,
  }));
  return (userId, ...documentParams) => {
    for (const d of deletes) d.statement.run(userId, ...Array.from({ length: d.columns }, () => documentParams).flat());
  };
}
