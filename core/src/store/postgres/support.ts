import { owner } from '../owner.js';
import type { SupportKind, SupportMessageRecord, SupportRepository, SupportRequestRecord } from '../types.js';
import { changed, many, one, type Begin, type Query } from './query.js';

const REQUEST_COLUMNS = 'id, user_id, key_id, wrapped_user, wrapped_support, context, state, opened_at, last_at, last_from, answered_by, closed_at, closed_by, person_seen_at, access';
const MESSAGE_COLUMNS = 'request_id, user_id, seq, author, author_id, kind, body, at';
const asMessage = (r: SupportMessageRecord): SupportMessageRecord => ({ ...r, seq: Number(r.seq) });

/** As `sqlite/support.ts`: the person's side filters by `user_id` (P12); the desk's side is exception 10 of store/types.ts. */
export function supportRepository(q: Query, begin: Begin): SupportRepository {
  const add = async (run: Query, requestId: string, userId: string, author: 'person' | 'support', authorId: string | null, kind: SupportKind, body: string, at: string) => {
    const seq = Number((await one<{ n: number }>(run, 'SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM support_messages WHERE request_id = $1', [requestId]))!.n);
    await run('INSERT INTO support_messages (request_id, user_id, seq, author, author_id, kind, body, at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)', [requestId, userId, seq, author, authorId, kind, body, at]);
    return seq;
  };
  // The request's row is locked while a message is added, so two at once get two numbers.
  const lockRequest = (run: Query, id: string) => one<SupportRequestRecord>(run, `SELECT ${REQUEST_COLUMNS} FROM support_requests WHERE id = $1 FOR UPDATE`, [id]);
  return {
    async open(userId, r, body) {
      const id = owner(userId);
      return begin(async run => {
        await run('SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [id]);
        if (await one(run, "SELECT id FROM support_requests WHERE user_id = $1 AND state <> 'closed' LIMIT 1", [id])) return 'open_exists' as const;
        await run(`INSERT INTO support_requests (id, user_id, key_id, wrapped_user, wrapped_support, context, state, opened_at, last_at, last_from)
          VALUES ($1, $2, $3, $4, $5, $6, 'waiting', $7, $7, 'person')`, [r.id, id, r.key_id, r.wrapped_user, r.wrapped_support, r.context, r.opened_at]);
        await add(run, r.id, id, 'person', null, 'text', body, r.opened_at);
        return 'ok' as const;
      });
    },
    async ofUser(userId) { return many<SupportRequestRecord>(q, `SELECT ${REQUEST_COLUMNS} FROM support_requests WHERE user_id = $1 ORDER BY last_at DESC`, [owner(userId)]); },
    async get(userId, id) { return one<SupportRequestRecord>(q, `SELECT ${REQUEST_COLUMNS} FROM support_requests WHERE user_id = $1 AND id = $2`, [owner(userId), id]); },
    async messages(userId, id) { return (await many<SupportMessageRecord>(q, `SELECT ${MESSAGE_COLUMNS} FROM support_messages WHERE user_id = $1 AND request_id = $2 ORDER BY seq`, [owner(userId), id])).map(asMessage); },
    async addFromPerson(userId, id, kind, body, at) {
      const uid = owner(userId);
      return begin(async run => {
        await run('SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [uid]);
        const r = await lockRequest(run, id);
        if (!r || r.user_id !== uid || (kind === 'records_grant' && r.state === 'closed')) return null;
        if (kind === 'text') {
          if (r.state === 'closed' && await one(run, "SELECT id FROM support_requests WHERE user_id = $1 AND state <> 'closed' LIMIT 1", [uid])) return null;
          await run("UPDATE support_requests SET state = 'waiting', last_at = $1, last_from = 'person', closed_at = NULL, closed_by = NULL, person_seen_at = $1 WHERE user_id = $2 AND id = $3", [at, uid, id]);
        } else await run('UPDATE support_requests SET person_seen_at = $1 WHERE user_id = $2 AND id = $3', [at, uid, id]);
        return add(run, id, uid, 'person', null, kind, body, at);
      });
    },
    async seen(userId, id, at) { await q('UPDATE support_requests SET person_seen_at = $1 WHERE user_id = $2 AND id = $3', [at, owner(userId), id]); },
    async remove(userId, id) {
      const uid = owner(userId);
      return begin(async run => {
        const r = await one<SupportRequestRecord>(run, `SELECT ${REQUEST_COLUMNS} FROM support_requests WHERE user_id = $1 AND id = $2 FOR UPDATE`, [uid, id]);
        if (!r) return null;
        await run('DELETE FROM support_messages WHERE user_id = $1 AND request_id = $2', [uid, id]);
        await run('DELETE FROM support_requests WHERE user_id = $1 AND id = $2', [uid, id]);
        return r;
      });
    },
    async openAccess(userId, id, access) {
      const uid = owner(userId);
      return begin(async run => {
        const r = await lockRequest(run, id);
        if (!r || r.user_id !== uid || r.state === 'closed') return null;
        await run('UPDATE support_requests SET access = $1 WHERE user_id = $2 AND id = $3', [access, uid, id]);
        return { before: r.access };
      });
    },
    async clearAccess(userId, id, access) { await q('UPDATE support_requests SET access = NULL WHERE user_id = $1 AND id = $2 AND access = $3', [owner(userId), id, access]); },
    async withAccess() { return many<SupportRequestRecord>(q, `SELECT ${REQUEST_COLUMNS} FROM support_requests WHERE access IS NOT NULL`); },
    async request(id) { return one<SupportRequestRecord>(q, `SELECT ${REQUEST_COLUMNS} FROM support_requests WHERE id = $1`, [id]); },
    async deskList(state, limit, offset = 0) {
      return state === 'waiting'
        ? many<SupportRequestRecord>(q, `SELECT ${REQUEST_COLUMNS} FROM support_requests WHERE state = 'waiting' ORDER BY last_at ASC LIMIT $1 OFFSET $2`, [limit, offset])
        : many<SupportRequestRecord>(q, `SELECT ${REQUEST_COLUMNS} FROM support_requests WHERE state = $1 ORDER BY last_at DESC LIMIT $2 OFFSET $3`, [state, limit, offset]);
    },
    async deskOf(userId) {
      const rows = await many<SupportRequestRecord>(q, `SELECT ${REQUEST_COLUMNS} FROM support_requests WHERE user_id = $1 ORDER BY opened_at ASC`, [userId]);
      return Promise.all(rows.map(async r => ({ ...r, messages: (await many<SupportMessageRecord>(q, `SELECT ${MESSAGE_COLUMNS} FROM support_messages WHERE request_id = $1 ORDER BY seq`, [r.id])).map(asMessage) })));
    },
    async addFromSupport(id, authorId, kind, body, at) {
      return begin(async run => {
        const r = await lockRequest(run, id);
        if (!r || r.state === 'closed') return null;
        if (kind === 'text') await run("UPDATE support_requests SET state = 'answered', last_at = $1, last_from = 'support', answered_by = $2 WHERE id = $3", [at, authorId, id]);
        return add(run, id, r.user_id, 'support', authorId, kind, body, at);
      });
    },
    async close(id, by, at) { return (await changed(q, "UPDATE support_requests SET state = 'closed', closed_at = $1, closed_by = $2 WHERE id = $3 AND state <> 'closed'", [at, by, id])) > 0; },
    async reopen(id, at) {
      return (await changed(q, "UPDATE support_requests SET state = CASE WHEN last_from = 'support' THEN 'answered' ELSE 'waiting' END, closed_at = NULL, closed_by = NULL, last_at = $1 WHERE id = $2 AND state = 'closed'", [at, id])) > 0;
    },
    async counts() {
      const r = (await one<{ waiting: number | null; answered: number | null; oldest: string | null }>(q, "SELECT SUM(CASE WHEN state = 'waiting' THEN 1 ELSE 0 END) AS waiting, SUM(CASE WHEN state = 'answered' THEN 1 ELSE 0 END) AS answered, MIN(CASE WHEN state = 'waiting' THEN last_at END) AS oldest FROM support_requests"))!;
      return { waiting: Number(r.waiting ?? 0), answered: Number(r.answered ?? 0), oldest_waiting_at: r.oldest ?? null };
    },
    async prune(before) {
      return begin(async run => {
        const ids = (await many<{ id: string }>(run, "SELECT id FROM support_requests WHERE state = 'closed' AND closed_at < $1", [before])).map(r => r.id);
        for (const id of ids) {
          await run('DELETE FROM support_messages WHERE request_id = $1', [id]);
          await run('DELETE FROM support_requests WHERE id = $1', [id]);
        }
        return ids.length;
      });
    },
  };
}
