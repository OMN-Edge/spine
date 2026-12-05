import { stripAccents } from 'spine-core/text-fold';
import { PDFDocument } from 'pdf-lib';
import type { ReaderLanguage } from 'spine-core/languages';
import { embedFaces, footPages, type PaperFonts } from './pdf-style';

/**
 * A document's pages as one PDF, from the page images a share copy holds (T-68): each page the size of its picture at 150 dots an inch, made in the
 * reader's browser, nothing sent. Only where the owner let the reader keep the pages. Given the language and the fonts, each page has "page N of N"
 * and the title in a band under it.
 */
export async function pagesPdf(images: Uint8Array[], title: string, paper?: { language: ReaderLanguage; fonts: PaperFonts }): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const faces = paper ? await embedFaces(doc, paper.fonts) : null;
  doc.setTitle(title);
  doc.setProducer('Spine');
  for (const bytes of images) {
    // A JPEG starts FF D8; anything else the pages are kept as is PNG.
    const image = bytes[0] === 0xff && bytes[1] === 0xd8 ? await doc.embedJpg(bytes) : await doc.embedPng(bytes);
    const scale = 72 / 150;
    const page = doc.addPage([image.width * scale, image.height * scale]);
    page.drawImage(image, { x: 0, y: 0, width: image.width * scale, height: image.height * scale });
  }
  // "Page N of N" and the document's title under each scan, as on every paper Spine makes (`footPages`); the scan itself is not written on.
  if (faces && paper) footPages(doc, faces, paper.language, { left: title, own: () => false });
  return doc.save();
}

/** Any PDF with "page N of N" and the title in a band under each page (`footPages`), its pages not written on: a document's own original, sent on. */
export async function withPaperFoot(pdf: Uint8Array, title: string, language: ReaderLanguage, fonts: PaperFonts): Promise<Uint8Array> {
  const doc = await PDFDocument.load(pdf, { ignoreEncryption: true });
  footPages(doc, await embedFaces(doc, fonts), language, { left: title, own: () => false });
  return doc.save();
}

/** A file name from a document's title: letters, digits and dashes, short. */
export const pdfName = (title: string): string => `${stripAccents(title.normalize('NFKD')).replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).toLowerCase() || 'document'}.pdf`;
