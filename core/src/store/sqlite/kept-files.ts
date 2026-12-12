import type { Database } from './driver.js';
import { owner } from '../owner.js';
import type { KeptFile, KeptFileRepository } from '../types.js';

const COLUMNS = 'id, name, type, size, pieces, sent_by, sent_at, state, offer, created_at, untold';

/** Every statement filters by `user_id` (SECURITY.md P12). */
export function keptFileRepository(db: Database): KeptFileRepository {
  const list = db.prepare(`SELECT ${COLUMNS} FROM kept_files WHERE user_id = ? ORDER BY created_at DESC, id`);
  const get = db.prepare(`SELECT ${COLUMNS} FROM kept_files WHERE id = ? AND user_id = ?`);
  const add = db.prepare(`INSERT INTO kept_files (id, user_id, name, type, size, pieces, sent_by, sent_at, state, offer, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING`);
  const accept = db.prepare("UPDATE kept_files SET state = 'saving' WHERE id = ? AND user_id = ? AND state = 'offered'");
  const ready = db.prepare("UPDATE kept_files SET state = 'ready', offer = NULL, untold = ? WHERE id = ? AND user_id = ? AND state = 'saving'");
  const told = db.prepare('UPDATE kept_files SET untold = NULL WHERE id = ? AND user_id = ? AND untold IS NOT NULL');
  const remove = db.prepare('DELETE FROM kept_files WHERE id = ? AND user_id = ?');
  return {
    async list(userId) { return list.all(owner(userId)) as unknown as KeptFile[]; },
    async get(userId, id) { return (get.get(id, owner(userId)) as unknown as KeptFile | undefined) ?? null; },
    async add(userId, f) { return add.run(f.id, owner(userId), f.name, f.type, f.size, f.pieces, f.sent_by, f.sent_at, f.state, f.offer, f.created_at).changes === 1; },
    async accept(userId, id) { return accept.run(id, owner(userId)).changes === 1; },
    async ready(userId, id, untold = null) { return ready.run(untold, id, owner(userId)).changes === 1; },
    async told(userId, id) { return told.run(id, owner(userId)).changes === 1; },
    async remove(userId, id) { return remove.run(id, owner(userId)).changes === 1; },
  };
}
