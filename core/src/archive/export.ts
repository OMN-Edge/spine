import { storedClinicRecord } from '../clinic-record.js';
import { buildStamp } from '../build-stamp.js';
import { fileSystem } from '../files.js';
import { newZip } from './zip-write.js';
import { sha256, sha256Hex } from '../digest.js';
import path from 'path';
import { getStore } from '../store/index.js';
import type { Store } from '../store/index.js';
import { personIdentity } from '../identity.js';
import { SUPPORTED_LANGUAGES } from '../languages.js';
import { EDITABLE_COLUMNS, EXPORTED_TERM_KINDS, EXPORT_FORMAT, EXPORT_VERSION, MANIFEST_NAME, type Manifest, type ManifestDocument, type ManifestFile, type ManifestPage } from './manifest.js';
import { extractPdfPages } from './pdf-pages.js';
import { exportDirectory } from './directory.js';
import type { Document, SourceFile } from '../types.js';
import { oneOf } from '../one-of.js';
import { documentsOfUpload } from '../ingestion/upload-documents.js';
import { restoresEnded } from './import-file.js';

/**
 * Export: a zip holding the files and a manifest of what was read from them (see `manifest.ts`). Two sizes of the
 * same thing. One document is trimmed to its own pages, so what you hand someone is not the rest of the file it
 * was scanned with; the whole archive carries every upload as it was, with the grouping, the hidden pages and
 * your edits (what the owner changed and removed, so a new reading still keeps it). The whole archive also carries how the documents are linked (the care chain, with the owner's decisions),
 * the doctors' directory (those no document names, and two people of one name as two), every tag, merged test names and the answers to "are these the same?"; one
 * document carries the doctors it names, and no links, because a link needs both its ends. Neither carries share links (a link is an access someone was given, and its token is not kept)
 * or page images (made again from the file); the whole archive carries the kept translations and whose records they are, a single document neither.
 */
export interface ExportZip {
  stream: AsyncIterable<Uint8Array>;
  /** Safe to put in a header: ASCII letters, digits and dashes. */
  filename: string;
}

export type DocumentExport = ExportZip | 'not_found' | 'no_pages' | 'cannot_trim';

const isEditable = oneOf(EDITABLE_COLUMNS);

const slug = (text: string): string =>
  text.normalize('NFKD').replace(/[^\x20-\x7e]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50);

const stamp = () => new Date().toISOString().slice(0, 10);

/** The checksum is the file's sha256 as it was uploaded; one that is not (an upload from before it was) is worked out. */
async function sha256OfFile(filePath: string): Promise<string> {
  const hash = sha256();
  for await (const chunk of fileSystem().readStream(filePath)) hash.update(chunk as Buffer);
  return hash.hex();
}

