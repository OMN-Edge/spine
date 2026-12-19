import KeptFiles from '../components/KeptFiles';
import { useState, useRef, useCallback, useEffect } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { api, type ImportReport, type ModelWaiting, type UploadDocument, type UploadSummary } from '../api';
import SpineLog, { type VertebraState } from '../components/SpineLog';
import { failureKind } from 'spine-core/failure-kind';
import { documentTitle, pageRef } from '../titles';
import { documentToOpen } from '../scan/open-when-read';
import { awaitsReading, couldNotBeRead, documentIsReady, UNREAD_REASON, unreadReason } from '../processing';
import { batchSummary, isBatch } from '../batch';
import { whereTo } from '../components/aiTarget';
import DeleteUpload from '../components/DeleteUpload';
import ModelWaitNote, { MorePages } from '../components/ModelWaitNote';
import { routeFiles } from '../scan/route';
import { msg, useI18n } from '../i18n';
import { useListTitles } from '../useListTitles';
import { useFormat } from '../format';
import type { I18n } from '../i18n';
import ImportReports, { zipRefusal } from '../components/ImportReports';
import { useAuth } from '../auth';
import GuideTip from '../components/GuideTip';
import { requestUpgrade, useBilling } from '../billing';
import { readingEstimate } from '../reading-estimate';
import KeepOpen from '../components/KeepOpen';
import { action } from '../components/buttons';

export interface UploadResult {
  id?: string;
  status?: string;
  skipped?: boolean;
  reason?: string;
  filename?: string | null;
  existing_id?: string;
  /** Said once for a zip: what it turned out to be and what became of its files. */
  zip?: ZipSummary;
  /** A zip refused as a whole: the report the Upload page shows of it until it is ticked (`/api/imports`). */
  report?: string;
  /** An export of another person's records (`export_other_person`): whose it is, and whose records are open. */
  person?: string;
  here?: string;
}

interface ZipSummary {
  kind: 'spine' | 'plain';
  filename: string | null;
  restored?: number;
  accepted?: number;
  duplicates: number;
  refused?: number;
  /** The new documents are being looked at for links to those that were here, with the model. */
  linking?: boolean;
  /** The report the Upload page shows of it until it is ticked (`/api/imports`). */
  report?: string;
}

/**
 * What a batch of answers asks of the page: the uploads to follow, and the files left out because they were already in the archive, which are said in a
 * line and never drawn as a card (a card for something that was not uploaded is gone at the next load). A zip says it for its own files.
 */
export function outcomeOf(results: UploadResult[]): { followed: UploadResult[]; known: Array<string | null> } {
  const zipped = results.some(r => r.zip);
  return {
    followed: results.filter(r => !r.zip && !r.skipped && !!r.id),
    known: zipped ? [] : results.filter(r => r.skipped && r.reason === 'duplicate').map(r => r.filename ?? null),
  };
}

/** Why a file was not added, for the reasons the server gives. */
/** What the file chooser offers besides photos. The server checks what a file is by its contents, not by this list. */
const DOCUMENT_TYPES = '.pdf,.zip,.docx,.txt,application/pdf,application/zip,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain';

const REFUSAL_REASONS = ['not_pdf', 'photo_needs_ai', 'too_large', 'zip_unreadable', 'zip_empty', 'export_invalid', 'export_version', 'export_file_missing', 'too_many', 'demo_limit', 'demo_zip'];

interface JobState {
  /** Unique per row: a duplicate reuses the existing upload's id. */
  key: string;
  fileId: string;
  status: string;
  progress: number;
  step: string;
  error?: string;
  /** What the upload became. Empty until it has been read. */
  documents: UploadDocument[];
  /** The file's name as it was chosen; none for a row whose name is not known yet. */
  name?: string | null;
  /** How many pages it has, once that is known. */
  pages?: number | null;
  /** When it was uploaded; absent for a row added in this visit. */
  uploadedAt?: string;
  /** Documents set aside by hiding all their pages: not listed, but the card says so. */
  hiddenDocuments?: number;
  /** False while the owner has not confirmed how the pages were grouped. */
  groupingConfirmed?: boolean;
  /** Its documents are being read, after which the grouping is confirmed (a one-page upload is read without asking). */
  reading?: boolean;
  /** Its restore from an export failed and can be run again from what the export said of it, with no model ("Restore again"). */
  restorable?: boolean;
  /** How many of its documents have been read, while they are being read. */
  readingProgress?: { read: number; documents: number } | null;
  /** It, or documents of it, wait for the reading service and are read by themselves later. */
  waiting?: ModelWaiting | null;
}

