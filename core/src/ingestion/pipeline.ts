import { requirePageRoom } from '../plan-limits.js';
import { v4 as uuidv4 } from 'uuid';
import { getStore, getAccountsStore } from '../store/index.js';
import { rasterizePdf } from './rasterize.js';
import { demoLimits } from '../demo/limits.js';
import { extractPdfPages } from '../archive/pdf-pages.js';
import { fileSystem } from '../files.js';
import { normalisePhoto } from './photo.js';
import { readsByModel } from '../file-kind.js';
import { logger } from '../logger.js';
import { announceUploadLater } from '../chat/notices.js';
import { startReadingUpload } from './read-upload.js';
import { aiReadingAllowed, getModelParser, getParser } from '../parser/index.js';
import { checkContinuation } from './continuation.js';
import { groupingCheckFrom, llmConcurrency } from '../config.js';
import { mapLimit } from '../concurrency.js';
import { beginJob, getJobStatus, runQueued } from './jobs.js';
import type { JobStatus, UnstructuredElement } from '../types.js';
import { describeError } from '../failure.js';
import { modelAnswered, waitForModel } from './model-wait.js';
import { CLAIM_SECONDS, fileStops, holdWork, MAX_STOPS } from '../work.js';

export { getJobStatus };

/**
 * Pick up the uploads a closed or reloaded page left reading (TR-AI-11).
 *
 * Progress lives in the in-memory registry above, so a restart loses it, but the upload's row and its file are in the vault: an upload
 * the pipeline was reading is started again from its file, as "Try again" would. A restore is not (it has no model to ask and needs its
 * manifest, which only the request held), nor is an upload whose file did not reach the vault: those are failed, so they do not poll for
 * ever. So is one whose file stopped the app twice (SECURITY.md S-128). Call it once at startup, after the core can run a job, and before any job is registered.
 */
export async function resumeStalledJobs(): Promise<{ resumed: number; failed: number }> {
  const maintenance = getAccountsStore().maintenance;
  const resume = [];
  for (const upload of await maintenance.stalledSourceFiles()) {
    if (upload.from_export || !fileSystem().existsSync(upload.file_path)) continue;
    if ((await fileStops.count(upload.id)) >= MAX_STOPS) await fileStops.ended(upload.id);
    else resume.push(upload);
  }
  const failed = await maintenance.failStalledSourceFiles(resume.map(upload => upload.id));
  for (const upload of resume) startIngestionJob(upload.id, upload.user_id, { retry: true });
  return { resumed: resume.length, failed };
}

export interface IngestionOptions {
  /**
   * Run an upload that failed again, the way it was first read. What the failed attempt left behind
   * is removed only once this one has succeeded, so a second failure leaves it as it was.
   */
  retry?: boolean;
}

export function startIngestionJob(sourceFileId: string, userId: string, options: IngestionOptions = {}): void {
  const job = beginJob(sourceFileId);
  if (!job) return;

  // Fire-and-forget: the pipeline records its own failures on the upload; one that escapes it (the upload gone, a claim or a write that failed in its
  // own handling) is logged and ends the job, so it never stays "processing" with nothing said (S9).
  runQueued(() => runPipeline(sourceFileId, userId, job, options)).catch(err => {
    const msg = describeError(err);
    logger.error('an upload stopped', { sourceFileId, error: msg });
    job.status = 'error';
    job.step = 'failed';
    job.error = msg;
  });
}

