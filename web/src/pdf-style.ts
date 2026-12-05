import { rgb, type PDFDocument, type PDFFont, type PDFPage } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { MARK_PATHS } from './components/Logo';
import type { ReaderLanguage } from 'spine-core/languages';

/**
 * The look of every paper Spine makes (the share sheet, the file for a claim, a document's pages): the app's own colours and type, the mark and
 * the name on a cover, and "page N of N" at the foot of every page, which insurers ask for. One place, so the papers look like one family and
 * like the app.
 */

/** The app's colours (`tailwind.config.js`): pine for the mark and the accents, the greens' greys for text, the public pages' stone and band. */
export const PAPER = {
  ink: rgb(0x15 / 255, 0x22 / 255, 0x1e / 255),
  muted: rgb(0x64 / 255, 0x6a / 255, 0x64 / 255),
  faint: rgb(0x9a / 255, 0x9f / 255, 0x98 / 255),
  rule: rgb(0xdc / 255, 0xdf / 255, 0xd9 / 255),
  pine: rgb(0x1f / 255, 0x4a / 255, 0x3d / 255),
  /** The public pages' stone `tint`: a section a shade apart from the paper. */
  tint: rgb(229 / 255, 233 / 255, 227 / 255),
  /** The `band`, dark in both themes, for the one thing a page most wants read (who can see what), its text `band-fg`, its mark `accent-light`. */
  band: rgb(21 / 255, 34 / 255, 30 / 255),
  bandFg: rgb(238 / 255, 244 / 255, 241 / 255),
  accentLight: rgb(143 / 255, 201 / 255, 180 / 255),
};

/** One vertebra of the mark (its top body), `size` points tall with its top-left at (x, top): the marker of the band, as the public pages' rail is. */
export function drawVertebra(page: PDFPage, x: number, top: number, size: number, color = PAPER.accentLight) {
  page.drawSvgPath(MARK_PATHS[0]!, { x: x - 9.5 * (size / 5.8), y: top + 1.4 * (size / 5.8), scale: size / 5.8, color });
}

export const A4: [number, number] = [595.28, 841.89];

export interface PaperFonts { regular: ArrayBuffer | Uint8Array; bold?: ArrayBuffer | Uint8Array; display?: ArrayBuffer | Uint8Array }
export interface Faces { face: PDFFont; bold: PDFFont; display: PDFFont }

/** The fonts embedded once in a document: Inter for the text, Literata for titles as on the app's headings (each falls back to the one before). */
export async function embedFaces(doc: PDFDocument, fonts: PaperFonts): Promise<Faces> {
  doc.registerFontkit(fontkit);
  const face = await doc.embedFont(fonts.regular, { subset: true });
  const bold = fonts.bold ? await doc.embedFont(fonts.bold, { subset: true }) : face;
  const display = fonts.display ? await doc.embedFont(fonts.display, { subset: true }) : bold;
  return { face, bold, display };
}

const fontFiles = new Map<string, Promise<ArrayBuffer>>();
const fontFile = (name: string) => {
  let file = fontFiles.get(name);
  if (!file) fontFiles.set(name, (file = fetch(`${import.meta.env?.BASE_URL ?? '/'}fonts/${name}`).then(r => r.arrayBuffer())));
  return file;
};
/**
 * The app's typefaces, served from this origin (public/fonts: one whole file a weight, since a PDF cannot join the browser's pieces). Literata is one
 * weight cut from the variable font for the Latin alphabets the papers are written in.
 */
export const paperFonts = async (): Promise<Required<PaperFonts>> => {
  const [regular, bold, display] = await Promise.all([fontFile('Inter-Regular.ttf'), fontFile('Inter-SemiBold.ttf'), fontFile('Literata-Medium.ttf')]);
  return { regular, bold, display };
};

