import { useEffect } from 'react';

/**
 * While something is dragged, holding it near the top or the bottom of the screen scrolls the page, faster the nearer the edge: a place that is not on the
 * screen can be reached. Some browsers do this by themselves and a phone's does not.
 */
const EDGE = 0.18; // of the screen's height, at each end
const FASTEST = 1500; // pixels a second, at the very edge

/** Pixels a second to scroll for a pointer at `y` on a screen `height` tall: up is negative, 0 away from the edges. */
export function edgeSpeed(y: number, height: number): number {
  const edge = height * EDGE;
  const into = y < edge ? y - edge : y > height - edge ? y - (height - edge) : 0;
  const share = Math.max(-1, Math.min(1, into / edge));
  return share * Math.abs(share) * FASTEST + Math.sign(share) * 80;
}

export function useDragScroll(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    let y: number | null = null;
    let last = performance.now();
    let frame = 0;
    // Seen before the places a page can be dropped on, which keep the event to themselves.
    const over = (e: DragEvent) => { y = e.clientY; };
    const step = (now: number) => {
      const speed = y === null ? 0 : edgeSpeed(y, window.innerHeight);
      if (speed !== 0) window.scrollBy({ top: (speed * Math.min(50, now - last)) / 1000, behavior: 'instant' });
      last = now;
      frame = requestAnimationFrame(step);
    };
    window.addEventListener('dragover', over, true);
    frame = requestAnimationFrame(step);
    return () => { window.removeEventListener('dragover', over, true); cancelAnimationFrame(frame); };
  }, [active]);
}

/**
 * Where a page dropped on another one goes: the page it lands before, or null for the end. Within its own document it takes the place of the page it is dropped on,
 * as in any list that is put in order (a page dropped on one after it lands after it); from another document, the side of the page it is dropped on decides.
 */
export function placeOn(pages: string[], on: number, dragged: string, rightHalf: boolean): string | null {
  const from = pages.indexOf(dragged);
  const after = from >= 0 ? from < on : rightHalf;
  return (after ? pages[on + 1] : pages[on]) ?? null;
}