/** A row for an upload the server already knows about. */
export function fromHistory(upload: UploadSummary): JobState {
  const finished = upload.status === 'done' || upload.status === 'error';
  return {
    key: upload.id,
    fileId: upload.id,
    status: upload.status === 'pending' ? 'processing' : upload.status,
    progress: finished ? 100 : 0,
    step: upload.status === 'done' ? 'done' : upload.status === 'error' ? 'failed' : 'processing',
    error: upload.error_message ?? undefined,
    documents: upload.documents,
    name: upload.original_filename ?? null,
    pages: upload.page_count ?? null,
    uploadedAt: upload.uploaded_at,
    hiddenDocuments: upload.hidden_documents ?? 0,
    groupingConfirmed: upload.grouping_confirmed ?? true,
    waiting: upload.waiting ?? null,
    // Drawn just after the grouping was confirmed, it is being read: not a question, and not asked again while the first poll is on its way.
    reading: !!upload.reading_now,
    readingProgress: upload.reading_progress ?? null,
    restorable: !!upload.restorable,
  };
}

/** The rail's mark for a row: still moving, finished, failed or already held. */
const RAIL: Record<RowState, VertebraState> = { preparing: 'working', reading: 'working', waiting: 'working', check: 'done', unread: 'done', read: 'done', empty: 'done', failed: 'error', duplicate: 'duplicate' };

/** The document with its title in the reader's language where there is one, else its own. */
const titled = <D extends { title: string | null }>(doc: D, titleOf?: (d: D) => string | null | undefined): D => ({ ...doc, title: titleOf?.(doc) ?? doc.title });

/**
 * A photo's file name says nothing ("IMG_2041.jpg"), nor does the name the photos of a scan are kept under ("scan 2026-11-25 p1 (2 photos).pdf",
 * `accept-upload.ts`): such an upload is named by its first document once it has one.
 */
const PHOTO_NAME = /\.(jpe?g|png|heic|heif|webp)$|\(\d+ photos\)\.pdf$/i;

/** The row is named by the file the person chose, always; a scan, which has no name of its own, by its first document. */
export function rowName(job: JobState, t: I18n['t'], titleOf?: (d: JobState['documents'][number]) => string | null | undefined): string {
  if (job.name && !PHOTO_NAME.test(job.name)) return job.name;
  if (job.documents.length > 0) return documentTitle(titled(job.documents[0], titleOf), t);
  // Before its first document, a scan is named as one in the screen's language, never by the name its file was given ("scan … (2 photos).pdf").
  if (job.name && PHOTO_NAME.test(job.name)) return t('A scan');
  return job.name || t('A file');
}

/** What the file holds, as far as it is known: its pages, then its documents and those set aside. */
function holds(job: JobState, { t, tn }: I18n): string {
  return [
    job.pages ? tn(job.pages, '{n} page', '{n} pages') : null,
    job.documents.length > 0 ? tn(job.documents.length, '{n} document', '{n} documents') : null,
    job.hiddenDocuments ? t('{n} hidden', { n: job.hiddenDocuments }) : null,
  ].filter(Boolean).join(', ');
}

/** What a person is told about a failed upload: what happened and what to do, never the technical message. */
const FAILURE_TEXT = {
  reading_off: msg('Photos cannot be read here, because reading them with AI is switched off. A PDF with text in it works.'),
  damaged: msg('The file is damaged or is not a PDF.'),
  limit: msg('The limit on reading for today has been reached. Try again tomorrow.'),
  plan: msg('This is not part of your plan. See the plans on your account page.'),
  allowance: msg('The AI reading in your plan is used up for now. It starts again next month, or you can upgrade on your account page.'),
  trial_allowance: msg('You have used the trial’s pages. They do not start again: choose a plan to add more.'),
  fair_use: msg('Reading is paused on this account. This file is kept. Write to us and we will look at it.'),
  service: msg('The reading service could not be reached. Try again in a moment.'),
  other: msg('This upload could not be read. Try again in a moment.'),
  restore: msg('Nothing is lost: Spine kept what your export holds for this file, so it can be restored again without AI and without the ZIP.'),
} as const;

/** The pages of a document, or nothing for one of a single page, which "page 1" says nothing about. */
const pagesOf = (doc: UploadDocument, t: I18n['t']) =>
  pageRef(doc.page_start, doc.page_end, t);

/** An upload read and cut into documents that is waiting for the owner to confirm the cut. */
export const needsGrouping = (job: JobState): boolean =>
  job.status === 'done' && !job.reading && job.groupingConfirmed === false && (job.documents.length > 0 || !!job.hiddenDocuments);

/** Its documents are being read, or wait to be (the grouping is confirmed and some are not read yet): the upload is not done until they are, whatever else the server's status says of its pages. */
export const beingRead = (job: JobState): boolean =>
  job.status === 'done' && job.groupingConfirmed !== false && (!!job.reading || job.documents.some(awaitsReading));
/** Its documents that were asked about and could not be read: they say so, and the row offers to read them again. */
export const leftUnread = (job: JobState): UploadDocument[] =>
  job.status === 'done' && job.groupingConfirmed !== false && !job.reading ? job.documents.filter(couldNotBeRead) : [];
/** Where an upload stands, as one of the few states a person needs; the pipeline's own steps (`job.step`) stay for the log. */
export type RowState = 'preparing' | 'check' | 'reading' | 'waiting' | 'unread' | 'read' | 'empty' | 'failed' | 'duplicate';

