import type { Database } from './driver.js';
import { owner } from '../owner.js';
import type { ExportRestoreRepository } from '../types.js';

/** Every statement filters by `user_id` (SECURITY.md P12). */
export function exportRestoreRepository(db: Database): ExportRestoreRepository {
  const mine = db.prepare('SELECT 1 FROM source_files WHERE id = ? AND user_id = ?');
  const keep = db.prepare('INSERT OR REPLACE INTO export_restores (source_file_id, user_id, created_at, description) VALUES (?, ?, ?, ?)');
  const replace = db.prepare('UPDATE export_restores SET description = ? WHERE source_file_id = ? AND user_id = ?');
  const get = db.prepare('SELECT description FROM export_restores WHERE source_file_id = ? AND user_id = ?');
  const remove = db.prepare('DELETE FROM export_restores WHERE source_file_id = ? AND user_id = ?');
  const uploads = db.prepare('SELECT source_file_id FROM export_restores WHERE user_id = ?');
  return {
    async keep(userId, sourceFileId, description, at) {
      const uid = owner(userId);
      if (!mine.get(sourceFileId, uid)) return false;
      keep.run(sourceFileId, uid, at, description);
      return true;
    },
    async replace(userId, sourceFileId, description) {
      return replace.run(description, sourceFileId, owner(userId)).changes > 0;
    },
    async get(userId, sourceFileId) {
      return (get.get(sourceFileId, owner(userId)) as { description: string } | undefined)?.description ?? null;
    },
    async remove(userId, sourceFileId) { remove.run(sourceFileId, owner(userId)); },
    async uploads(userId) {
      return (uploads.all(owner(userId)) as Array<{ source_file_id: string }>).map(r => r.source_file_id);
    },
  };
}