/** The documents of an upload, with what was read from each, placed on the pages given by `place`. */
async function documentEntry(
  store: Store,
  userId: string,
  doc: Document,
  pageNumberOf: Map<string, number>,
  start: number,
  end: number,
  /** Where each doctor of the directory is in the manifest's `people`. */
  personOf: Map<string, number>,
  /** Its kept translations too: the whole archive's (a restore then translates nothing twice), not a document handed to someone. */
  withTranslations = false,
): Promise<ManifestDocument> {
  const fallback = start;
  const pageOf = (pageId: string) => pageNumberOf.get(pageId) ?? fallback;
  const [fields, measurements, doctors, tags, links, editedColumns, editedFields, editedMeasurements, removedFields, removedMeasurements] = await Promise.all([
    store.fields.listForDocument(userId, doc.id),
    store.measurements.listForDocument(userId, doc.id),
    store.doctors.forDocument(userId, doc.id),
    store.tags.namesForDocument(userId, doc.id),
    store.doctors.linkInfo(userId, doc.id),
    store.documents.editedColumns(userId, doc.id),
    store.fields.editedIds(userId, doc.id),
    store.measurements.editedIds(userId, doc.id),
    store.fields.removedKeys(userId, doc.id),
    store.measurements.removedKeys(userId, doc.id),
  ]);
  const box = (b: { bbox_x0: number | null; bbox_y0: number | null; bbox_x1: number | null; bbox_y1: number | null }) =>
    b.bbox_x0 !== null && b.bbox_y0 !== null && b.bbox_x1 !== null && b.bbox_y1 !== null
      ? { x0: b.bbox_x0, y0: b.bbox_y0, x1: b.bbox_x1, y1: b.bbox_y1 }
      : null;
  return {
    page_start: start,
    page_end: end,
    title: doc.title,
    doc_date: doc.doc_date,
    provider: doc.provider,
    doc_type: doc.doc_type,
    ai_summary: doc.ai_summary,
    summary_by: doc.summary_by ?? null,
    user_notes: doc.user_notes,
    language: doc.language,
    reviewed: !!doc.reviewed,
    needs_reading: !!doc.needs_reading,
    tags,
    doctors: doctors.map(d => {
      const how = links.find(l => l.doctor_id === d.id && l.role === d.role);
      return {
        name: d.name, specialty: d.specialty, clinic: d.clinic, license_code: d.license_code, role: d.role,
        person: personOf.get(d.id) ?? null, source: how?.source ?? 'text', printed_code: how?.printed_code ?? null,
      };
    }),
    fields: fields.filter(f => pageNumberOf.has(f.page_id)).map(f => ({
      label: f.label, value: f.value, group_no: f.group_no, page: pageOf(f.page_id),
      source_snippet: f.source_snippet, bbox: box(f), confidence: f.confidence, owner_edited: editedFields.has(f.id),
    })),
    measurements: measurements.filter(m => pageNumberOf.has(m.page_id)).map(m => ({
      name: m.name, canonical: m.canonical, value_text: m.value_text, value_num: m.value_num, unit: m.unit,
      ref_low: m.ref_low, ref_high: m.ref_high, flag: m.flag, taken_on: m.taken_on, page: pageOf(m.page_id),
      source_snippet: m.source_snippet, bbox: box(m), confidence: m.confidence, owner_edited: editedMeasurements.has(m.id),
    })),
    owner_edited: editedColumns.filter(isEditable),
    removed_fields: [...removedFields],
    removed_measurements: [...removedMeasurements],
    translations: withTranslations ? await translationsOf(store, userId, doc.id) : [],
  };
}

/** A document's kept translations, as stored. */
async function translationsOf(store: Store, userId: string, documentId: string): Promise<ManifestDocument['translations']> {
  const out: ManifestDocument['translations'] = [];
  for (const language of await store.translations.languagesFor(userId, documentId)) {
    if (!(SUPPORTED_LANGUAGES as readonly string[]).includes(language)) continue;
    const kept = await store.translations.get(userId, documentId, language);
    if (kept) out.push({ language: language as ManifestDocument['translations'][number]['language'], source_hash: kept.sourceHash, content: kept.content });
  }
  return out;
}

/** The kept wording of terms in every language, of the kinds an export carries. */
async function termTranslationsOf(store: Store, userId: string): Promise<Manifest['term_translations']> {
  const kinds = new Set<string>(EXPORTED_TERM_KINDS);
  const out: Manifest['term_translations'] = [];
  for (const language of SUPPORTED_LANGUAGES) {
    for (const t of await store.termTranslations.forLanguage(userId, language)) {
      if (kinds.has(t.kind)) out.push({ kind: t.kind as Manifest['term_translations'][number]['kind'], language, source_text: t.sourceText, translated: t.translated });
    }
  }
  return out;
}

type ExportedPage = {
  id: string; hidden: boolean; rotation: number; raw_text: string | null; extraction_source: ManifestPage['extraction_source'];
  is_continuation: boolean | null; continuation_confidence: number | null;
};

async function pageEntry(store: Store, userId: string, page: ExportedPage, number: number, sourcePage: number, withContinuation = true): Promise<ManifestPage> {
  const context = await store.pages.findGroundingContext(userId, page.id);
  return {
    number,
    source_page: sourcePage,
    hidden: !!page.hidden,
    rotation: page.rotation as ManifestPage['rotation'],
    extraction_source: page.extraction_source,
    raw_text: page.raw_text,
    elements: context?.elements ?? [],
    continuation: withContinuation && page.is_continuation !== null
      ? { is: !!page.is_continuation, confidence: page.continuation_confidence }
      : null,
  };
}

/** The zip: the manifest, then each file as it is (PDFs and photos are already compressed, so they are stored). */
function zipOf(manifest: Manifest, files: Array<{ path: string; from: string | Buffer }>): AsyncIterable<Uint8Array> {
  const zip = newZip();
  zip.addBuffer(Buffer.from(JSON.stringify(manifest, null, 1)), MANIFEST_NAME, { compress: true });
  for (const f of files) {
    if (typeof f.from === 'string') zip.addFile(f.from, f.path);
    else zip.addBuffer(f.from, f.path);
  }
  return zip.finish();
}