export function rowState(job: JobState): RowState {
  if (job.status === 'error') return 'failed';
  if (job.status === 'duplicate') return 'duplicate';
  // An upload whose pages could not be prepared for want of the model is `pending` and waits: it says what for, not "Being prepared…".
  if (job.waiting) return 'waiting';
  if (job.status !== 'done') return 'preparing';
  if (needsGrouping(job)) return 'check';
  if (job.reading || job.documents.some(awaitsReading)) return 'reading';
  if (leftUnread(job).length > 0) return 'unread';
  return job.documents.length > 0 ? 'read' : 'empty';
}

/** The state in words, for the row and for the rail's label. */
function stateText(job: JobState, { t }: I18n): string {
  switch (rowState(job)) {
    case 'preparing': return t('Being prepared…');
    case 'check': return t('Waiting for you to check the grouping');
    case 'reading': return job.readingProgress && job.readingProgress.documents > 1 ? t('Being read… {read} of {n}', { read: job.readingProgress.read, n: job.readingProgress.documents }) : t('Being read…');
    case 'waiting': return t('Waiting');
    case 'unread': return t('Could not be read');
    case 'read': return t('Read');
    case 'empty': return job.hiddenDocuments ? t('All documents hidden') : t('No documents found');
    case 'failed': return job.restorable ? t('Could not be restored') : t('Could not be read');
    case 'duplicate': return t('Already in your archive');
  }
}

/** The bar of a row being read says how many of its documents are read; otherwise the server's progress. */
const shownProgress = (job: JobState): number =>
  rowState(job) === 'reading' && job.readingProgress && job.readingProgress.documents > 0 ? Math.round((job.readingProgress.read / job.readingProgress.documents) * 100) : job.progress;

export function UploadRow({ job, trial, anchor, onRetry, onReadAgain, onDeleted }: { job: JobState; /** The account is on its trial, whose pages do not start again next month. */ trial: boolean; /** The first upload waiting for its grouping: where the Get started list leads. */ anchor?: boolean; onRetry: () => void; onReadAgain: () => void; onDeleted: () => void }) {
  const i18n = useI18n();
  const format = useFormat();
  const { t, tn } = i18n;
  const [open, setOpen] = useState(false);
  const { titleOf } = useListTitles(job.documents.map(d => d.id), false);
  const state = rowState(job);
  const unread = leftUnread(job);
  // Its documents are listed once they can be opened: before that the count says what there is, and no row lists "Being read…" over and over.
  const listable = state === 'read' || state === 'unread';
  const kind = failureKind(job.error);
  const second = [holds(job, i18n), job.uploadedAt ? t('uploaded {date}', { date: format.date(job.uploadedAt) }) : null].filter(Boolean).join(', ');
  return (
    <div id={anchor ? 'grouping' : `upload-${job.key}`} className="bg-white border border-gray-200 rounded-lg px-4 py-3 scroll-mt-24">
      <p className="text-sm font-medium text-gray-900 truncate">{rowName(job, t, titleOf)}</p>
      {second && <p className="text-xs text-gray-500 mt-0.5">{second.charAt(0).toUpperCase() + second.slice(1)}</p>}

      {/* One state, in words. The ones with something to say or do say it in a box. */}
      {state === 'check' ? (
        <div role="status" className="mt-2 rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-900 flex flex-wrap items-center justify-between gap-2">
          <span><strong className="font-semibold">{stateText(job, i18n)}.</strong> {t('These stay out of your timeline until you confirm how the pages are grouped.')}</span>
          <Link to={`/uploads/${job.fileId}`} className={`${action({ size: 'sm' })} shrink-0`}>{t('Check the grouping')}</Link>
        </div>
      ) : state === 'waiting' && job.waiting ? (
        <ModelWaitNote waiting={job.waiting} className="mt-2" />
      ) : state === 'unread' ? (
        <div role="status" className="mt-2 rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-900 flex flex-wrap items-center justify-between gap-2">
          <span>
            {job.documents.length === 1 ? t('This document could not be read.') : tn(unread.length, '{n} document could not be read.', '{n} documents could not be read.')}{' '}
            {t(UNREAD_REASON[unreadReason(unread)])}
          </span>
          <button type="button" onClick={onReadAgain} className={`${action({ size: 'sm' })} shrink-0`}>{t('Read again')}</button>
        </div>
      ) : state === 'failed' ? (
        <p role="status" className="mt-1 text-xs text-red-700">
          <span className="font-medium">{stateText(job, i18n)}:</span> {t(FAILURE_TEXT[kind === 'allowance' && trial ? 'trial_allowance' : job.restorable && kind !== 'plan' ? 'restore' : kind])}
          {/* A plan that keeps no more pages, or whose reading is used up: the plan that gives more, and what it costs now, in one press. */}
          {(kind === 'plan' || kind === 'allowance') && <> <button type="button" onClick={() => requestUpgrade({ need: kind === 'plan' ? 'pages' : 'reading' })} className="font-medium underline">{t('See the plan that gives more')}</button></>}
        </p>
      ) : (
        <p role="status" className="mt-1 text-xs text-gray-600">{stateText(job, i18n)}</p>
      )}

      {listable && job.documents.length > 1 && (
        <>
          <button type="button" aria-expanded={open} onClick={() => setOpen(v => !v)} className="mt-2 text-xs text-brand-600 hover:underline">
            {open ? t('Hide the documents') : t('Show the {n} documents', { n: job.documents.length })}
          </button>
          {open && (
            <ul className="mt-2 space-y-1 border-t border-gray-100 pt-2">
              {job.documents.map(doc => (
                <li key={doc.id} className="flex items-baseline justify-between gap-3 text-xs">
                  <span className="min-w-0 truncate text-gray-700">
                    {documentTitle(titled(doc, titleOf), t)}{pagesOf(doc, t) && <span className="text-gray-500"> · {pagesOf(doc, t)}</span>}
                  </span>
                  {documentIsReady(doc, job)
                    ? <Link to={`/documents/${doc.id}`} className="shrink-0 text-brand-600 hover:underline">{t('View document')}</Link>
                    : <span className="shrink-0 text-amber-700">{t('Could not be read')}</span>}
                </li>
              ))}
            </ul>
          )}
        </>
      )}

      {state !== 'preparing' && (
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs">
          {state === 'failed' && <button type="button" onClick={onRetry} className="text-brand-600 hover:underline">{job.restorable ? t('Restore again') : t('Try again')}</button>}
          {listable && job.documents.length === 1 && documentIsReady(job.documents[0], job) && (
            <Link to={`/documents/${job.documents[0].id}`} className="text-brand-600 hover:underline">{t('View document')}</Link>
          )}
          {/* One way to the grouping page: the filled button while the check is waited for, this quiet link otherwise. */}
          {state !== 'check' && (job.documents.length > 0 || !!job.hiddenDocuments) && (
            <Link to={`/uploads/${job.fileId}`} className="text-brand-600 hover:underline">{t('Pages and grouping')}</Link>
          )}
          {state !== 'reading' && state !== 'duplicate' && <DeleteUpload fileId={job.fileId} documents={job.documents.length} onDeleted={onDeleted} />}
        </div>
      )}
    </div>
  );
}

