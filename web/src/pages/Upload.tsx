import { useState, useRef, useCallback, useEffect } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { api, type ModelWaiting, type UploadDocument, type UploadSummary } from '../api';
import SpineLog, { type VertebraState } from '../components/SpineLog';
import { failureKind } from 'spine-core/failure-kind';
import { documentTitle, pageRef } from '../titles';
import { documentToOpen } from '../scan/open-when-read';
import { documentIsReady } from '../processing';
import { batchSummary, isBatch } from '../batch';
import { whereTo } from '../components/aiTarget';
import DeleteUpload from '../components/DeleteUpload';
import ModelWaitNote from '../components/ModelWaitNote';
import { routeFiles } from '../scan/route';
import { msg, useI18n } from '../i18n';
import { useListTitles } from '../useListTitles';
import { useFormat } from '../format';
import type { I18n } from '../i18n';
import { useAuth } from '../auth';
import GuideTip from '../components/GuideTip';
import { requestUpgrade } from '../billing';
import KeepOpen from '../components/KeepOpen';

export interface UploadResult {
  id?: string;
  status?: string;
  skipped?: boolean;
  reason?: string;
  filename?: string | null;
  existing_id?: string;
  /** Said once for a zip: what it turned out to be and what became of its files. */
  zip?: ZipSummary;
}

interface ZipSummary {
  kind: 'spine' | 'plain';
  filename: string | null;
  restored?: number;
  accepted?: number;
  duplicates: number;
  refused?: number;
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
  /** When it was uploaded; absent for a row added in this visit. */
  uploadedAt?: string;
  /** Documents set aside by hiding all their pages: not listed, but the card says so. */
  hiddenDocuments?: number;
  /** False while the owner has not confirmed how the pages were grouped. */
  groupingConfirmed?: boolean;
  /** Its documents are being read, after which the grouping is confirmed (a one-page upload is read without asking). */
  reading?: boolean;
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
    uploadedAt: upload.uploaded_at,
    hiddenDocuments: upload.hidden_documents ?? 0,
    groupingConfirmed: upload.grouping_confirmed ?? true,
    waiting: upload.waiting ?? null,
    // Drawn just after the grouping was confirmed, it is being read: not a question, and not asked again while the first poll is on its way.
    reading: !!upload.reading_now,
    readingProgress: upload.reading_progress ?? null,
  };
}

const STATE: Record<string, VertebraState> = { done: 'done', error: 'error', duplicate: 'duplicate' };

const CHIP: Record<string, string> = {
  done: 'bg-green-100 text-green-700',
  error: 'bg-red-100 text-red-700',
  duplicate: 'bg-gray-100 text-gray-500',
};

/** The document with its title in the reader's language where there is one, else its own. */
const titled = <D extends { title: string | null }>(doc: D, titleOf?: (d: D) => string | null | undefined): D => ({ ...doc, title: titleOf?.(doc) ?? doc.title });

/**
 * A row is named by the documents its upload produced, never by the file name. Until
 * then there is no title to show, so the row says what is happening instead.
 */
function heading(job: JobState, i18n: I18n, titleOf?: (d: JobState['documents'][number]) => string | null | undefined): string {
  const { t, tn } = i18n;
  if (job.documents.length > 1) return tn(job.documents.length, '{n} document', '{n} documents');
  if (job.documents.length === 1) return documentTitle(titled(job.documents[0], titleOf), t);
  if (job.status === 'error') return t('Could not read this upload');
  if (job.status === 'duplicate') return t('Already in your archive');
  if (job.status === 'done') return job.hiddenDocuments ? t('All documents hidden') : t('No documents found');
  return t('Reading document…');
}

/** What a person is told about a failed upload: what happened and what to do, never the technical message. */
const FAILURE_TEXT = {
  reading_off: msg('Photos cannot be read here, because reading them with AI is switched off. A PDF with text in it works.'),
  limit: msg('The limit on reading for today has been reached. Try again tomorrow.'),
  plan: msg('This is not part of your plan. See the plans on your account page.'),
  allowance: msg('The AI reading in your plan is used up for now. It starts again next month, or you can upgrade on your account page.'),
  service: msg('The reading service could not be reached. Try again in a moment.'),
  other: msg('This upload could not be read. Try again in a moment.'),
} as const;

const STATUS_NAME: Record<string, string> = { done: msg('done'), error: msg('error'), duplicate: msg('duplicate'), processing: msg('processing'), pending: msg('pending') };

/** How many documents an upload lists on its card before "Show all". */
const LISTED_DOCUMENTS = 5;

/** The pages of a document, or nothing for one of a single page, which "page 1" says nothing about. */
const pagesOf = (doc: UploadDocument, t: I18n['t']) =>
  pageRef(doc.page_start, doc.page_end, t);

