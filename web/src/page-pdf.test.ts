import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { pagesPdf, pdfName } from './page-pdf';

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

  it('is named after the document', () => {
    expect(pdfName('Scrisoare medicală: gastroenterologie')).toBe('scrisoare-medicala-gastroenterologie.pdf');
    expect(pdfName('')).toBe('document.pdf');
  });
});