/**
 * The demo's own uploads (SECURITY.md M-39): asked once, before the first file, whether the visitor agrees to their files being read by the
 * model; then the limits, and once they are used, the way on, which is an account. The counting that binds is the relay's.
 */
function DemoUploadNotice({ limits, used, agreed, agree }: { limits: { uploads: number; pages: number }; used: number; agreed: boolean; agree: () => void }) {
  const { t } = useI18n();
  const [ticked, setTicked] = useState(false);
  const terms = t('Try it with your own files: up to {uploads} files, the first {pages} pages of each. Each page is read on this device where it can be, and what was read is sent to the AI model, through this site’s relay, to find the dates, values and doctors. The relay does not store or log what it carries. Nothing is kept: your files stay in this page until you leave it, or until you keep them in an account.', { uploads: limits.uploads, pages: limits.pages });
  if (!agreed) {
    return (
      <div className="bg-white border border-gray-200 rounded-lg p-5 text-sm text-gray-700">
        <p>{terms}</p>
        <label className="mt-4 flex items-start gap-2">
          <input type="checkbox" checked={ticked} onChange={e => setTicked(e.target.checked)} className="mt-0.5" />
          <span>{t('I agree to the health data in the files I add being processed this way, to try Spine.')} <Link to="/privacy" className="text-brand-600 hover:underline">{t('Privacy notice')}</Link></span>
        </label>
        <button type="button" disabled={!ticked} onClick={agree} className={`${action()} mt-4`}>{t('Continue')}</button>
      </div>
    );
  }
  return (
    <p className="mb-4 text-sm text-gray-600">
      {used >= limits.uploads
        ? t('You have added {n} files, the most the demo takes. To keep them and add more, keep them in an account (above).', { n: used })
        : t('Demo: {used} of {uploads} files added; the first {pages} pages of each are read.', { used, uploads: limits.uploads, pages: limits.pages })}
    </p>
  );
}

