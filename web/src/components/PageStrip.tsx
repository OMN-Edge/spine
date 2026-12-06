import { useEffect, useRef, useState } from 'react';
import type { Page } from '../api';
import { useI18n } from '../i18n';
import DeviceImg from './DeviceImg';
import type { Highlight } from './PageImageOverlay';

/** How much of the page is shown above and below the value, as a share of the page's height. */
const MARGIN = 0.025;

/**
 * The band of a page a value was read from, the page's whole width, with the value marked: shown under a value pressed on a phone, so the
 * value and its place on the paper are in one screen. Where the reading found no place for it (no box), the band is absent and
 * "See the page" switches to the paper at that page.
 */
export default function PageStrip({ page, highlight, onSeePage, src }: { page: Pick<Page, 'id' | 'rotation' | 'page_number'>; highlight: Highlight; onSeePage: () => void; /** Where the page's picture is, when it is not the owner's own (a shared link's). */ src?: string }) {
  const { t } = useI18n();
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ w: number; ratio: number } | null>(null);
  const placed = highlight.bbox_x0 !== null && highlight.bbox_y0 !== null && highlight.bbox_x1 !== null && highlight.bbox_y1 !== null;

  useEffect(() => {
    const el = box.current;
    const img = el?.querySelector('img');
    if (!el || !img) return;
    const update = () => { if (img.naturalWidth) setSize({ w: el.clientWidth, ratio: img.naturalHeight / img.naturalWidth }); };
    img.addEventListener('load', update);
    if (img.complete) update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => { img.removeEventListener('load', update); ro.disconnect(); };
  }, [page.id, placed]);

  if (!placed) {
    return <button type="button" onClick={onSeePage} className="mt-1 text-xs text-brand-700 underline">{t('See the page')}</button>;
  }
  const top = Math.max(0, highlight.bbox_y0! - MARGIN);
  const bottom = Math.min(1, highlight.bbox_y1! + MARGIN);
  const height = size ? (bottom - top) * size.w * size.ratio : 0;
  const offset = size ? top * size.w * size.ratio : 0;
  return (
    <div className="mt-1" data-testid="page-strip">
      <p className="mb-1 text-[11px] text-gray-500">{t('As it is on the paper:')}</p>
      <div ref={box} className="relative w-full overflow-hidden rounded border border-gray-200 bg-white" style={{ height: size ? `${height}px` : '3.5rem' }}>
        <div className="absolute inset-x-0" style={{ top: `-${offset}px` }}>
          <DeviceImg src={src ?? `/api/pages/${page.id}/image?r=${page.rotation ?? 0}`} alt={t('Page {n}', { n: page.page_number })} className="block w-full max-w-none select-none" draggable={false} />
          {size && (
            <div
              className="pointer-events-none absolute rounded border-2 border-yellow-400 bg-yellow-100/30"
              style={{ left: `${highlight.bbox_x0! * 100}%`, width: `${(highlight.bbox_x1! - highlight.bbox_x0!) * 100}%`, top: `${highlight.bbox_y0! * size.w * size.ratio}px`, height: `${(highlight.bbox_y1! - highlight.bbox_y0!) * size.w * size.ratio}px` }}
            />
          )}
        </div>
      </div>
    </div>
  );
}
