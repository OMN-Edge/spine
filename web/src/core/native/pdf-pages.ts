import fs from '../shims/fs';
import { Buffer } from 'buffer';
import { decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFStream, type PDFObject, type PDFPage } from 'pdf-lib';

/** What an annotation needs to be drawn. The rest of it (where a link leads, its page, its replies, its form) names other objects of the file. */
const DRAWN = new Set(['Type', 'Subtype', 'Rect', 'AP', 'AS', 'F', 'C', 'CA', 'BS', 'Border', 'QuadPoints', 'InkList', 'L', 'Vertices', 'IC']);
/** What a page needs to be shown. Its article threads, actions, structure and thumbnails lead elsewhere in the file. */
const SHOWN = new Set(['Type', 'Parent', 'Resources', 'Contents', 'MediaBox', 'CropBox', 'BleedBox', 'TrimBox', 'ArtBox', 'Rotate', 'UserUnit', 'Group', 'Annots']);

const keep = (dict: PDFDict, names: Set<string>) => { for (const key of dict.keys()) if (!names.has(key.decodeText())) dict.delete(key); };

/** The names drawn by the streams of one content, in order (`/Im1 Do`); null when one of them cannot be read. */
function drawn(code: PDFObject[]): PDFName[] | null {
  let text = '';
  for (const s of code) {
    if (!(s instanceof PDFStream)) continue;
    try { text += new TextDecoder('latin1').decode(s instanceof PDFRawStream ? decodePDFRawStream(s).decode() : s.getContents()) + '\n'; } catch { return null; }
  }
  return [...text.matchAll(/\/([^\s\0/<>[\](){}%]+)[\s\0]+Do\b/g)].map(([, name]) => PDFName.of(name!));
}

/** The values of an array or a dictionary, or the one thing that is neither. */
const each = (o: PDFObject | undefined): PDFObject[] =>
  o instanceof PDFArray ? o.asArray().map((_, i) => o.lookup(i)!) : o instanceof PDFDict ? o.keys().map(k => o.lookup(k)!) : o ? [o] : [];

/**
 * Takes out of every list of images what these pages do not draw, themselves or through what they draw: a form (a page a tool has stamped is one, with its old
 * list), an annotation's look, a pattern, a font's letters. Lists are often one for many pages, so what is kept of one is what all of these draw of it.
 */
function trimLists(pages: PDFPage[]): void {
  const used = new Map<PDFDict, Set<PDFName>>();
  for (const { node } of pages) {
    const { context } = node;
    const seen = new Map<PDFObject, Set<PDFDict | undefined>>();
    const pageList = node.Resources()?.lookup(PDFName.of('XObject'));
    const todo: Array<{ at: PDFObject | undefined; around?: PDFDict }> = [{ at: node }];
    for (let next = todo.pop(); next; next = todo.pop()) {
      const o = context.lookup(next.at as PDFObject);
      if (o instanceof PDFArray) { for (const at of o.asArray()) todo.push({ at, around: next.around }); continue; }
      const dict = o instanceof PDFStream ? o.dict : o;
      if (!o || !(dict instanceof PDFDict)) continue;
      const resources = dict.lookup(PDFName.of('Resources'));
      const own = resources instanceof PDFDict;
      const found = own ? resources.lookup(PDFName.of('XObject')) : next.around;
      const list = found instanceof PDFDict ? found : undefined;
      const before = seen.get(o) ?? new Set();
      if (before.has(list)) continue;
      seen.set(o, before.add(list));
      for (const [key, at] of dict.entries()) if (key !== PDFName.of('Parent') && key !== PDFName.of('XObject')) todo.push({ at, around: list });
      const code = o === node ? each(node.Contents())
        : o instanceof PDFStream ? (dict.has(PDFName.of('BBox')) || dict.lookup(PDFName.of('Subtype')) === PDFName.of('Form') ? [o] : null)
        : dict.has(PDFName.of('CharProcs')) ? each(dict.lookup(PDFName.of('CharProcs'))) : null;
      if (!code) continue;
      const names = drawn(code);
      // One with no list of its own draws from the one around it or from the page's: readers differ, so both keep it.
      for (const from of new Set(own ? [list] : [list, pageList])) {
        if (!(from instanceof PDFDict)) continue;
        const kept = used.get(from) ?? new Set<PDFName>();
        used.set(from, kept);
        // What cannot be read may draw any of them: all are kept rather than lose its own.
        for (const name of names ?? from.keys()) if (from.has(name)) { kept.add(name); todo.push({ at: from.get(name), around: list }); }
      }
    }
  }
  for (const [list, kept] of used) for (const key of list.keys()) if (!kept.has(key)) list.delete(key);
}

/**
 * Leaves a page with what it shows and nothing that leads to another page. pdf-lib copies everything a page refers to, so a link to another page,
 * or the list of images many scanners write once for the whole file (`trimLists`), took the pages left out along, invisible and complete (SECURITY.md S-87).
 */
function alone(page: PDFPage): void {
  const { node } = page;
  const { context } = node;
  node.normalizedEntries(); // what it inherits from the file becomes its own, before it is trimmed
  keep(node, SHOWN);
  const annots = node.lookup(PDFName.of('Annots'));
  if (annots instanceof PDFArray) {
    const marks = annots.asArray().map(a => context.lookup(a)).filter((a): a is PDFDict => a instanceof PDFDict && ![PDFName.of('Link'), PDFName.of('Popup')].includes(a.lookup(PDFName.of('Subtype')) as PDFName));
    node.set(PDFName.of('Annots'), context.obj(marks.map(a => { const mark = a.clone(context); keep(mark, DRAWN); return context.register(mark); })));
  }
}

/** Same contract as core/src/archive/pdf-pages.ts: a new PDF with only these pages of a file (their numbers in it), in the order given. */
export async function extractPdfPages(source: string, sourcePages: number[]): Promise<Buffer> {
  const from = await PDFDocument.load(fs.readFileSync(source) as Buffer, { ignoreEncryption: true });
  const out = await PDFDocument.create();
  const kept = [...new Set(sourcePages)].map(n => from.getPage(n - 1));
  kept.forEach(alone);
  trimLists(kept);
  for (const page of await out.copyPages(from, sourcePages.map(n => n - 1))) out.addPage(page);
  return Buffer.from(await out.save());
}
