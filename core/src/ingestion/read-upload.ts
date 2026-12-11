import { readsByModel } from '../file-kind.js';
import { logger } from '../logger.js';
import { describeError } from '../failure.js';
import { limiter } from '../concurrency.js';
import { cleanSpecialty, normaliseLicenseCode } from '../doctors.js';
import { announceUploadLater, rememberJoined } from '../chat/notices.js';
import { joinSameTests } from '../matching/same-tests.js';
import { scheduleSync } from '../similarity/index.js';
import { scheduleLinking } from '../linking/index.js';
import { scheduleEpisodes } from '../episodes/index.js';
import { readDocumentsOrWait } from './document-reading.js';
import { getAccountsStore, getStore } from '../store/index.js';
import { modelAnswered, waitForModel, type ModelWaiting } from './model-wait.js';
import { holdOrLookAgain } from './jobs.js';
import { readDigitalSigners, readSignatures } from './signatures.js';
import { documentsOfUpload } from './upload-documents.js';

/**
 * The second stage of reading an upload (SECURITY.md M-29). The first stage turns the file into pages and proposes how they group
 * into documents, using the configured parser and nothing that depends on the grouping. Only when the owner confirms the grouping
 * are the fields, results, summaries and doctors read from each document's text, once, so a grouping that was fixed by hand is not
 * read several times. A document that still `needs_reading` is one this has not read yet (or whose pages changed since).
 *
 * A document the model was asked about twice and gave nothing for is given up on (`read_failure`, `document-reading.ts`): it stays unread, the
 * screens say it could not be read and offer to read it again, and nothing here asks the model about it until the owner does (by reading it
 * again, or by confirming the grouping again). A document the model could not be asked about is never given up on: it waits.
 */
export interface ReadingJob {
  /** `waiting`: some documents could not be read because the model could not be asked; they are read by themselves later (`waiting`). */
  status: 'running' | 'done' | 'failed' | 'waiting';
  step: string;
  progress: number;
  documents: number;
  read: number;
  /** Whether the grouping is confirmed when the reading ends. */
  confirming: boolean;
  started_at: string;
  finished_at?: string;
  error?: string;
  waiting?: ModelWaiting;
}

const jobs = new Map<string, ReadingJob>();

/**
 * One upload is read at a time; the documents of each are read several at once (`llmConcurrency`). Not for the model's sake: a reading
 * writes each document in a transaction, and two readings writing at once on the one connection collide ("cannot start a transaction
 * within a transaction"). They would, when the readings that waited for the model start again together (after midnight, at start-up).
 */
const lane = limiter(1);

export const getReadingJob = (sourceFileId: string): ReadingJob | undefined => jobs.get(sourceFileId);
export const isReadingUpload = (sourceFileId: string): boolean => jobs.get(sourceFileId)?.status === 'running';

/**
 * Reads every document of the upload that still needs it and, if `confirm` (the owner has just confirmed the grouping, which the route has already recorded), embeds the documents and looks for their links when that is over:
 * each document appears in the timeline when it has been read, never before. A document the model could not read stays unread and says why, so it can be read again; it
 * does not hold the others back. With `confirm` the documents given up on before are read too: the owner asked. One it could not be asked about (a daily limit, an outage) is read again by itself later, and the
 * job says `waiting` until then. Runs in the background; a restart stops it, and the next start continues (`resumeUnreadDocuments`).
 */
export function startReadingUpload(userId: string, sourceFileId: string, confirm: boolean): ReadingJob {
  const running = jobs.get(sourceFileId);
  if (running?.status === 'running') return running;
  const job = begin(sourceFileId, confirm);
  // `run` records its own failures on the job; one that escapes it (the claim could not be taken or let go) is logged and ends the job, so it is never left running with nothing said (S9).
  lane(() => run(userId, sourceFileId, confirm, job)).catch(err => {
    logger.error('reading an upload stopped', { sourceFileId, error: describeError(err) });
    if (job.status === 'running') { job.status = 'failed'; job.step = 'failed'; job.error = describeError(err); job.finished_at = new Date().toISOString(); }
  });
  return job;
}

/** The same, waiting for it to end. For tests and for anything that has to continue afterwards. */
export async function readUpload(userId: string, sourceFileId: string, confirm: boolean): Promise<ReadingJob> {
  const running = jobs.get(sourceFileId);
  if (running?.status === 'running') return running;
  const job = begin(sourceFileId, confirm);
  await lane(() => run(userId, sourceFileId, confirm, job));
  return job;
}

