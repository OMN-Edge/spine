import { PDFDocument } from 'pdf-lib';

/**
 * A document's pages as one PDF, from the page images a share copy holds (T-68): each page the size of its picture at 150 dots an inch, made in the
 * reader's browser, nothing sent. Only where the owner let the reader keep the pages.
 */
export async function pagesPdf(images: Uint8Array[], title: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(title);
  doc.setProducer('Spine');
  for (const bytes of images) {
    // A JPEG starts FF D8; anything else the pages are kept as is PNG.
    const image = bytes[0] === 0xff && bytes[1] === 0xd8 ? await doc.embedJpg(bytes) : await doc.embedPng(bytes);
    const scale = 72 / 150;
    const page = doc.addPage([image.width * scale, image.height * scale]);
    page.drawImage(image, { x: 0, y: 0, width: image.width * scale, height: image.height * scale });
  }
  return doc.save();
}

/** A file name from a document's title: letters, digits and dashes, short. */
export const pdfName = (title: string): string => `${title.normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).toLowerCase() || 'document'}.pdf`;
