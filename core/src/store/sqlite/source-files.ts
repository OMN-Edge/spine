import type { Database } from './driver.js';
import type { SourceFile } from '../../types.js';
import type { NewSourceFile, SourceFileRepository, SourceFileSummary } from '../types.js';
import { owner } from '../owner.js';
import { childDeletes } from './document-children.js';

type RawUpload = Omit<SourceFile, 'grouping_confirmed' | 'photo_set' | 'sample' | 'from_export'> & { grouping_confirmed: number; photo_set: number; sample: number; from_export: number };
const asUpload = (row: RawUpload): SourceFile => ({ ...row, grouping_confirmed: row.grouping_confirmed === 1, photo_set: row.photo_set === 1, sample: row.sample === 1, from_export: row.from_export === 1 });

/** Every statement filters by `user_id` (SECURITY.md P12). */
export function sourceFileRepository(db: Database): SourceFileRepository {
  // The list goes to the client, so: no `file_path` (an absolute server path), no
  // checksum, no user_id (S-8). `findFor` below returns the full row because the
  // pipeline needs the path — its callers must not send it on.
  const list = db.prepare(`
    SELECT id, uploaded_at, original_filename, mime_type, page_count, status, error_message, grouping_confirmed, sample, raw_count, delivery_id
    FROM source_files WHERE user_id = ? ORDER BY uploaded_at DESC
  `);
  const find = db.prepare('SELECT * FROM source_files WHERE id = ? AND user_id = ?');
  const findByChecksum = db.prepare('SELECT * FROM source_files WHERE checksum = ? AND user_id = ?');
  const insert = db.prepare(`
    INSERT INTO source_files (id, user_id, uploaded_at, original_filename, file_path, mime_type, checksum, status, chat_conversation_id, photo_set, sample, from_export, clinic_record, sent_by, delivery_id, replaced_by, received_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  // The files of a visit, by the key '<inbox>/<delivery>' it came in; and which visit replaced them.
  const ofVisit = db.prepare('SELECT id, delivery_id, replaced_by FROM source_files WHERE user_id = ? AND delivery_id = ?');
  // A file is retired if it was replaced by nothing, or by a visit the owner no longer holds (deleted, or never imported): that mark is overwritten.
  const retire = db.prepare(`UPDATE source_files SET replaced_by = ? WHERE user_id = ? AND delivery_id = ?
    AND (replaced_by IS NULL OR NOT EXISTS (SELECT 1 FROM source_files s2 WHERE s2.user_id = source_files.user_id AND s2.delivery_id = source_files.replaced_by))`);
  const ofVisitOrdered = db.prepare('SELECT id, delivery_id, replaced_by FROM source_files WHERE user_id = ? AND delivery_id = ? ORDER BY uploaded_at, rowid');
  const holds = db.prepare('SELECT 1 AS yes FROM source_files WHERE user_id = ? AND delivery_id = ? LIMIT 1');
  const replacedBy = db.prepare('SELECT id, delivery_id FROM source_files WHERE user_id = ? AND replaced_by = ?');
  const keyOf = db.prepare('SELECT delivery_id, replaced_by FROM source_files WHERE id = ? AND user_id = ?');
  const CHAIN = 24;
  const setStatus = db.prepare(
    'UPDATE source_files SET status = ?, error_message = ? WHERE id = ? AND user_id = ?',
  );
  const setChat = db.prepare('UPDATE source_files SET chat_conversation_id = ? WHERE id = ? AND user_id = ? AND EXISTS (SELECT 1 FROM chat_conversations WHERE id = ? AND user_id = ?)');
  const setConfirmed = db.prepare('UPDATE source_files SET grouping_confirmed = ? WHERE id = ? AND user_id = ?');
  const setRawCount = db.prepare('UPDATE source_files SET raw_count = ? WHERE id = ? AND user_id = ?');
  const setPageCount = db.prepare(
    'UPDATE source_files SET page_count = ? WHERE id = ? AND user_id = ?',
  );

  // What ingestion made from one upload, children before parents (`DOCUMENT_CHILDREN`). Every statement filters by user_id, so another
  // user's upload id removes nothing. The doctors and tags stay: they are the user's directory, and outlive any one reading.
  const deleteChildren = childDeletes(db, 'SELECT id FROM documents WHERE source_file_id = ? AND user_id = ?');
  const deletePlan = db.prepare('DELETE FROM regroup_plans WHERE source_file_id = ? AND user_id = ?');
  const deleteDocuments = db.prepare('DELETE FROM documents WHERE source_file_id = ? AND user_id = ?');
  const deletePages = db.prepare('DELETE FROM pages WHERE source_file_id = ? AND user_id = ?');
  const clearDerived = db.transaction((userId: string, id: string) => {
    deleteChildren(userId, id, userId);
    deletePlan.run(id, userId);
    const removed = deleteDocuments.run(id, userId).changes;
    deletePages.run(id, userId);
    return removed;
  });
  const deleteUpload = db.prepare('DELETE FROM source_files WHERE id = ? AND user_id = ?');
  const deleteRestore = db.prepare('DELETE FROM export_restores WHERE source_file_id = ? AND user_id = ?');
  const remove = db.transaction((userId: string, id: string) => {
    clearDerived(userId, id);
    deleteRestore.run(id, userId);
    return deleteUpload.run(id, userId).changes > 0;
  });

  return {
    async listFor(userId) {
      return list.all(owner(userId)).map(row => asUpload(row as RawUpload)) as SourceFileSummary[];
    },

    async findFor(userId, id) {
      const row = find.get(id, owner(userId)) as RawUpload | undefined;
      return row ? asUpload(row) : null;
    },

    async findByChecksumFor(userId, checksum) {
      const row = findByChecksum.get(checksum, owner(userId)) as RawUpload | undefined;
      return row ? asUpload(row) : null;
    },

    async create(userId, input: NewSourceFile) {
      insert.run(
        input.id,
        owner(userId),
        input.uploadedAt,
        input.originalFilename,
        input.filePath,
        input.mimeType,
        input.checksum,
        input.chatConversationId ?? null,
        input.photoSet ? 1 : 0,
        input.sample ? 1 : 0,
        input.fromExport ? 1 : 0,
        input.clinicRecord ?? null,
        input.sentBy ?? null,
        input.deliveryId ?? null,
        input.replacedBy ?? null,
        input.receivedAt ?? null,
      );
    },

    async retireVisit(userId, replaced, by) {
      const id = owner(userId);
      if (replaced === by) return 0;
      // A correction names the version it saw; if that one was replaced since, the latest version is what is replaced (a chain has one head).
      let head = replaced;
      for (let n = 0; n < CHAIN; n++) {
        const next = (ofVisit.all(id, head) as Array<{ replaced_by: string | null }>).find(r => r.replaced_by)?.replaced_by;
        // The chain ends at the latest visit the owner still holds: a later one that was deleted is not followed.
        if (!next || next === by || !holds.get(id, next)) break;
        head = next;
      }
      if (head === by) return 0;
      return Number(retire.run(by, id, head).changes);
    },

    async holdsVisit(userId, key) {
      return !!holds.get(owner(userId), key);
    },

    async versionsAround(userId, id) {
      const me = keyOf.get(id, owner(userId)) as { delivery_id: string | null; replaced_by: string | null } | undefined;
      const earlier: string[] = [];
      const seen = new Set<string>();
      let frontier = me?.delivery_id ? [me.delivery_id] : [];
      for (let n = 0; n < CHAIN && frontier.length > 0; n++) {
        const next: string[] = [];
        for (const key of frontier) {
          if (seen.has(key)) continue;
          seen.add(key);
          for (const r of replacedBy.all(owner(userId), key) as Array<{ id: string; delivery_id: string | null }>) { earlier.push(r.id); if (r.delivery_id) next.push(r.delivery_id); }
        }
        frontier = next;
      }
      // The files of the latest visit of the chain the owner still holds, in the order they came.
      let later: string[] = [];
      let key = me?.replaced_by ?? null;
      for (let n = 0; n < CHAIN && key; n++) {
        const rows = ofVisitOrdered.all(owner(userId), key) as Array<{ id: string; replaced_by: string | null }>;
        if (rows.length === 0) break;
        later = rows.map(r => r.id);
        key = rows.find(r => r.replaced_by)?.replaced_by ?? null;
      }
      return { earlier, later };
    },

    async setRawCount(userId, id, count) {
      setRawCount.run(count, id, owner(userId));
    },

    async setStatus(userId, id, status, errorMessage = null) {
      setStatus.run(status, errorMessage, id, owner(userId));
    },

    async setGroupingConfirmed(userId, id, confirmed) {
      setConfirmed.run(confirmed ? 1 : 0, id, owner(userId));
    },

    async setChatConversation(userId, id, conversationId) {
      setChat.run(conversationId, id, owner(userId), conversationId, owner(userId));
    },

    async setPageCount(userId, id, pageCount) {
      setPageCount.run(pageCount, id, owner(userId));
    },

    async clearDerived(userId, id) {
      return clearDerived(owner(userId), id);
    },

    async delete(userId, id) {
      return remove(owner(userId), id);
    },
  };
}