/** A document with its upload and the pages the owner has not set aside, in the order they read: what both exports of one document start from. */
async function documentPages(userId: string, documentId: string) {
  const store = getStore();
  const doc = await store.documents.findFor(userId, documentId);
  if (!doc) return 'not_found';
  const upload = await store.sourceFiles.findFor(userId, doc.source_file_id);
  if (!upload) return 'not_found';
  const pages = (await store.pages.listForDocument(userId, documentId)).sort((a, b) => a.page_number - b.page_number);
  if (pages.length === 0) return 'no_pages';
  return { doc, upload, pages };
}

/** One document as its own small export. */
export async function exportDocument(userId: string, documentId: string): Promise<DocumentExport> {
  const store = getStore();
  const found = await documentPages(userId, documentId);
  if (typeof found === 'string') return found;
  const { doc, upload, pages } = found;

  const isPdf = upload.mime_type === 'application/pdf';
  let content: Buffer;
  try {
    content = isPdf ? await extractPdfPages(upload.file_path, pages.map(p => p.source_page)) : fileSystem().readFileSync(upload.file_path);
  } catch {
    return 'cannot_trim';
  }

  const ext = isPdf ? '.pdf' : path.extname(upload.file_path).toLowerCase() || '.bin';
  const entryName = `files/1${ext}`;
  const numbered = new Map(pages.map((p, i) => [p.id, i + 1]));
  // A document's export carries the doctors it names (and not the rest of the directory), so two of one name stay two.
  const named = await store.doctors.forDocument(userId, documentId);
  const personOf = new Map(named.map((d, i) => [d.id, i]));
  const read = await documentEntry(store, userId, doc, numbered, 1, pages.length, personOf);
  // It is handed to someone, so what a page that has left it said stays out, as it does of a share's copy (SECURITY.md S-45, S-95): what is on a page set aside, and until the document is read again what the earlier reading wrote.
  if (pages.length <= doc.page_end - doc.page_start) Object.assign(read, { removed_fields: [], removed_measurements: [] });
  if (doc.needs_reading) {
    const byHand = new Set(await store.documents.editedColumns(userId, documentId));
    if (!byHand.has('title')) read.title = null;
    if (!byHand.has('ai_summary')) read.ai_summary = null;
    if (!byHand.has('tags')) read.tags = [];
    if (!byHand.has('doctors')) read.doctors = [];
  }
  const entry: ManifestFile = {
    path: entryName,
    original_filename: upload.original_filename,
    photo_set: upload.photo_set,
    sent_by: upload.sent_by ?? null,
    delivery_id: upload.delivery_id ?? null,
    replaced_by: upload.replaced_by ?? null,
    clinic_record: storedClinicRecord(upload.clinic_record),
    sha256: sha256Hex(content),
    page_count: pages.length,
    // Handed to someone: when it was uploaded to Spine is not theirs to know.
    uploaded_at: null,
    grouping_confirmed: true,
    // Trimmed to its own pages, whose neighbours are not the ones the reading compared: what it said of them is left out.
    pages: await Promise.all(pages.map(async (p, i) => pageEntry(store, userId, { ...p, hidden: false }, i + 1, i + 1, false))),
    documents: [read],
  };
  const manifest: Manifest = { format: EXPORT_FORMAT, version: EXPORT_VERSION, exported_at: new Date().toISOString(), made_by: buildStamp(), kind: 'document', files: [entry], links: [], episodes: [],
    people: (read.doctors.length > 0 ? named : []).map(d => ({ name: d.name, specialty: d.specialty, clinic: d.clinic, license_code: d.license_code })), tags: [], test_aliases: [], hidden_tests: [], decisions: [],
    term_translations: [], person: null,
  };
  return {
    stream: zipOf(manifest, [{ path: entryName, from: content }]),
    filename: `spine-${slug(doc.title ?? '') || 'document'}-${stamp()}.zip`,
  };
}

/**
 * One document's own pages as a PDF, the pages the owner has not set aside, in the order they read: what an insurer's portal or a doctor who wants files takes. Only for an upload that
 * is a PDF (a photo set is made into one on upload); another kind of original has no pages to cut and is 'not_pdf'.
 */
export async function exportDocumentPdf(userId: string, documentId: string): Promise<Buffer | 'not_found' | 'no_pages' | 'not_pdf' | 'cannot_trim'> {
  const found = await documentPages(userId, documentId);
  if (typeof found === 'string') return found;
  const { upload, pages } = found;
  if (upload.mime_type !== 'application/pdf') return 'not_pdf';
  try {
    return await extractPdfPages(upload.file_path, pages.map(p => p.source_page));
  } catch {
    return 'cannot_trim';
  }
}