export default function Upload() {
  const i18n = useI18n();
  const { t, tn } = i18n;
  const navigate = useNavigate();
  const { demo, demoUploads, demoAgreed, agreeDemo } = useAuth();
  // The visitor's own files in the demo; the sample records are not among them.
  const [ownUploads, setOwnUploads] = useState(0);
  const countOwn = useCallback(() => { if (demo) api.sourceFiles.list().then(list => setOwnUploads(list.filter(u => !u.sample).length)).catch(() => {}); }, [demo]);
  useEffect(countOwn, [countOwn]);
  const [dragging, setDragging] = useState(false);
  const billing = useBilling();
  const trial = !!billing?.enabled && billing.ai?.period === 'trial';
  // Nothing left to read with: said before a file is chosen, not only after it waits.
  const noPagesLeft = !demo && readingEstimate(billing, 1)?.left === 0;
  const [jobs, setJobs] = useState<JobState[]>([]);
  // Files just chosen, and whether they are still being kept on this device: the bar that asks to keep Spine open until they are saved (`KeepOpen`).
  const [chosen, setChosen] = useState<{ files: number; keeping: boolean }>({ files: 0, keeping: false });
  // The Get started list leads to the first upload waiting for its grouping (`#grouping`); the page scrolls there once the uploads are listed.
  const firstWaiting = jobs.find(needsGrouping);
  const { hash, state: locationState } = useLocation();
  const scrolled = useRef(false);
  useEffect(() => {
    if (hash !== '#grouping' || scrolled.current || !firstWaiting) return;
    scrolled.current = true;
    document.getElementById('grouping')?.scrollIntoView({ block: 'start' });
  }, [hash, firstWaiting]);
  // Files the server would not take, by name.
  const [refused, setRefused] = useState<Array<{ name: string; reason: string }>>([]);
  // Files that were already in the archive: said in a line, not drawn as a card that goes away at the next load. A zip says it for its own files.
  const [skippedAsKnown, setSkippedAsKnown] = useState<Array<string | null>>([]);
  // What each zip turned out to be and what became of its files, kept until the person ticks it (`/api/imports`): after a reload too, and on another device.
  const [reports, setReports] = useState<ImportReport[]>([]);
  const refreshReports = useCallback(() => { api.imports.unseen().then(r => setReports(r.reports)).catch(() => {}); }, []);
  useEffect(() => { refreshReports(); }, [refreshReports]);
  // A restore that ends after the zip was answered (or fails) changes its report: read again as each upload finishes.
  const settled = jobs.filter(j => j.status === 'done' || j.status === 'error').length;
  useEffect(() => { if (settled > 0) refreshReports(); }, [settled, refreshReports]);
  // A tick that does not reach the records is undone on the box, so it can be ticked again.
  const seenReport = useCallback(async (id: string) => {
    await api.imports.seen(id);
    setReports(prev => prev.filter(r => r.id !== id));
  }, []);
  // Exports of another person's records, kept as chosen so they can be added to the open records anyway, once the person says so.
  const [otherPerson, setOtherPerson] = useState<Array<{ file: File; person: string; here: string }>>([]);
  // The rows of the last drop or zip, counted together in one block (batch.ts).
  const [batchKeys, setBatchKeys] = useState<string[]>([]);
  // Pictures are offered where something can read them: local OCR on this device (scanned pages), or the model where the operator has
  // allowed images to leave. The demo has no Scan and no OCR, so there only the model reads them.
  // `images`: an image may go to the model (a page or a stamp read by it); `everyPage`: every page of every upload goes as an image.
  const [photos, setPhotos] = useState<{ enabled: boolean; where: string; onDevice: boolean; images: boolean; everyPage: boolean } | null>(null);
  useEffect(() => {
    api.sourceFiles.capabilities()
      .then(c => {
        const onDevice = !demo && (c.reading.mode === 'ocr' || c.reading.mode === 'hybrid') && c.reading.ocr;
        setPhotos({ enabled: c.aiReading.enabled || onDevice, where: whereTo(c.aiReading), onDevice, images: c.aiReading.enabled, everyPage: c.reading.mode === 'multimodal' });
      })
      .catch(() => setPhotos({ enabled: false, where: '', onDevice: false, images: false, everyPage: false }));
  }, [demo]);
  const fileRef = useRef<HTMLInputElement>(null);

  const update = useCallback((key: string, patch: Partial<JobState>) => {
    setJobs(prev => prev.map(j => (j.key === key ? { ...j, ...patch } : j)));
  }, []);

  // A scan this page was sent from is followed, and its letter opened once it is read.
  const openWhenRead = useRef<string | null>((locationState as { openWhenRead?: string } | null)?.openWhenRead ?? null);
  const pollStatus = useCallback((key: string, fileId: string) => {
    const interval = setInterval(async () => {
      try {
        const s = await api.sourceFiles.status(fileId);
        update(key, { status: s.status, progress: s.progress, step: s.step, error: s.error, documents: s.documents ?? [], ...(s.page_count ? { pages: s.page_count } : {}), ...(s.original_filename ? { name: s.original_filename } : {}), groupingConfirmed: s.grouping_confirmed ?? true, reading: !!s.reading, readingProgress: s.reading_progress ?? null, waiting: s.waiting ?? null, restorable: !!s.restorable });
        // Followed until the documents have been read too, so a grouping confirmed by that is not left asking; and while it waits for the
        // reading service, so the row changes when that is over.
        const open = openWhenRead.current === fileId ? documentToOpen(s) : null;
        if (open) { openWhenRead.current = null; clearInterval(interval); navigate(`/documents/${open}`); return; }
        if ((s.status === 'done' && !s.reading && !s.waiting) || s.status === 'error') clearInterval(interval);
      } catch {
        clearInterval(interval);
      }
    }, 2000);
  }, [update, navigate]);

  // A failed upload run again, as it was first read; the row goes back to working and is followed like a new one.
  const retry = useCallback(async (job: JobState) => {
    try {
      await api.sourceFiles.retry(job.fileId);
      update(job.key, { status: 'processing', progress: 0, step: 'queued', error: undefined, restorable: false });
      pollStatus(job.key, job.fileId);
    } catch (err) {
      update(job.key, { error: err instanceof Error ? err.message : t('Could not try again') });
    }
  }, [pollStatus, update, t]);

  // "Read again" for the documents of an upload that could not be read: they go back to being read, and the row is followed until that ends.
  const readAgain = useCallback(async (job: JobState) => {
    try {
      await api.sourceFiles.readAgain(job.fileId);
      update(job.key, { reading: true, documents: job.documents.map(d => (d.read_failure ? { ...d, read_failure: null } : d)) });
    } catch {
      // Refused (it is being read already, or is gone): the row says what is true at the next look.
    }
    pollStatus(job.key, job.fileId);
  }, [pollStatus, update]);

  // The full history: every upload stays here, named by what it became, so its pages can
  // be regrouped later. Uploads still in progress pick up where they are.
  useEffect(() => {
    api.sourceFiles.list()
      .then(history => {
        setJobs(prev => {
          const known = new Set(prev.map(j => j.fileId));
          // In the demo the sample records are not the visitor's uploads: the page is the consent, the place to drop a file, and their own files.
          return [...prev, ...history.filter(u => !known.has(u.id) && !(demo && u.sample)).map(fromHistory)];
        });
        for (const upload of history) {
          // One waiting for its grouping may be being read right now (a one-page upload), so it is followed until that ends.
          if (upload.status === 'pending' || upload.status === 'processing' || (upload.status === 'done' && upload.grouping_confirmed === false) || upload.waiting) pollStatus(upload.id, upload.id);
        }
      })
      .catch(() => {});
  }, [pollStatus]);

  const handleResults = useCallback((results: UploadResult[], replace = true) => {
    const newJobs: JobState[] = [];
    // A zip refused as a whole is said by its report, which stays until it is ticked.
    const refusals = results.filter(r => r.skipped && !r.report && r.reason && REFUSAL_REASONS.includes(r.reason)).map(r => ({ name: r.filename || t('A file'), reason: r.reason! }));
    setRefused(prev => (replace ? refusals : [...prev, ...refusals]));
    if (results.some(r => r.zip || r.report)) refreshReports();
    const { followed, known } = outcomeOf(results);
    setSkippedAsKnown(prev => (replace ? known : [...prev, ...known]));

    followed.forEach((r, i) => {
      const key = `${Date.now()}-${i}`;
      newJobs.push({ key, fileId: r.id!, status: 'processing', progress: 0, step: 'queued', documents: [], name: r.filename ?? null });
      pollStatus(key, r.id!);
    });

    if (replace) setBatchKeys(newJobs.map(j => j.key));
    setJobs(prev => [...newJobs.reverse(), ...prev]);
    // On a phone the rows are under the place to drop a file: the newest is brought into view, so what was chosen is seen to arrive.
    const newest = newJobs[0];
    if (newest) requestAnimationFrame(() => document.getElementById(`upload-${newest.key}`)?.scrollIntoView({ block: 'nearest', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }));
    countOwn();
  }, [pollStatus, t, countOwn, refreshReports]);

  // Pictures are scanned first: the page found, its corners moved if need be, then saved as one document (pages/Scan.tsx); which ones is
  // scan/route.ts's to say. Whatever else was chosen goes as it always did. The demo has no scanning, so its pictures go as they are.
  const handleFiles = useCallback(async (fileList: FileList) => {
    const files = Array.from(fileList);
    const routed = demo ? { scan: [], upload: files } : await routeFiles(files);
    const photoFiles = routed.scan;
    const others = routed.upload;
    if (others.length > 0) {
      // A zip is many files: what the bar counts is what it holds once it is opened, so it says files while it works and is right once it answered.
      setChosen({ files: others.length, keeping: true });
      try {
        const results = (await api.sourceFiles.upload(others)) as UploadResult[];
        const kept = results.filter(r => 'id' in r && !!(r as { id?: string }).id).length;
        setChosen({ files: Math.max(kept, others.length === 1 ? 1 : 0), keeping: false });
        handleResults(results);
        // Each refusal with the file it was, in the order they were sent: two exports made the same day have the same name.
        const matched = new Set<File>();
        setOtherPerson(results.flatMap(r => {
          const file = r.reason === 'export_other_person' ? others.find(f => f.name === r.filename && !matched.has(f)) : undefined;
          if (!file) return [];
          matched.add(file);
          return [{ file, person: r.person ?? '', here: r.here ?? '' }];
        }));
      } catch (err) { setChosen({ files: 0, keeping: false }); throw err; }
    }
    if (photoFiles.length > 0) navigate('/scan', { state: { files: photoFiles } });
  }, [demo, handleResults, navigate]);

  // The person said the export is to go into the records open now: it is sent again, saying so.
  const addAnyway = useCallback(async (asked: { file: File; person: string; here: string }) => {
    setOtherPerson(prev => prev.filter(o => o !== asked));
    setChosen({ files: 1, keeping: true });
    try {
      handleResults((await api.sourceFiles.upload([asked.file], { import_anyway: '1' })) as UploadResult[], false);
    } catch {
      // Not sent: the question stays, so it can be pressed again.
      setOtherPerson(prev => [...prev, asked]);
    } finally { setChosen({ files: 1, keeping: false }); }
  }, [handleResults]);

  const onDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
    if (e.dataTransfer.files.length) handleFiles(e.dataTransfer.files);
  }, [handleFiles]);

  return (
    <div className="max-w-2xl mx-auto">
      <h1 className="mb-6 font-display text-[1.75rem] leading-tight font-normal text-gray-900">{t('Upload')}</h1>

      {!demo && <KeepOpen files={chosen.files} keeping={chosen.keeping} settled={batchKeys.length > 0 && jobs.filter(j => batchKeys.includes(j.key)).every(j => !['preparing', 'reading'].includes(rowState(j)))} />}
      {demo && demoUploads && <DemoUploadNotice limits={demoUploads} used={ownUploads} agreed={demoAgreed} agree={agreeDemo} />}
      {!(demo && (!demoAgreed || (demoUploads && ownUploads >= demoUploads.uploads))) && (<>

      {noPagesLeft && (
        <p role="status" className="mb-3 rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-sm text-amber-900">
          {t('You have no pages left to read. A file you add is kept, and is read when you have pages.')}{' '}
          <MorePages billing={billing} className="font-medium underline" />
        </p>
      )}
      {/* On a phone the camera is the way in: Scan finds the page, straightens it and saves the pages as one document. Where photos cannot be read there is no such button. */}
      {!demo && photos?.enabled && (
        <Link to="/scan" className={`${action({ size: 'lg', full: true })} mb-3 flex items-center justify-center gap-2 sm:hidden`}>
          <svg viewBox="0 0 24 24" aria-hidden="true" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"><path d="M4 8h3l2-3h6l2 3h3v11H4z" /><circle cx="12" cy="13" r="3.5" /></svg>
          {t('Take a photo')}
        </Link>
      )}
      <div
        onDragOver={e => { e.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        onClick={() => fileRef.current?.click()}
        className={`
          border-2 border-dashed rounded-lg p-10 sm:p-12 text-center cursor-pointer transition-colors
          ${dragging ? 'border-brand-400 bg-brand-50' : 'border-gray-300 hover:border-gray-400 bg-white'}
        `}
      >
        {/* A phone has nothing to drag from; it gets the file picker  */}
        <p className="text-gray-500 sm:mb-2">
          <span className="hidden sm:inline">{photos?.enabled ? t('Drag & drop PDFs, Word files, photos or a zip here') : t('Drag & drop PDFs, Word files or a zip here')}</span>
          <span className="sm:hidden">{photos?.enabled ? t('Tap to choose PDFs, Word files or photos') : t('Tap to choose PDFs or Word files')}</span>
        </p>
        {/* The click is the zone's own: the button is what a keyboard reaches, and what says a file can be chosen and not only dragged. */}
        <div className="hidden sm:block">
          <button type="button" className={action({ kind: 'outlined', size: 'sm' })}>{t('Choose files')}</button>
          <p className="mt-2 text-sm text-gray-500">{t('Up to 200 MB a file.')}</p>
        </div>
        {photos?.onDevice
          ? <p className="text-xs text-gray-500 mt-2">{photos.images
            ? t('A photo goes to Scan to be straightened, and its words are read on this device. That text is sent to the model, as any document’s is, and an image of the photo may go too, to read a stamp or a page this device could not.')
            : t('A photo goes to Scan to be straightened, and its words are read on this device. Only that text is sent to the model, as any document’s is.')}</p>
          : photos?.enabled && photos.where && <p className="text-xs text-gray-500 mt-2">{photos.everyPage
            ? t('A photo is read by an AI model, through a relay that keeps nothing. So is every page of a PDF, sent as an image.')
            : t('A photo is read by an AI model, through a relay that keeps nothing. From a PDF with a text layer, only the pictures on a document’s last page are sent, to read a stamp or a signature.')}</p>}
        <input
          ref={fileRef}
          type="file"
          multiple
          accept={!photos?.enabled ? DOCUMENT_TYPES : demo ? DOCUMENT_TYPES + ',image/jpeg,image/png,image/heic,image/heif,.heic,.heif' : DOCUMENT_TYPES + ',image/*,.heic,.heif'}
          className="hidden"
          onChange={e => {
            if (e.target.files?.length) handleFiles(e.target.files);
            // Cleared so picking the same file again still fires a change: the server
            // then reports it as a duplicate instead of the click doing nothing.
            e.target.value = '';
          }}
        />
      </div>


      </>)}

      <ImportReports reports={reports} onSeen={seenReport} />

      {otherPerson.length > 0 && (
        <div role="alert" className="mt-4 bg-amber-50 border border-amber-200 rounded-lg p-3 text-sm text-amber-900 space-y-2">
          {otherPerson.map((o, i) => (
            <div key={`${i}-${o.file.name}`}>
              <p>{t('{name} is an export of {person}’s records, and the records open now are {here}’s. Nothing was added.', { name: o.file.name, person: o.person, here: o.here })}</p>
              <button type="button" onClick={() => void addAnyway(o)} className="mt-1 text-amber-900 underline">{t('Add it to {here}’s records anyway', { here: o.here })}</button>
            </div>
          ))}
        </div>
      )}

      {skippedAsKnown.length > 0 && (
        <div role="status" className="mt-4 bg-brand-50 border border-brand-200 rounded-lg p-3 text-sm text-brand-900">
          {skippedAsKnown.length === 1 && skippedAsKnown[0]
            ? t('{name} was skipped: it is already in your archive.', { name: skippedAsKnown[0] })
            : tn(skippedAsKnown.length, '{n} file was skipped: it is already in your archive.', '{n} files were skipped: they are already in your archive.')}
        </div>
      )}

      {refused.length > 0 && (
        <div role="alert" className="mt-4 bg-amber-50 border border-amber-200 rounded-lg p-3 text-sm text-amber-900">
          {refused.map((r, i) => (
            <p key={i}>
              {r.reason === 'demo_limit'
                ? t('{name} was not added: the demo takes a few files only.', { name: r.name })
                : r.reason === 'demo_zip'
                ? t('{name} was not added: the demo takes files one at a time, not a ZIP.', { name: r.name })
                : r.reason === 'too_many'
                ? t('Too many photos for one document: choose fewer, or add them as separate documents.')
                : r.reason === 'too_large'
                ? t('{name} was not added: it is too large.', { name: r.name })
                : zipRefusal(t, r.name, r.reason)
                ?? (r.reason === 'export_file_missing'
                ? t('{name}: a file the export lists is missing from the ZIP.', { name: r.name })
                : r.reason === 'photo_needs_ai'
                ? t('{name} was not added: reading photos is not available here yet. You can upload a PDF.', { name: r.name })
                : photos?.enabled
                  ? t('{name} was not added: it is not a PDF, a photo, a Word document or a text file.', { name: r.name })
                  : t('{name} was not added: it is not a PDF, a Word document or a text file.', { name: r.name }))}
            </p>
          ))}
        </div>
      )}

      {jobs.some(needsGrouping) && (
        <div className="mt-8">
          <GuideTip tip="tip.grouping" topic="grouping">
            {t('One file often holds several documents. Spine has guessed where each one starts and ends: look at the grouping and fix what is wrong.')}
          </GuideTip>
        </div>
      )}
      {(() => {
        const batch = jobs.filter(j => batchKeys.includes(j.key));
        if (!isBatch(batch)) return null;
        const s = batchSummary(batch);
        const parts = [
          tn(s.files, '{n} file', '{n} files'), tn(s.documents, '{n} document', '{n} documents'), tn(s.pages, '{n} page', '{n} pages'),
          s.working > 0 ? t('{n} being read', { n: s.working }) : null,
          s.checking > 0 ? t('{n} waiting for your grouping check', { n: s.checking }) : null,
          s.failed > 0 ? t('{n} could not be read', { n: s.failed }) : null,
          s.duplicates > 0 ? t('{n} already in your archive', { n: s.duplicates }) : null,
        ].filter(Boolean);
        return (
          <div className="mt-8 rounded-lg border border-gray-200 bg-white p-4" role="status" aria-live="polite" id="batch">
            <p className="text-sm font-medium text-gray-900">{s.working > 0 ? t('Reading this batch…') : t('This batch has been read.')}</p>
            <p className="mt-1 text-sm text-gray-600">{parts.join(' · ')}</p>
            <span className="mt-3 block h-2 overflow-hidden rounded-full bg-gray-100" role="presentation"><span className="block h-2 rounded-full bg-brand-500" style={{ width: `${Math.round(((s.files - s.working) / s.files) * 100)}%` }} /></span>
          </div>
        );
      })()}
      <KeptFiles />
      {jobs.length > 0 && (
        <div className="mt-8">
          <SpineLog
            items={jobs.map(job => ({
              id: job.key,
              state: RAIL[rowState(job)],
              progress: shownProgress(job),
              label: `${rowName(job, t)}: ${stateText(job, i18n)}`,
              children: <UploadRow job={job} trial={trial} anchor={job.key === firstWaiting?.key} onRetry={() => retry(job)} onReadAgain={() => readAgain(job)} onDeleted={() => setJobs(prev => prev.filter(j => j.fileId !== job.fileId))} />,
            }))}
          />
        </div>
      )}
    </div>
  );
}
