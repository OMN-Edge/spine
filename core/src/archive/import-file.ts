import { requirePageRoom } from '../plan-limits.js';
import { v4 as uuidv4 } from 'uuid';
import { getStore } from '../store/index.js';
import { rasterizePdf } from '../ingestion/rasterize.js';
import { getPageImageDimensions } from '../ingestion/image-size.js';
import { normalisePhoto } from '../ingestion/photo.js';
import { rotateImage } from '../ingestion/image-ops.js';
import { startReadingUpload } from '../ingestion/read-upload.js';
import { announceUploadLater } from '../chat/notices.js';
import { readDigitalSigners } from '../ingestion/signatures.js';
import { doctorKey } from '../doctors.js';
import { fileSystem } from '../files.js';
import { beginJob, runQueued } from '../ingestion/jobs.js';
import { cleanLanguageCode } from '../languages.js';
import { scheduleSync } from '../similarity/index.js';
import { describeError } from '../failure.js';
import { logger } from '../logger.js';
import type { ManifestFile } from './manifest.js';
import type { DocType, UnstructuredElement } from '../types.js';

/**
 * Restores one upload from an export: turns its file into page images again, then writes the pages, documents and
 * everything read from them as the manifest says. No model is called for what was read: that is what an export is for, and why a
 * restore costs nothing and sends nothing off the host. A document that waited to be read when it was exported is read after, as it would have been. Every id is made here (nothing in the manifest becomes one),
 * and the whole write is one transaction, so a manifest that does not fit its file leaves nothing behind.
 */
export function startRestore(
  userId: string, sourceFileId: string, filePath: string, isPhoto: boolean, file: ManifestFile, setAside: Set<number>,
  /** The doctor of this archive each person of the export is (`restoreDirectory`). Empty for a version 1 export, whose doctors are found by name. */
  people: Array<string | null>,
  /** Told once the upload is done: the new id of each of the file's documents in the manifest's order (null for one set aside), or null if it failed. */
  finished: (documentIds: Array<string | null> | null) => void = () => {},
): void {
  const job = beginJob(sourceFileId);
  if (!job) { finished(null); return; }
  // The import is told once, whichever way the restore ends; a throw from what it does with the news is said, and does not make a restored upload a failed one.
  let told = false;
  const tell = (documentIds: Array<string | null> | null) => {
    if (told) return;
    told = true;
    try { finished(documentIds); } catch (err) { logger.error('an import could not take a restored upload', { sourceFileId, error: describeError(err) }); }
  };
  // A restore records its own failure on the upload; one that escapes it (that record failing too) is logged and still ends the job and the import's wait.
  const running = runQueued(() => restore(userId, sourceFileId, filePath, isPhoto, file, setAside, people, job, tell)).catch(err => {
    const message = describeError(err);
    logger.error('restoring an upload from an export stopped', { sourceFileId, error: message });
    if (job.status === 'processing') { job.status = 'error'; job.step = 'failed'; job.error = message; }
    tell(null);
  });
  const mine = restoring.get(userId) ?? new Set<Promise<void>>();
  restoring.set(userId, mine.add(running));
  void running.finally(() => { mine.delete(running); if (mine.size === 0 && restoring.get(userId) === mine) restoring.delete(userId); });
}

/** The restores of each person still running: until one ends, its upload has no pages, and an export would carry its file alone. */
const restoring = new Map<string, Set<Promise<void>>>();

/**
 * Ends when every restore of this person that was running has ended, or after `limitMs` (a restore that hangs does not hold an export for good: the file
 * then goes alone, as one not read yet does). Restores started meanwhile are waited for too.
 */
export async function restoresEnded(userId: string, limitMs = 5 * 60_000): Promise<void> {
  const until = Date.now() + limitMs;
  for (let running = restoring.get(userId); running && running.size > 0 && Date.now() < until; running = restoring.get(userId)) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([Promise.all(running), new Promise<void>(r => { timer = setTimeout(r, until - Date.now()); })]);
    clearTimeout(timer);
  }
}

