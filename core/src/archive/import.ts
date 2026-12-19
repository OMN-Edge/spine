import { cleanVisitKey } from '../clinic-record.js';
import { fileSystem } from '../files.js';
import path from 'path';
import { getStore } from '../store/index.js';
import { acceptFile, newUploadPath } from '../ingestion/accept-upload.js';
import { detectFileKind, MIME_OF } from '../file-kind.js';
import { logger } from '../logger.js';
import { claimsToBeExport, documentFingerprint, READABLE_VERSIONS, MANIFEST_NAME, MAX_MANIFEST_BYTES, manifestSchema, type Manifest } from './manifest.js';
import { ALL } from '../ingestion/upload-documents.js';
import { startRestore } from './import-file.js';
import { addLeftOvers, keepDescription, keptReport, type LinkEnd } from './restore-again.js';
import { LinkRestore, type FailedLink } from './import-links.js';
import { getJobStatus } from '../ingestion/jobs.js';
import { restoreDirectory } from './directory.js';
import { ZipReader, ZipTooLarge } from './zip-read.js';
import { saveNow } from '../work.js';
import { personIdentity } from '../identity.js';
import { linkingEnabled } from '../config.js';
import { startIngestionJob } from '../ingestion/pipeline.js';
import { v4 as uuidv4 } from 'uuid';
import type { ImportItem, ImportReport } from '../store/types.js';

/**
 * A zip that was uploaded. Two kinds, told apart by what is in it and not by its name:
 *
 *  - a **Spine export**: `manifest.json` at the top, in the export format. Its files are restored from what the
 *    manifest says was read from them, with no model and nothing sent anywhere; documents already in the archive
 *    are recognised and left out.
 *  - **anything else**: a folder of files someone zipped. Each PDF (and each photo, if photos are allowed) in it is
 *    uploaded as if it had been sent on its own, so it is read the way an upload is.
 *
 * What comes back is one entry per file found, shaped like the answer to a single upload, plus one `zip` entry
 * saying what the zip turned out to be.
 */
const MAX_FILE_BYTES = 200 * 1024 * 1024;
/** What a whole zip may expand to, however many files it holds. */
const MAX_TOTAL_BYTES = 4 * 1024 * 1024 * 1024;
/** Entries of a plain zip that are looked at; the rest are not read. */
const MAX_PLAIN_ENTRIES = 500;

type Entry = Record<string, unknown>;

/** Where a file from a zip is kept: a new upload's path, with its name's extension if it is a plain one (a few letters or digits), else `.bin`. */
function uploadPathFor(userId: string, name: string) {
  const ext = path.extname(name).toLowerCase().slice(0, 8);
  return newUploadPath(userId, /^\.[a-z0-9]+$/.test(ext) ? ext : '.bin');
}

/** A document's fingerprint from its file's pages (`documentFingerprint`): the words of the pages it holds that are not set aside, in their order. */
function fingerprintOf(pages: Array<{ number: number; hidden: boolean; raw_text: string | null }>, doc: { page_start: number; page_end: number }): string | null {
  return documentFingerprint(pages.filter(p => !p.hidden && p.number >= doc.page_start && p.number <= doc.page_end).sort((a, b) => a.number - b.number).map(p => p.raw_text));
}

/** Whose name a person's records go by, folded for comparing: no accents, no case, one space. */
const folded = (name: string) => name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();

/** Why a whole zip was refused, of the reasons a report is kept for: a zip that was one, and that the person may want to look at again. */
const REPORTED_REFUSALS = ['zip_unreadable', 'zip_empty', 'too_large', 'export_invalid', 'export_version'];

export async function importZip(userId: string, zipPath: string, filename: string | null, options: { anyPerson?: boolean } = {}): Promise<Entry[]> {
  const results = await importAny(userId, zipPath, filename, options);
  // A zip refused as a whole says so on the Upload page until it is ticked, as one that was imported does.
  const refused = results.length === 1 && results[0]!.skipped === true && REPORTED_REFUSALS.includes(String(results[0]!.reason)) ? results[0]! : null;
  if (refused) {
    const id = uuidv4();
    await report(userId, { id, filename, kind: 'refused', summary: { reason: refused.reason }, items: [], created_at: new Date().toISOString() });
    refused.report = id;
  }
  return results;
}

/** Keeps what the page shows of a zip; a report that cannot be kept does not undo the import (the page still has the answer). */
async function report(userId: string, r: Omit<ImportReport, 'seen_at'>): Promise<boolean> {
  try {
    await getStore().importReports.create(userId, r);
    return true;
  } catch (err) {
    logger.warn('the report of a zip could not be kept', { error: err instanceof Error ? err.message : String(err) });
    return false;
  }
}