/**
 * Everything the person has: every upload with its pages, documents and edits, oldest first. One whose grouping waits for the owner goes as it is, still waiting; one not read
 * yet (waiting for the reading service, or failed) goes as its file alone, to be read when it is restored, so no original is left behind.
 */
export async function exportArchive(userId: string): Promise<ExportZip | 'empty'> {
  // An upload being restored from an import has its pages only once the restore ends; asked for meanwhile, the export waits for it rather than carry the file alone.
  await restoresEnded(userId);
  const store = getStore();
  const uploads = (await store.sourceFiles.listFor(userId)).reverse();
  const entries: ManifestFile[] = [];
  const files: Array<{ path: string; from: string }> = [];
  // Where each exported document sits in the manifest, which is how a link names it (ids are made again on import).
  const placed = new Map<string, { file: number; document: number }>();
  const directory = await exportDirectory(store, userId);

  for (const summary of uploads) {
    const upload: SourceFile | null = await store.sourceFiles.findFor(userId, summary.id);
    if (!upload || !fileSystem().existsSync(upload.file_path)) continue;
    // Pages are written in one transaction with the upload's documents (`pipeline.ts`), so an upload has all of them or none: none until it has been read.
    const pages = upload.status === 'done' ? await store.pages.listForSourceFile(userId, upload.id) : [];
    const documents = pages.length > 0 ? await documentsOfUpload(getStore(), userId, upload.id, { includeHidden: true }) : [];

    const ext = path.extname(upload.file_path).toLowerCase() || '.bin';
    const entryName = `files/${entries.length + 1}${ext}`;
    const numbered = new Map(pages.map(p => [p.id, p.page_number]));
    entries.push({
      path: entryName,
      original_filename: upload.original_filename,
      uploaded_at: upload.uploaded_at,
      grouping_confirmed: pages.length === 0 || upload.grouping_confirmed,
      photo_set: upload.photo_set,
      sent_by: upload.sent_by ?? null,
      delivery_id: upload.delivery_id ?? null,
      replaced_by: upload.replaced_by ?? null,
      clinic_record: storedClinicRecord(upload.clinic_record),
      sha256: /^[0-9a-f]{64}$/.test(upload.checksum ?? '') ? upload.checksum! : await sha256OfFile(upload.file_path),
      page_count: pages.length,
      pages: await Promise.all(pages.map(p => pageEntry(store, userId, p, p.page_number, p.source_page))),
      documents: await Promise.all(documents.map(d => documentEntry(store, userId, d, numbered, d.page_start, d.page_end, directory.personOf, true))),
    });
    documents.forEach((d, document) => placed.set(d.id, { file: entries.length - 1, document }));
    files.push({ path: entryName, from: upload.file_path });
  }

  // The manifest schema asks for at least one file, so an empty archive is reported rather than written as a
  // manifest an import would refuse.
  if (entries.length === 0) return 'empty';
  // A link is kept when both its documents are in the export: all its states, the owner's decisions included (a dismissed pair
  // stays dismissed), and those at a document that is set aside.
  const links = (await store.links.all(userId)).flatMap(l => {
    const from = placed.get(l.from_document_id); const to = placed.get(l.to_document_id);
    return from && to ? [{ from, to, kind: l.kind, source: l.source, state: l.state, reason: l.reason, confidence: l.confidence }] : [];
  });
  // Episodes with the documents they hold that are in the export, all states, so a dismissal stays a dismissal.
  const episodes = (await store.episodes.list(userId)).flatMap(e => {
    const documents = e.document_ids.flatMap(id => (placed.get(id) ? [placed.get(id)!] : []));
    return documents.length > 0 ? [{ title: e.title, state: e.state, source: e.source, documents }] : [];
  });
  const manifest: Manifest = { format: EXPORT_FORMAT, version: EXPORT_VERSION, exported_at: new Date().toISOString(), made_by: buildStamp(), kind: 'archive', files: entries, links, episodes,
    people: directory.people, tags: directory.tags, test_aliases: directory.test_aliases, hidden_tests: directory.hidden_tests, decisions: directory.decisions,
    term_translations: await termTranslationsOf(store, userId),
    // Whose records these are, so a restore into another person's records is asked about first; none where the profile has no name.
    person: personIdentity().name ? { name: personIdentity().name, born: personIdentity().born } : null,
  };
  return { stream: zipOf(manifest, files), filename: `spine-archive-${stamp()}.zip` };
}