async function restore(
  userId: string,
  sourceFileId: string,
  filePath: string,
  isPhoto: boolean,
  file: ManifestFile,
  setAside: Set<number>,
  people: Array<string | null>,
  job: { status: string; progress: number; step: string; error?: string },
  finished: (documentIds: Array<string | null> | null) => void,
): Promise<void> {
  const store = getStore();
  try {
    await store.sourceFiles.setStatus(userId, sourceFileId, 'processing');
    job.step = isPhoto ? 'preparing the photo' : 'rasterizing';
    job.progress = 5;
    const images = isPhoto ? await normalisePhoto(sourceFileId, filePath) : await rasterizePdf(sourceFileId, filePath);
    if (images.length !== file.page_count) throw new Error(`the file has ${images.length} pages but the export describes ${file.page_count}`);
    await store.sourceFiles.setPageCount(userId, sourceFileId, images.length);
    // A file restored must fit the plan's limit on pages (`plan-limits.ts`), so one that does not leaves none behind.
    await requirePageRoom(userId, images.length);

    // The manifest must describe each page of the file once, and place each once.
    const bySource = new Map(file.pages.map(p => [p.source_page, p]));
    const places = new Set(file.pages.map(p => p.number));
    if (file.pages.length !== images.length || bySource.size !== images.length || places.size !== images.length
        || [...bySource.keys()].some(n => n > images.length) || [...places].some(n => n > images.length)) {
      throw new Error('the export does not describe the pages of its file');
    }
    for (const d of file.documents) {
      if (d.page_start > d.page_end || d.page_end > images.length) throw new Error('the export names pages its file does not have');
    }

    // A page the owner turned is turned again, before its size is taken: what was read from it is placed on the turned picture.
    for (const page of file.pages) {
      if (page.rotation === 0) continue;
      const { image_path } = images[page.source_page - 1];
      const staged = `${image_path}.turning`;
      await rotateImage(image_path, staged, page.rotation);
      fileSystem().renameSync(staged, image_path);
    }

    // The export's word that a signature was verified is checked on the file, as when it was first read (SECURITY.md S-129).
    const claimed = !isPhoto && file.documents.some(d => d.doctors.some(x => x.source === 'verified_signature'));
    const signed = new Set(claimed ? (await readDigitalSigners(filePath)).filter(s => s.verified).map(s => doctorKey(s.name)) : []);

    job.step = 'restoring';
    job.progress = 60;
    const documentIds: Array<string | null> = [];
    await store.transaction(async tx => {
      // Rows go in by their place in the file; the owner's arrangement is applied after, as moving a page does.
      const idBySource = new Map<number, string>();
      for (const page of [...file.pages].sort((a, b) => a.source_page - b.source_page)) {
        const id = uuidv4();
        idBySource.set(page.source_page, id);
        const image = images[page.source_page - 1];
        const { width, height } = getPageImageDimensions(image.image_path);
        await tx.pages.create(userId, {
          id, sourceFileId, pageNumber: page.source_page, imagePath: image.image_path, imageWidth: width, imageHeight: height,
          rawText: page.raw_text, elements: page.elements as UnstructuredElement[], extractionSource: page.extraction_source,
          isContinuation: page.continuation?.is ?? null, continuationConfidence: page.continuation?.confidence ?? null, continuationReasoning: null, rotation: page.rotation,
        });
      }
      const idByNumber = new Map(file.pages.map(p => [p.number, idBySource.get(p.source_page)!]));
      await tx.pages.renumber(userId, sourceFileId, [...file.pages].sort((a, b) => a.number - b.number).map(p => idBySource.get(p.source_page)!));
      for (const page of file.pages) if (page.hidden) await tx.pages.setHidden(userId, idBySource.get(page.source_page)!, true);

      const now = new Date().toISOString();
      for (const [index, d] of file.documents.entries()) {
        const docId = uuidv4();
        documentIds.push(setAside.has(index) ? null : docId);
        await tx.documents.create(userId, {
          id: docId, sourceFileId, pageStart: d.page_start, pageEnd: d.page_end,
          title: d.title?.trim() || null, docDate: d.doc_date, provider: d.provider, docType: d.doc_type as DocType | null,
          aiSummary: d.ai_summary, language: cleanLanguageCode(d.language),
        });
        await tx.documents.update(userId, docId, { user_notes: d.user_notes, reviewed: d.reviewed, needs_reading: d.needs_reading, summary_by: d.summary_by });
        if (d.owner_edited.length > 0) await tx.documents.setEditedColumns(userId, docId, d.owner_edited);
        await tx.fields.rememberRemoved(userId, docId, d.removed_fields);
        await tx.measurements.rememberRemoved(userId, docId, d.removed_measurements);
        await tx.tags.setForDocument(userId, docId, d.tags);
        // A field or result names a page by its place in the upload; one outside the document's range goes on its first page.
        const pageId = (n: number) => idByNumber.get(n >= d.page_start && n <= d.page_end ? n : d.page_start)!;
        for (const f of d.fields) {
          await tx.fields.create(userId, { id: uuidv4(), documentId: docId, pageId: pageId(f.page), label: f.label, value: f.value, groupNo: f.group_no, sourceSnippet: f.source_snippet, bbox: f.bbox, confidence: f.confidence, ownerEdited: f.owner_edited });
        }
        for (const m of d.measurements) {
          await tx.measurements.create(userId, {
            id: uuidv4(), documentId: docId, pageId: pageId(m.page), name: m.name, canonical: await tx.measurements.resolveCanonical(userId, m.canonical),
            valueText: m.value_text, valueNum: m.value_num, unit: m.unit, refLow: m.ref_low, refHigh: m.ref_high, flag: m.flag, takenOn: m.taken_on,
            sourceSnippet: m.source_snippet, bbox: m.bbox, confidence: m.confidence, ownerEdited: m.owner_edited,
          });
        }
        for (const doctor of d.doctors) {
          // A version 2 export says which person of its directory this is; a version 1 one is found by name and code.
          const id = (doctor.person !== null ? people[doctor.person] : null)
            ?? await tx.doctors.upsert(userId, { name: doctor.name, specialty: doctor.specialty, clinic: doctor.clinic, licenseCode: doctor.license_code, exactCode: true }, now);
          if (id) await tx.doctors.link(userId, docId, id, doctor.role, doctor.source === 'verified_signature' ? 'signature' : doctor.source, doctor.printed_code);
        }
        // The name is the one it is filed under here, which the export may have given another person.
        const filed = signed.size > 0 ? new Map((await tx.doctors.forDocument(userId, docId)).map(x => [x.id, doctorKey(x.name)])) : new Map<string, string>();
        for (const l of await tx.doctors.linkInfo(userId, docId)) {
          if (l.source === 'signature' && signed.has(filed.get(l.doctor_id) ?? '')) await tx.doctors.link(userId, docId, l.doctor_id, l.role, 'verified_signature');
        }
        // Its translations as kept: their digests are of its words, which are the same here, so they are served as made and nothing is translated twice.
        if (!setAside.has(index)) for (const t of d.translations) await tx.translations.put(userId, docId, t.language, t.source_hash, t.content, now);
        // A document already in the archive is kept out of sight rather than twice in the timeline, search and trends.
        if (setAside.has(index)) await tx.pages.setHiddenForDocument(userId, docId, true);
      }
      // A grouping the owner had not confirmed waits for them again, and its documents are not read until they do: held back from the timeline, search and shares as it was.
      if (!file.grouping_confirmed) await tx.sourceFiles.setGroupingConfirmed(userId, sourceFileId, false);
    });

    await store.sourceFiles.setStatus(userId, sourceFileId, 'done');
    scheduleSync(userId); // an export carries no vectors
    job.status = 'done';
    job.progress = 100;
    job.step = 'complete';
    finished(documentIds);
    // With no title yet it is out of sight until it has been read: now, not at the next start. One whose grouping waits is read when the owner confirms it, and the
    // owner is told it waits, as after a first reading.
    if (!file.grouping_confirmed) announceUploadLater(userId, sourceFileId);
    else if (file.documents.some((d, index) => d.needs_reading && !setAside.has(index))) startReadingUpload(userId, sourceFileId, false);
  } catch (err) {
    const message = describeError(err);
    logger.error('restoring an upload from an export failed', { sourceFileId, error: message });
    try {
      await store.sourceFiles.setStatus(userId, sourceFileId, 'error', message);
    } finally {
      job.status = 'error';
      job.step = 'failed';
      job.error = message;
      finished(null);
    }
  }
}
