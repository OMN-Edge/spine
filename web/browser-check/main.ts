import '../src/core/shims/globals';
import fs, { browserFiles } from '../src/core/shims/fs';
import { useFiles } from 'spine-core/files';
import { useSettings } from 'spine-core/config';
import { deviceSettings } from '../src/core/native/settings';
import { useDigests } from 'spine-core/digest';
import { browserDigests } from '../src/core/native/digests';
import { startCore } from '../src/core/boot';
import { rasterizePdf } from '../src/core/native/rasterize';
import { ocrPage } from '../src/core/native/ocr';
import { extractPdfPages } from '../src/core/native/pdf-pages';
import { parseDocument } from 'spine-core/ingestion/pdf-text.js';
import { normalisePhoto } from 'spine-core/ingestion/photo.js';
import { bundlePhotos } from 'spine-core/ingestion/photo-set.js';
import { convertUpload } from 'spine-core/ingestion/convert.js';
import { rotateImage } from '../src/core/native/image-ops';
import { newZip } from '../src/core/native/zip-write';
import { ZipReader } from 'spine-core/archive/zip-read.js';
import { useNativeTools } from 'spine-core/native-tools';
import { browserTools } from '../src/core/native';
import { stampImages, readDigitalSigners } from '../src/core/native/signatures';
import heicUrl from 'spine-core/__tests__/fixtures/gradient.heic?url';
import signedRsaUrl from 'spine-core/__tests__/fixtures/signed-rsa.pdf?url';
import signedEcUrl from 'spine-core/__tests__/fixtures/signed-ec.pdf?url';
import chainGoodUrl from 'spine-core/__tests__/fixtures/signed-chain-good.pdf?url';
import chainForeignUrl from 'spine-core/__tests__/fixtures/signed-chain-foreign.pdf?url';
import chainRootUrl from 'spine-core/__tests__/fixtures/chain-root.der?url';
import { readSigners } from 'spine-core/ingestion/signatures-cms.js';

import { PDFDocument, StandardFonts } from 'pdf-lib';
/** An invented two-page PDF with a text layer, made here so the check needs no file. */
async function samplePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const lines of [['Example Clinic - Consultation', 'Patient: Jane Example (invented). Date: 12.03.2026.', 'Blood pressure 128/82 mmHg, pulse 72 per minute.'], ['Laboratory report', 'Hemoglobin 13.5 g/dL, glucose 5.1 mmol/L.']]) {
    const page = doc.addPage([595.28, 841.89]);
    lines.forEach((t, i) => page.drawText(t, { x: 60, y: 760 - i * 28, size: i ? 14 : 20, font }));
  }
  return doc.save();
}