async function importAny(userId: string, zipPath: string, filename: string | null, options: { anyPerson?: boolean }): Promise<Entry[]> {
  let zip: ZipReader;
  try {
    zip = await ZipReader.open(zipPath);
  } catch (err) {
    logger.warn('a zip could not be opened', { error: err instanceof Error ? err.message : String(err) });
    // Something not called a zip that only looks like one is just a file of a kind we do not keep.
    return [{ skipped: true, reason: /\.zip$/i.test(filename ?? '') ? 'zip_unreadable' : 'not_pdf', filename }];
  }
  try {
    // A Word, Excel or PowerPoint file is a zip of XML: a document of a kind we do not read, not a folder of files.
    if (zip.entries.some(e => e.name === '[Content_Types].xml')) {
      zip.close();
      return [{ skipped: true, reason: 'not_pdf', filename }];
    }
    if (zip.entries.some(e => e.name === MANIFEST_NAME)) {
      const spine = await importExport(userId, zip, filename, options);
      if (spine) return spine;
    }
    return await importPlain(userId, zip, filename);
  } catch (err) {
    logger.warn('a zip could not be imported', { error: err instanceof Error ? err.message : String(err) });
    return [{ skipped: true, reason: err instanceof ZipTooLarge ? 'too_large' : 'zip_unreadable', filename }];
  } finally {
    zip.close();
  }
}

