import { useEffect, useState } from 'react';
import type { Page } from '../api';
import type { Highlight } from './PageImageOverlay';
import PageStrip from './PageStrip';
import type { PhoneView } from './DocumentViews';

/**
 * A detail or a result chosen on a document's page, the owner's and a link's alike: the paper turns to its page and marks where it was read, until another is
 * chosen, the same one again, or Escape. Nothing follows the pointer, so the mark can be looked at. On a phone the paper is the other view, so `band` gives the
 * strip of its page to show under the chosen row, with a way to the whole page. `src` is where a page's picture is when it is not the owner's own (a link's).
 */
export function useDetailSelection(pages: Array<Pick<Page, 'id' | 'rotation' | 'page_number'>>, setPhoneView: (view: PhoneView) => void, src?: (pageId: string) => string) {
  const [selected, setSelected] = useState<Highlight | null>(null);
  const [pageIdx, setPageIdx] = useState(0);

  useEffect(() => {
    if (!selected) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setSelected(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selected]);

  /** Marks it and turns to its page (a row of the owner's form, focused). */
  const show = (place: Highlight) => {
    setSelected(place);
    const at = pages.findIndex(p => p.id === place.page_id);
    if (at >= 0) setPageIdx(at);
  };
  /** Pressed: chosen, or let go when it was the one chosen. Null is a detail with nowhere to be shown. */
  const choose = (place: Highlight | null) => {
    if (!place) return;
    if (selected?.id === place.id) setSelected(null);
    else show(place);
  };
  /** Under a chosen row, on a phone: the strip of its page. */
  const band = (place: Highlight | null) => {
    const onPage = place && selected?.id === place.id ? pages.find(p => p.id === place.page_id) : undefined;
    return onPage ? <div className="md:hidden px-2 pb-2"><PageStrip page={onPage} highlight={place!} onSeePage={() => setPhoneView('paper')} src={src?.(onPage.id)} /></div> : null;
  };
  return { selected, setSelected, show, choose, band, pageIdx, setPageIdx };
}
