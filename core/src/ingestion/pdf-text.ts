import { fileSystem } from '../files.js';
import type { ParseResponse, UnstructuredElement } from '../types.js';

/**
 * The PDF's own text layer, read with PDF.js: what the Unstructured sidecar's `fast` strategy
 * returned, without a second process. No OCR; a page with no text layer has no elements, which
 * is how the caller finds it. Boxes are in PDF points from the top-left of the page, and the
 * page size is reported so the parser can scale them into the page image.
 *
 * PDF.js gives runs of text. They are joined into lines, and lines into paragraphs, because a
 * box per run is too fine for grounding a value and a box per page too coarse.
 * docs/sidecar.md says what the old sidecar returned and how this differs.
 */

interface Run { str: string; x0: number; x1: number; top: number; bottom: number }

/** The text layer holds glyph box edges; the sidecar's boxes ended a little lower, below the baseline. */
const DESCENT = 0.2;
/** Runs closer than this many line heights are one line; further apart are separate cells. */
const SAME_LINE_GAP = 1.5;
/** A line closer than this many line heights below the last belongs to its paragraph. */
const SAME_PARAGRAPH_GAP = 0.6;
/** A run or a line is compared with the latest of those still within reach, at most twice this many: comparing it with all of them let a small file stop the app for hours (SECURITY.md S-128). */
const WITHIN_REACH = 200;

export async function parseDocument(filePath: string): Promise<ParseResponse> {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const data = new Uint8Array(await fileSystem().readFile(filePath));
  const task = getDocument({ data, useSystemFonts: true, verbosity: 0 });
  const pdf = await task.promise;
  try {
    const pages: ParseResponse['pages'] = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n);
      const view = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      const runs: Run[] = [];
      for (const item of content.items) {
        if (!('str' in item) || !item.str.trim()) continue;
        const [, , , , x, baseline] = item.transform;
        const height = item.height || Math.abs(item.transform[3]) || 10;
        runs.push({
          str: item.str,
          x0: x,
          x1: x + item.width,
          top: view.height - (baseline + height),
          bottom: view.height - baseline + height * DESCENT,
        });
      }
      const elements = paragraphs(runs).map(
        (p): UnstructuredElement => ({
          type: 'NarrativeText',
          text: p.text,
          page_number: n,
          bbox: p.box,
          source: 'native_text',
        }),
      );
      page.cleanup();
      // PDF.js runs in this same thread: what else is asked of the app is answered between pages.
      await new Promise(resolve => setTimeout(resolve, 0));
      // Like the sidecar, leave a page with nothing on it out.
      if (elements.length) {
        pages.push({ page_number: n, elements, extraction_source: 'native_text', image_width: view.width, image_height: view.height });
      }
    }
    return { pages };
  } finally {
    await task.destroy();
  }
}

interface Block { text: string; box: { x0: number; y0: number; x1: number; y1: number } }

/** Raised and lowered digits and the micro sign, which NFKC would make "103/μL" of "10³/µL": a unit is kept as printed. */
const AS_PRINTED = /[\u00b2\u00b3\u00b5\u00b9\u2070-\u209f]+/g;

/** NFKC for what a PDF writes oddly (ligatures such as "ﬁ", full-width letters), except what is in `AS_PRINTED`. */
export function printedText(s: string): string {
  let out = '';
  let from = 0;
  for (const m of s.matchAll(AS_PRINTED)) {
    out += s.slice(from, m.index).normalize('NFKC') + m[0];
    from = m.index + m[0].length;
  }
  return out + s.slice(from).normalize('NFKC');
}

function lines(runs: Run[]): Block[] {
  const sorted = [...runs].sort((a, b) => a.top - b.top || a.x0 - b.x0);
  const rows: Run[][] = [];
  // Runs come from the top down, so a row this one is too far below is too far above every later one.
  const ended = (r: Run[], run: Run) => { const last = r[r.length - 1]; return run.top - last.top >= (last.bottom - last.top) * 0.5; };
  let open: Run[][] = [];
  for (const run of sorted) {
    if (open.length > 2 * WITHIN_REACH) open = open.filter(r => !ended(r, run)).slice(-WITHIN_REACH);
    const row = open.find(r => {
      const last = r[r.length - 1];
      const height = last.bottom - last.top;
      return Math.abs(run.top - last.top) < height * 0.5 && run.x0 - last.x1 < height * SAME_LINE_GAP && run.x0 >= last.x0;
    });
    if (row) row.push(run);
    else { const started = [run]; rows.push(started); open.push(started); }
  }
  return rows.map(row => ({
    text: printedText(row.reduce((s, r, i) => (i === 0 ? r.str : s + (r.x0 - row[i - 1].x1 > 1 && !/\s$/.test(row[i - 1].str.slice(-1)) && !/^\s/.test(r.str) ? ' ' : '') + r.str), '')),
    box: row.reduce((b, r) => ({ x0: Math.min(b.x0, r.x0), y0: Math.min(b.y0, r.top), x1: Math.max(b.x1, r.x1), y1: Math.max(b.y1, r.bottom) }), { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity }),
  }));
}

function paragraphs(runs: Run[]): Block[] {
  const out: Block[] = [];
  const all = lines(runs);
  const reach = all.reduce((most, l) => Math.max(most, l.box.y1 - l.box.y0), 0) * SAME_PARAGRAPH_GAP;
  let near: Block[] = [];
  for (const line of all) {
    const height = line.box.y1 - line.box.y0;
    if (near.length > 2 * WITHIN_REACH) near = near.filter(p => line.box.y0 - p.box.y1 < reach).slice(-WITHIN_REACH);
    // Columns interleave line by line, so look back for the paragraph this line continues.
    const open = [...near].reverse().find(
      p =>
        line.box.y0 >= p.box.y0 &&
        line.box.y0 - p.box.y1 < height * SAME_PARAGRAPH_GAP &&
        line.box.x0 < p.box.x1 &&
        line.box.x1 > p.box.x0,
    );
    if (open) {
      open.text += `\n${line.text}`;
      open.box = {
        x0: Math.min(open.box.x0, line.box.x0),
        y0: open.box.y0,
        x1: Math.max(open.box.x1, line.box.x1),
        y1: Math.max(open.box.y1, line.box.y1),
      };
    } else {
      const started = { text: line.text, box: { ...line.box } };
      out.push(started);
      near.push(started);
    }
  }
  return out;
}