/** Null when `manifest.json` is not a Spine export at all: the zip is then an ordinary one that happens to hold a file of that name. */
async function importExport(userId: string, zip: ZipReader, filename: string | null, options: { anyPerson?: boolean }): Promise<Entry[] | null> {
  let parsed: unknown;
  try {
    parsed = JSON.parse((await zip.readBuffer(MANIFEST_NAME, MAX_MANIFEST_BYTES)).toString('utf8'));
  } catch (err) {
    if (err instanceof ZipTooLarge) throw err;
    return null;
  }
  const claim = claimsToBeExport(parsed);
  if (!claim) return null;
  // A newer export may mean something this version would misread: refuse rather than guess.
  if (!READABLE_VERSIONS.includes(claim.version)) return [{ skipped: true, reason: 'export_version', filename }];
  const checked = manifestSchema.safeParse(parsed);
  if (!checked.success) return [{ skipped: true, reason: 'export_invalid', filename }];
  const manifest: Manifest = checked.data;
  // An export of another person's records is asked about before anything is restored: restored here, they would be filed as this person's. Only where both have a name.
  const here = personIdentity().name;
  if (!options.anyPerson && manifest.person && here && folded(manifest.person.name) !== folded(here)) {
    return [{ skipped: true, reason: 'export_other_person', filename, person: manifest.person.name, here }];
  }

  const store = getStore();
  const known = await knownFingerprints(userId);
  // Whether the archive held records before: only then are the new documents looked at for links to the old (`LinkRestore`).
  const intoRecords = (await store.sourceFiles.listFor(userId)).length > 0;
  const results: Entry[] = [];
  // `duplicates`: documents already here, whose copies here were kept as they are; `linking`: the new ones are being looked at for links to what was here (a model call each).
  const summary = { kind: 'spine', filename, exported_at: manifest.exported_at, files: manifest.files.length, documents: 0, restored: 0, duplicates: 0, failed: 0, linking: false };
  // The visits this archive holds, by the key their files came in: a replaced_by naming one of them is kept, one naming none is not.
  const inArchive = new Set(manifest.files.map(f => cleanVisitKey(f.delivery_id)).filter((k): k is string => !!k));
  let total = 0;
  logger.info('restoring an export', { files: manifest.files.length, madeBy: manifest.made_by ? `${manifest.made_by.version} ${manifest.made_by.commit.slice(0, 12)}` : 'unknown' });
  // The upload each file of the zip became, by place: a file that fails keeps, with what the export said of it, the links and episodes that name it.
  const uploadOf = new Map<number, string>();
  const links = new LinkRestore(userId, manifest.links, manifest.episodes, intoRecords, (fileIndex, left, episodes) => {
    const id = uploadOf.get(fileIndex);
    const named = (e: FailedLink['from']): LinkEnd | null => ('file' in e ? (uploadOf.has(e.file) ? { upload: uploadOf.get(e.file)!, document: e.document } : null) : e);
    const kept = left.flatMap(l => { const from = named(l.from); const to = named(l.to); return from && to ? [{ ...l, from, to }] : []; });
    if (id) void addLeftOvers(userId, id, kept, episodes);
  });
  const linking = intoRecords && linkingEnabled();
  /** A document of the export already held: what the export says of it (its links, its episode) is told of the archive's own. */
  const holdKnown = (fileIndex: number, prints: Array<string | null>, which: (i: number) => boolean = () => true) =>
    prints.forEach((p, i) => { const id = p ? known.get(p)?.documentId : undefined; if (id && which(i)) links.hold(fileIndex, i, id); });
  // The directory goes back first, so a document names the same person whichever file it is in.
  const people = await restoreDirectory(userId, manifest);

  let lastStamp = 0;
  const unread: string[] = [];
  // What the page lists of this zip (`import_reports`). A restore runs after the answer, so one that fails is marked once the report is kept, or before, here.
  const reportId = uuidv4();
  const items: ImportItem[] = [];
  let kept = false;
  const failedEarly = new Set<number>();
  const restoreFailed = (fileIndex: number) => {
    if (kept) void getStore().importReports.fileFailed(userId, reportId, fileIndex).catch(err => logger.warn('a failed restore could not be marked in its report', { error: err instanceof Error ? err.message : String(err) }));
    else failedEarly.add(fileIndex);
  };
  // The uploads this import made, by id, with the file's name: a copy found among them is one the zip holds twice, not one the archive had.
  const madeHere = new Map<string, string | null>();
  /** The documents of a file that are already held, told apart: those the archive had (counted together) and those the zip holds twice (each named). */
  const heldItems = (file: Manifest['files'][number], indexes: number[], already: Array<{ sourceFileId: string } | null>, outcome: 'already' | 'set_aside'): ImportItem[] => {
    const repeated = indexes.filter(i => madeHere.has(already[i]!.sourceFileId));
    const theirs = indexes.length - repeated.length;
    return [
      ...(theirs > 0 ? [{ file: file.original_filename, outcome, documents: theirs }] : []),
      ...repeated.map(i => ({ file: file.original_filename, outcome: 'repeated' as const, documents: 1, document: file.documents[i]!.title ?? null, also: madeHere.get(already[i]!.sourceFileId) ?? null })),
    ];
  };
  for (const [fileIndex, file] of manifest.files.entries()) {
    summary.documents += file.documents.length;
    const { fileId, filePath } = uploadPathFor(userId, file.path);
    let saved: { checksum: string; bytes: number };
    try {
      saved = await zip.extractTo(file.path, filePath, Math.min(MAX_FILE_BYTES, MAX_TOTAL_BYTES - total));
    } catch (err) {
      fileSystem().rmSync(filePath);
      summary.failed += file.documents.length;
      const reason = err instanceof ZipTooLarge ? 'too_large' : 'export_file_missing';
      items.push({ file: file.original_filename, outcome: 'skipped', reason, documents: file.documents.length });
      results.push({ skipped: true, reason, filename: file.original_filename });
      continue;
    }
    total += saved.bytes;

    const kind = detectFileKind(filePath);
    if (kind === null) {
      fileSystem().rmSync(filePath);
      summary.failed += file.documents.length;
      items.push({ file: file.original_filename, outcome: 'skipped', reason: 'not_pdf', documents: file.documents.length });
      results.push({ skipped: true, reason: 'not_pdf', filename: file.original_filename });
      continue;
    }

    // The same file already held: nothing to restore; its documents stand for the export's (by their words, which a regrouping does not change).
    const existing = await store.sourceFiles.findByChecksumFor(userId, saved.checksum);
    // Unless it is this file restored from an export before, and that restore failed: it has nothing in it, and is restored now, into the same upload, from this zip.
    // Not while it is being restored again from its row: one restore at a time, and the report does not mark failed what that restore may still do.
    const again = existing && existing.status === 'error' && existing.from_export && !madeHere.has(existing.id) && getJobStatus(existing.id)?.status !== 'processing' ? existing : null;
    if (existing && !again) {
      holdKnown(fileIndex, file.documents.map(d => fingerprintOf(file.pages, d)));
      fileSystem().rmSync(filePath);
      summary.duplicates += file.documents.length;
      // The same file twice in the zip: its second copy is left out, which the person is asked to check.
      items.push(madeHere.has(existing.id)
        ? { file: file.original_filename, outcome: 'repeated', documents: file.documents.length, also: madeHere.get(existing.id) ?? null }
        : { file: file.original_filename, outcome: 'already', documents: file.documents.length });
      results.push({ skipped: true, reason: 'duplicate', existing_id: existing.id, filename: file.original_filename });
      continue;
    }

    // Documents whose words are already in the archive, from a file cut differently (one document exported on its own).
    const prints = file.documents.map(d => fingerprintOf(file.pages, d));
    const already = prints.map(p => (p ? known.get(p) ?? null : null));
    if (file.documents.length > 0 && already.every(a => a !== null)) {
      holdKnown(fileIndex, prints);
      fileSystem().rmSync(filePath);
      summary.duplicates += file.documents.length;
      items.push(...heldItems(file, file.documents.map((_, i) => i), already, 'already'));
      results.push({ skipped: true, reason: 'duplicate', existing_id: already[0]!.sourceFileId, filename: file.original_filename });
      continue;
    }
    const setAside = new Set(already.flatMap((a, i) => (a ? [i] : [])));
    if (setAside.size > 0) items.push(...heldItems(file, [...setAside], already, 'set_aside'));
    // Restored again: the upload that failed keeps its file (the same bytes), so the copy just taken out of the zip goes.
    if (again) fileSystem().rmSync(filePath);
    const uploadId = again?.id ?? fileId;
    const uploadPath = again?.file_path ?? filePath;
    madeHere.set(uploadId, file.original_filename);
    uploadOf.set(fileIndex, uploadId);
    holdKnown(fileIndex, prints, i => setAside.has(i));
    summary.duplicates += setAside.size;
    summary.restored += file.documents.length - setAside.size;
    for (const p of prints) if (p) known.set(p, { sourceFileId: uploadId }); // two copies inside one zip are one document

    // When it was uploaded, as the export says (an export from before version 4 does not: then now). Each file is after the one before it in the manifest, which lists them
    // oldest first, so two that tie, or one of an older export, keep their order; a time still to come is not believed.
    const said = file.uploaded_at ? Date.parse(file.uploaded_at) : NaN;
    lastStamp = Math.max(Number.isNaN(said) || said > Date.now() ? Date.now() : said, lastStamp + 1);
    // Which visit replaced this one: a key in the form, naming a visit this archive holds or the owner already does; anything else (one document exported on its own) is dropped.
    const mark = cleanVisitKey(file.replaced_by);
    const replacedBy = mark && (inArchive.has(mark) || (await store.sourceFiles.holdsVisit(userId, mark))) ? mark : null;
    if (!again) await store.sourceFiles.create(userId, {
      id: fileId, uploadedAt: new Date(lastStamp).toISOString(), receivedAt: new Date().toISOString(), originalFilename: file.original_filename, filePath, mimeType: MIME_OF[kind], checksum: saved.checksum, photoSet: file.photo_set, fromExport: true,
      sentBy: file.sent_by, deliveryId: cleanVisitKey(file.delivery_id), replacedBy, clinicRecord: file.clinic_record ? JSON.stringify(file.clinic_record) : null,
    });
    // A file that had not been read is read now, as an upload is: there is nothing of it to restore.
    if (file.pages.length === 0) {
      items.push({ file: file.original_filename, outcome: 'unread' });
      unread.push(uploadId);
      results.push({ id: uploadId, status: 'processing', restored: false });
      continue;
    }
    links.expect();
    items.push({ file: file.original_filename, outcome: 'restored', documents: file.documents.length - setAside.size, at: fileIndex });
    // The earlier import's report line for a file restored again here, turned back to restored when it is.
    const earlier = again ? await keptReport(userId, uploadId) : null;
    // What the export says of the file, kept until it is restored, so a restore that fails can be run again without the zip (`restore-again.ts`).
    await keepDescription(userId, uploadId, { made_by: manifest.made_by, file, set_aside: [...setAside], people, report: { id: reportId, at: fileIndex }, linking });
    startRestore(userId, uploadId, uploadPath, kind !== 'pdf', file, setAside, people, ids => {
      links.finished(fileIndex, ids);
      if (ids === null) restoreFailed(fileIndex);
      else {
        void store.exportRestores.remove(userId, uploadId).catch(err => logger.warn('what an export said of a restored file could not be removed', { error: err instanceof Error ? err.message : String(err) }));
        if (earlier && earlier.id !== reportId) void store.importReports.fileRestored(userId, earlier.id, earlier.at).catch(err => logger.warn('a report line could not be turned back to restored', { error: err instanceof Error ? err.message : String(err) }));
      }
    });
    results.push({ id: uploadId, status: 'processing', restored: true });
  }
  // The links are written when the last file has been restored: one may join documents of two files.
  links.sealed();
  summary.linking = intoRecords && summary.restored > 0 && linkingEnabled();
  if (await report(userId, { id: reportId, filename, kind: 'spine', summary: { ...summary }, items, created_at: new Date().toISOString() })) {
    kept = true;
    (summary as Record<string, unknown>).report = reportId;
    for (const at of failedEarly) restoreFailed(at);
  }
  // Kept and saved to the vault before any is read, as the files of an ordinary zip are.
  if (unread.length > 0) {
    await saveNow();
    for (const id of unread) startIngestionJob(id, userId);
  }
  return [{ zip: summary }, ...results];
}

