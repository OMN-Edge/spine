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
import { aiReadingAllowed, getModelParser, getParser, getTextParser, type Parser } from '../parser/index.js';
import { getPageImageDimensions } from './image-size.js';
import { checkContinuation } from './continuation.js';
import { groupingCheckFrom, llmConcurrency } from '../config.js';
import { mapLimit } from '../concurrency.js';
import { beginJob, getJobStatus, holdOrLookAgain, runQueued } from './jobs.js';
import type { ContinuationResult, JobStatus, ParseResponse } from '../types.js';
import type { Store } from '../store/index.js';
import { rawTextOf } from '../parser/types.js';
import { describeError } from '../failure.js';
import { modelAnswered, waitForModel } from './model-wait.js';
import { fileStops, MAX_STOPS } from '../work.js';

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
  const held = await holdOrLookAgain(sourceFileId, () => startIngestionJob(sourceFileId, userId, options));
  if (!held) {
    job.status = 'pending';
    job.step = 'being read on another device';
    return;
  }

  try {
    await store.sourceFiles.setStatus(userId, sourceFileId, 'processing');

    // A photo is one page that has no text to find locally, so it goes straight to the model; it is
    // not tried against OCR first. That sends the image off the host, which only the operator's switch allows.
    const isPhoto = sourceFile.mime_type?.startsWith('image/') ?? false;
    const byModel = readsByModel(sourceFile); // a photo, or photos bundled into a PDF
    // A visit a clinic sent with its record is read from the record (`clinic-record.ts`): its file is kept as the original and its text, where it has
    // a layer, is taken for search, but no model is asked about its pages or where one document ends; it is one document, the visit.
    const given = !!sourceFile.clinic_record;
    if (byModel && !given && !aiReadingAllowed()) {
      throw new Error('a photo can only be read by the model, and image reading is switched off on this server');
    }

    const pageImages = await drawPages(userId, sourceFile, isPhoto, job, options);
    const parsed = given && byModel ? emptyPages(sourceFile, pageImages) : await parsePages(sourceFile, pageImages, given ? getTextParser() : byModel ? getModelParser() : getParser(), job);
    const continuations = given ? parsed.slice(1).map(() => ({ is_continuation: true, confidence: 1, reasoning: 'one visit, as the clinic sent it' })) : await findBoundaries(parsed, job);
    const { pages, ranges } = await storeUpload(userId, sourceFileId, parsed, continuations, job, options);

    modelAnswered(`upload:${sourceFileId}`);
    job.status = 'done';
    job.progress = 100;
    job.step = 'complete';
    // The model found one document: there is no split to check, so it is read and shown at once (the report says so when that is over).
    // A short upload is read at once too, each part as its own document: its few pages are quick to look through afterwards, and asking
    // first was a page of controls for three pages. Only a longer upload cut into several waits for the owner (`SPINE_GROUPING_CHECK_FROM`).
    if (ranges.length === 1 || pages < groupingCheckFrom()) startReadingUpload(userId, sourceFileId, true);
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

type Upload = NonNullable<Awaited<ReturnType<Store['sourceFiles']['findFor']>>>;
type PageImage = Awaited<ReturnType<typeof rasterizePdf>>[number];
type ParsedPage = ParseResponse['pages'][number] & { image_path: string; raw_text: string };

/** Step 1: the pages as pictures, as many as the demo and the plan allow, counted on the upload. */
async function drawPages(userId: string, sourceFile: Upload, isPhoto: boolean, job: JobStatus, options: IngestionOptions): Promise<PageImage[]> {
  const store = getStore();
  const sourceFileId = sourceFile.id;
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
  return pageImages;
}

/**
 * Step 2: Parse. Which parser runs — the local sidecar, a vision model, or the sidecar with the model for the pages it is bad at — is
 * configuration. Either way: one entry per page image, boxes in that image's pixel space, each with its picture and its text.
 */
async function parsePages(sourceFile: Upload, pageImages: PageImage[], parser: Parser, job: JobStatus): Promise<ParsedPage[]> {
  job.step = 'parsing';
  job.progress = 20;
  const parseResult = await parser.parse({
    sourceFileId: sourceFile.id,
    filePath: sourceFile.file_path,
    pages: pageImages,
    opened: () => void fileStops.ended(sourceFile.id),
  });
  const imageOf = new Map(pageImages.map(image => [image.page_number, image]));
  return parseResult.pages.map(p => {
    const imageInfo = imageOf.get(p.page_number);
    if (!imageInfo) throw new Error(`the parser returned page ${p.page_number}, which has no image`);
    return { ...p, image_path: imageInfo.image_path, raw_text: rawTextOf(p.elements) };
  });
}

/** A picture's pages for a file whose reading is given: no text to find locally, and no model is asked for it, so they are kept empty. */
function emptyPages(sourceFile: Upload, pageImages: PageImage[]): ParsedPage[] {
  void fileStops.ended(sourceFile.id);
  return pageImages.map(image => {
    const { width, height } = getPageImageDimensions(image.image_path);
    return { page_number: image.page_number, elements: [], extraction_source: 'native_text' as const, image_width: width, image_height: height, image_path: image.image_path, raw_text: '' };
  });
}

/**
 * Step 3: Decide where documents begin. Each pair of neighbouring pages is judged on those two pages' text alone, so the checks run several
 * at a time (SPINE_LLM_CONCURRENCY); the writes, after, stay in order. One answer for each page after the first.
 */
async function findBoundaries(parsed: ParsedPage[], job: JobStatus): Promise<ContinuationResult[]> {
  job.step = 'detecting boundaries';
  let checked = 0;
  return mapLimit(parsed.slice(1), llmConcurrency(), async (page, k) => {
    const result = await checkContinuation(parsed[k].raw_text, page.raw_text);
    checked += 1;
    job.progress = 20 + Math.floor((checked / Math.max(1, parsed.length - 1)) * 30);
    return result;
  });
}

/**
 * Steps 4 and 5, everything written, in one transaction: what a failed attempt left (on a retry), the pages, the documents as the pages were
 * grouped, and the upload done. A failure on the way leaves the upload as it was before, not half its pages. Everything that can fail on the
 * model's side has succeeded by now, so a provider outage or a page the model could not read leaves the old documents untouched.
 *
 * Nothing is read from the documents' text yet: that is the second stage (read-upload.ts), once the owner has confirmed the grouping, so a
 * grouping that is fixed by hand is not read several times. Until then a document has no title or details, only its pages, and it waits, out
 * of the timeline, search and shares (POST /api/source-files/:id/grouping/confirm); that is also when the documents are read, vectors are made
 * and links are looked for. The confirmation is unset before the upload counts as done, so there is no moment when it is done and shown.
 */
async function storeUpload(
  userId: string, sourceFileId: string, parsed: ParsedPage[], continuations: ContinuationResult[], job: JobStatus, options: IngestionOptions,
): Promise<{ pages: number; ranges: DocumentRange[] }> {
  return getStore().transaction(async tx => {
    if (options.retry) await tx.sourceFiles.clearDerived(userId, sourceFileId);

    for (const [i, page] of parsed.entries()) {
      const continuation = i > 0 ? continuations[i - 1] : null;
      await tx.pages.create(userId, {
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

    job.step = 'grouping documents';
    job.progress = 60;
    const pages = await tx.pages.listForSourceFile(userId, sourceFileId);
    const ranges = documentRanges(pages);

    job.step = 'making documents';
    job.progress = 90;
    for (const range of ranges) {
      await tx.documents.create(userId, { id: uuidv4(), sourceFileId, pageStart: range.start, pageEnd: range.end, needsReading: true });
    }
    await tx.sourceFiles.setGroupingConfirmed(userId, sourceFileId, false);
    await tx.sourceFiles.setStatus(userId, sourceFileId, 'done');
    return { pages: pages.length, ranges };
  });
}

export interface DocumentRange { start: number; end: number; pageIds: string[] }

/** The documents the pages make, in order: a page that continues the one before joins its document, any other starts one. Pure. */
export function documentRanges(pages: ReadonlyArray<{ id: string; page_number: number; is_continuation: boolean | null }>): DocumentRange[] {
  const ranges: DocumentRange[] = [];
  let current: DocumentRange | null = null;
  for (const page of pages) {
    if (page.is_continuation && current) {
      current.end = page.page_number;
      current.pageIds.push(page.id);
    } else {
      if (current) ranges.push(current);
      current = { start: page.page_number, end: page.page_number, pageIds: [page.id] };
    }
  }
  if (current) ranges.push(current);
  return ranges;
}
