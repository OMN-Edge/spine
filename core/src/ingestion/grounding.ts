import type { UnstructuredElement } from '../types.js';

/** A box on a page, as fractions (0-1) of its width and height. */
export interface PageBox { x0: number; y0: number; x1: number; y1: number }

/**
 * Where on its page a source_snippet is: the box of the element that holds it, or of the element that shares most of it, as fractions of the
 * page; null when no element is a confident match.
 */
export function snippetBox(sourceSnippet: string, pageElements: UnstructuredElement[], imageWidth: number, imageHeight: number): PageBox | null {
  if (!sourceSnippet || !pageElements.length) return null;

  const needle = sourceSnippet.toLowerCase().trim();

  // 1. Exact containment
  let match = pageElements.find(el => el.text.toLowerCase().includes(needle));

  // 2. Partial match — find the element that shares the longest common substring
  if (!match) {
    let bestScore = 0;
    for (const el of pageElements) {
      const score = longestCommonSubstring(needle, el.text.toLowerCase());
      if (score > bestScore && score > needle.length * 0.6) {
        bestScore = score;
        match = el;
      }
    }
  }

  if (!match?.bbox) return null;
  const { x0, y0, x1, y1 } = match.bbox;
  return { x0: x0 / imageWidth, y0: y0 / imageHeight, x1: x1 / imageWidth, y1: y1 / imageHeight };
}

/**
 * The same, in the shape of a stored field's columns: fractional coords or nulls.
 */
export function groundSnippet(
  sourceSnippet: string,
  pageElements: UnstructuredElement[],
  imageWidth: number,
  imageHeight: number,
): { bbox_x0: number | null; bbox_y0: number | null; bbox_x1: number | null; bbox_y1: number | null } {
  const box = snippetBox(sourceSnippet, pageElements, imageWidth, imageHeight);
  return { bbox_x0: box?.x0 ?? null, bbox_y0: box?.y0 ?? null, bbox_x1: box?.x1 ?? null, bbox_y1: box?.y1 ?? null };
}

/** The length of the longest run of characters `a` and `b` share, kept in two rows of the table rather than the whole of it. */
function longestCommonSubstring(a: string, b: string): number {
  let max = 0;
  const n = b.length;
  let previous = new Array<number>(n + 1).fill(0);
  let current = new Array<number>(n + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= n; j++) {
      if (a[i - 1] === b[j - 1]) {
        current[j] = previous[j - 1] + 1;
        if (current[j] > max) max = current[j];
      } else {
        current[j] = 0;
      }
    }
    [previous, current] = [current, previous];
  }
  return max;
}