/** An upload read and cut into documents that is waiting for the owner to confirm the cut. */
export const needsGrouping = (job: JobState): boolean =>
  job.status === 'done' && !job.reading && job.groupingConfirmed === false && (job.documents.length > 0 || !!job.hiddenDocuments);

/** Its documents are being read, or wait to be (the grouping is confirmed and some are not read yet): the upload is not done until they are, whatever else the server's status says of its pages. */
export const beingRead = (job: JobState): boolean =>
  job.status === 'done' && job.groupingConfirmed !== false && (!!job.reading || job.documents.some(d => d.needs_reading));
const shownStatus = (job: JobState): string => (beingRead(job) ? 'processing' : job.status);
/** The bar of a row being read says how many of its documents are read; otherwise the server's progress. */
const shownProgress = (job: JobState): number =>
  beingRead(job) && job.readingProgress && job.readingProgress.documents > 0 ? Math.round((job.readingProgress.read / job.readingProgress.documents) * 100) : job.progress;

function UploadRow({ job, anchor, onRetry, onDeleted }: { job: JobState; /** The first upload waiting for its grouping: where the Get started list leads. */ anchor?: boolean; onRetry: () => void; onDeleted: () => void }) {
  const i18n = useI18n();
  const format = useFormat();
  const { t, tn } = i18n;
  const [showAll, setShowAll] = useState(false);
  const { titleOf } = useListTitles(job.documents.map(d => d.id), false);
  const listed = showAll ? job.documents : job.documents.slice(0, LISTED_DOCUMENTS);
  const unlisted = job.documents.length - listed.length;
  return (
    <div id={anchor ? 'grouping' : undefined} className="bg-white border border-gray-200 rounded-lg px-4 py-3 scroll-mt-24">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm font-medium text-gray-900 truncate">{heading(job, i18n, titleOf)}</p>
        <span className={`shrink-0 text-xs px-2 py-0.5 rounded-full font-medium ${CHIP[shownStatus(job)] ?? 'bg-brand-100 text-brand-700'}`}>
          {t(STATUS_NAME[shownStatus(job)] ?? shownStatus(job))}
        </span>
      </div>
      {(job.documents.length > 0 || !!job.hiddenDocuments) && (
        <p className="text-xs text-gray-400 mt-0.5">
          {job.uploadedAt && <>{t('Uploaded {date}', { date: format.date(job.uploadedAt) })} · </>}
          {job.documents.length > 0 && <>{tn(job.documents.length, '{n} document', '{n} documents')}</>}
          {job.documents.length === 1 && pagesOf(job.documents[0], t) && <> · {pagesOf(job.documents[0], t)}</>}
          {!!job.hiddenDocuments && <>{job.documents.length > 0 && ' · '}{t('{n} hidden', { n: job.hiddenDocuments })}</>}
        </p>
      )}
      {job.documents.length > 1 && (
        <ul className="mt-2 space-y-1 border-t border-gray-100 pt-2">
          {listed.map(doc => (
            <li key={doc.id} className="flex items-baseline justify-between gap-3 text-xs">
              <span className="min-w-0 truncate text-gray-700">
                {documentTitle(titled(doc, titleOf), t)}{pagesOf(doc, t) && <span className="text-gray-400"> · {pagesOf(doc, t)}</span>}
              </span>
              {documentIsReady(doc, job)
                ? <Link to={`/documents/${doc.id}`} className="shrink-0 text-brand-600 hover:underline">{t('View document')}</Link>
                : <span className="shrink-0 text-gray-400" aria-disabled="true">{t('Being read…')}</span>}
            </li>
          ))}
          {job.documents.length > LISTED_DOCUMENTS && (
            <li>
              <button type="button" onClick={() => setShowAll(v => !v)} className="text-xs text-gray-500 hover:text-gray-700 hover:underline">
                {showAll ? t('Show fewer') : t('Show all {n} documents ({more} more)', { n: job.documents.length, more: unlisted })}
              </button>
            </li>
          )}
        </ul>
      )}
      {job.status === 'done' && job.reading && <p role="status" className="mt-1 text-xs text-gray-400">{job.readingProgress && job.readingProgress.documents > 1 ? t('Reading documents: {read} of {n}', { read: job.readingProgress.read, n: job.readingProgress.documents }) : t('Reading document…')}</p>}
      {needsGrouping(job) && (
        <div role="status" className="mt-2 rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-900 flex flex-wrap items-center justify-between gap-2">
          <span>{t('Check how the pages were grouped. These documents stay out of your timeline, search and shares until you confirm it.')}</span>
          <Link to={`/uploads/${job.fileId}`} className="shrink-0 rounded bg-brand-600 px-3 py-1 font-medium text-white hover:bg-brand-700">{t('Check the grouping')}</Link>
        </div>
      )}
      {job.waiting && <ModelWaitNote waiting={job.waiting} className="mt-2" />}
      {job.documents.length === 0 && !job.waiting && <p className="text-xs text-gray-400 mt-0.5">{job.step}</p>}
      {job.status === 'error' && (
        <p className="text-xs text-red-500 mt-1">
          {t(FAILURE_TEXT[failureKind(job.error)])}
          {/* A plan that keeps no more pages, or whose reading is used up: the plan that gives more, and what it costs now, in one press. */}
          {(failureKind(job.error) === 'plan' || failureKind(job.error) === 'allowance') && <> <button type="button" onClick={() => requestUpgrade({ need: failureKind(job.error) === 'plan' ? 'pages' : 'reading' })} className="font-medium underline">{t('See the plan that gives more')}</button></>}
        </p>
      )}
      {(job.documents.length > 0 || !!job.hiddenDocuments || job.status === 'done' || job.status === 'error' || !!job.waiting) && (
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs">
          {job.status === 'error' && (
            <button type="button" onClick={onRetry} className="text-brand-600 hover:underline">{t('Try again')}</button>
          )}
          {job.documents.length === 1 && (documentIsReady(job.documents[0], job)
            ? <Link to={`/documents/${job.documents[0].id}`} className="text-brand-600 hover:underline">{t('View document')}</Link>
            : <span className="text-gray-400" aria-disabled="true">{t('Being read…')}</span>)}
          {(job.documents.length > 0 || !!job.hiddenDocuments) && (
            <Link to={`/uploads/${job.fileId}`} className="text-brand-600 hover:underline">{t('Pages and grouping')}</Link>
          )}
          {(job.status === 'done' || job.status === 'error' || !!job.waiting) && (
            <DeleteUpload fileId={job.fileId} documents={job.documents.length} onDeleted={onDeleted} />
          )}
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
        <button type="button" disabled={!ticked} onClick={agree} className="mt-4 rounded bg-brand-600 px-4 py-2 font-medium text-white hover:bg-brand-700 disabled:opacity-50">{t('Continue')}</button>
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
  // What each zip turned out to be.
  const [zips, setZips] = useState<ZipSummary[]>([]);
  // The rows of the last drop or zip, counted together in one block (batch.ts).
  const [batchKeys, setBatchKeys] = useState<string[]>([]);
  // Pictures are offered where something can read them: local OCR on this device (scanned pages), or the model where the operator has
  // allowed images to leave. The demo has no Scan and no OCR, so there only the model reads them.
  const [photos, setPhotos] = useState<{ enabled: boolean; where: string; onDevice: boolean } | null>(null);
  useEffect(() => {
    api.sourceFiles.capabilities()
      .then(c => {
        const onDevice = !demo && (c.reading.mode === 'ocr' || c.reading.mode === 'hybrid') && c.reading.ocr;
        setPhotos({ enabled: c.aiReading.enabled || onDevice, where: whereTo(c.aiReading), onDevice });
      })
      .catch(() => setPhotos({ enabled: false, where: '', onDevice: false }));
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
        update(key, { status: s.status, progress: s.progress, step: s.step, error: s.error, documents: s.documents ?? [], groupingConfirmed: s.grouping_confirmed ?? true, reading: !!s.reading, readingProgress: s.reading_progress ?? null, waiting: s.waiting ?? null });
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
      update(job.key, { status: 'processing', progress: 0, step: 'queued', error: undefined });
      pollStatus(job.key, job.fileId);
    } catch (err) {
      update(job.key, { error: err instanceof Error ? err.message : t('Could not try again') });
    }
  }, [pollStatus, update, t]);

  // The full history: every upload stays here, named by what it became, so its pages can
  // be regrouped later. Uploads still in progress pick up where they are.
  useEffect(() => {
    api.sourceFiles.list()
      .then(history => {
        setJobs(prev => {
          const known = new Set(prev.map(j => j.fileId));
          return [...prev, ...history.filter(u => !known.has(u.id)).map(fromHistory)];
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
    const refusals = results.filter(r => r.skipped && r.reason && REFUSAL_REASONS.includes(r.reason)).map(r => ({ name: r.filename || t('A file'), reason: r.reason! }));
    const zipped = results.flatMap(r => (r.zip ? [r.zip] : []));
    setRefused(prev => (replace ? refusals : [...prev, ...refusals]));
    setZips(prev => (replace ? zipped : [...prev, ...zipped]));
    const { followed, known } = outcomeOf(results);
    setSkippedAsKnown(prev => (replace ? known : [...prev, ...known]));

    followed.forEach((r, i) => {
      const key = `${Date.now()}-${i}`;
      newJobs.push({ key, fileId: r.id!, status: 'processing', progress: 0, step: 'queued', documents: [] });
      pollStatus(key, r.id!);
    });

    if (replace) setBatchKeys(newJobs.map(j => j.key));
    setJobs(prev => [...newJobs.reverse(), ...prev]);
    countOwn();
  }, [pollStatus, t, countOwn]);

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
      } catch (err) { setChosen({ files: 0, keeping: false }); throw err; }
    }
    if (photoFiles.length > 0) navigate('/scan', { state: { files: photoFiles } });
  }, [demo, handleResults, navigate]);

  const onDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
    if (e.dataTransfer.files.length) handleFiles(e.dataTransfer.files);
  }, [handleFiles]);

  return (
    <div className="max-w-2xl mx-auto">
      <h1 className="mb-6 font-display text-[1.75rem] leading-tight font-normal text-gray-900">{t('Upload')}</h1>

      {!demo && <KeepOpen files={chosen.files} keeping={chosen.keeping} />}
      {demo && demoUploads && <DemoUploadNotice limits={demoUploads} used={ownUploads} agreed={demoAgreed} agree={agreeDemo} />}
      {!(demo && (!demoAgreed || (demoUploads && ownUploads >= demoUploads.uploads))) && (<>

      {/* On a phone the camera is the way in: Scan finds the page, straightens it and saves the pages as one document. Where photos cannot be read there is no such button. */}
      {!demo && photos?.enabled && (
        <Link to="/scan" className="mb-3 flex w-full items-center justify-center gap-2 rounded bg-brand-600 px-4 py-3 font-medium text-white hover:bg-brand-700 sm:hidden">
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
        <p className="hidden text-sm text-gray-400 sm:block">{t('or click to browse')} — {t('up to 200 MB per file')}</p>
        {photos?.onDevice
          ? <p className="text-xs text-gray-400 mt-2">{t('A photo goes to Scan to be straightened, and is read on this device: nothing of it is sent to a model.')}</p>
          : photos?.enabled && photos.where && <p className="text-xs text-gray-400 mt-2">{t('A photo is read by an AI model, through a relay that keeps nothing. A PDF with a text layer sends no image.')}</p>}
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

      {zips.length > 0 && (
        <div role="status" className="mt-4 bg-brand-50 border border-brand-200 rounded-lg p-3 text-sm text-brand-900 space-y-1">
          {zips.map((z, i) => (
            <p key={i}>
              {z.kind === 'spine'
                ? t('{name} is a Spine export: {restored} restored, {duplicates} already in your archive.', { name: z.filename ?? 'ZIP', restored: z.restored ?? 0, duplicates: z.duplicates })
                : t('{name}: {accepted} added, {duplicates} already in your archive, {refused} skipped.', { name: z.filename ?? 'ZIP', accepted: z.accepted ?? 0, duplicates: z.duplicates, refused: z.refused ?? 0 })}
            </p>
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
                : r.reason === 'zip_unreadable'
                ? t('{name} could not be opened as a ZIP.', { name: r.name })
                : r.reason === 'zip_empty'
                ? t('{name} has no files to add.', { name: r.name })
                : r.reason === 'export_invalid'
                ? t('{name} looks like a Spine export, but its contents are not valid.', { name: r.name })
                : r.reason === 'export_version'
                ? t('{name} was made by a newer version of Spine, which this one cannot read.', { name: r.name })
                : r.reason === 'export_file_missing'
                ? t('{name}: a file the export lists is missing from the ZIP.', { name: r.name })
                : r.reason === 'photo_needs_ai'
                ? t('{name} was not added: reading photos is not available here yet. You can upload a PDF.', { name: r.name })
                : photos?.enabled
                  ? t('{name} was not added: it is not a PDF, a photo, a Word document or a text file.', { name: r.name })
                  : t('{name} was not added: it is not a PDF, a Word document or a text file.', { name: r.name })}
            </p>
          ))}
        </div>
      )}

      {jobs.some(needsGrouping) && (
        <div className="mt-8">
          <GuideTip tip="tip.grouping" topic="grouping">
            {t('One file often holds several documents. Spine has guessed where each one starts and ends: look at the grouping, fix what is wrong, and confirm it. Only then are the documents read and added to your timeline.')}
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
      {jobs.length > 0 && (
        <div className="mt-8">
          <SpineLog
            items={jobs.map(job => ({
              id: job.key,
              state: STATE[shownStatus(job)] ?? 'working',
              progress: shownProgress(job),
              label: `${heading(job, i18n)}: ${t(STATUS_NAME[shownStatus(job)] ?? shownStatus(job))}`,
              children: <UploadRow job={job} anchor={job.key === firstWaiting?.key} onRetry={() => retry(job)} onDeleted={() => setJobs(prev => prev.filter(j => j.fileId !== job.fileId))} />,
            }))}
          />
        </div>
      )}
    </div>
  );
}
