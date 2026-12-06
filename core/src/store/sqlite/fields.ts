import { LOW_CONFIDENCE } from '../../confidence.js';
import type { Database } from './driver.js';
import type { ExtractedField } from '../../types.js';
import type { ExtractedFieldRepository, NewExtractedField } from '../types.js';
import { expectInserted, owner } from '../owner.js';
import { readingsOf } from './readings.js';
import { fieldKey } from '../reading-keys.js';
import { onShownPage } from './visibility.js';

/** Every statement filters by `user_id` (SECURITY.md P12). */
export function extractedFieldRepository(db: Database): ExtractedFieldRepository {
  // Explicit columns: user_id is not for clients (S-8).
  const list = (and = '') => db.prepare(`
    SELECT id, document_id, page_id, label, value, group_no, source_snippet,
           bbox_x0, bbox_y0, bbox_x1, bbox_y1, confidence,
           (confidence < ${LOW_CONFIDENCE} AND owner_edited = 0) AS needs_check
    FROM extracted_fields WHERE document_id = ? AND user_id = ? ${and} ORDER BY rowid
  `);
  const listForDocument = list();
  const listShown = list(`AND ${onShownPage('extracted_fields')}`);

  // Inserts only if both the document and the page are the user's, so a field
  // cannot be attached to someone else's record.
  const insert = db.prepare(`
    INSERT INTO extracted_fields (
      id, user_id, document_id, page_id, label, value, group_no, source_snippet,
      bbox_x0, bbox_y0, bbox_x1, bbox_y1, confidence, owner_edited
    )
    SELECT ?, ?, d.id, p.id, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
    FROM documents d, pages p
    WHERE d.id = ? AND d.user_id = ? AND p.id = ? AND p.user_id = ?
  `);


  const updateOne = db.prepare(
    'UPDATE extracted_fields SET label = ?, value = ?, owner_edited = 1 WHERE id = ? AND document_id = ? AND user_id = ?',
  );
  const removeOne = db.prepare('DELETE FROM extracted_fields WHERE id = ? AND document_id = ? AND user_id = ?');
  const findOne = db.prepare('SELECT label, value FROM extracted_fields WHERE id = ? AND document_id = ? AND user_id = ?');

  const readings = readingsOf(db, 'extracted_fields', 'field');

  return {
    ...readings.methods,

    async listForDocument(userId, documentId) {
      return listForDocument.all(documentId, owner(userId)) as ExtractedField[];
    },

    async listShown(userId, documentId) {
      return listShown.all(documentId, owner(userId)) as ExtractedField[];
    },

    async create(userId, field: NewExtractedField) {
      const uid = owner(userId);
      const result = insert.run(
        field.id,
        uid,
        field.label,
        field.value,
        field.groupNo ?? null,
        field.sourceSnippet,
        field.bbox?.x0 ?? null,
        field.bbox?.y0 ?? null,
        field.bbox?.x1 ?? null,
        field.bbox?.y1 ?? null,
        field.confidence,
        field.ownerEdited ? 1 : 0,
        field.documentId,
        uid,
        field.pageId,
        uid,
      );
      expectInserted(result.changes, 'document or page');
    },

    async update(userId, documentId, fieldId, change) {
      return updateOne.run(change.label, change.value, fieldId, documentId, owner(userId)).changes === 1;
    },

    async remove(userId, documentId, fieldId) {
      const uid = owner(userId);
      const row = findOne.get(fieldId, documentId, uid) as { label: string; value: string } | undefined;
      if (!row || removeOne.run(fieldId, documentId, uid).changes !== 1) return false;
      // Remembered, so reading the document again does not bring back what the owner took away.
      readings.remember(uid, documentId, fieldKey(row.label, row.value));
      return true;
    },
  };
}
