import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';

/**
 * A link from the assistant's answer (or anywhere) can point at a part of a document's page: `?section=results` scrolls there and lights it briefly, once the
 * page is `ready`. Again for the same part when the link is followed again, which is why the location's key is a dependency. `onFound` runs first (a phone
 * turns to what was read, where the parts are).
 */
export function useSectionFlash(ready: boolean, onFound?: () => void) {
  const location = useLocation();
  useEffect(() => {
    const section = new URLSearchParams(location.search).get('section');
    if (!section || !ready) return;
    onFound?.();
    const el = document.getElementById(`section-${section}`);
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    el.classList.add('ring-2', 'ring-brand-400');
    const timer = window.setTimeout(() => el.classList.remove('ring-2', 'ring-brand-400'), 2200);
    return () => { window.clearTimeout(timer); el.classList.remove('ring-2', 'ring-brand-400'); };
    // `onFound` is a new function each render; what decides is the address and whether the page is there.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.key, location.search, ready]);
}
