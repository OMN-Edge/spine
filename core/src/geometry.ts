/** A box as fractions of its page (0 to 1), the same as every stored bounding box. */
export interface Box { x0: number; y0: number; x1: number; y1: number }

/** Clockwise quarter turns of a page image. */
export type Turn = 90 | 180 | 270;
export const isTurn = (value: unknown): value is Turn => value === 90 || value === 180 || value === 270;

/**
 * Where a box sits after the page image is turned clockwise by `turn`: a point (x, y) of the page goes to (1 - y, x) for a quarter
 * turn, (1 - x, 1 - y) for a half and (y, 1 - x) for three quarters, and a box is the box of its two corners.
 */
export function rotateBox(box: Box, turn: Turn): Box {
  const { x0, y0, x1, y1 } = box;
  if (turn === 90) return { x0: 1 - y1, y0: x0, x1: 1 - y0, y1: x1 };
  if (turn === 180) return { x0: 1 - x1, y0: 1 - y1, x1: 1 - x0, y1: 1 - y0 };
  return { x0: y0, y0: 1 - x1, x1: y1, y1: 1 - x0 };
}

/** `rotateBox` for a box in a picture's pixels: `from` is the picture's size as the box was measured, `to` its size as the box is wanted. */
export function rotatePixelBox(box: Box, turn: Turn, from: { width: number; height: number }, to: { width: number; height: number }): Box {
  if (!(from.width > 0 && from.height > 0)) return box;
  const n = rotateBox({ x0: box.x0 / from.width, y0: box.y0 / from.height, x1: box.x1 / from.width, y1: box.y1 / from.height }, turn);
  return { x0: n.x0 * to.width, y0: n.y0 * to.height, x1: n.x1 * to.width, y1: n.y1 * to.height };
}

/** No rendered page is larger than this on a side, or thinner than this many to one. */
const MAX_PAGE_SIDE = 20000;
const MAX_PAGE_RATIO = 10; // a photo of a till receipt is one to five or six

/**
 * Whether a stored size can be a page picture's: both sides there, neither beyond what a rendered page is, and not thinner than 1 to 10.
 * For some days (from 73c2b83) every PDF page was stored as 65536 pixels wide and four thousand million tall (`ingestion/image-size.ts`); a row that fails
 * this is measured again when it is next handed out (`ingestion/page-size-repair.ts`), and a screen lays such a page out as A4 meanwhile.
 */
export function believablePageSize(width: number | null | undefined, height: number | null | undefined): boolean {
  if (!width || !height || width <= 0 || height <= 0) return false;
  if (width > MAX_PAGE_SIDE || height > MAX_PAGE_SIDE) return false;
  return width / height <= MAX_PAGE_RATIO && height / width <= MAX_PAGE_RATIO;
}
