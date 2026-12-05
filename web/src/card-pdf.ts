import { PDFDocument, PrintScaling, degrees } from 'pdf-lib';
import { A4, PAPER, drawBrand, embedFaces, type PaperFonts } from './pdf-style';
import { wrap } from './share-sheet';

/**
 * The emergency card as a PDF, made on the device: what a browser's own print gives differs by browser (Safari takes no page size, so a print shop's
 * card came out in the corner of an A4 sheet). The card is laid out and fitted by the page (`PrintCard.tsx`); each side is drawn from where its words
 * stand there, in the browser's own typefaces, since a card can be in any language documents are translated into, and placed in the PDF at its size.
 */
const MM = 72 / 25.4;
export const CARD_MM = { width: 85.6, height: 54 };
/** 900 dots an inch, past what a card printer lays down. */
const DOTS = 900 / 96;

/** Scripts whose letters stand apart, so a spaced word may be drawn a letter at a time; the letters of others join and are drawn together. */
const APART = /^[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{N}\p{P}\p{S}\s]+$/u;

/** One side of the card as a picture, from how the page laid it out. */
export async function drawFace(face: HTMLElement): Promise<Uint8Array> {
  const box = face.getBoundingClientRect();
  const canvas = Object.assign(document.createElement('canvas'), { width: Math.round(box.width * DOTS), height: Math.round(box.height * DOTS) });
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.scale(DOTS, DOTS);
  ctx.translate(-box.left, -box.top);

  const words = document.createTreeWalker(face, NodeFilter.SHOW_TEXT);
  for (let node = words.nextNode(); node; node = words.nextNode()) {
    const style = getComputedStyle(node.parentElement!);
    const lang = node.parentElement!.closest('[lang]')?.getAttribute('lang') || undefined;
    ctx.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    ctx.fillStyle = style.color;
    ctx.direction = style.direction === 'rtl' ? 'rtl' : 'ltr';
    const { fontBoundingBoxAscent: up, fontBoundingBoxDescent: down } = ctx.measureText('x');
    const spacing = parseFloat(style.letterSpacing) || 0;
    const rectsOf = (from: number, to: number): DOMRect[] => {
      const range = document.createRange();
      range.setStart(node!, from); range.setEnd(node!, to);
      return [...range.getClientRects()].filter(r => r.width > 0);
    };
    const draw = (text: string, rects: DOMRect[]): void => {
      const shown = style.textTransform === 'uppercase' ? text.toLocaleUpperCase(lang) : text;
      const [left, right, r] = [Math.min(...rects.map(x => x.left)), Math.max(...rects.map(x => x.right)), rects[0]!];
      const baseline = r.top + (r.height - up - down) / 2 + up;
      if (spacing > 0 && APART.test(shown)) {
        ctx.textAlign = 'left';
        let x = left;
        for (const letter of shown) { ctx.fillText(letter, x, baseline); x += ctx.measureText(letter).width + spacing; }
      } else {
        // From the edge the line starts at.
        ctx.textAlign = ctx.direction === 'rtl' ? 'right' : 'left';
        ctx.fillText(shown, ctx.direction === 'rtl' ? right : left, baseline);
      }
    };
    // Each line is drawn whole, since Safari rounds where a word stands; a word the line broke in two is drawn a letter at a time.
    const value = node.nodeValue!;
    let line: { from: number; to: number; rects: DOMRect[] } | null = null;
    const flush = () => { if (line) draw(value.slice(line.from, line.to).replace(/\s+/g, ' '), line.rects); line = null; };
    for (const m of value.matchAll(/\S+/g)) {
      const [from, to] = [m.index, m.index + m[0].length];
      const rects = rectsOf(from, to);
      if (rects.length === 0) continue;
      if (Math.max(...rects.map(r => r.top)) - Math.min(...rects.map(r => r.top)) > 2) {
        flush();
        let at = from;
        for (const letter of m[0]) { const own = rectsOf(at, at + letter.length); if (own.length > 0) draw(letter, own); at += letter.length; }
      } else if (line && Math.abs(line.rects[0]!.top - rects[0]!.top) <= 2) { line.to = to; line.rects.push(...rects); } else { flush(); line = { from, to, rects }; }
    }
    flush();
  }

  // The line after a part's name, which the page draws and no element holds.
  for (const part of face.querySelectorAll<HTMLElement>('.card-part')) {
    const range = document.createRange();
    range.selectNodeContents(part);
    const [name, all] = [range.getBoundingClientRect(), part.getBoundingClientRect()];
    const gap = 5.7;
    const [from, to] = getComputedStyle(part).direction === 'rtl' ? [all.left, name.left - gap] : [name.right + gap, all.right];
    ctx.fillStyle = '#bbb';
    if (to > from) ctx.fillRect(from, all.top + all.height / 2 - 0.38, to - from, 0.76);
  }

  for (const svg of face.querySelectorAll('svg')) {
    const r = svg.getBoundingClientRect();
    const copy = svg.cloneNode(true) as SVGSVGElement;
    copy.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    copy.setAttribute('width', String(Math.round(r.width * DOTS))); copy.setAttribute('height', String(Math.round(r.height * DOTS)));
    copy.setAttribute('style', `color: ${getComputedStyle(svg).color}`);
    const href = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(copy)], { type: 'image/svg+xml' }));
    try {
      const image = new Image();
      await new Promise<void>((done, fail) => { image.onload = () => done(); image.onerror = () => fail(new Error('a drawing of the card could not be read')); image.src = href; });
      ctx.save();
      if (getComputedStyle(svg).transform.startsWith('matrix(-1')) { ctx.translate(2 * r.left + r.width, 0); ctx.scale(-1, 1); }
      ctx.drawImage(image, r.left, r.top, r.width, r.height);
      ctx.restore();
    } finally { URL.revokeObjectURL(href); }
  }
  const blob = await new Promise<Blob | null>(done => canvas.toBlob(done, 'image/png'));
  if (!blob) throw new Error('the card could not be drawn');
  return new Uint8Array(await blob.arrayBuffer());
}

