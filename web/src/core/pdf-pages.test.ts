import { describe, it, expect } from 'vitest';
import { decodePDFRawStream, PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';
import fs from './shims/fs';
import { extractPdfPages } from './native/pdf-pages';

const n = PDFName.of;
/** Everything readable in a file, whether or not a page shows it. */
async function inside(bytes: Uint8Array) {
  const doc = await PDFDocument.load(bytes);
  let text = '';
  for (const [, o] of doc.context.enumerateIndirectObjects()) {
    if (o instanceof PDFRawStream) { try { text += new TextDecoder('latin1').decode(decodePDFRawStream(o).decode()); } catch { /* an image */ } } else text += String(o);
  }
  return { pages: doc.getPageCount(), text };
}
const hex = (s: string) => Buffer.from(s).toString('hex').toUpperCase();

async function twoPages(change: (doc: PDFDocument) => void) {
  const doc = await PDFDocument.create();
  for (const words of ['KEPT', 'LEFTOUT']) doc.addPage([300, 300]).drawText(words);
  change(doc);
  fs.mkdirSync('/pdf-pages', { recursive: true });
  fs.writeFileSync('/pdf-pages/x.pdf', Buffer.from(await doc.save()));
  return inside(await extractPdfPages('/pdf-pages/x.pdf', [1]));
}

describe('a PDF made of some pages of a file (S-87)', () => {
  it('does not carry a page that a kept page links to, and keeps what was drawn on the kept one', async () => {
    const made = await twoPages(doc => {
      const [a, b] = doc.getPages();
      const look = doc.context.register(doc.context.flateStream('(STAMPED) Tj', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 9, 9] }));
      a!.node.set(n('Annots'), doc.context.obj([
        doc.context.register(doc.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [0, 0, 9, 9], Dest: [b!.ref, 'Fit'] })),
        doc.context.register(doc.context.obj({ Type: 'Annot', Subtype: 'Stamp', Rect: [0, 0, 9, 9], P: b!.ref, AP: { N: look } })),
      ]));
    });
    expect(made.pages).toBe(1);
    expect(made.text).toContain(hex('KEPT'));
    expect(made.text).toContain('STAMPED');
    expect(made.text).not.toContain(hex('LEFTOUT'));
  });

  it('carries only the images the kept page draws, where the file lists them once for all its pages', async () => {
    const made = await twoPages(doc => {
      const picture = (words: string) => doc.context.register(doc.context.flateStream(`(${words}) Tj`, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 9, 9], Resources: {} }));
      const all = doc.context.register(doc.context.obj({ XObject: { Im1: picture('FIRSTSCAN'), Im2: picture('SECONDSCAN') } }));
      doc.getPages().forEach((page, i) => {
        page.node.set(n('Resources'), all);
        page.node.set(n('Contents'), doc.context.register(doc.context.flateStream(`q /Im${i + 1} Do Q`)));
      });
    });
    expect(made.text).toContain('FIRSTSCAN');
    expect(made.text).not.toContain('SECONDSCAN');
  });

  // The old contents as a form with the old list, and that form in another: what tools that stamp or watermark leave.
  it('carries only what is drawn through forms, in forms and in an annotation’s look, and keeps all of what the page shows', async () => {
    const made = await twoPages(doc => {
      const { context } = doc;
      const form = (code: string, more: Record<string, unknown> = {}) => context.register(context.flateStream(code, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 9, 9], ...more } as never));
      const all = context.register(context.obj({ XObject: { Im1: form('(FIRSTSCAN) Tj'), Im2: form('(SECONDSCAN) Tj'), Sign: form('(SIGNED) Tj'), Loose: form('q /Inner Do Q'), Inner: form('(INNERMOST) Tj'), Dots: form('(DOTTED) Tj') } }));
      const dots = context.register(context.flateStream('/Dots Do', { PatternType: 1, BBox: [0, 0, 9, 9], Resources: all }));
      doc.getPages().forEach((page, i) => {
        const old = form(`q /Im${i + 1} Do /Loose Do Q`, { Resources: all });
        const outer = form('/Fm0 Do', { Resources: { XObject: { Fm0: old } } });
        page.node.set(n('Resources'), context.obj({ XObject: { Fm1: outer }, Pattern: { P1: dots } }));
        page.node.set(n('Contents'), context.register(context.flateStream('q /Fm1 Do Q')));
      });
      doc.getPages()[0]!.node.set(n('Annots'), context.obj([context.register(context.obj({ Type: 'Annot', Subtype: 'Stamp', Rect: [0, 0, 9, 9], AP: { N: form('/Sign Do', { Resources: all }) } }))]));
    });
    for (const shown of ['FIRSTSCAN', 'INNERMOST', 'SIGNED', 'DOTTED']) expect(made.text).toContain(shown);
    expect(made.text).not.toContain('SECONDSCAN');
  });

  it('keeps every image of a page whose drawing instructions cannot be read', async () => {
    const made = await twoPages(doc => {
      const { context } = doc;
      const picture = context.register(context.flateStream('(ONLYSCAN) Tj', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 9, 9] }));
      const page = doc.getPages()[0]!;
      page.node.set(n('Resources'), context.obj({ XObject: { Im1: picture } }));
      page.node.set(n('Contents'), context.register(context.stream('unreadable', { Filter: 'NoSuchFilter' })));
    });
    expect(made.text).toContain('ONLYSCAN');
  });
});