function begin(sourceFileId: string, confirm: boolean): ReadingJob {
  const job: ReadingJob = { status: 'running', step: 'reading the documents', progress: 0, documents: 0, read: 0, confirming: confirm, started_at: new Date().toISOString() };
  jobs.set(sourceFileId, job);
  return job;
}

async function run(userId: string, sourceFileId: string, confirm: boolean, job: ReadingJob): Promise<void> {
  // One device reads an upload's documents at a time (`work.ts`): one that finds them claimed waits, and looks again when the claim would have run out.
  const held = await holdOrLookAgain(`read:${sourceFileId}`, () => startReadingUpload(userId, sourceFileId, false));
  if (!held) {
    job.status = 'waiting'; job.step = 'being read on another device';
    return;
  }
  try { await runHeld(userId, sourceFileId, confirm, job); } finally { held.release(); }
}

async function runHeld(userId: string, sourceFileId: string, confirm: boolean, job: ReadingJob): Promise<void> {
  {
    const store = getStore();
    try {
      const file = await store.sourceFiles.findFor(userId, sourceFileId);
      if (!file) throw new Error('the upload is gone');
      const docs = await documentsOfUpload(store, userId, sourceFileId, 'all');
      // What was given up on is read again only when the owner asks: a start-up, or a wait that ended, would ask the model the same thing for the same answer.
      const todo = docs.filter(d => d.needs_reading && (confirm || !d.read_failure));
      job.documents = todo.length;

      // As many at a time as the model concurrency, the next starting when one ends: the count moves by ones, and a document whose reading takes
      // minutes holds back none of the others (in groups, every group waited for its slowest). Each is written as it is read, so a stop loses nothing.
      const outcome = await readDocumentsOrWait(userId, todo.map(d => d.id), undefined, false, () => {
        job.read += 1;
        job.progress = Math.round((job.read / Math.max(1, todo.length)) * 90);
      });
      const readIds = todo.filter((_, k) => outcome.read[k]).map(d => d.id);
      const wait = outcome.wait;
      // Some could not be read because the model could not be asked: they are read by themselves later, and the owner's confirmation
      // stands (below), so what was read is shown and the rest appear when they are read. Not a failure: nothing is given up.
      const waiting = wait ? readLater(userId, sourceFileId, wait) : null;
      // Nothing read, nothing waiting and nothing given up on: there was nothing to read in them (every page set aside), and the grouping is not confirmed over that.
      if (todo.length > 0 && readIds.length === 0 && !waiting && outcome.unread.length === 0) throw new Error('the model could not read any of the documents');

      // Doctors named by a stamp or a signature: they belong to documents, so they are filed once the documents are read.
      job.step = 'reading signatures';
      await fileSignatures(userId, sourceFileId, file.file_path, readsByModel(file), readIds, !!file.clinic_record);

      if (confirm) await store.sourceFiles.setGroupingConfirmed(userId, sourceFileId, true);
      // One test named two ways in documents read side by side, shown under one name and unit: joined, and said in the notice. After the
      // confirmation: the tests it compares are the shown ones, and a short upload read at once is shown only from then.
      const joinedTests = await joinSameTests(userId).catch(err => { logger.warn('tests could not be joined', { error: describeError(err) }); return []; });
      if (joinedTests.length > 0) await rememberJoined(userId, sourceFileId, joinedTests);

      if (confirm) {
        scheduleSync(userId);
        scheduleLinking(userId, (await documentsOfUpload(store, userId, sourceFileId, 'shown', false)).map(d => d.id));
        scheduleEpisodes(userId);
      }
      if (waiting) {
        job.status = 'waiting'; job.step = 'waiting for the model'; job.waiting = waiting; job.error = describeError(wait);
        logger.warn('documents of an upload wait for the model', { sourceFileId, documents: todo.length, read: readIds.length, reason: waiting.reason, retryAt: waiting.retry_at });
        return;
      }
      modelAnswered(`read:${sourceFileId}`);
      job.status = 'done'; job.step = 'complete'; job.progress = 100; job.finished_at = new Date().toISOString();
      logger.info('an upload was read', { sourceFileId, documents: todo.length, read: readIds.length, unread: outcome.unread.length });
      announceUploadLater(userId, sourceFileId, 'read');
    } catch (err) {
      logger.warn('reading an upload failed', { sourceFileId, error: describeError(err) });
      job.status = 'failed'; job.step = 'failed'; job.error = describeError(err); job.finished_at = new Date().toISOString();
      // Nothing could be read, so nothing is shown: the grouping asks to be confirmed again, which reads it again.
      if (confirm) {
        await store.sourceFiles.setGroupingConfirmed(userId, sourceFileId, false)
          .catch(resetErr => logger.warn('the grouping of an upload that could not be read could not be set unconfirmed again', { sourceFileId, error: describeError(resetErr) }));
      }
    }
  }
}