export interface CardSides { front: Uint8Array; back: Uint8Array }

async function start(title: string): Promise<PDFDocument> {
  const doc = await PDFDocument.create();
  doc.setTitle(title);
  doc.setProducer('Spine');
  // Asks the reader's print window for the page at its own size, not fitted to the paper.
  doc.catalog.getOrCreateViewerPreferences().setPrintScaling(PrintScaling.None);
  return doc;
}

/** For a print shop: each side alone on a page of exactly a bank card's size. */
export async function shopPdf(sides: CardSides, title: string): Promise<Uint8Array> {
  const doc = await start(title);
  const [width, height] = [CARD_MM.width * MM, CARD_MM.height * MM];
  for (const side of [sides.front, sides.back]) doc.addPage([width, height]).drawImage(await doc.embedPng(side), { x: 0, y: 0, width, height });
  return doc.save();
}

export interface HomeWords { size: string; steps: string[]; lost: string | null }

/** To print at home: one page with a 5 cm line to check the size and the card to cut out and fold, the back upside down so it reads once folded. */
export async function homePdf(sides: CardSides, title: string, words: HomeWords, fonts: PaperFonts): Promise<Uint8Array> {
  const doc = await start(title);
  const faces = await embedFaces(doc, fonts);
  const page = doc.addPage(A4);
  const M = 56;
  const room = A4[0] - 2 * M;
  let y = A4[1] - M;
  const write = (text: string, size: number, font = faces.face, color = PAPER.ink) => { for (const line of wrap(text, font, size, room)) { y -= size * 1.4; page.drawText(line, { x: M, y, size, font, color }); } };
  drawBrand(page, faces, M, y, 20);
  y -= 32;
  page.drawLine({ start: { x: M, y }, end: { x: M + room, y }, thickness: 1, color: PAPER.pine });
  y -= 18;
  write(title, 22, faces.display);
  y -= 8;
  words.steps.forEach(step => { write(step, 11); y -= 2; });
  y -= 12;
  write(words.size, 11);
  y -= 14;
  const ruler = 50 * MM;
  for (const [a, b] of [[[M, y], [M + ruler, y]], [[M, y], [M, y + 7]], [[M + ruler, y], [M + ruler, y + 7]]] as const) page.drawLine({ start: { x: a[0], y: a[1] }, end: { x: b[0], y: b[1] }, thickness: 1, color: PAPER.ink });
  page.drawText('5 cm', { x: M + ruler + 6, y, size: 9, font: faces.face, color: PAPER.muted });
  y -= 34;

  const [w, h] = [CARD_MM.width * MM, CARD_MM.height * MM];
  const x = (A4[0] - w) / 2;
  page.drawImage(await doc.embedPng(sides.front), { x, y: y - h, width: w, height: h });
  page.drawImage(await doc.embedPng(sides.back), { x: x + w, y: y - h, width: w, height: h, rotate: degrees(180) });
  // One dashed line to cut around both, a dotted one between to fold along.
  const r = 3 * MM;
  page.drawSvgPath(`M${r} 0H${w - r}Q${w} 0 ${w} ${r}V${2 * h - r}Q${w} ${2 * h} ${w - r} ${2 * h}H${r}Q0 ${2 * h} 0 ${2 * h - r}V${r}Q0 0 ${r} 0Z`, { x, y, borderColor: PAPER.muted, borderWidth: 0.8, borderDashArray: [5, 3] });
  page.drawLine({ start: { x, y: y - h }, end: { x: x + w, y: y - h }, thickness: 0.8, color: PAPER.muted, dashArray: [0.8, 3] });
  y -= 2 * h + 14;
  if (words.lost) write(words.lost, 9, faces.face, PAPER.muted);
  return doc.save();
}
