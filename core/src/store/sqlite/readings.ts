import type { Database } from './driver.js';
import { owner } from '../owner.js';

/**
 * What a document's fields and its measurements do alike: they move with a document or a page, are dropped with it, and remember what the
 * owner took away (`removed_readings`, by kind) so a reading again does not bring it back. One set of statements for each table, so the two
 * repositories cannot come to treat the same edit differently.
 */
export function readingsOf(db: Database, table: 'extracted_fields' | 'measurements', kind: 'field' | 'measurement') {
  // The target must also be the user's.
  const reassign = db.prepare(`
    UPDATE ${table} SET document_id = ?
    WHERE document_id = ? AND user_id = ?
      AND EXISTS (SELECT 1 FROM documents WHERE id = ? AND user_id = ?)
  `);
  // Only those on the document's own pages from that number on, and only into a document that is the user's.
  const reassignFromPage = db.prepare(`
    UPDATE ${table} SET document_id = ?
    WHERE document_id = ? AND user_id = ?
      AND page_id IN (
        SELECT p.id FROM pages p JOIN documents d ON d.source_file_id = p.source_file_id
        WHERE d.id = ? AND d.user_id = ? AND p.user_id = ? AND p.page_number >= ?
      )
      AND EXISTS (SELECT 1 FROM documents WHERE id = ? AND user_id = ?)
  `);
  // One page's into another document of the user's: a page that was moved takes what was read from it.
  const reassignPage = db.prepare(`
    UPDATE ${table} SET document_id = ?
    WHERE page_id = ? AND user_id = ?
      AND EXISTS (SELECT 1 FROM documents WHERE id = ? AND user_id = ?)
  `);
  const deleteForDocument = db.prepare(`DELETE FROM ${table} WHERE document_id = ? AND user_id = ?`);
  const deleteUnedited = db.prepare(`DELETE FROM ${table} WHERE document_id = ? AND user_id = ? AND owner_edited = 0`);
  const edited = db.prepare(`SELECT id FROM ${table} WHERE document_id = ? AND user_id = ? AND owner_edited = 1`);
  const remember = db.prepare(`INSERT OR IGNORE INTO removed_readings (user_id, document_id, kind, key) VALUES (?, ?, '${kind}', ?)`);
  const removed = db.prepare(`SELECT key FROM removed_readings WHERE document_id = ? AND user_id = ? AND kind = '${kind}'`);

  return {
    /** Moves what one document holds to another of the user's, inside a transaction the caller holds (`documents.foldInto`). */
    reassign: (userId: string, fromDocumentId: string, toDocumentId: string) => { reassign.run(toDocumentId, fromDocumentId, userId, toDocumentId, userId); },
    /** Remembers one key the owner removed; the repository's `remove` calls it with the key of what it deleted. */
    remember: (userId: string, documentId: string, key: string) => { remember.run(userId, documentId, key); },
    methods: {
      async reassignDocument(userId: string, fromDocumentId: string, toDocumentId: string) {
        const uid = owner(userId);
        reassign.run(toDocumentId, fromDocumentId, uid, toDocumentId, uid);
      },
      async reassignPage(userId: string, pageId: string, toDocumentId: string) {
        const uid = owner(userId);
        reassignPage.run(toDocumentId, pageId, uid, toDocumentId, uid);
      },
      async reassignFromPage(userId: string, fromDocumentId: string, toDocumentId: string, fromPageNumber: number) {
        const uid = owner(userId);
        reassignFromPage.run(toDocumentId, fromDocumentId, uid, fromDocumentId, uid, uid, fromPageNumber, toDocumentId, uid);
      },
      async deleteForDocument(userId: string, documentId: string) {
        deleteForDocument.run(documentId, owner(userId));
      },
      async deleteUnedited(userId: string, documentId: string) {
        deleteUnedited.run(documentId, owner(userId));
      },
      async removedKeys(userId: string, documentId: string) {
        return new Set((removed.all(documentId, owner(userId)) as Array<{ key: string }>).map(r => r.key));
      },
      async editedIds(userId: string, documentId: string) {
        return new Set((edited.all(documentId, owner(userId)) as Array<{ id: string }>).map(r => r.id));
      },
      async rememberRemoved(userId: string, documentId: string, keys: Iterable<string>) {
        const uid = owner(userId);
        for (const key of keys) remember.run(uid, documentId, key);
      },
    },
  };
}
