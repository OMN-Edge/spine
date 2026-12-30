import { useEffect, useState } from 'react';
import { useI18n } from '../i18n';
import { useFormat } from '../format';
import { action } from './buttons';
import type { KeptFileView } from '../api/records';
import { TooLargeToGather } from '../kept-download';
import { continueSaving, decline, downloadFile, removeKept, takeIn, useKeptFiles } from '../kept-files';
import { canOpen } from '../kept-scan';
import KeptScan from './KeptScan';

/**
 * The large files a clinic sent with a visit (docs/integrations.md, "A large file in a visit"): offered, to take in or decline; being saved, a piece at a
 * time; and kept, to download or remove. A scan in scan-kit's packed form can also be looked at (KeptScan), as it was saved; nothing else here reads a file.
 */
export default function KeptFiles() {
  const { t } = useI18n();
  const { files, progress, failure } = useKeptFiles();
  // What was being saved when the page closed goes on, once, when it is open again.
  const [resumed, setResumed] = useState(false);
  useEffect(() => {
    if (!files || resumed) return;
    setResumed(true);
    void continueSaving(files);
  }, [files, resumed]);
  if (!files || files.length === 0) return null;
  return (
    <section className="mt-8" aria-labelledby="kept-files-title">
      <h2 id="kept-files-title" className="font-display text-xl text-gray-900">{t('Large files kept as they are')}</h2>
      <p className="mt-1 text-sm text-gray-600">{t('A clinic sent these with a visit. They are kept as they came: no AI reads them. You can download them, and look at a scan here.')}</p>
      <ul className="mt-3 space-y-3">
        {files.map(f => <KeptRow key={f.id} file={f} progress={progress(f.id)} failure={failure(f.id)} />)}
      </ul>
    </section>
  );
}

/**
 * One kept file and what can be done with it now: on Upload, in the list; on the scan's own page (`ScanDocument`), where the scan is shown already (`look` false). Someone let in
 * to read only (`reading`) can download a saved file and nothing else.
 */
export function KeptRow({ file, progress, failure, look = true, reading = false }: { file: KeptFileView; progress: { done: number; total: number } | null; failure: 'not_as_said' | 'gone' | 'failed' | null; look?: boolean; reading?: boolean }) {
  // On the scan's own page its name, sender and date are the page's heading already: the row says its size.
  const { t } = useI18n();
  const format = useFormat();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const [looking, setLooking] = useState(false);
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setProblem(null);
    try { await fn(); } catch (err) {
      // The person closing the save dialog is not a failure.
      if ((err as { name?: string })?.name === 'AbortError') return;
      setProblem(err instanceof TooLargeToGather
        ? t('Your browser cannot save a file this large straight to disk. Open Spine in Chrome or Edge on a computer to download it.')
        : t('Something went wrong. Try again.'));
    } finally { setBusy(false); }
  };
  const who = file.sent_by ? t('Sent by {name}', { name: file.sent_by }) : null;
  const meta = look ? [format.bytes(file.size), who, format.date(file.sent_at)].filter(Boolean).join(' · ') : format.bytes(file.size);
  const saving = file.state === 'saving';
  /** Remove, then the second press that means it: for a file saved, or one that was being saved and cannot go on. */
  const RemoveControls = () => (!removing
    ? <button type="button" disabled={busy} onClick={() => setRemoving(true)} className={action({ kind: 'outlined', size: 'sm' })}>{t('Remove')}</button>
    : (
      <>
        <button type="button" disabled={busy} onClick={() => void run(() => removeKept(file))} className={action({ kind: 'danger', size: 'sm' })}>{t('Remove it for good')}</button>
        <button type="button" onClick={() => setRemoving(false)} className={action({ kind: 'outlined', size: 'sm' })}>{t('Keep it')}</button>
      </>
    ));
  return (
    <li className="rounded-lg border border-gray-200 bg-white p-4">
      {look && <p className="truncate text-sm font-medium text-gray-900">{file.name}</p>}
      <p className="mt-0.5 text-xs text-gray-500">{meta}</p>
      {reading && file.state !== 'ready' && <p className="mt-3 text-sm text-gray-700">{t('Not taken in yet.')}</p>}
      {!reading && file.state === 'offered' && (
        <div className="mt-3">
          <p className="text-sm text-gray-700">{t('Taking it in uses {size} of your storage, like any file you keep.', { size: format.bytes(file.size) })}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" disabled={busy} onClick={() => void run(() => takeIn(file))} className={action({ size: 'sm' })}>{t('Take it in')}</button>
            <button type="button" disabled={busy} onClick={() => void run(() => decline(file))} className={action({ kind: 'outlined', size: 'sm' })}>{t('Decline')}</button>
          </div>
        </div>
      )}
      {!reading && saving && (
        <div className="mt-3" role="status">
          {progress
            ? <p className="text-sm text-gray-700">{t('Saving… {done} of {total} parts', { done: progress.done, total: progress.total })}</p>
            : (
              <div className="flex flex-wrap gap-2">
                <button type="button" disabled={busy} onClick={() => void run(() => takeIn(file))} className={action({ size: 'sm' })}>{t('Continue saving')}</button>
                <RemoveControls />
              </div>
            )}
        </div>
      )}
      {file.state === 'ready' && (
        <div className="mt-3 flex flex-wrap gap-2">
          {look && canOpen(file) && <button type="button" onClick={() => setLooking(true)} className={action({ size: 'sm' })}>{t('Look at the scan')}</button>}
          <button type="button" disabled={busy} onClick={() => void run(() => downloadFile(file))} className={action({ kind: look && canOpen(file) ? 'outlined' : 'filled', size: 'sm' })}>{busy ? t('Preparing…') : t('Download')}</button>
          {!reading && <RemoveControls />}
        </div>
      )}
      {looking && <KeptScan file={file} onClose={() => setLooking(false)} />}
      {failure === 'not_as_said' && <p role="alert" className="mt-2 text-sm text-red-700">{t('This file is not what the clinic said it was, so it was not kept.')}</p>}
      {failure === 'gone' && <p role="alert" className="mt-2 text-sm text-red-700">{t('The clinic’s copy of this file is no longer there, so it was not kept.')}</p>}
      {failure === 'failed' && <p role="alert" className="mt-2 text-sm text-red-700">{t('It could not be taken in now. Try again.')}</p>}
      {problem && <p role="alert" className="mt-2 text-sm text-red-700">{problem}</p>}
    </li>
  );
}
