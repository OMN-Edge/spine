import type { Database } from './driver.js';
import { owner } from '../owner.js';
import type { SupportKind, SupportMessageRecord, SupportRepository, SupportRequestRecord } from '../types.js';
import { countOf } from './sql.js';

const REQUEST_COLUMNS = 'id, user_id, key_id, wrapped_user, wrapped_support, context, state, opened_at, last_at, last_from, answered_by, closed_at, closed_by, person_seen_at, access';
const MESSAGE_COLUMNS = 'request_id, user_id, seq, author, author_id, kind, body, at';

/**
 * A person's requests for help (SECURITY.md M-58). The person's side filters by `user_id` (P12); the desk's side (`request`, `deskList`, `deskOf`,
 * `addFromSupport`, `close`, `reopen`, `counts`, `withAccess`, `prune`) is exception 10 of store/types.ts, reached only after the support job is checked.
 */
export function supportRepository(db: Database): SupportRepository {
  const openOf = db.prepare("SELECT id FROM support_requests WHERE user_id = ? AND state <> 'closed' LIMIT 1");
  const insert = db.prepare(`INSERT INTO support_requests (id, user_id, key_id, wrapped_user, wrapped_support, context, state, opened_at, last_at, last_from)
    VALUES (?, ?, ?, ?, ?, ?, 'waiting', ?, ?, 'person')`);
  const insertMessage = db.prepare(`INSERT INTO support_messages (request_id, user_id, seq, author, author_id, kind, body, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  const nextSeq = db.prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM support_messages WHERE request_id = ?');
  const ofUser = db.prepare(`SELECT ${REQUEST_COLUMNS} FROM support_requests WHERE user_id = ? ORDER BY last_at DESC`);
  const get = db.prepare(`SELECT ${REQUEST_COLUMNS} FROM support_requests WHERE user_id = ? AND id = ?`);
  const byId = db.prepare(`SELECT ${REQUEST_COLUMNS} FROM support_requests WHERE id = ?`);
  const messages = db.prepare(`SELECT ${MESSAGE_COLUMNS} FROM support_messages WHERE user_id = ? AND request_id = ? ORDER BY seq`);
  const fromPerson = db.prepare("UPDATE support_requests SET state = 'waiting', last_at = ?, last_from = 'person', closed_at = NULL, closed_by = NULL, person_seen_at = ? WHERE user_id = ? AND id = ?");
  const touchPerson = db.prepare('UPDATE support_requests SET person_seen_at = ? WHERE user_id = ? AND id = ?');
  const fromSupport = db.prepare("UPDATE support_requests SET state = 'answered', last_at = ?, last_from = 'support', answered_by = ? WHERE id = ? AND state <> 'closed'");
  const seen = db.prepare('UPDATE support_requests SET person_seen_at = ? WHERE user_id = ? AND id = ?');
  const dropMessages = db.prepare('DELETE FROM support_messages WHERE user_id = ? AND request_id = ?');
  const drop = db.prepare('DELETE FROM support_requests WHERE user_id = ? AND id = ?');
  const setAccess = db.prepare('UPDATE support_requests SET access = ? WHERE user_id = ? AND id = ?');
  const clearAccess = db.prepare('UPDATE support_requests SET access = NULL WHERE user_id = ? AND id = ? AND access = ?');
  const withAccess = db.prepare(`SELECT ${REQUEST_COLUMNS} FROM support_requests WHERE access IS NOT NULL`);
  const deskWaiting = db.prepare(`SELECT ${REQUEST_COLUMNS} FROM support_requests WHERE state = 'waiting' ORDER BY last_at ASC LIMIT ? OFFSET ?`);
  const deskOther = db.prepare(`SELECT ${REQUEST_COLUMNS} FROM support_requests WHERE state = ? ORDER BY last_at DESC LIMIT ? OFFSET ?`);
  const deskOf = db.prepare(`SELECT ${REQUEST_COLUMNS} FROM support_requests WHERE user_id = ? ORDER BY opened_at ASC`);
  const messagesOf = db.prepare(`SELECT ${MESSAGE_COLUMNS} FROM support_messages WHERE request_id = ? ORDER BY seq`);
  const close = db.prepare("UPDATE support_requests SET state = 'closed', closed_at = ?, closed_by = ? WHERE id = ? AND state <> 'closed'");
  const reopen = db.prepare("UPDATE support_requests SET state = CASE WHEN last_from = 'support' THEN 'answered' ELSE 'waiting' END, closed_at = NULL, closed_by = NULL, last_at = ? WHERE id = ? AND state = 'closed'");
  const counts = db.prepare("SELECT SUM(CASE WHEN state = 'waiting' THEN 1 ELSE 0 END) AS waiting, SUM(CASE WHEN state = 'answered' THEN 1 ELSE 0 END) AS answered, MIN(CASE WHEN state = 'waiting' THEN last_at END) AS oldest FROM support_requests");
  const old = db.prepare("SELECT id FROM support_requests WHERE state = 'closed' AND closed_at < ?");
  const dropMessagesById = db.prepare('DELETE FROM support_messages WHERE request_id = ?');
  const dropById = db.prepare('DELETE FROM support_requests WHERE id = ?');

  const add = (requestId: string, userId: string, author: 'person' | 'support', authorId: string | null, kind: SupportKind, body: string, at: string) => {
    const seq = countOf(nextSeq, requestId);
    insertMessage.run(requestId, userId, seq, author, authorId, kind, body, at);
    return seq;
  };
  const open = db.transaction((userId: string, r: Parameters<SupportRepository['open']>[1], body: string): 'ok' | 'open_exists' => {
    if (openOf.get(userId)) return 'open_exists';
    insert.run(r.id, userId, r.key_id, r.wrapped_user, r.wrapped_support, r.context, r.opened_at, r.opened_at);
    add(r.id, userId, 'person', null, 'text', body, r.opened_at);
    return 'ok';
  });
  const addFromPerson = db.transaction((userId: string, id: string, kind: SupportKind, body: string, at: string): number | null => {
    const r = get.get(userId, id) as SupportRequestRecord | undefined;
    if (!r || (kind === 'records_grant' && r.state === 'closed')) return null;
    // A person's own text asks for an answer again; their yes or no to the records does not reopen a closed request.
    if (kind === 'text') {
      if (r.state === 'closed' && openOf.get(userId)) return null;
      fromPerson.run(at, at, userId, id);
    } else touchPerson.run(at, userId, id);
    return add(id, userId, 'person', null, kind, body, at);
  });
  const addFromSupport = db.transaction((id: string, authorId: string, kind: SupportKind, body: string, at: string): number | null => {
    const r = byId.get(id) as SupportRequestRecord | undefined;
    if (!r || r.state === 'closed') return null;
    if (kind === 'text') fromSupport.run(at, authorId, id);
    return add(id, r.user_id, 'support', authorId, kind, body, at);
  });
  const openAccess = db.transaction((userId: string, id: string, access: string): { before: string | null } | null => {
    const r = get.get(userId, id) as SupportRequestRecord | undefined;
    if (!r || r.state === 'closed') return null;
    setAccess.run(access, userId, id);
    return { before: r.access };
  });
  const remove = db.transaction((userId: string, id: string): SupportRequestRecord | null => {
    const r = get.get(userId, id) as SupportRequestRecord | undefined;
    if (!r) return null;
    dropMessages.run(userId, id);
    drop.run(userId, id);
    return r;
  });
  const prune = db.transaction((before: string): number => {
    const ids = (old.all(before) as Array<{ id: string }>).map(r => r.id);
    for (const id of ids) { dropMessagesById.run(id); dropById.run(id); }
    return ids.length;
  });
  return {
    async open(userId, r, body) { return open(owner(userId), r, body); },
    async ofUser(userId) { return ofUser.all(owner(userId)) as SupportRequestRecord[]; },
    async get(userId, id) { return (get.get(owner(userId), id) as SupportRequestRecord | undefined) ?? null; },
    async messages(userId, id) { return messages.all(owner(userId), id) as SupportMessageRecord[]; },
    async addFromPerson(userId, id, kind, body, at) { return addFromPerson(owner(userId), id, kind, body, at); },
    async seen(userId, id, at) { seen.run(at, owner(userId), id); },
    async remove(userId, id) { return remove(owner(userId), id); },
    async openAccess(userId, id, access) { return openAccess(owner(userId), id, access); },
    async clearAccess(userId, id, access) { clearAccess.run(owner(userId), id, access); },
    async withAccess() { return withAccess.all() as SupportRequestRecord[]; },
    async request(id) { return (byId.get(id) as SupportRequestRecord | undefined) ?? null; },
    async deskList(state, limit, offset = 0) { return (state === 'waiting' ? deskWaiting.all(limit, offset) : deskOther.all(state, limit, offset)) as SupportRequestRecord[]; },
    async deskOf(userId) {
      return (deskOf.all(userId) as SupportRequestRecord[]).map(r => ({ ...r, messages: messagesOf.all(r.id) as SupportMessageRecord[] }));
    },
    async addFromSupport(id, authorId, kind, body, at) { return addFromSupport(id, authorId, kind, body, at); },
    async close(id, by, at) { return close.run(at, by, id).changes > 0; },
    async reopen(id, at) { return reopen.run(at, id).changes > 0; },
    async counts() {
      const r = counts.get() as { waiting: number | null; answered: number | null; oldest: string | null };
      return { waiting: r.waiting ?? 0, answered: r.answered ?? 0, oldest_waiting_at: r.oldest ?? null };
    },
    async prune(before) { return prune(before); },
  };
}