/** The mark and the name, as at the top of the app: the mark `size` points tall, its top-left at (x, top). Answers the width it took. */
export function drawBrand(page: PDFPage, faces: Faces, x: number, top: number, size = 20): number {
  const scale = size / 32;
  for (const d of MARK_PATHS) page.drawSvgPath(d, { x, y: top, scale, color: PAPER.pine });
  for (const [rx, ry, rw] of [[9.45, 7.6, 13.1], [8.7, 15.4, 14.6], [7.95, 23.2, 16.1]] as const) {
    page.drawRectangle({ x: x + rx * scale, y: top - (ry + 1.2) * scale, width: rw * scale, height: 1.2 * scale, color: PAPER.pine, opacity: 0.4 });
  }
  const nameSize = size * 0.8;
  page.drawText('Spine', { x: x + size + 6, y: top - size * 0.72, size: nameSize, font: faces.display, color: PAPER.ink });
  return size + 6 + faces.display.widthOfTextAtSize('Spine', nameSize);
}

const PAGE_OF: Record<ReaderLanguage, string> = {
  en: 'Page {n} of {total}', ro: 'Pagina {n} din {total}', fr: 'Page {n} sur {total}', it: 'Pagina {n} di {total}', es: 'Página {n} de {total}', de: 'Seite {n} von {total}',
};
export const pageOf = (language: ReaderLanguage, n: number, total: number) => PAGE_OF[language].replace('{n}', String(n)).replace('{total}', String(total));

/**
 * "Page N of N" at the foot of every page, and on the left whose papers they are where that is said. A page that is not Spine's own (an original
 * copied in, a scan) is not written on: it is given a band below its own bottom edge for the line, so nothing of the original is covered.
 */
export function footPages(doc: PDFDocument, faces: Faces, language: ReaderLanguage, opts: { left?: string | null; own?: (index: number) => boolean } = {}) {
  const pages = doc.getPages();
  const band = 22;
  pages.forEach((page, i) => {
    const own = opts.own?.(i) ?? true;
    let { x, y, width } = page.getMediaBox();
    if (!own) {
      const box = page.getMediaBox();
      page.setMediaBox(box.x, box.y - band, box.width, box.height + band);
      const crop = page.getCropBox();
      page.setCropBox(crop.x, crop.y - band, crop.width, crop.height + band);
      page.drawRectangle({ x: box.x, y: box.y - band, width: box.width, height: band, color: rgb(1, 1, 1) });
      ({ x, y, width } = { x: box.x, y: box.y - band, width: box.width });
    }
    const size = 8;
    const baseline = own ? y + 28 : y + 8;
    const margin = Math.min(56, width * 0.08);
    const right = pageOf(language, i + 1, pages.length);
    page.drawText(right, { x: x + width - margin - faces.face.widthOfTextAtSize(right, size), y: baseline, size, font: faces.face, color: PAPER.muted });
    if (opts.left) page.drawText(opts.left, { x: x + margin, y: baseline, size, font: faces.face, color: PAPER.muted });
  });
}

/** The languages a paper is written in: those of the reader's pages (T-64). */
export type SheetLanguage = ReaderLanguage;

/** A line broken into lines that fit a width, at spaces where there are any and anywhere for a long address. */
export function wrap(text: string, face: PDFFont, size: number, width: number): string[] {
  const out: string[] = [];
  for (const raw of text.split('\n')) {
    let current = '';
    for (const word of raw.split(/(\s+)/)) {
      for (const piece of face.widthOfTextAtSize(word, size) > width ? word.match(new RegExp(`.{1,${Math.max(8, Math.floor(width / (face.widthOfTextAtSize('0', size) || 6)))}}`, 'g')) ?? [word] : [word]) {
        if (current && face.widthOfTextAtSize((current + piece).trimEnd(), size) > width) { out.push(current.trimEnd()); current = piece.trimStart(); } else current += piece;
      }
    }
    out.push(current.trimEnd());
  }
  return out;
}
