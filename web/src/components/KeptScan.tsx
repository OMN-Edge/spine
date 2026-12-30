import { lazy, Suspense, useEffect, useId, useRef, useState } from 'react';
import type { ScanSource } from '@omn-edge/scan-kit';
import { useI18n } from '../i18n';
import Modal from './Modal';
import { action } from './buttons';
import type { KeptFileView } from '../api/records';
import { closeKeptScan, keptScanFor, openKeptScan } from '../kept-scan';

// The viewer's code comes only when a scan is opened.
const ScanViewer = lazy(() => import('@omn-edge/scan-kit/react').then(m => ({ default: m.ScanViewer })));

/**
 * A scan a clinic sent, shown as it was saved: the slices in the order they were taken, each with the display its file saved, moved through with the slider, the two buttons or
 * the arrow keys. It shows and does nothing else: no ruler, no brightness, no other plane, no mark (scan-kit's viewer, on purpose). Nothing is sent anywhere; the pieces are read
 * from the device's own store. On the scan's own page (`ScanDocument`) it is the page; on Upload it opens over the page (`KeptScan`).
 */
export function ScanView({ file, open = openKeptScan, focus = false }: { file: Pick<KeptFileView, 'id' | 'size'>; open?: typeof openKeptScan; focus?: boolean }) {
  const { t } = useI18n();
  const [scan, setScan] = useState<ScanSource | 'too_large' | 'failed' | null>(null);
  const frame = useRef<HTMLDivElement>(null);
  // By the file's id and size, not its row: the list is read again whenever a kept file changes, and the scan shown stays the one open (keptScanFor), where it was.
  const { id, size } = file;
  useEffect(() => {
    let gone = false;
    keptScanFor({ id, size }, open).then(s => { if (!gone) setScan(s ?? 'failed'); }, () => { if (!gone) setScan('failed'); });
    return () => { gone = true; };
  }, [id, size, open]);
  useEffect(() => () => closeKeptScan(id), [id]);
  // Over the page, the slider takes the focus once the scan is there, so the arrow keys move through it at once.
  const ready = scan !== null && typeof scan === 'object';
  useEffect(() => {
    if (!ready || !focus) return;
    // Asked until the viewer's code has come (a few seconds at most), then left alone.
    let tries = 0;
    const id = setInterval(() => { const s = frame.current?.querySelector<HTMLInputElement>('.sk-slider'); if (s) s.focus({ preventScroll: true }); if (s || ++tries > 100) clearInterval(id); }, 50);
    return () => clearInterval(id);
  }, [ready, focus]);
  return (
    <div ref={frame}>
      {scan === null && <p role="status" className="text-sm text-gray-600">{t('Opening the scan…')}</p>}
      {(scan === 'failed' || scan === 'too_large') && <p role="alert" className="text-sm text-red-700">{t('This scan cannot be shown here. You can still download it.')}</p>}
      {ready && (
        <Suspense fallback={<p role="status" className="text-sm text-gray-600">{t('Opening the scan…')}</p>}>
          <ScanViewer source={scan} words={{
            slice: (n, of) => t('Image {n} of {of}', { n, of }),
            previous: t('Previous image'), next: t('Next image'), slider: t('Image in the scan'),
            loading: t('Loading…'), failed: t('This image cannot be shown.'),
          }} />
        </Suspense>
      )}
      <p className="mt-3 text-xs text-gray-500">{t('The images as the clinic saved them, one after another. Nothing here measures or changes them, and it is not a tool for diagnosis.')}</p>
    </div>
  );
}

/** The scan over the page, as a page's image is, named by its file and closed with Close. */
export default function KeptScan({ file, onClose, open = openKeptScan }: { file: Pick<KeptFileView, 'id' | 'name' | 'size'>; onClose: () => void; open?: typeof openKeptScan }) {
  const { t } = useI18n();
  const title = useId();
  return (
    <Modal onClose={onClose} labelledBy={title} className="w-[calc(100%-1rem)] max-w-3xl rounded-lg border border-gray-200 bg-white p-4 shadow-lg sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <h2 id={title} className="min-w-0 break-words font-display text-lg text-gray-900">{file.name}</h2>
        <button type="button" onClick={onClose} className={action({ kind: 'outlined', size: 'sm' })}>{t('Close')}</button>
      </div>
      <div className="mt-3"><ScanView file={file} open={open} focus /></div>
    </Modal>
  );
}
