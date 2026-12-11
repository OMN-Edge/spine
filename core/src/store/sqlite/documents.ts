import type { Database } from './driver.js';
import { LOW_CONFIDENCE } from '../../confidence.js';
import { READ_FAILURES, type Document } from '../../types.js';
import { oneOf } from '../../one-of.js';
import type {
  DocumentFilter,
  DocumentPatch,
  DocumentRepository,
  NewDocument,
  ResolvedShareLink,
} from '../types.js';
import { expectInserted, owner } from '../owner.js';
import { ftsQuery } from '../../search-query.js';
import { NOT_SET_ASIDE, VISIBLE, onShownPage } from './visibility.js';
import { marks } from './sql.js';
import { childDeletes } from './document-children.js';
import { readingsOf } from './readings.js';
import { copyDoctorLinks } from './doctors.js';

const isReadFailure = oneOf(READ_FAILURES);

/**
 * The only columns a client may write. The caller passes a patch object, never
 * a column name, so there is no path by which a request key reaches the SQL
 * (S-12).
 */
const UPDATABLE_COLUMNS = ['title', 'doc_date', 'provider', 'doc_type', 'ai_summary', 'summary_by', 'user_notes', 'language'] as const;
type UpdatableColumn = (typeof UPDATABLE_COLUMNS)[number];

const ORDER = 'ORDER BY d.doc_date DESC NULLS LAST';

/**
 * Explicit, never `d.*`: the table carries `user_id`, which no client — least of
 * all a share recipient — has any use for (S-8).
 */
const COLUMNS =
  'd.id, d.source_file_id, d.page_start, d.page_end, d.title, d.doc_date, d.provider, ' +
  'd.doc_type, d.ai_summary, d.summary_by, d.user_notes, d.reviewed, d.language, d.needs_reading, d.read_failure, ' +
  // Values to check: read with low confidence, in a document the owner has not reviewed, and not edited by them (FR-EXT-04).
  `CASE WHEN d.reviewed = 1 THEN 0 ELSE (SELECT COUNT(*) FROM extracted_fields f WHERE f.document_id = d.id AND f.user_id = d.user_id AND f.owner_edited = 0 AND f.confidence < ${LOW_CONFIDENCE}) + ` +
  `(SELECT COUNT(*) FROM measurements m WHERE m.document_id = d.id AND m.user_id = d.user_id AND m.owner_edited = 0 AND m.confidence < ${LOW_CONFIDENCE}) END AS to_check, ` +
  // What a list is narrowed by within a type: what an investigation was done with, and the specialty of the doctor who wrote a consultation (as their stamp prints it).
  `CASE WHEN d.doc_type = 'imaging' THEN (SELECT GROUP_CONCAT(f.value, ', ') FROM extracted_fields f WHERE f.document_id = d.id AND f.user_id = d.user_id AND f.label = 'modality' AND ${onShownPage('f')}) END AS modality, ` +
  `CASE WHEN d.doc_type = 'consultation_note' THEN (SELECT dr.specialty FROM document_doctors dd JOIN doctors dr ON dr.id = dd.doctor_id AND dr.user_id = dd.user_id ` +
  `WHERE dd.document_id = d.id AND dd.user_id = d.user_id AND dd.role = 'author' AND dr.specialty <> '' ORDER BY dr.name LIMIT 1) END AS specialty, ` +
  // What the consultation itself is filed under (its `specialty` field, a name of the list where the reading placed it), apart from what its doctor's stamp says.
  `CASE WHEN d.doc_type = 'consultation_note' THEN (SELECT f.value FROM extracted_fields f WHERE f.document_id = d.id AND f.user_id = d.user_id AND f.label = 'specialty' AND f.value <> '' AND ${onShownPage('f')} LIMIT 1) END AS filed_under`;

