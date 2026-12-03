/**
 * What a finger does to a page shown large (`PagePreview`), as a phone's photos do: a swipe sideways moves to the next or the previous page,
 * two fingers zoom, and one finger then moves the zoomed page. Pure, so the thresholds are tested without a browser.
 */

/** A swipe is at least this far sideways, mostly sideways, and quick: a slow drag or a scroll is not one. */
export const SWIPE_PX = 60;
export const SWIPE_MS = 600;
export const MAX_SCALE = 4;

/** -1 for the previous page, 1 for the next, 0 for no swipe. A finger moving left shows the next page. */
export function swipeStep(dx: number, dy: number, ms: number): -1 | 0 | 1 {
  if (ms > SWIPE_MS || Math.abs(dx) < SWIPE_PX || Math.abs(dx) < 2 * Math.abs(dy)) return 0;
  return dx < 0 ? 1 : -1;
}

/** The zoom two fingers make: the start's zoom times how much farther apart they are, from the page's own size to MAX_SCALE. */
export function pinchScale(startDistance: number, distance: number, startScale: number): number {
  if (startDistance <= 0) return startScale;
  return Math.min(MAX_SCALE, Math.max(1, startScale * (distance / startDistance)));
}

export const distance = (a: { x: number; y: number }, b: { x: number; y: number }): number => Math.hypot(a.x - b.x, a.y - b.y);