async function runPipeline(
  sourceFileId: string,
  userId: string,
  job: JobStatus,
  options: IngestionOptions,
): Promise<void> {
  const store = getStore();

  const sourceFile = await store.sourceFiles.findFor(userId, sourceFileId);
  if (!sourceFile) throw new Error(`source_file ${sourceFileId} not found`);

  // Another device of the account is reading it (or holds it for a while after a page closed): this one leaves it waiting, and looks again when the
  // claim would have run out, so one device reads it and pays for it.
  const held = await holdWork(sourceFileId);
  if (!held) {
    job.status = 'pending';
    job.step = 'being read on another device';
    setTimeout(() => startIngestionJob(sourceFileId, userId, options), (CLAIM_SECONDS / 2) * 1000);
    return;
  }

  try {
    await store.sourceFiles.setStatus(userId, sourceFileId, 'processing');

    // A photo is one page that has no text to find locally, so it goes straight to the model; it is
    // not tried against OCR first. That sends the image off the host, which only the operator's switch allows.
    const isPhoto = sourceFile.mime_type?.startsWith('image/') ?? false;
    const byModel = readsByModel(sourceFile); // a photo, or photos bundled into a PDF
    if (byModel && !aiReadingAllowed()) {
      throw new Error('a photo can only be read by the model, and image reading is switched off on this server');
    }

    // Step 1: Rasterize pages
    job.step = isPhoto ? 'preparing the photo' : 'rasterizing';
    job.progress = 5;
    await fileStops.begun(sourceFileId);
    const pageImages = isPhoto
      ? await normalisePhoto(sourceFileId, sourceFile.file_path)
      : await rasterizePdf(sourceFileId, sourceFile.file_path);
    // The demo reads the first pages of a file only: what is past them is not parsed, stored or sent to a model.
    const limits = demoLimits();
    if (limits && pageImages.length > limits.pages) {
      for (const dropped of pageImages.splice(limits.pages)) fileSystem().rmSync(dropped.image_path);
      // The file kept is the pages read, so the upload and what an export of it carries agree (a restore counts the file's pages).
      if (!isPhoto) fileSystem().writeFileSync(sourceFile.file_path, await extractPdfPages(sourceFile.file_path, pageImages.map(image => image.page_number)));
    }
    await store.sourceFiles.setPageCount(userId, sourceFileId, pageImages.length);
    // The pages this upload keeps must fit the plan's limit: checked as soon as they are counted, before any is read, so a file that does not fit
    // costs nothing. A file read again replaces its own pages, which do not count against it (`plan-limits.ts`).
    await requirePageRoom(userId, pageImages.length, options.retry ? (await store.pages.listForSourceFile(userId, sourceFileId)).length : 0);

    // Step 2: Parse. Which parser runs — the local sidecar, a vision model, or the
    // sidecar with the model for the pages it is bad at — is configuration. Either
    // way: one entry per page image, boxes in that image's pixel space.
    job.step = 'parsing';
    job.progress = 20;
    const parser = byModel ? getModelParser() : getParser();
    const parseResult = await parser.parse({
      sourceFileId,
      filePath: sourceFile.file_path,
      pages: pageImages,
      opened: () => void fileStops.ended(sourceFileId),
    });

    // Step 3: Decide where documents begin, then store the pages. Each pair of neighbouring
    // pages is judged on those two pages' text alone, so the checks run several at a time
    // (SPINE_LLM_CONCURRENCY); the writes, below, stay in order.
    job.step = 'detecting boundaries';
    const parsed = parseResult.pages.map(p => {
      const imageInfo = pageImages.find(image => image.page_number === p.page_number);
      if (!imageInfo) throw new Error(`the parser returned page ${p.page_number}, which has no image`);
      return { ...p, image_path: imageInfo.image_path, raw_text: p.elements.map((e: UnstructuredElement) => e.text).join('\n') };
    });

    const concurrency = llmConcurrency();
    let checked = 0;
    const continuations = await mapLimit(parsed.slice(1), concurrency, async (page, k) => {
      const result = await checkContinuation(parsed[k].raw_text, page.raw_text);
      checked += 1;
      job.progress = 20 + Math.floor((checked / Math.max(1, parsed.length - 1)) * 30);
      return result;
    });

    // Everything that can fail on the model's side has now succeeded. Only now remove the old
    // documents, so a provider outage or a page the model could not read leaves them untouched.
    if (options.retry) await store.sourceFiles.clearDerived(userId, sourceFileId);

    for (const [i, page] of parsed.entries()) {
      const continuation = i > 0 ? continuations[i - 1] : null;
      await store.pages.create(userId, {
        id: uuidv4(),
        sourceFileId,
        pageNumber: page.page_number,
        imagePath: page.image_path,
        imageWidth: page.image_width,
        imageHeight: page.image_height,
        rawText: page.raw_text,
        elements: page.elements,
        extractionSource: page.extraction_source,
        isContinuation: continuation ? continuation.is_continuation : null,
        continuationConfidence: continuation ? continuation.confidence : null,
        continuationReasoning: continuation ? continuation.reasoning : null,
      });
      job.progress = 50 + Math.floor(((i + 1) / parsed.length) * 10);
    }

    // Step 4: Group pages into logical documents
    job.step = 'grouping documents';
    job.progress = 60;

    const allPages = await store.pages.listForSourceFile(userId, sourceFileId);

    const documentRanges: Array<{ start: number; end: number; pageIds: string[] }> = [];
    let currentDoc: { start: number; end: number; pageIds: string[] } | null = null;

    for (const page of allPages) {
      if (page.is_continuation && currentDoc) {
        currentDoc.end = page.page_number;
        currentDoc.pageIds.push(page.id);
      } else {
        if (currentDoc) documentRanges.push(currentDoc);
        currentDoc = { start: page.page_number, end: page.page_number, pageIds: [page.id] };
      }
    }
    if (currentDoc) documentRanges.push(currentDoc);

    // Step 5: The documents, as the pages were grouped. Nothing is read from their text yet: that is the second stage
    // (read-upload.ts), once the owner has confirmed the grouping, so a grouping that is fixed by hand is not read
    // several times. Until then a document has no title or details, only its pages.
    job.step = 'making documents';
    job.progress = 90;
    for (const range of documentRanges) {
      await store.documents.create(userId, { id: uuidv4(), sourceFileId, pageStart: range.start, pageEnd: range.end, needsReading: true });
    }

    // The documents wait, out of the timeline, search and shares, until the owner has checked how the pages were grouped
    // (POST /api/source-files/:id/grouping/confirm); that is also when the documents are read, vectors are made and links are looked for. Set
    // before the upload counts as done, so there is no moment when it is done and shown.
    await store.sourceFiles.setGroupingConfirmed(userId, sourceFileId, false);
    await store.sourceFiles.setStatus(userId, sourceFileId, 'done');
    modelAnswered(`upload:${sourceFileId}`);
    job.status = 'done';
    job.progress = 100;
    job.step = 'complete';
    // The model found one document: there is no split to check, so it is read and shown at once (the report says so when that is over).
    // A short upload is read at once too, each part as its own document: its few pages are quick to look through afterwards, and asking
    // first was a page of controls for three pages. Only a longer upload cut into several waits for the owner (`SPINE_GROUPING_CHECK_FROM`).
    if (documentRanges.length === 1 || allPages.length < groupingCheckFrom()) startReadingUpload(userId, sourceFileId, true);
    else announceUploadLater(userId, sourceFileId);
  } catch (err) {
    const msg = describeError(err);
    // The model could not be asked (a daily limit, an outage): the upload is not failed but waits, and is read again from its file
    // by itself. Nothing was stored yet, since every model call comes before the first write. A core that starts again resumes it
    // at once, as it does any upload left `pending`.
    const waiting = waitForModel(`upload:${sourceFileId}`, err, () => startIngestionJob(sourceFileId, userId, { retry: true }));
    if (waiting) {
      logger.warn('an upload waits for the model', { sourceFileId, reason: waiting.reason, retryAt: waiting.retry_at, error: msg });
      await store.sourceFiles.setStatus(userId, sourceFileId, 'pending', msg);
      job.status = 'pending';
      job.step = 'waiting for the model';
      job.error = msg;
      job.waiting = waiting;
      return;
    }
    logger.error('an upload failed', { sourceFileId, error: msg });
    await store.sourceFiles.setStatus(userId, sourceFileId, 'error', msg);
    job.status = 'error';
    job.step = 'failed';
    job.error = msg;
    announceUploadLater(userId, sourceFileId);
  } finally {
    await fileStops.ended(sourceFileId);
    held.release();
  }
}
