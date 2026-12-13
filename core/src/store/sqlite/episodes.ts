import type { Database } from './driver.js';
import type { Episode, EpisodeRepository, EpisodeState } from '../types.js';
import { owner } from '../owner.js';
import { VISIBLE } from './visibility.js';
import { marks } from './sql.js';

interface Row { id: string; title: string; state: EpisodeState; source: 'auto' | 'owner'; created_at: string }
interface Member { id: string; doc_date: string | null; provider: string | null; doc_type: string | null; title: string | null }

/** An episode named a document that is not the user's: the episode is not made. */
class NotOwned extends Error {}

/** Every statement filters by `user_id` (SECURITY.md P12); an episode names only documents that are the user's. */
export function episodeRepository(db: Database): EpisodeRepository {
  const rows = db.prepare('SELECT id, title, state, source, created_at FROM episodes WHERE user_id = ? ORDER BY created_at DESC, id');
  const row = db.prepare('SELECT id, title, state, source, created_at FROM episodes WHERE id = ? AND user_id = ?');
  const insert = db.prepare('INSERT INTO episodes (id, user_id, title, state, source, created_at) VALUES (?, ?, ?, ?, ?, ?)');
  const MEMBERS = `
    SELECT ed.episode_id, d.id, d.doc_date, d.provider, d.doc_type, d.title FROM episode_documents ed
    JOIN documents d ON d.id = ed.document_id AND d.user_id = ed.user_id
    WHERE ed.user_id = ? AND ${VISIBLE} %s
    ORDER BY d.doc_date IS NULL, d.doc_date, d.title, d.id
  `;
  const membersOf = db.prepare(MEMBERS.replace('%s', 'AND ed.episode_id = ?'));
  // Every episode's at once, for the list.
  const allMembers = db.prepare(MEMBERS.replace('%s', ''));
  const owned = db.prepare('SELECT 1 FROM documents WHERE id = ? AND user_id = ?');
  const held = db.prepare(`SELECT ed.episode_id, ed.document_id FROM episode_documents ed JOIN episodes e ON e.id = ed.episode_id AND e.user_id = ed.user_id
    WHERE ed.user_id = ? AND e.state <> 'dismissed' ORDER BY ed.episode_id, ed.document_id`);
  const addMember = db.prepare('INSERT OR IGNORE INTO episode_documents (episode_id, document_id, user_id) VALUES (?, ?, ?)');
  const dropMembers = db.prepare('DELETE FROM episode_documents WHERE episode_id = ? AND user_id = ?');
  // A document is in one live episode: joining another takes it out of the rest.
  const leaveOthers = db.prepare(`
    DELETE FROM episode_documents
    WHERE user_id = ? AND document_id = ? AND episode_id <> ?
      AND episode_id IN (SELECT id FROM episodes WHERE user_id = ? AND state <> 'dismissed')
  `);
  const emptied = db.prepare(`
    DELETE FROM episodes WHERE user_id = ? AND state <> 'dismissed'
      AND NOT EXISTS (SELECT 1 FROM episode_documents ed WHERE ed.episode_id = episodes.id)
  `);
  const setTitle = db.prepare('UPDATE episodes SET title = ? WHERE id = ? AND user_id = ?');
  const setState = db.prepare('UPDATE episodes SET state = ? WHERE id = ? AND user_id = ?');
  const remove = db.prepare('DELETE FROM episodes WHERE id = ? AND user_id = ?');

  const shape = (r: Row, docs: Member[]): Episode => {
    const dates = docs.map(d => d.doc_date).filter((d): d is string => !!d);
    const counts = new Map<string, number>();
    for (const d of docs) if (d.provider) counts.set(d.provider, (counts.get(d.provider) ?? 0) + 1);
    // A stay is named after the place of the stay, not after a later report's; otherwise the place most of its documents share.
    const stay = docs.find(d => d.doc_type === 'discharge_note' && d.provider)?.provider ?? null;
    const provider = stay ?? [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? null;
    const kinds = [...new Set(docs.map(d => d.doc_type).filter((k): k is string => !!k && k !== 'other'))] as Episode['kinds'];
    const papers = docs.map(d => ({ id: d.id, title: d.title, doc_type: d.doc_type as Episode['kinds'][number] | null, provider: d.provider }));
    return { ...r, document_ids: docs.map(d => d.id), first_date: dates[0] ?? null, last_date: dates[dates.length - 1] ?? null, provider, kinds, papers };
  };

  const fill = db.transaction((uid: string, episodeId: string, documentIds: string[]): boolean => {
    const unique = [...new Set(documentIds)];
    if (unique.some(id => !owned.get(id, uid))) return false;
    dropMembers.run(episodeId, uid);
    for (const id of unique) {
      leaveOthers.run(uid, id, episodeId, uid);
      addMember.run(episodeId, id, uid);
    }
    emptied.run(uid);
    return true;
  });

  const make = db.transaction((uid: string, e: { id: string; title: string; state: EpisodeState; source: 'auto' | 'owner'; documentIds: string[] }, createdAt: string): boolean => {
    insert.run(e.id, uid, e.title, e.state, e.source, createdAt);
    if (!fill(uid, e.id, e.documentIds)) throw new NotOwned();
    return true;
  });

  return {
    // The newest care first, as the timeline: by its last document's date (none last), then the newest made. Episodes proposed in one pass
    // share their moment, so the date of the care, not the order of random ids, is what puts them in an order that stays.
    async heldDocuments(userId) {
      return held.all(owner(userId)) as Array<{ episode_id: string; document_id: string }>;
    },
    async list(userId, states) {
      const uid = owner(userId);
      const members = new Map<string, Member[]>();
      for (const m of allMembers.all(uid) as Array<Member & { episode_id: string }>) members.set(m.episode_id, [...(members.get(m.episode_id) ?? []), m]);
      const listed = (rows.all(uid) as Row[]).filter(r => !states || states.includes(r.state)).map(r => shape(r, members.get(r.id) ?? []));
      return listed.sort((a, b) => (b.last_date ?? '').localeCompare(a.last_date ?? '') || b.created_at.localeCompare(a.created_at) || a.id.localeCompare(b.id));
    },

    async find(userId, id) {
      const uid = owner(userId);
      const r = row.get(id, uid) as Row | undefined;
      return r ? shape(r, membersOf.all(uid, id) as Member[]) : null;
    },

    async create(userId, episode, createdAt) {
      try { return make(owner(userId), episode, createdAt); } catch (err) {
        if (err instanceof NotOwned) return false;
        throw err;
      }
    },

    async rename(userId, id, title) {
      return setTitle.run(title, id, owner(userId)).changes === 1;
    },

    async setState(userId, id, state) {
      return setState.run(state, id, owner(userId)).changes === 1;
    },

    async setDocuments(userId, id, documentIds) {
      const uid = owner(userId);
      if (!row.get(id, uid)) return false;
      return fill(uid, id, documentIds);
    },

    async remove(userId, id) {
      return remove.run(id, owner(userId)).changes === 1;
    },

    async confirmedAmong(userId, ids) {
      if (ids.length === 0) return [];
      const uid = owner(userId);
      const list = marks(ids.length);
      return (db.prepare(`SELECT id FROM episodes WHERE user_id = ? AND state = 'confirmed' AND id IN (${list})`).all(uid, ...ids) as Array<{ id: string }>).map(r => r.id);
    },
  };
}