const step = async (out: Record<string, unknown>, name: string, fn: () => Promise<unknown>) => {
  const t = performance.now();
  try { out[name] = { ok: await fn(), ms: Math.round(performance.now() - t) }; } catch (e) { out[name] = { error: String((e as Error).stack || e).slice(0, 400) }; }
};
useNativeTools(browserTools);
useFiles(browserFiles);
useSettings(deviceSettings);
useDigests(browserDigests); // what the core registers when it starts: the shared code asks for these
(async () => {
  const out: Record<string, unknown> = {};
  fs.mkdirSync('/data/originals', { recursive: true });
  const bytes = await samplePdf();
  fs.writeFileSync('/data/originals/a.pdf', bytes);
  await step(out, 'text', async () => (await parseDocument('/data/originals/a.pdf')).pages.map(p => p.elements.length));
  let pages: Array<{ image_path: string }> = [];
  await step(out, 'raster', async () => { pages = await rasterizePdf('a', '/data/originals/a.pdf'); return pages.map(p => fs.statSync(p.image_path).size); });
  // A tiny file that names a huge page is drawn smaller, and one that names too many pages is refused before they are drawn (SECURITY.md S-55);
  // a 575-byte file once took 3 GB here and a few MB could name hundreds of thousands of pages.
  await step(out, 'big-page', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([5000, 5000]);
    fs.writeFileSync('/data/originals/big.pdf', await doc.save());
    const [only] = await rasterizePdf('big', '/data/originals/big.pdf');
    const bitmap = await createImageBitmap(new Blob([fs.readFileSync(only.image_path)], { type: 'image/jpeg' }));
    if (bitmap.width * bitmap.height > 25_000_000 * 1.01) throw new Error(`a page of 5000 by 5000 points was drawn as ${bitmap.width} by ${bitmap.height} pixels`);
    return { width: bitmap.width, height: bitmap.height };
  });
  // A scanned page is noise to PNG: drawn as one it was some 12 MB, held in the tab until saved, and a phone reading a zip of them was ended by
  // Safari and started every file over. It is drawn as a JPEG of about a megabyte.
  await step(out, 'scan-page', async () => {
    const noise = new OffscreenCanvas(1240, 1754);
    const context = noise.getContext('2d')!;
    const pixels = context.createImageData(noise.width, noise.height);
    for (let i = 0; i < pixels.data.length; i += 4) { const v = 200 + Math.floor(Math.random() * 56); pixels.data[i] = v; pixels.data[i + 1] = v - 4; pixels.data[i + 2] = v - 10; pixels.data[i + 3] = 255; }
    context.putImageData(pixels, 0, 0);
    const doc = await PDFDocument.create();
    const page = doc.addPage([595, 842]);
    page.drawImage(await doc.embedPng(new Uint8Array(await (await noise.convertToBlob({ type: 'image/png' })).arrayBuffer())), { x: 0, y: 0, width: 595, height: 842 });
    fs.writeFileSync('/data/originals/scan.pdf', await doc.save());
    const [only] = await rasterizePdf('scan', '/data/originals/scan.pdf');
    const image = fs.readFileSync(only.image_path);
    if (image[0] !== 0xff || image[1] !== 0xd8) throw new Error(`the page was not drawn as a JPEG (${only.image_path})`);
    if (image.length > 2_500_000) throw new Error(`a scanned A4 page was drawn as ${image.length} bytes`);
    return { bytes: image.length };
  });
  await step(out, 'many-pages', async () => {
    const doc = await PDFDocument.create();
    for (let i = 0; i < 501; i++) doc.addPage([100, 100]);
    fs.writeFileSync('/data/originals/many.pdf', await doc.save());
    try {
      await rasterizePdf('many', '/data/originals/many.pdf');
    } catch (e) {
      if ((e as Error).name !== 'PdfTooLargeError') throw e;
      if (fs.existsSync('/data/pages/many/page-001.png')) throw new Error('refused, but only after drawing pages');
      return (e as Error).message.slice(0, 50);
    }
    throw new Error('a PDF of 501 pages was drawn');
  });
  await step(out, 'ocr', async () => { const o = await ocrPage(pages[0].image_path, 1, 'ron+eng'); return { words: o.words, mean: Math.round(o.meanConfidence), first: o.elements[0]?.text }; });
  await step(out, 'trim', async () => { fs.writeFileSync('/data/t.pdf', await extractPdfPages('/data/originals/a.pdf', [1])); return fs.statSync('/data/t.pdf').size; });
  // a photo: draw something, save as JPEG, make it a page, bundle two into a PDF, rotate
  const c = new OffscreenCanvas(3000, 2000); const g = c.getContext('2d')!; g.fillStyle = '#eee'; g.fillRect(0, 0, 3000, 2000); g.fillStyle = '#000'; g.font = '120px sans-serif'; g.fillText('Hemoglobin 13.5 g/dL', 200, 600);
  fs.writeFileSync('/data/originals/photo.jpg', new Uint8Array(await (await c.convertToBlob({ type: 'image/jpeg' })).arrayBuffer()));
  await step(out, 'photo', async () => { const p = await normalisePhoto('ph', '/data/originals/photo.jpg'); return fs.statSync(p[0].image_path).size; });
  await step(out, 'bundle', async () => { await bundlePhotos(['/data/originals/photo.jpg', '/data/originals/photo.jpg'], '/data/set.pdf'); const t = await parseDocument('/data/set.pdf'); const r = await rasterizePdf('set', '/data/set.pdf'); return { bytes: fs.statSync('/data/set.pdf').size, pagesRead: r.length }; });
  await step(out, 'rotate', async () => rotateImage('/data/pages/ph/page-1.png', '/data/rot.png', 90));
  // A page read from a PDF is a JPEG: turned through its staged file, it is still one (SECURITY.md S-160).
  await step(out, 'turnjpg', async () => {
    fs.writeFileSync('/data/pages/ph/page-2.jpg', new Uint8Array(await (await c.convertToBlob({ type: 'image/jpeg' })).arrayBuffer()));
    await rotateImage('/data/pages/ph/page-2.jpg', '/data/pages/ph/page-2.jpg.turning', 90);
    const b = fs.readFileSync('/data/pages/ph/page-2.jpg.turning') as Uint8Array;
    if (b[0] !== 0xff || b[1] !== 0xd8) throw new Error('a turned JPEG page was written as another format');
    return b.length;
  });
  await step(out, 'txt', async () => { fs.writeFileSync('/data/originals/n.txt', 'Epicriză\nPacient: Ionescu Maria, ă ș ț î â.\n'); const r = await convertUpload('/data/originals/n.txt'); const t = await parseDocument(r!.path); return { from: r!.from, text: t.pages[0]?.elements.map(e => e.text) }; });
  await step(out, 'zip', async () => { const z = newZip(); z.addBuffer(Buffer.from('hello'), 'a.txt'); z.addFile('/data/originals/a.pdf', 'dir/a.pdf'); const chunks: Buffer[] = []; for await (const ch of z.finish() as AsyncIterable<Buffer>) chunks.push(ch); fs.writeFileSync('/data/x.zip', Buffer.concat(chunks)); const r = await ZipReader.open('/data/x.zip'); const t = (await r.readBuffer('a.txt', 100)).toString(); const e = await r.extractTo('dir/a.pdf', '/data/b.pdf', 1e7); return { names: r.entries.map(x => x.name), t, same: e.bytes === bytes.length }; });
  // stamps: a letterhead on both pages must be left out, the wide picture on the last page kept, and what is kept is a PNG at most 1000 wide
  await step(out, 'stamps', async () => {
    const picture = async (w: number, h: number, shade: string) => { const cv = new OffscreenCanvas(w, h); const cx = cv.getContext('2d')!; cx.fillStyle = shade; cx.fillRect(0, 0, w, h); cx.fillStyle = '#000'; cx.fillText('Dr. Example Invented', 10, h / 2); return new Uint8Array(await (await cv.convertToBlob({ type: 'image/png' })).arrayBuffer()); };
    const doc = await PDFDocument.create();
    const letterhead = await doc.embedPng(await picture(400, 100, '#9cf'));
    const stamp = await doc.embedPng(await picture(1400, 700, '#fc9'));
    const first = doc.addPage([595, 842]); first.drawImage(letterhead, { x: 40, y: 760, width: 200, height: 50 });
    const last = doc.addPage([595, 842]); last.drawImage(letterhead, { x: 40, y: 760, width: 200, height: 50 }); last.drawImage(stamp, { x: 300, y: 100, width: 200, height: 100 });
    const crops = await stampImages(await doc.save(), [2]);
    const kept = crops.get(2) ?? [];
    const bitmap = kept[0] ? await createImageBitmap(new Blob([kept[0] as unknown as BlobPart])) : null;
    if (kept.length !== 1 || !bitmap || bitmap.width !== 1000 || bitmap.height !== 500) throw new Error(`expected one 1000x500 stamp, got ${kept.length} (${bitmap?.width}x${bitmap?.height})`);
    return { kept: kept.length, width: bitmap.width, height: bitmap.height };
  });
  // digital signatures: an invented RSA and an invented ECDSA signature are read with WebCrypto, and a changed byte voids one
  await step(out, 'signatures', async () => {
    const load = async (url: string) => new Uint8Array(await (await fetch(url)).arrayBuffer());
    const rsa = await load(signedRsaUrl), ec = await load(signedEcUrl);
    fs.writeFileSync('/data/originals/rsa.pdf', rsa); fs.writeFileSync('/data/originals/ec.pdf', ec);
    const changed = Uint8Array.from(rsa); const at = new TextDecoder('latin1').decode(changed).indexOf('/MediaBox') + 10; changed[at] += 1;
    fs.writeFileSync('/data/originals/changed.pdf', changed);
    const names = [...await readDigitalSigners('/data/originals/rsa.pdf'), ...await readDigitalSigners('/data/originals/ec.pdf')].map(s => s.name);
    const voided = await readDigitalSigners('/data/originals/changed.pdf');
    if (names.join() !== 'Ana Testescu,Dan Exemplu' || voided.length !== 0) throw new Error(`expected both signers and none once changed, got ${names.join()} / ${voided.length}`);
    return names;
  });
  // The certificates in a file chain to an authority the operator named: verified; to none, or to another: only a label.
  await step(out, 'signature-chain', async () => {
    // A small file is inlined as a data address, which the page's policy does not let fetch read: decode it here.
    const load = async (url: string) => url.startsWith('data:') ? Uint8Array.from(atob(url.split(',')[1]), c => c.charCodeAt(0)) : new Uint8Array(await (await fetch(url)).arrayBuffer());
    const root = await load(chainRootUrl);
    const good = await readSigners(await load(chainGoodUrl), [root]);
    const noAnchor = await readSigners(await load(chainGoodUrl));
    const foreign = await readSigners(await load(chainForeignUrl), [root]);
    if (!good[0]?.verified || noAnchor[0]?.verified || foreign[0]?.verified) throw new Error(`expected verified only for the chain to the named root, got ${good[0]?.verified}/${noAnchor[0]?.verified}/${foreign[0]?.verified}`);
    return { verified: good[0].verified };
  });
  await step(out, 'own-signed', async () => {
    const response = await fetch('/own-signed.pdf');
    if (!response.ok) return 'none given';
    fs.writeFileSync('/data/originals/own.pdf', new Uint8Array(await response.arrayBuffer()));
    return { signers: (await readDigitalSigners('/data/originals/own.pdf')).map(s => s.name.length > 0) };
  });
  // HEIC: its converter is loaded when a file needs it (a chunk of its own), so this is the proof that loading it on the device works.
  await step(out, 'heic', async () => {
    // A small file is inlined as a data address, which the page's policy does not let fetch read: decode it here.
    fs.writeFileSync('/data/originals/g.heic', Uint8Array.from(atob(heicUrl.split(',')[1]), c => c.charCodeAt(0)));
    const converted = await convertUpload('/data/originals/g.heic');
    const head = fs.readFileSync(converted!.path) as Buffer;
    if (converted?.from !== 'heic' || head[0] !== 0xff || head[1] !== 0xd8) throw new Error('expected a JPEG from the HEIC file');
    return head.length;
  });
  // An embedded font, drawn in a worker as the core's is: the letters must differ from each other (they were all the same box once).
  await step(out, 'fonts', async () => {
    // PDF.js runs in that worker and posts messages of its own, so only the worker's own answer is waited for.
    const worker = new Worker(new URL('./raster.worker.ts', import.meta.url), { type: 'module' });
    const said = await new Promise<{ i: number; w: number; ratio: number; picture?: number; error?: string }>((resolve, reject) => { worker.onmessage = e => { if ('ratio' in e.data || 'error' in e.data) resolve(e.data); }; worker.onerror = e => reject(new Error(e.message)); });
    worker.terminate();
    if (said.error) throw new Error(said.error);
    if (!(said.ratio > 2)) throw new Error(`the letters I and W hold ${said.i} and ${said.w} dark pixels: they were drawn alike, not as letters (${JSON.stringify(said).slice(0, 200)})`);
    if (said.picture !== 1) throw new Error('a page with a scaled-down picture was not drawn in the worker');
    return { ink_I: said.i, ink_W: said.w, picture: said.picture };
  });
  await step(out, 'core', async () => { const core = await startCore(); return (await core.inject({ method: 'GET', url: '/api/tags' })).statusCode; });
  (window as any).__result = out;
})();
