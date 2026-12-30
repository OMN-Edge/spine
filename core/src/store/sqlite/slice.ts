import type { Database } from './driver.js';
import { sliceRow } from '../slice-policy.js';
import type { SliceOptions, SliceResult } from '../types.js';
import { marks } from './sql.js';

export type { SliceOptions, SliceResult };

/**
 * What a share contains (docs/crypto-design.md, stage 4): a copy, in a database of its own, of the documents a link shares and what
 * the recipient may read of them, made on the owner's device and sealed there. **Everything in it is readable by the recipient**: the
 * browser that opens it holds the whole file, not only what a route would send, so this is the one place that decides what leaves.
 *
 * It is an allow-list, and the list is `../slice-policy.ts`, which does not depend on the engine: this file chooses the rows (which
 * documents, which pages) and has SQLite read and write them; the columns that leave are the policy's. Page images are copied only if the
 * owner allowed scans (`includeScans`), and then as the files named in the result, not here.
 */

export function copySlice(source: Database, dest: Database, o: SliceOptions): SliceResult {
  const named = [...new Set(o.documentIds)];
  // A page the owner set aside leaves the copy, but the document's title, summary and notes were written while it was still read and can say
  // what it said; they are replaced only when the document is read again (`needs_reading`). Until then the document is held out of the copy
  // (SECURITY.md S-45), with its translations, which the caller carries by the ids that remain.
  const stale = new Set((source.prepare(`
    SELECT d.id FROM documents d
    WHERE d.user_id = ? AND d.id IN (${marks(named.length)}) AND d.needs_reading = 1
      AND EXISTS (SELECT 1 FROM pages p WHERE p.user_id = d.user_id AND p.source_file_id = d.source_file_id
                  AND p.page_number BETWEEN d.page_start AND d.page_end AND p.hidden = 1)
  `).all(o.userId, ...named) as Array<{ id: string }>).map(r => r.id));
  const docs = named.filter(id => !stale.has(id));
  const inDocs = marks(docs.length);
  const rows = (sql: string, ...params: unknown[]) => source.prepare(sql).all(...params) as Array<Record<string, unknown>>;
  // One statement for each table and set of columns, not one for each row.
  const inserts = new Map<string, ReturnType<Database['prepare']>>();
  const insert = (table: string, row: Record<string, unknown>) => {
    const cols = Object.keys(row);
    const key = `${table}|${cols.join(',')}`;
    let statement = inserts.get(key);
    if (!statement) inserts.set(key, statement = dest.prepare(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${marks(cols.length)})`));
    statement.run(...cols.map(c => row[c]));
  };
  const cut = (table: Parameters<typeof sliceRow>[0], row: Record<string, unknown>, extra: Record<string, unknown> = {}) => sliceRow(table, row, { includeText: o.includeText, includeScans: o.includeScans }, extra);

  const images: SliceResult['images'] = [];
  const copy = dest.transaction(() => {
    insert('users', { id: o.userId, email: 'shared@invalid.example', password_hash: 'x', created_at: o.link.createdAt, email_verified_at: o.link.createdAt });
    if (docs.length === 0) return;

    // One waiting to be read again was read with pages that may since have left it: what that reading wrote of it is not sent until it has been (S-95).
    // What the owner wrote by hand is.
    const ownerWrote = new Map<string, string[]>();
    const told = (id: unknown, column: string) => !ownerWrote.has(id as string) || ownerWrote.get(id as string)!.includes(column);
    const documents = rows(`SELECT * FROM documents WHERE user_id = ? AND id IN (${inDocs})`, o.userId, ...docs);
    for (const d of documents) if (d.needs_reading) ownerWrote.set(d.id as string, String(d.owner_edited ?? '').split(','));
    const uploads = [...new Set(documents.map(d => d.source_file_id as string))];
    for (const u of rows(`SELECT * FROM source_files WHERE user_id = ? AND id IN (${marks(uploads.length)})`, o.userId, ...uploads)) {
      insert('source_files', cut('source_files', u));
    }

    // Only the pages a document covers, and only those the owner has not set aside.
    const pageIds = new Set<string>();
    const pagesOf = new Map<string, Array<Record<string, unknown>>>();
    for (const p of rows(`SELECT * FROM pages WHERE user_id = ? AND source_file_id IN (${marks(uploads.length)}) AND hidden = 0 ORDER BY source_file_id, page_number`, o.userId, ...uploads)) {
      pagesOf.set(p.source_file_id as string, [...(pagesOf.get(p.source_file_id as string) ?? []), p]);
    }
    for (const d of documents) {
      const covered = (pagesOf.get(d.source_file_id as string) ?? []).filter(p => (p.page_number as number) >= (d.page_start as number) && (p.page_number as number) <= (d.page_end as number));
      for (const p of covered) {
        if (pageIds.has(p.id as string)) continue;
        pageIds.add(p.id as string);
        // An empty path is a page whose image is left out (its file could not be read): the page goes without one, as if scans were not shared.
        const to = o.includeScans ? o.imagePathOf(p.id as string, p.image_path as string) : '';
        if (to) images.push({ pageId: p.id as string, from: p.image_path as string, to });
        insert('pages', cut('pages', p, { image_path: to }));
      }
    }

    for (const d of documents) {
      insert('documents', cut('documents', d, Object.fromEntries(['title', 'ai_summary'].filter(c => !told(d.id, c)).map(c => [c, null]))));
    }

    const onPage = (r: Record<string, unknown>) => pageIds.has(r.page_id as string);
    for (const f of rows(`SELECT * FROM extracted_fields WHERE user_id = ? AND document_id IN (${inDocs})`, o.userId, ...docs).filter(onPage)) {
      insert('extracted_fields', cut('extracted_fields', f));
    }
    const results = rows(`SELECT * FROM measurements WHERE user_id = ? AND document_id IN (${inDocs})`, o.userId, ...docs).filter(onPage);
    for (const m of results) {
      insert('measurements', cut('measurements', m));
    }
    const tests = new Set(results.map(m => m.canonical));
    for (const h of rows('SELECT * FROM hidden_tests WHERE user_id = ?', o.userId)) if (tests.has(h.canonical)) insert('hidden_tests', cut('hidden_tests', h));

    // A stamp is read from a document's last page, so it goes only with that page.
    const lastHidden = new Set(rows(`SELECT d.id FROM documents d JOIN pages p ON p.user_id = d.user_id AND p.source_file_id = d.source_file_id AND p.page_number = d.page_end
      WHERE d.user_id = ? AND d.id IN (${inDocs}) AND p.hidden = 1`, o.userId, ...docs).map(d => d.id as string));
    const links = rows(`SELECT * FROM document_doctors WHERE user_id = ? AND document_id IN (${inDocs})`, o.userId, ...docs)
      .filter(l => told(l.document_id, 'doctors') && !(l.source === 'stamp' && lastHidden.has(l.document_id as string)));
    const doctorIds = [...new Set(links.map(l => l.doctor_id as string))];
    if (doctorIds.length > 0) {
      for (const d of rows(`SELECT * FROM doctors WHERE user_id = ? AND id IN (${marks(doctorIds.length)})`, o.userId, ...doctorIds)) {
        insert('doctors', cut('doctors', d));
      }
    }
    for (const l of links) insert('document_doctors', cut('document_doctors', l));

    const tagLinks = rows(`SELECT * FROM document_tags WHERE user_id = ? AND document_id IN (${inDocs})`, o.userId, ...docs).filter(l => told(l.document_id, 'tags'));
    const tagIds = [...new Set(tagLinks.map(l => l.tag_id as number))];
    if (tagIds.length > 0) {
      for (const t of rows(`SELECT * FROM tags WHERE user_id = ? AND id IN (${marks(tagIds.length)})`, o.userId, ...tagIds)) insert('tags', cut('tags', t));
    }
    for (const l of tagLinks) insert('document_tags', cut('document_tags', l));

    // The owner's kept wording of the texts that are now in the copy, and of no other (a tag or an episode the link does not show stays out).
    const kept = new Set<string>();
    const hold = (kind: string, text: unknown) => { const clean = typeof text === 'string' ? text.trim() : ''; if (clean) kept.add(`${kind}\u0000${clean}`); };
    for (const d of rows(`SELECT specialty FROM doctors WHERE user_id = ? AND id IN (${marks(doctorIds.length)})`, o.userId, ...doctorIds)) hold('specialty', d.specialty);
    for (const t of rows(`SELECT name FROM tags WHERE user_id = ? AND id IN (${marks(tagIds.length)})`, o.userId, ...tagIds)) hold('tag', t.name);
    for (const m of results) hold('test', m.name);
    // What the patient wrote for this link's reader, as the copy carries it (T-65).
    for (const text of o.link.overviewTexts ?? []) hold('overview', text);

    // Only the confirmed links between two documents both shared.
    for (const l of rows(`SELECT * FROM document_links WHERE user_id = ? AND state = 'confirmed' AND from_document_id IN (${inDocs}) AND to_document_id IN (${inDocs})`, o.userId, ...docs, ...docs)) {
      insert('document_links', cut('document_links', l));
    }

    // Confirmed episodes whose every document is shared: one with a document outside the link would show its dates or provider.
    const shared = new Set(docs);
    const members = rows(`SELECT episode_id, document_id, user_id FROM episode_documents WHERE user_id = ? AND episode_id IN (SELECT episode_id FROM episode_documents WHERE user_id = ? AND document_id IN (${inDocs}))`, o.userId, o.userId, ...docs);
    const byEpisode = new Map<string, Array<Record<string, unknown>>>();
    for (const m of members) byEpisode.set(m.episode_id as string, [...(byEpisode.get(m.episode_id as string) ?? []), m]);
    const whole = [...byEpisode].filter(([, list]) => list.every(m => shared.has(m.document_id as string))).map(([id]) => id);
    if (whole.length > 0) {
      for (const e of rows(`SELECT * FROM episodes WHERE user_id = ? AND state = 'confirmed' AND id IN (${marks(whole.length)})`, o.userId, ...whole)) {
        insert('episodes', cut('episodes', e));
        for (const m of byEpisode.get(e.id as string) ?? []) insert('episode_documents', cut('episode_documents', m));
      }
    }

    for (const e of rows(`SELECT title FROM episodes WHERE user_id = ? AND state = 'confirmed' AND id IN (${marks(whole.length)})`, o.userId, ...whole)) hold('episode', e.title);
    for (const row of rows('SELECT * FROM term_translations WHERE user_id = ?', o.userId)) {
      if (kept.has(`${row.kind}\u0000${row.source_text}`)) insert('term_translations', cut('term_translations', row));
    }

    for (const e of rows(`SELECT * FROM document_embeddings WHERE user_id = ? AND document_id IN (${inDocs})`, o.userId, ...docs).filter(x => !ownerWrote.has(x.document_id as string))) {
      insert('document_embeddings', cut('document_embeddings', e));
    }
  });
  copy();

  // The link as the recipient's core knows it: the documents named one by one, no approval (the key is the approval), chat as the owner set it.
  insert('share_links', {
    id: o.link.id, user_id: o.userId, label: o.link.label, scope: 'document_ids', scope_value: JSON.stringify(docs),
    created_at: o.link.createdAt, expires_at: o.link.expiresAt, include_scans: o.includeScans ? 1 : 0, language: o.link.language,
    require_approval: 0, allow_chat: o.link.allowChat ? 1 : 0, allow_download: o.link.allowDownload ? 1 : 0, overview: o.link.overview ?? null,
  });
  return { images };
}