/** Every statement filters by `user_id` (SECURITY.md P12). */
export function documentRepository(db: Database): DocumentRepository {
  const find = db.prepare(`SELECT ${COLUMNS} FROM documents d WHERE d.id = ? AND d.user_id = ?`);

  // Inserts only if the source file is the user's.
  const insert = db.prepare(`
    INSERT INTO documents (id, user_id, source_file_id, page_start, page_end, title, doc_date, provider, doc_type, ai_summary, language, needs_reading)
    SELECT ?, ?, id, ?, ?, ?, ?, ?, ?, ?, ?, ?
    FROM source_files WHERE id = ? AND user_id = ?
  `);
  const setPageEnd = db.prepare('UPDATE documents SET page_end = ? WHERE id = ? AND user_id = ?');
  const setRange = db.prepare('UPDATE documents SET page_start = ?, page_end = ? WHERE id = ? AND user_id = ?');
  // Everything of the document's goes with it (`DOCUMENT_CHILDREN`), so no caller has to know the list.
  const dropChildren = childDeletes(db, '?');
  const readEdited = db.prepare('SELECT owner_edited FROM documents WHERE id = ? AND user_id = ?');
  const writeEdited = db.prepare('UPDATE documents SET owner_edited = ? WHERE id = ? AND user_id = ?');
  const remove = db.prepare('DELETE FROM documents WHERE id = ? AND user_id = ?');
  const deleteTx = db.transaction((userId: string, id: string) => {
    dropChildren(userId, id);
    remove.run(id, userId);
  });
  // Folding one document into another: what was read moves, the doctors are linked to it as well, and the rest goes with the document.
  const fields = readingsOf(db, 'extracted_fields', 'field');
  const measurements = readingsOf(db, 'measurements', 'measurement');
  const doctorLinks = copyDoctorLinks(db);
  const foldTx = db.transaction((userId: string, from: string, into: string) => {
    fields.reassign(userId, from, into);
    measurements.reassign(userId, from, into);
    doctorLinks.run(into, from, userId, into, userId);
    deleteTx(userId, from);
  });

  // A document the owner set aside is not shared, whatever the link's scope says.
  const forShareAll = db.prepare(`SELECT ${COLUMNS} FROM documents d WHERE d.user_id = ? AND ${VISIBLE} ${ORDER}`);
  const forShareTag = db.prepare(`
    SELECT ${COLUMNS} FROM documents d
    WHERE d.user_id = ? AND ${VISIBLE}
      AND d.id IN (
        SELECT dt.document_id FROM document_tags dt
        JOIN tags t ON t.id = dt.tag_id
        WHERE t.name = ? AND t.user_id = ?
      )
    ${ORDER}
  `);
  const forShareDateRange = db.prepare(`
    SELECT ${COLUMNS} FROM documents d
    WHERE d.user_id = ? AND ${VISIBLE} AND d.doc_date >= ? AND d.doc_date <= ?
    ${ORDER}
  `);

  // Each signal is one grouped query over the target's rows joined to everyone else's; the visible filter is on the other document.
  const sharedTests = db.prepare(`
    SELECT id, GROUP_CONCAT(name, char(1)) AS names FROM (SELECT DISTINCT m2.document_id AS id, m2.name AS name
    FROM measurements m1
    JOIN measurements m2 ON m2.canonical = m1.canonical AND m2.user_id = m1.user_id AND m2.document_id <> m1.document_id
    JOIN documents d ON d.id = m2.document_id AND d.user_id = m2.user_id
    WHERE m1.document_id = ? AND m1.user_id = ? AND ${VISIBLE} AND ${onShownPage('m1')} AND ${onShownPage('m2')}) GROUP BY id
  `);
  const sharedDoctors = db.prepare(`
    SELECT id, GROUP_CONCAT(name, char(1)) AS names FROM (SELECT DISTINCT x2.document_id AS id, doc.name AS name
    FROM document_doctors x1
    JOIN document_doctors x2 ON x2.doctor_id = x1.doctor_id AND x2.user_id = x1.user_id AND x2.document_id <> x1.document_id
    JOIN doctors doc ON doc.id = x2.doctor_id AND doc.user_id = x2.user_id
    JOIN documents d ON d.id = x2.document_id AND d.user_id = x2.user_id
    WHERE x1.document_id = ? AND x1.user_id = ? AND ${VISIBLE}) GROUP BY id
  `);
  const sharedTags = db.prepare(`
    SELECT id, GROUP_CONCAT(name, char(1)) AS names FROM (SELECT DISTINCT t2.document_id AS id, tg.name AS name
    FROM document_tags t1
    JOIN document_tags t2 ON t2.tag_id = t1.tag_id AND t2.user_id = t1.user_id AND t2.document_id <> t1.document_id
    JOIN tags tg ON tg.id = t2.tag_id AND tg.user_id = t2.user_id
    JOIN documents d ON d.id = t2.document_id AND d.user_id = t2.user_id
    WHERE t1.document_id = ? AND t1.user_id = ? AND ${VISIBLE}) GROUP BY id
  `);
  const sameProvider = db.prepare(`
    SELECT d.id FROM documents d, documents me
    WHERE me.id = ? AND me.user_id = ? AND me.provider IS NOT NULL AND me.provider <> ''
      AND d.user_id = me.user_id AND d.id <> me.id AND d.provider = me.provider AND ${VISIBLE}
  `);
  const providerCounts = db.prepare(`
    SELECT d.provider AS name, COUNT(*) AS document_count FROM documents d
    WHERE d.user_id = ? AND d.provider IS NOT NULL AND d.provider <> '' AND ${VISIBLE}
    GROUP BY d.provider ORDER BY d.provider COLLATE NOCASE
  `);
  // Through UPDATE on `documents`, so the search index follows by its own trigger.
  const renameProviderStmt = db.prepare('UPDATE documents SET provider = ? WHERE user_id = ? AND provider = ?');

  return {
    async listFor(userId, filter: DocumentFilter) {
      const uid = owner(userId);
      const params: unknown[] = [];
      let sql: string;

      const match = filter.q ? ftsQuery(filter.q) : null;
      if (filter.q && match === null) return []; // typed only punctuation: nothing to look for

      if (match !== null) {
        // The full-text index is shared across users; results are filtered by
        // joining back to documents.user_id, so the index itself leaks nothing
        // (M-2). The snippet is cut from the matching column of the caller's own row, and the matched
        // words are wrapped in control characters (never in markup) that the page turns into emphasis.
        // A document is found by its own words or by those of a translation kept of it (the words a person reads on the screen), once,
        // at its best rank, with the snippet of the words that found it.
        sql = `
          SELECT ${COLUMNS}, h.snippet AS snippet, MIN(h.rank) AS rank
          FROM documents d
          JOIN (
            SELECT documents_fts.rowid AS rid,
              snippet(documents_fts, -1, char(1), char(2), '…', 16) AS snippet,
              bm25(documents_fts, 10.0, 1.0, 3.0, 4.0, 3.0, 1.0) AS rank
            FROM documents_fts WHERE documents_fts MATCH ?
            UNION ALL
            SELECT td.rowid AS rid,
              snippet(document_translations_fts, -1, char(1), char(2), '…', 16) AS snippet,
              bm25(document_translations_fts, 10.0, 4.0, 1.0) AS rank
            FROM document_translations_fts
            JOIN document_translations t ON t.rowid = document_translations_fts.rowid
            JOIN documents td ON td.id = t.document_id AND td.user_id = t.user_id
            WHERE document_translations_fts MATCH ? AND t.user_id = ? AND t.language = ?
          ) h ON h.rid = d.rowid
          WHERE d.user_id = ?
        `;
        // Only the screen's language: a translation kept into another (a link's, another device's screens) would show words the reader does not read.
        params.push(match, match, uid, filter.qLanguage ?? '', uid);
      } else {
        sql = `SELECT ${COLUMNS} FROM documents d WHERE d.user_id = ?`;
        params.push(uid);
      }

      if (filter.tag) {
        sql += ` AND d.id IN (
          SELECT dt.document_id FROM document_tags dt
          JOIN tags t ON t.id = dt.tag_id WHERE t.name = ? AND t.user_id = ?
        )`;
        params.push(filter.tag, uid);
      }
      if (filter.docType) { sql += ' AND d.doc_type = ?'; params.push(filter.docType); }
      if (filter.provider) { sql += ' AND d.provider LIKE ?'; params.push(`%${filter.provider}%`); }
      if (filter.specialty) {
        sql += ` AND d.id IN (
          SELECT dd.document_id FROM document_doctors dd
          JOIN doctors dr ON dr.id = dd.doctor_id WHERE dr.user_id = ? AND dr.specialty LIKE ?
        )`;
        params.push(uid, `%${filter.specialty}%`);
      }
      if (filter.dateFrom) { sql += ' AND d.doc_date >= ?'; params.push(filter.dateFrom); }
      if (filter.dateTo) { sql += ' AND d.doc_date <= ?'; params.push(filter.dateTo); }
      if (filter.sourceFileId) { sql += ' AND d.source_file_id = ?'; params.push(filter.sourceFileId); }
      if (filter.episodeId) {
        sql += ' AND d.id IN (SELECT ed.document_id FROM episode_documents ed WHERE ed.episode_id = ? AND ed.user_id = ?)';
        params.push(filter.episodeId, uid);
      }
      if (filter.includeHidden) { /* everything */ }
      else if (filter.includeUnconfirmed) sql += ` AND ${NOT_SET_ASIDE}`;
      else sql += ` AND ${VISIBLE}`;
      if (filter.reviewed !== undefined) {
        sql += ' AND d.reviewed = ?';
        params.push(filter.reviewed ? 1 : 0);
      }

      // Best match first: a hit in the title counts for more than one deep in a page.
      sql += match !== null
        ? ' GROUP BY d.rowid ORDER BY rank, d.rowid DESC'
        : ` ${ORDER}, d.rowid DESC`;
      sql += ' LIMIT ? OFFSET ?';
      params.push(filter.limit, filter.offset);

      const rows = db.prepare(sql).all(...params) as Array<Document & { rank?: number }>;
      return match !== null ? rows.map(({ rank: _rank, ...row }) => row as Document) : rows;
    },

    async setRange(userId, id, pageStart, pageEnd) {
      setRange.run(pageStart, pageEnd, id, owner(userId));
    },

    async findFor(userId, id) {
      return (find.get(id, owner(userId)) as Document | undefined) ?? null;
    },

    async create(userId, doc: NewDocument) {
      const uid = owner(userId);
      const result = insert.run(
        doc.id,
        uid,
        doc.pageStart,
        doc.pageEnd,
        doc.title ?? null,
        doc.docDate ?? null,
        doc.provider ?? null,
        doc.docType ?? null,
        doc.aiSummary ?? null,
        doc.language ?? null,
        doc.needsReading ? 1 : 0,
        doc.sourceFileId,
        uid,
      );
      expectInserted(result.changes, 'source file');
    },

    async update(userId, id, patch: DocumentPatch) {
      const uid = owner(userId);
      // Whether it is read changed: why it once could not be is no longer true, unless this patch is the one that says why.
      if (patch.needs_reading !== undefined && patch.read_failure === undefined) patch = { ...patch, read_failure: null };
      const columns = (Object.keys(patch) as Array<keyof DocumentPatch>).filter(
        (key): key is UpdatableColumn | 'reviewed' | 'needs_reading' | 'read_failure' =>
          key === 'reviewed' || key === 'needs_reading' || key === 'read_failure' || (UPDATABLE_COLUMNS as readonly string[]).includes(key),
      );
      if (columns.length === 0) return;

      const values = columns.map(key =>
        key === 'reviewed' ? (patch.reviewed ? 1 : 0)
          : key === 'needs_reading' ? (patch.needs_reading ? 1 : 0)
          : key === 'read_failure' ? (isReadFailure(patch.read_failure) ? patch.read_failure : null)
          : (patch[key] as string | null),
      );
      const sets = columns.map(key => `${key} = ?`).join(', ');
      db.prepare(`UPDATE documents SET ${sets} WHERE id = ? AND user_id = ?`).run(...values, id, uid);
    },

    async setPageEnd(userId, id, pageEnd) {
      setPageEnd.run(pageEnd, id, owner(userId));
    },

    async delete(userId, id) {
      deleteTx(owner(userId), id);
    },

    async foldInto(userId, from, into) {
      if (from === into) return;
      foldTx(owner(userId), from, into);
    },

    async relatedSignals(userId, documentId) {
      const uid = owner(userId);
      const signals = new Map<string, { document_id: string; shared_tests: string[]; shared_doctors: string[]; shared_tags: string[]; same_provider: boolean }>();
      const at = (id: string) => {
        let s = signals.get(id);
        if (!s) { s = { document_id: id, shared_tests: [], shared_doctors: [], shared_tags: [], same_provider: false }; signals.set(id, s); }
        return s;
      };
      const names = (value: string | null) => (value ? value.split('\u0001').slice(0, 5) : []);
      for (const r of sharedTests.all(documentId, uid) as Array<{ id: string; names: string | null }>) at(r.id).shared_tests = names(r.names);
      for (const r of sharedDoctors.all(documentId, uid) as Array<{ id: string; names: string | null }>) at(r.id).shared_doctors = names(r.names);
      for (const r of sharedTags.all(documentId, uid) as Array<{ id: string; names: string | null }>) at(r.id).shared_tags = names(r.names);
      for (const r of sameProvider.all(documentId, uid) as Array<{ id: string }>) at(r.id).same_provider = true;
      return [...signals.values()];
    },

    async editedColumns(userId, id) {
      const row = readEdited.get(id, owner(userId)) as { owner_edited: string } | undefined;
      return row?.owner_edited ? row.owner_edited.split(',').filter(Boolean) : [];
    },

    async setEditedColumns(userId, id, columns) {
      writeEdited.run([...new Set(columns)].join(','), id, owner(userId));
    },

    async providers(userId) {
      return providerCounts.all(owner(userId)) as Array<{ name: string; document_count: number }>;
    },

    async renameProvider(userId, from, to) {
      return renameProviderStmt.run(to, owner(userId), from).changes;
    },

    async listShownByIds(userId, ids) {
      if (ids.length === 0) return [];
      const rows = db
        .prepare(`SELECT ${COLUMNS} FROM documents d WHERE d.user_id = ? AND ${VISIBLE} AND d.id IN (${marks(ids.length)})`)
        .all(owner(userId), ...ids) as Document[];
      const byId = new Map(rows.map(d => [d.id, d]));
      return ids.flatMap(id => (byId.has(id) ? [byId.get(id)!] : []));
    },

    async ownedIds(userId, ids) {
      const uid = owner(userId);
      if (ids.length === 0) return [];
      const rows = db
        .prepare(`SELECT id FROM documents WHERE user_id = ? AND id IN (${marks(ids.length)})`)
        .all(uid, ...ids) as Array<{ id: string }>;
      return rows.map(row => row.id);
    },

    /**
     * P12's exception: scoped by the *link's* owner and scope, both resolved
     * from the token. Every branch narrows and every branch filters by the
     * link's owner, so a link can never return another user's document. A scope
     * that cannot be resolved never reaches here (P2 — the caller rejects it).
     */
    async listForShare(link: ResolvedShareLink) {
      const uid = owner(link.userId);
      const value: unknown = link.scopeValue === null ? null : JSON.parse(link.scopeValue);

      switch (link.scope) {
        case 'all':
          return forShareAll.all(uid) as Document[];

        case 'tag':
          return forShareTag.all(uid, value as string, uid) as Document[];

        case 'document_ids': {
          const ids = value as string[];
          return db
            .prepare(
              `SELECT ${COLUMNS} FROM documents d
               WHERE d.user_id = ? AND ${VISIBLE} AND d.id IN (${marks(ids.length)}) ${ORDER}`,
            )
            .all(uid, ...ids) as Document[];
        }

        case 'episode': {
          // Confirmed episodes only: one since dismissed or removed shares nothing. A document set aside is not shared (VISIBLE).
          const ids = value as string[];
          return db
            .prepare(
              `SELECT ${COLUMNS} FROM documents d
               WHERE d.user_id = ? AND ${VISIBLE}
                 AND d.id IN (SELECT ed.document_id FROM episode_documents ed JOIN episodes e ON e.id = ed.episode_id
                              WHERE e.user_id = ? AND e.state = 'confirmed' AND e.id IN (${marks(ids.length)}))
               ${ORDER}`,
            )
            .all(uid, uid, ...ids) as Document[];
        }

        case 'date_range': {
          const { from, to } = value as { from: string; to: string };
          return forShareDateRange.all(uid, from, to) as Document[];
        }

        default:
          // Unreachable: the scope was resolved before this call. Fail closed.
          throw new Error(`unresolvable share scope "${link.scope}" reached the store`);
      }
    },
  };
}
