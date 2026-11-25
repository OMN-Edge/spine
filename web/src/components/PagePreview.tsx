import { useEffect, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent, ReactNode } from 'react';
import { distance, pinchScale, swipeStep } from '../page-gestures';
import { useI18n } from '../i18n';
import DeviceImg from './DeviceImg';
import { deviceObjectUrl } from '../core/client';

export interface PreviewPage {
  id: string;
  page_number: number;
  rotation?: number;
}

/**
 * A big look at one page of an upload, for checking where a document starts and ends. It
 * only shows: nothing here edits (that is the review screen's job). Left and right (keys or
 * the buttons) move through every page of the upload, not just one document's; Escape, the
 * close button or a click outside closes it. Tapping the page toggles between fitting the
 * screen and full width, scrolling to read small print. On a touch screen a swipe moves along the pages and two fingers zoom
 * (`page-gestures.ts`), as a phone's photos do.
 *
 * A native <dialog>, so the browser handles focus trapping, Escape and the backdrop.
 */
export default function PagePreview({
  pages,
  index,
  caption,
  extras,
  onIndex,
  onClose,
}: {
  pages: PreviewPage[];
  index: number;
  /** Anything to offer about the page being shown, under it (the preview itself only views). */
  extras?: (page: PreviewPage) => ReactNode;
  /** Where the page sits: which document it belongs to. */
  caption: (page: PreviewPage) => string;
  onIndex: (index: number) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const [zoomed, setZoomed] = useState(false);
  // A finger taps, a mouse clicks: the hint says the one the person has.
  const coarse = typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: coarse)').matches;
  const page = pages[index];

  useEffect(() => {
    const el = dialog.current;
    if (el && !el.open) el.showModal();
    return () => el?.close();
  }, []);

  // Fingers on the page: where each one is, how the gesture began, and the zoom and offset two fingers gave.
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const touches = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{ start: { x: number; y: number; at: number } | null; pinch: { distance: number; scale: number } | null; pan: { x: number; y: number; ox: number; oy: number } | null; moved: boolean }>({ start: null, pinch: null, pan: null, moved: false });

  // A new page starts fitted to the screen.
  useEffect(() => { setZoomed(false); setScale(1); setOffset({ x: 0, y: 0 }); }, [index]);

  const down = (e: ReactPointerEvent) => {
    if (e.pointerType === 'mouse') return;
    touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = gesture.current;
    if (touches.current.size === 1) {
      g.start = { x: e.clientX, y: e.clientY, at: e.timeStamp };
      g.pan = scale > 1 ? { x: e.clientX, y: e.clientY, ox: offset.x, oy: offset.y } : null;
      g.moved = false;
    } else if (touches.current.size === 2) {
      const [a, b] = [...touches.current.values()];
      g.pinch = { distance: distance(a!, b!), scale };
      g.start = null; g.pan = null;
    }
  };
  const move = (e: ReactPointerEvent) => {
    if (!touches.current.has(e.pointerId)) return;
    touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = gesture.current;
    if (g.pinch && touches.current.size === 2) {
      const [a, b] = [...touches.current.values()];
      const next = pinchScale(g.pinch.distance, distance(a!, b!), g.pinch.scale);
      setScale(next);
      if (next === 1) setOffset({ x: 0, y: 0 });
      g.moved = true;
    } else if (g.pan) {
      setOffset({ x: g.pan.ox + e.clientX - g.pan.x, y: g.pan.oy + e.clientY - g.pan.y });
      g.moved = true;
    } else if (g.start && Math.hypot(e.clientX - g.start.x, e.clientY - g.start.y) > 10) {
      g.moved = true;
    }
  };
  const up = (e: ReactPointerEvent) => {
    if (!touches.current.has(e.pointerId)) return;
    touches.current.delete(e.pointerId);
    const g = gesture.current;
    // A swipe moves along the pages only when the page is at its own size: a zoomed page is moved by the finger instead.
    if (g.start && scale === 1 && !zoomed) {
      const step = swipeStep(e.clientX - g.start.x, e.clientY - g.start.y, e.timeStamp - g.start.at);
      if (step !== 0) go(index + step);
    }
    if (touches.current.size === 0) { g.start = null; g.pinch = null; g.pan = null; }
  };

  // Warm the neighbours, so moving along the pages does not wait on each image.
  useEffect(() => {
    for (const neighbour of [pages[index - 1], pages[index + 1]]) {
      if (neighbour) void deviceObjectUrl(`/api/pages/${neighbour.id}/image?r=${neighbour.rotation ?? 0}`).catch(() => undefined);
    }
  }, [pages, index]);

  const go = (to: number) => { if (to >= 0 && to < pages.length) onIndex(to); };

  const button =
    'h-11 w-11 rounded-full bg-snow/10 text-snow hover:bg-snow/20 focus:bg-snow/20 disabled:opacity-30 disabled:hover:bg-snow/10 flex items-center justify-center';

  return (
    <dialog
      ref={dialog}
      aria-label={t('Page {n} of {total}', { n: page.page_number, total: pages.length })}
      onClose={onClose}
      onClick={e => { if (e.target === dialog.current) onClose(); }}
      onKeyDown={e => {
        if (e.key === 'ArrowLeft') go(index - 1);
        if (e.key === 'ArrowRight') go(index + 1);
      }}
      className="m-0 p-0 w-screen h-screen max-w-none max-h-none bg-neutral-950 backdrop:bg-black"
    >
      <div className="h-full flex flex-col" onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
        <div className="flex items-center justify-between gap-3 px-4 py-3 text-snow">
          <div className="min-w-0">
            <p className="text-sm font-medium">{t('Page {n} of {total}', { n: page.page_number, total: pages.length })}</p>
            <p className="text-xs text-snow/70 truncate">{caption(page)}</p>
          </div>
          <button type="button" onClick={onClose} aria-label={t('Close preview')} className={button}>
            <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>

        <div
          className={`flex-1 min-h-0 overflow-auto px-2 ${zoomed ? '' : 'flex items-center justify-center'}`}
          onClick={e => { if (e.target === e.currentTarget) onClose(); }}
        >
          <DeviceImg
            key={page.id}
            src={`/api/pages/${page.id}/image?r=${page.rotation ?? 0}`}
            alt={t('Page {n}', { n: page.page_number })}
            draggable={false}
            onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
            // A tap fits or fills; not the end of a swipe or a pinch. Two fingers zoom the page, never the whole app.
            onClick={() => { if (gesture.current.moved) { gesture.current.moved = false; return; } if (scale > 1) { setScale(1); setOffset({ x: 0, y: 0 }); return; } setZoomed(z => !z); }}
            style={{ touchAction: zoomed && scale === 1 ? 'pan-y' : 'none', transform: scale > 1 ? `translate(${offset.x}px, ${offset.y}px) scale(${scale})` : undefined, transformOrigin: 'center' }}
            className={`bg-snow rounded shadow-lg select-none ${
              zoomed ? 'w-full max-w-none cursor-zoom-out mx-auto' : 'max-h-full max-w-full object-contain cursor-zoom-in'
            }`}
          />
        </div>

        {extras && <div className="px-4 pt-2 max-w-xl w-full self-center text-snow">{extras(page)}</div>}

        <div className="flex items-center justify-center gap-4 px-4 py-3">
          <button type="button" onClick={() => go(index - 1)} disabled={index === 0} aria-label={t('Previous page')} className={button}>
            <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M15 6l-6 6 6 6" /></svg>
          </button>
          <span className="text-xs text-snow/70 min-w-24 whitespace-nowrap text-center">{coarse ? (zoomed ? t('tap to fit') : t('tap to zoom')) : (zoomed ? t('click to fit') : t('click to zoom'))}</span>
          <button type="button" onClick={() => go(index + 1)} disabled={index === pages.length - 1} aria-label={t('Next page')} className={button}>
            <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>
          </button>
        </div>
      </div>
    </dialog>
  );
}
