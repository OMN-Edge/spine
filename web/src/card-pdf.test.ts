import { readFileSync } from 'node:fs';
import { deflateSync, crc32 } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { PDFDocument, PrintScaling } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { homePdf, shopPdf } from './card-pdf';

/** The emergency card's PDFs (the owner's request): one page at home, and the card's own size for a print shop, whatever browser made them. */
const font = (name: string) => readFileSync(new URL(`../public/fonts/${name}.ttf`, import.meta.url));
const chunk = (type: string, data: Buffer) => { const body = Buffer.concat([Buffer.from(type), data]); const [len, crc] = [Buffer.alloc(4), Buffer.alloc(4)]; len.writeUInt32BE(data.length); crc.writeUInt32BE(crc32(body)); return Buffer.concat([len, body, crc]); };
/** A white dot, as a picture of a side. */
const dot = new Uint8Array(Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', Buffer.from('00000001000000010800000000', 'hex')), chunk('IDAT', deflateSync(Buffer.from([0, 255]))), chunk('IEND', Buffer.alloc(0))]));
const sides = { front: dot, back: dot };

describe('the emergency card as a PDF', () => {
  it('for a print shop is two pages of exactly a bank card’s size', async () => {
    const doc = await PDFDocument.load(await shopPdf(sides, 'Emergency card'));
    expect(doc.getPages().map(p => [p.getWidth(), p.getHeight()].map(x => Math.round((x / 72) * 254) / 10))).toEqual([[85.6, 54], [85.6, 54]]);
    expect(doc.catalog.getViewerPreferences()?.getPrintScaling()).toBe(PrintScaling.None);
  });

  it('to print at home is one page, even with a long name and long words', async () => {
    const long = 'Entlang der gestrichelten Linie ausschneiden, an der gepunkteten falten, dann kleben oder laminieren. ';
    const pdf = await homePdf(sides, `Emergency card for ${'Maria-Alexandrina '.repeat(5)}`, { steps: [long.repeat(2), long], size: long, lost: long }, { regular: font('Inter-Regular'), bold: font('Inter-SemiBold'), display: font('Literata-Medium') });
    const loaded = await getDocument({ data: new Uint8Array(pdf) }).promise;
    expect(loaded.numPages).toBe(1);
    // Nothing is written under the page's foot.
    const items = (await (await loaded.getPage(1)).getTextContent()).items.flatMap(i => ('transform' in i && i.str.trim() ? [i.transform[5] as number] : []));
    expect(Math.min(...items)).toBeGreaterThan(40);
  });
});
