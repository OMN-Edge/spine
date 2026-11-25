import { useEffect, useState } from 'react';
import { device, SAVE_STATE_CHANGED } from '../core/client';
import { useI18n } from '../i18n';

/**
 * While files the person chose are being kept and saved to the vault, the one moment Spine needs the page open: a bar that says so, and the screen held
 * awake (a phone that sleeps, or a switch to another app, stops the page). Once they are saved the bar says the page can be closed: reading goes on the
 * next time Spine is open, on any device (`spine-core/work`).
 */
/**
 * Whether the files chosen are still on their way to the vault. Once they have been saved it stays so: reading them writes pages and documents
 * every few seconds, unsaved for a moment each, and those are found again by the next load, on any device, so they are no reason to ask again.
 * A new choice of files starts over.
 */
export function stillSaving(wasSaving: boolean, keeping: boolean, unsaved: boolean): boolean {
  if (keeping) return true;
  return wasSaving && unsaved;
}

export default function KeepOpen({ files, keeping, settled = false }: { /** How many files were chosen. */ files: number; /** They are still being kept on this device (the upload has not answered). */ keeping: boolean; /** They have been prepared and read (or wait for the person): "the files are read the next time Spine is open" is no longer true. */ settled?: boolean }) {
  const { t, tn } = useI18n();
  const [unsaved, setUnsaved] = useState(device.saveState.unsaved);
  useEffect(() => {
    const on = () => setUnsaved(device.saveState.unsaved);
    window.addEventListener(SAVE_STATE_CHANGED, on);
    return () => window.removeEventListener(SAVE_STATE_CHANGED, on);
  }, []);
  const [busy, setBusy] = useState(true);
  useEffect(() => { setBusy(was => stillSaving(was, keeping, unsaved)); }, [keeping, unsaved]);

  // The screen stays on while it works; a browser that cannot hold it (or refuses) is not an error.
  useEffect(() => {
    if (!busy || typeof navigator === 'undefined' || !('wakeLock' in navigator)) return;
    let lock: { release(): Promise<void> } | null = null;
    let live = true;
    const take = () => { void (navigator as unknown as { wakeLock: { request(type: 'screen'): Promise<{ release(): Promise<void> }> } }).wakeLock.request('screen').then(l => { if (live) lock = l; else void l.release(); }).catch(() => undefined); };
    take();
    // A lock is let go when the page is hidden; it is asked for again when the page is back.
    const back = () => { if (document.visibilityState === 'visible') take(); };
    document.addEventListener('visibilitychange', back);
    return () => { live = false; document.removeEventListener('visibilitychange', back); void lock?.release().catch(() => undefined); };
  }, [busy]);

  if (files === 0 || (!busy && settled)) return null;
  return busy ? (
    <div role="status" className="mb-4 flex items-start gap-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950">
      <span aria-hidden="true" className="mt-0.5 inline-block h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-amber-600 border-t-transparent motion-reduce:animate-none" />
      <span>
        <span className="font-medium">{t('Keep Spine open.')}</span>{' '}
        {keeping
          ? tn(files, 'Your file is being saved, encrypted, to your vault. Switching to another app or closing this page now stops it.', 'Your {n} files are being saved, encrypted, to your vault. Switching to another app or closing this page now stops it.')
          : t('The last of it is being sent to your vault.')}
      </span>
    </div>
  ) : (
    <div role="status" className="mb-4 rounded-lg border border-brand-200 bg-brand-50 px-4 py-3 text-sm text-brand-900">
      {tn(files, 'Saved. You can close Spine now: the file is read the next time Spine is open, on any of your devices.', 'Saved. You can close Spine now: the files are read the next time Spine is open, on any of your devices.')}
    </div>
  );
}