/** Every document's fingerprint in the archive, to recognise a copy, with the document it is. The documents are listed once for all the uploads; the pages, upload by upload. */
async function knownFingerprints(userId: string): Promise<Map<string, { sourceFileId: string; documentId?: string }>> {
  const store = getStore();
  const known = new Map<string, { sourceFileId: string; documentId?: string }>();
  const documents = await store.documents.listFor(userId, { includeHidden: true, limit: ALL, offset: 0 });
  for (const upload of await store.sourceFiles.listFor(userId)) {
    if (upload.status !== 'done') continue;
    const pages = (await store.pages.listForSourceFile(userId, upload.id)).map(p => ({ number: p.page_number, hidden: !!p.hidden, raw_text: p.raw_text }));
    for (const d of documents) {
      if (d.source_file_id !== upload.id) continue;
      const print = fingerprintOf(pages, d);
      if (print) known.set(print, { sourceFileId: upload.id, documentId: d.id });
    }
  }
  return known;
}

/** Hidden files, folders, and what a Mac leaves in a zip. */
const ignorable = (name: string) => name.endsWith('/') || name.split('/').some(part => part.startsWith('.') || part === '__MACOSX');

async function importPlain(userId: string, zip: ZipReader, filename: string | null): Promise<Entry[]> {
  const candidates = zip.entries.filter(e => !ignorable(e.name));
  const results: Entry[] = [];
  const summary: Record<string, unknown> & { files: number; accepted: number; duplicates: number; refused: number } = { kind: 'plain', filename, files: 0, accepted: 0, duplicates: 0, refused: 0 };
  const items: ImportItem[] = [];
  let total = 0;
  // The files are kept first, all of them, and saved to the vault; only then are they read. Saving is the part that needs the page open, and it is
  // short; a page closed after it loses nothing, since any device that opens the account reads what waits (`work.ts`).
  const held: string[] = [];

  for (const entry of candidates.slice(0, MAX_PLAIN_ENTRIES)) {
    const { fileId, filePath } = uploadPathFor(userId, entry.name);
    const shown = path.basename(entry.name);
    summary.files += 1;
    try {
      const saved = await zip.extractTo(entry.name, filePath, Math.min(MAX_FILE_BYTES, MAX_TOTAL_BYTES - total));
      total += saved.bytes;
      const outcome = await acceptFile(userId, { id: fileId, path: filePath, filename: shown, checksum: saved.checksum }, { hold: true });
      if ('id' in outcome) { summary.accepted += 1; if (!outcome.retried) held.push(outcome.id); items.push({ file: shown, outcome: 'added' }); }
      else if (outcome.reason === 'duplicate') { summary.duplicates += 1; items.push({ file: shown, outcome: 'already' }); }
      else { summary.refused += 1; items.push({ file: shown, outcome: 'skipped', reason: outcome.reason ?? null }); }
      results.push(outcome);
    } catch (err) {
      fileSystem().rmSync(filePath);
      summary.refused += 1;
      items.push({ file: shown, outcome: 'skipped', reason: err instanceof ZipTooLarge ? 'too_large' : 'not_pdf' });
      results.push({ skipped: true, reason: err instanceof ZipTooLarge ? 'too_large' : 'not_pdf', filename: shown });
      if (total >= MAX_TOTAL_BYTES) break;
    }
  }
  if (candidates.length > MAX_PLAIN_ENTRIES) {
    summary.refused += candidates.length - MAX_PLAIN_ENTRIES;
    items.push({ file: null, outcome: 'skipped', reason: 'too_many_files', documents: candidates.length - MAX_PLAIN_ENTRIES });
  }
  if (summary.files > 0) {
    const id = uuidv4();
    if (await report(userId, { id, filename, kind: 'plain', summary: { ...summary }, items, created_at: new Date().toISOString() })) summary.report = id;
  }
  await saveNow();
  for (const id of held) startIngestionJob(id, userId);
  if (summary.files === 0) return [{ skipped: true, reason: 'zip_empty', filename }];
  return [{ zip: summary }, ...results];
}
