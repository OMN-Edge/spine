import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { readFileSync } from 'node:fs';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { pagesPdf, pdfName, withPaperFoot } from './page-pdf';

/** A shared document's pages kept as one PDF, where the owner allowed it (T-68). */
const PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAIAAAA2iEnWAAAAEklEQVR4nGP4z8DAwMDAwMAAAB8AA/1dV/MAAAAASUVORK5CYII='), c => c.charCodeAt(0));

describe('a document’s pages as a PDF', () => {
  it('is one page for each picture, sized to it', async () => {
    const pdf = await PDFDocument.load(await pagesPdf([PNG, PNG], 'Discharge letter'));
    expect(pdf.getPageCount()).toBe(2);
    expect(pdf.getTitle()).toBe('Discharge letter');
    const [w, h] = [pdf.getPage(0).getWidth(), pdf.getPage(0).getHeight()];
    expect(Math.round((h / w) * 100)).toBe(150);
  });

  it('has "page N of N" and its title in a band under each page, as every paper Spine makes, the picture itself not written on', async () => {
    const fonts = { regular: readFileSync(new URL('../public/fonts/Inter-Regular.ttf', import.meta.url)) };
    const bare = await PDFDocument.load(await pagesPdf([PNG, PNG], 'Discharge letter'));
    const loaded = await PDFDocument.load(await pagesPdf([PNG, PNG], 'Discharge letter', { language: 'it', fonts }));
    expect(loaded.getPage(0).getMediaBox().height).toBeCloseTo(bare.getPage(0).getMediaBox().height + 22, 1);
    const text = async (pdf: Uint8Array, n: number) => (await (await (await getDocument({ data: new Uint8Array(pdf) }).promise).getPage(n)).getTextContent()).items.map(i => ('str' in i ? i.str : '')).join(' ');
    // On a page the size of a scan (the test's pictures are a few pixels): the line under it, in the reader's language.
    const original = await PDFDocument.create();
    original.addPage([595, 842]); original.addPage([595, 842]);
    const sent = await withPaperFoot(await original.save(), 'Lettera di dimissione', 'it', fonts);
    expect(await text(sent, 2)).toContain('Pagina 2 di 2');
    expect(await text(sent, 2)).toContain('Lettera di dimissione');
  });

  it('is named after the document', () => {
    expect(pdfName('Scrisoare medicală: gastroenterologie')).toBe('scrisoare-medicala-gastroenterologie.pdf');
    expect(pdfName('')).toBe('document.pdf');
  });
});
