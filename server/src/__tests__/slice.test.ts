import { describe, it, expect, beforeAll } from 'vitest';
import { accountsSchema } from 'spine-core/store/sqlite/schema-accounts.js';
import { recordsSchema } from 'spine-core/store/sqlite/schema-records.js';
import { v4 as uuidv4 } from 'uuid';
import { openDatabase } from 'spine-core/store/sqlite/connection.js';
import { openNative } from 'spine-core/testing/driver-native.js';
import { createSqliteStoreWith } from 'spine-core/store/sqlite/store.js';
import { copySlice } from 'spine-core/store/sqlite/slice.js';
import type { Database } from 'spine-core/store/sqlite/driver.js';
import { resetStore, getStore } from 'spine-core/store/index.js';
import { buildTestApp } from './helpers/app.js';
import { OWNER_ID, seedDocument, seedPage, seedSourceFile } from './helpers/seed.js';
import { readFileSync } from 'fs';
import path from 'path';

/**
 * The copy a share is made of must hold what the recipient may read and nothing else, because the browser that opens it holds the
 * whole file. This builds one from an owner's records that include things that must stay out, and looks at every table of the result.
 */
const SCHEMA = `${accountsSchema}\n${recordsSchema}`;

describe('the copy a share is made of', () => {
  let source: Database;
  let shared: string[];
  let outside: string;
  let sourceStore: ReturnType<typeof createSqliteStoreWith>;

  async function seed() {
    const upload = await seedSourceFile({ status: 'done', filePath: '/home/owner/data/originals/jane-example-labs.pdf' });
    const p1 = await seedPage(upload, { pageNumber: 1, imagePath: '/home/owner/data/pages/p1.png', rawText: 'Hemoglobin 13.5 g/dL for Jane Example' });
    const p2 = await seedPage(upload, { pageNumber: 2, imagePath: '/home/owner/data/pages/p2.png', rawText: 'second page text' });
    const a = await seedDocument({ sourceFileId: upload, withPage: false, aiSummary: 'a lab report', tags: ['labs', 'private'] });
    const b = await seedDocument({ withPage: true, aiSummary: 'unrelated visit', tags: ['visit'] });
    const store = getStore();
    await store.documents.setPageEnd(OWNER_ID, a.id, 2);
    await store.fields.create(OWNER_ID, { id: uuidv4(), documentId: a.id, pageId: p1, label: 'Finding', value: 'normal', sourceSnippet: 'Hemoglobin 13.5 g/dL for Jane Example', bbox: { x0: 1, y0: 2, x1: 3, y1: 4 }, confidence: 0.9 });
    await store.measurements.create(OWNER_ID, { id: uuidv4(), documentId: a.id, pageId: p1, name: 'Hemoglobin', canonical: 'hemoglobin', valueText: '13.5', valueNum: 13.5, unit: 'g/dL', refLow: 12, refHigh: 16, flag: 'normal', takenOn: '2026-01-15', sourceSnippet: 'Hemoglobin 13.5', bbox: null, confidence: 0.9 });
    await store.measurements.create(OWNER_ID, { id: uuidv4(), documentId: b.id, pageId: b.pageId!, name: 'Glucose', canonical: 'glucose', valueText: '5.1', valueNum: 5.1, unit: 'mmol/L', refLow: null, refHigh: null, flag: null, takenOn: '2026-02-01', sourceSnippet: null, bbox: null, confidence: 0.9 });
    // Both hidden from Trends: a reader is told of the one in the copy, and not that the other exists.
    await store.measurements.setHidden(OWNER_ID, 'hemoglobin', true);
    await store.measurements.setHidden(OWNER_ID, 'glucose', true);
    const doctor = (await store.doctors.upsert(OWNER_ID, { name: 'Dr. Ioana Example', specialty: 'cardiology', licenseCode: 'X12345' }, new Date().toISOString()))!;
    await store.doctors.link(OWNER_ID, a.id, doctor, 'author', 'text', 'X12345');
    await store.doctors.link(OWNER_ID, b.id, doctor, 'author');
    await store.links.add(OWNER_ID, { from_document_id: a.id, to_document_id: b.id, kind: 'follow_up', source: 'owner', state: 'confirmed', reason: '{"tests":["secret"]}' }, new Date().toISOString());
    return { a: a.id, b: b.id, p2 };
  }

  beforeAll(async () => {
    await buildTestApp();
    source = openDatabase(':memory:', openNative, undefined, 'full');
    sourceStore = createSqliteStoreWith({ adapter: 'sqlite', location: ':memory:' }, () => source, SCHEMA);
    resetStore(sourceStore);
    await sourceStore.users.create({ id: OWNER_ID, email: 'owner@spine.test', passwordHash: 'h', createdAt: new Date().toISOString(), verifiedAt: new Date().toISOString() });
    const s = await seed();
    shared = [s.a];
    outside = s.b;
  });

  const slice = (options: { includeText: boolean; includeScans: boolean; allowChat?: boolean; overviewTexts?: string[] }) => {
    const dest = openDatabase(':memory:', openNative, undefined, 'full');
    const result = copySlice(source, dest, {
      userId: OWNER_ID, documentIds: shared, includeText: options.includeText, includeScans: options.includeScans,
      link: { id: 'link-1', label: 'for the cardiologist', createdAt: '2026-10-01T00:00:00.000Z', expiresAt: '2026-10-08T00:00:00.000Z', language: 'en', allowChat: options.allowChat ?? false, overview: null, overviewTexts: options.overviewTexts },
      imagePathOf: id => `/share/pages/${id}.png`,
    });
    const all = (sql: string) => dest.prepare(sql).all() as Array<Record<string, unknown>>;
    const everything = () => JSON.stringify((all("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '%fts%' AND name NOT LIKE 'sqlite_%'")).flatMap(t => all(`SELECT * FROM ${t.name as string}`)));
    return { dest, result, all, everything };
  };

  it('holds the shared document with its results, doctors, tags and pages, and nothing of the others', () => {
    const { all } = slice({ includeText: false, includeScans: false });
    expect(all('SELECT id FROM documents').map(r => r.id)).toEqual(shared);
    expect(all('SELECT name FROM measurements').map(r => r.name)).toEqual(['Hemoglobin']);
    expect(all('SELECT canonical FROM hidden_tests').map(r => r.canonical)).toEqual(['hemoglobin']);
    expect(all('SELECT name FROM tags ORDER BY name').map(r => r.name)).toEqual(['labs', 'private']);
    expect(all('SELECT name, specialty FROM doctors')).toEqual([{ name: 'Ioana Example', specialty: 'cardiology' }]);
    expect(all('SELECT page_number FROM pages ORDER BY page_number').map(r => r.page_number)).toEqual([1, 2]);
    expect(all('SELECT id FROM source_files')).toHaveLength(1);
    expect(all('SELECT COUNT(*) AS n FROM documents WHERE id = ?'.replace('?', `'${outside}'`))[0].n).toBe(0);
  });

  it('leaves out what the recipient is not meant to have', () => {
    const { everything, all } = slice({ includeText: false, includeScans: false });
    const text = everything();
    for (const word of ['owner@spine.test', 'jane-example-labs', '/home/owner', 'Jane Example', 'secret', 'unrelated visit', 'Glucose', '"x0"']) expect(text).not.toContain(word);
    expect(all('SELECT raw_text, elements, image_path FROM pages')).toEqual([{ raw_text: '', elements: '[]', image_path: '' }, { raw_text: '', elements: '[]', image_path: '' }]);
    expect(all('SELECT file_path, original_filename, checksum FROM source_files')).toEqual([{ file_path: '', original_filename: 'shared', checksum: null }]);
    expect(all('SELECT source_snippet, bbox_x0 FROM extracted_fields')).toEqual([{ source_snippet: null, bbox_x0: null }]);
    expect(all('SELECT email FROM users')).toEqual([{ email: 'shared@invalid.example' }]);
  });

  it('carries the doctor’s professional code, which the documents print, and where a detail sits on its page with the scans', () => {
    expect(slice({ includeText: false, includeScans: false }).all('SELECT license_code FROM doctors')).toEqual([{ license_code: 'X12345' }]);
    expect(slice({ includeText: false, includeScans: false }).all('SELECT printed_code FROM document_doctors')).toEqual([{ printed_code: 'X12345' }]);
    expect(slice({ includeText: false, includeScans: true }).all('SELECT bbox_x0, bbox_y0, bbox_x1, bbox_y1 FROM extracted_fields')).toEqual([{ bbox_x0: 1, bbox_y0: 2, bbox_x1: 3, bbox_y1: 4 }]);
  });

  it('carries an episode the owner confirmed only when it shares every document of it, never one the app only proposed', async () => {
    const episodes = (s: ReturnType<typeof slice>) => s.all('SELECT title FROM episodes').map(r => r.title);
    const store = getStore();
    await store.episodes.create(OWNER_ID, { id: uuidv4(), title: 'Both documents', state: 'confirmed', source: 'owner', documentIds: [shared[0], outside] }, new Date().toISOString());
    expect(episodes(slice({ includeText: false, includeScans: false }))).toEqual([]);
    await store.episodes.create(OWNER_ID, { id: uuidv4(), title: 'Only a proposal', state: 'proposed', source: 'auto', documentIds: [shared[0]] }, new Date().toISOString());
    expect(episodes(slice({ includeText: false, includeScans: false }))).toEqual([]);
    const id = uuidv4();
    await store.episodes.create(OWNER_ID, { id, title: 'The shared one', state: 'confirmed', source: 'owner', documentIds: [shared[0]] }, new Date().toISOString());
    const copy = slice({ includeText: false, includeScans: false });
    expect(episodes(copy)).toEqual(['The shared one']);
    expect(copy.all('SELECT episode_id, document_id FROM episode_documents')).toEqual([{ episode_id: id, document_id: shared[0] }]);
    await store.episodes.setState(OWNER_ID, id, 'dismissed');
  });

  it('carries page text only when the recipient may ask questions, and images only when scans are allowed', () => {
    const text = slice({ includeText: true, includeScans: false, allowChat: true });
    expect(text.all('SELECT raw_text FROM pages WHERE page_number = 1')[0].raw_text).toContain('Hemoglobin 13.5');
    expect(text.result.images).toEqual([]);
    const scans = slice({ includeText: false, includeScans: true });
    expect(scans.result.images.map(i => i.from).sort()).toEqual(['/home/owner/data/pages/p1.png', '/home/owner/data/pages/p2.png']);
    expect(scans.all('SELECT image_path FROM pages').map(r => r.image_path).sort()).toEqual(scans.result.images.map(i => i.to).sort());
    expect(scans.everything()).not.toContain('/home/owner');
  });

  // SECURITY.md S-46: the owner's notes on a shared document are part of the copy, and the link form says so.
  it('carries the owner’s notes on a shared document, which the link form states', async () => {
    await getStore().documents.update(OWNER_ID, shared[0], { user_notes: 'a note the owner wrote' });
    expect(slice({ includeText: false, includeScans: false }).all('SELECT user_notes FROM documents')).toEqual([{ user_notes: 'a note the owner wrote' }]);
    await getStore().documents.update(OWNER_ID, shared[0], { user_notes: null });
  });

  it('carries the kept translations of what the patient wrote for this link, and of no other overview (T-65)', async () => {
    await sourceStore.termTranslations.put(OWNER_ID, 'it', [{ kind: 'overview', sourceText: 'Control tiroidian', translated: 'Controllo della tiroide' }, { kind: 'overview', sourceText: 'Another link’s note', translated: 'Altro' }], new Date().toISOString());
    const { all } = slice({ includeText: false, includeScans: false, overviewTexts: ['Control tiroidian'] });
    expect(all("SELECT source_text, translated FROM term_translations WHERE kind = 'overview'")).toEqual([{ source_text: 'Control tiroidian', translated: 'Controllo della tiroide' }]);
    expect(all("SELECT source_text FROM term_translations WHERE kind = 'overview'").length).toBe(1);
    expect(slice({ includeText: false, includeScans: false }).all("SELECT source_text FROM term_translations WHERE kind = 'overview'")).toEqual([]);
  });

  it('names the link as the recipient’s core knows it', () => {
    const { all } = slice({ includeText: false, includeScans: false });
    expect(all('SELECT id, scope, scope_value, require_approval, include_scans, allow_chat FROM share_links')).toEqual([
      { id: 'link-1', scope: 'document_ids', scope_value: JSON.stringify(shared), require_approval: 0, include_scans: 0, allow_chat: 0 },
    ]);
  });

  it('keeps only links between documents that are both shared', () => {
    shared = [shared[0], outside];
    const both = slice({ includeText: false, includeScans: false });
    expect(both.all('SELECT kind FROM document_links')).toEqual([{ kind: 'follow_up' }]);
    expect(both.all('SELECT reason FROM document_links')).toEqual([{ reason: null }]);
    shared = [shared[0]];
    expect(slice({ includeText: false, includeScans: false }).all('SELECT * FROM document_links')).toEqual([]);
  });

  // SECURITY.md S-45. Setting a page aside leaves the page and its details out of the copy, but a document's title, summary and notes were
  // written while the page was still read and can say what it said; they are replaced only when the document is read again.
  it('holds a document back while a page set aside has not yet been read out of its summary, and takes it again when it is read', async () => {
    const store = getStore();
    const page = (source.prepare('SELECT id FROM pages WHERE page_number = 2 AND source_file_id = (SELECT source_file_id FROM documents WHERE id = ?)').get(shared[0]) as { id: string }).id;
    await store.pages.setHidden(OWNER_ID, page, true);
    await store.documents.update(OWNER_ID, shared[0], { reviewed: false, needs_reading: true });
    const pending = slice({ includeText: false, includeScans: false });
    expect(pending.all('SELECT id FROM documents')).toEqual([]);
    expect(pending.everything()).not.toContain('a lab report');
    expect(pending.all('SELECT page_number FROM pages')).toEqual([]);

    // read again: the summary no longer says what the page did, and the document returns without the page
    await store.documents.update(OWNER_ID, shared[0], { ai_summary: 'a lab report, first page only', needs_reading: false });
    const read = slice({ includeText: false, includeScans: false });
    expect(read.all('SELECT id, ai_summary FROM documents')).toEqual([{ id: shared[0], ai_summary: 'a lab report, first page only' }]);
    expect(read.all('SELECT page_number FROM pages')).toEqual([{ page_number: 1 }]);

    // a document that is waiting to be read for another reason, with every page shown, is still shared
    await store.pages.setHidden(OWNER_ID, page, false);
    await store.documents.update(OWNER_ID, shared[0], { needs_reading: true });
    expect(slice({ includeText: false, includeScans: false }).all('SELECT id FROM documents').map(r => r.id)).toEqual(shared);
    await store.documents.update(OWNER_ID, shared[0], { needs_reading: false, ai_summary: 'a lab report' });
  });

  // SECURITY.md S-95. A page split off or moved out leaves the document, whose title, summary, tags and doctors were read with it.
  it('leaves out what a reading wrote of a document whose pages changed since, but for what the owner wrote, until it is read again', async () => {
    const store = getStore();
    await store.documents.update(OWNER_ID, shared[0], { title: 'labs and a letter', ai_summary: 'labs, and what the other page said', needs_reading: true });
    const waiting = slice({ includeText: false, includeScans: false });
    expect(waiting.all('SELECT id, title, ai_summary FROM documents')).toEqual([{ id: shared[0], title: null, ai_summary: null }]);
    for (const table of ['document_tags', 'document_doctors', 'doctors', 'tags']) expect(waiting.all(`SELECT * FROM ${table}`)).toEqual([]);
    await store.documents.setEditedColumns(OWNER_ID, shared[0], ['title']);
    expect(slice({ includeText: false, includeScans: false }).all('SELECT title, ai_summary FROM documents')).toEqual([{ title: 'labs and a letter', ai_summary: null }]);
    await store.documents.update(OWNER_ID, shared[0], { needs_reading: false });
    expect(slice({ includeText: false, includeScans: false }).all('SELECT ai_summary FROM documents')).toEqual([{ ai_summary: 'labs, and what the other page said' }]);
  });

  it('carries neither the name of a result on a page set aside nor the doctor whose stamp is on it (S-95)', async () => {
    const store = getStore();
    const page = (source.prepare('SELECT id FROM pages WHERE page_number = 2 AND source_file_id = (SELECT source_file_id FROM documents WHERE id = ?)').get(shared[0]) as { id: string }).id;
    await store.measurements.create(OWNER_ID, { id: uuidv4(), documentId: shared[0], pageId: page, name: 'Set aside test', canonical: 'set aside test', valueText: '1', valueNum: 1, unit: null, refLow: null, refHigh: null, flag: null, takenOn: null, sourceSnippet: null, bbox: null, confidence: 1, ownerEdited: true });
    await store.termTranslations.put(OWNER_ID, 'de', [{ kind: 'test', sourceText: 'Set aside test', translated: 'Beiseite' }], new Date().toISOString());
    const stamped = (await store.doctors.upsert(OWNER_ID, { name: 'Dr. Stamp Example' }, new Date().toISOString()))!;
    await store.doctors.link(OWNER_ID, shared[0], stamped, 'author', 'stamp');
    const before = slice({ includeText: false, includeScans: false }).everything();
    for (const words of ['Set aside test', 'Stamp Example']) expect(before).toContain(words);
    await store.pages.setHidden(OWNER_ID, page, true);
    const text = slice({ includeText: false, includeScans: false }).everything();
    expect(text).toContain('Hemoglobin');
    expect(text).not.toContain('Set aside test');
    expect(text).not.toContain('Stamp Example');
  });
});