/**
 * Plans another reading of the upload's unread documents for when the model can be asked, if `err` says it could not be; null if
 * `err` is not a failure to wait out. For a reading that ran here, and for the routes that read documents of an upload themselves
 * (a split, a merge, regrouping's "Done"): a document they could not read for that reason is not left unread for good.
 */
export function readLater(userId: string, sourceFileId: string, err: unknown): ModelWaiting | null {
  const waiting = waitForModel(`read:${sourceFileId}`, err, () => startReadingUpload(userId, sourceFileId, false));
  if (!waiting) return null;
  // What the screens see until then, unless a reading is running and will say so itself.
  if (jobs.get(sourceFileId)?.status !== 'running') {
    jobs.set(sourceFileId, { status: 'waiting', step: 'waiting for the model', progress: 0, documents: 0, read: 0, confirming: false, started_at: new Date().toISOString(), waiting, error: describeError(err) });
  }
  return waiting;
}

/**
 * Start-up: reads the documents that uploads whose grouping is confirmed still hold unread, for every account on this core, so a reading
 * that waited for the model, or was stopped by a closed page, goes on. A document given up on (`read_failure`) is not among them.
 */
export async function resumeUnreadDocuments(): Promise<number> {
  const uploads = await getAccountsStore().maintenance.uploadsWithUnreadDocuments();
  for (const upload of uploads) startReadingUpload(upload.user_id, upload.id, false);
  return uploads.length;
}

/** Stamps (pictures, so only with image reading allowed) and digital signatures name an author of the document they end. */
async function fileSignatures(userId: string, sourceFileId: string, filePath: string, isPhoto: boolean, documentIds: string[], /** A visit a clinic sent with its record: no stamp is sent to a model (`clinic-record.ts`); the file's own digital signatures, read here, still are filed. */ given = false): Promise<void> {
  if (isPhoto || documentIds.length === 0) return;
  const store = getStore();
  const docs = (await Promise.all(documentIds.map(id => store.documents.findFor(userId, id)))).filter((d): d is NonNullable<typeof d> => !!d);
  try {
    // A document's last page is its place in the grouping; the file is asked by the page's place in the file, which a move does not change.
    const pages = await store.pages.listForSourceFile(userId, sourceFileId);
    const inFile = new Map(pages.map(p => [p.page_number, p.source_page]));
    const hidden = new Set(pages.filter(p => p.hidden).map(p => p.page_number));
    const lastPage = (d: { page_end: number }) => inFile.get(d.page_end) ?? d.page_end;
    const stamps: Awaited<ReturnType<typeof readSignatures>> = given ? new Map() : await readSignatures(filePath, docs.filter(d => !hidden.has(d.page_end)).map(lastPage));
    if (stamps.size > 0) {
      await store.transaction(async tx => {
        const now = new Date().toISOString();
        for (const d of docs) {
          for (const doctor of hidden.has(d.page_end) ? [] : stamps.get(lastPage(d)) ?? []) {
            // A stamp is a signature: whoever signed wrote it.
            const id = await tx.doctors.upsert(userId, { name: doctor.name, specialty: cleanSpecialty(doctor.specialty), clinic: d.provider, licenseCode: doctor.code }, now);
            if (id) await tx.doctors.link(userId, d.id, id, 'author', 'stamp', normaliseLicenseCode(doctor.code));
          }
        }
      });
    }
  } catch (err) {
    // The documents are read; a signature that could not be filed does not undo that.
    logger.warn('could not file the doctors read from signature stamps', { sourceFileId, error: describeError(err) });
  }
  try {
    const signers = await readDigitalSigners(filePath);
    if (signers.length > 0) {
      await store.transaction(async tx => {
        const now = new Date().toISOString();
        for (const d of docs) {
          for (const signer of signers) {
            const id = await tx.doctors.upsert(userId, { name: signer.name, clinic: d.provider }, now);
            if (id) await tx.doctors.link(userId, d.id, id, 'author', signer.verified ? 'verified_signature' : 'signature');
          }
        }
      });
    }
  } catch (err) {
    logger.warn('could not file the doctors who signed the PDF', { sourceFileId, error: describeError(err) });
  }
}
