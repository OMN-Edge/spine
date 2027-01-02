import fs from '../shims/fs';
import { logger } from 'spine-core/logger';
import { describeError } from 'spine-core/failure';
import { createWorker, type Worker } from 'tesseract.js';
import { parseTesseractTsv, type OcrReading } from 'spine-core/parser/ocr-reading';

export * from 'spine-core/parser/ocr-reading';

/**
 * Local OCR on the device: Tesseract compiled to WebAssembly (tesseract.js), with its worker, core and language data served from this
 * origin because the page's content security policy allows nothing else. Same contract as core/src/parser/ocr.ts: lines with boxes in
 * the image's own pixels, and the confidence figures that decide whether to keep the reading.
 */
const BASE = `${import.meta.env?.BASE_URL ?? '/'}tesseract`;
const TSV_HEADER = 'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext';
/** An engine and the pages it is reading now: one that is let go is ended only when they have settled, since ending it leaves their promises waiting for ever. */
interface Engine { langs: string; worker: Promise<Worker>; busy: number; over: boolean }
let current: Engine | null = null;

const endIfIdle = (e: Engine): void => { if (e.over && e.busy === 0) void e.worker.then(w => w.terminate()).catch(() => { /* it never started, so there is nothing to end */ }); };
function letGo(e: Engine): void {
  e.over = true;
  if (current === e) current = null;
  endIfIdle(e);
}

function engineFor(langs: string): Engine {
  if (current && current.langs !== langs) letGo(current);
  return current ??= {
    langs, busy: 0, over: false,
    worker: createWorker(langs.split('+'), 1, {
      workerPath: `${BASE}/worker.min.js`,
      corePath: `${BASE}/core`,
      langPath: `${BASE}/lang`,
      workerBlobURL: false,
      gzip: true,
      cacheMethod: 'none',
      // The job that failed is rejected with the reason and handled below; without this the package throws it a second time, where nothing catches it.
      errorHandler: () => {},
    }),
  };
}

async function read(image: Buffer, langs: string): Promise<string> {
  const engine = engineFor(langs);
  engine.busy++;
  try {
    const { data } = await (await engine.worker).recognize(image, {}, { tsv: true });
    return data.tsv ?? '';
  } catch (err) {
    // Its memory may be damaged, or it never started: no later page is read with it.
    letGo(engine);
    throw err;
  } finally { engine.busy--; endIfIdle(engine); }
}

export async function ocrPage(imagePath: string, pageNumber: number, langs: string): Promise<OcrReading> {
  const image = fs.readFileSync(imagePath) as Buffer;
  // The engine crashes now and then (seen in WebKit: "Out of bounds memory access"), on a page a fresh one reads. Once more, and then the page's reading fails with the reason.
  const tsv = await read(image, langs).catch(err => { logger.warn('the text reader stopped and is started again', { page: pageNumber, error: describeError(err) }); return read(image, langs); });
  // tesseract.js writes the rows without the command line tool's header line, which the parser reads the columns from.
  return parseTesseractTsv(`${TSV_HEADER}\n${tsv}`, pageNumber);
}
