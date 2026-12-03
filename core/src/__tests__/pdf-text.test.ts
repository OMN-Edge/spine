import { describe, it, expect } from 'vitest';
import PDFDocument from 'pdfkit';
import { deflateSync } from 'zlib';
import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { parseDocument, printedText } from '../ingestion/pdf-text.js';

/** An invented two-page file: a heading and a two-line paragraph, a table row far apart, then a blank page. */
async function makePdf(): Promise<string> {
  const doc = new PDFDocument({ size: 'A4', margin: 50 });
  const chunks: Buffer[] = [];
  doc.on('data', c => chunks.push(c));
  const done = new Promise<void>(r => doc.on('end', () => r()));
  doc.fontSize(16).text('Example Laboratory Report', 50, 50);
  doc.fontSize(11).text('The sample was received on the first of March and', 50, 100);
  doc.text('processed the same day without delay.', 50, 114);
  doc.text('Glucose', 50, 300);
  doc.text('5.1 mmol/L', 350, 300);
  doc.addPage();
  doc.addPage();
  doc.text('Page three', 50, 50);
  doc.end();
  await done;
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'spine-pdf-')), 'a.pdf');
  writeFileSync(file, Buffer.concat(chunks));
  return file;
}

describe('the PDF text layer', () => {
  it('returns paragraphs with boxes in points, leaving a blank page out', async () => {
    const { pages } = await parseDocument(await makePdf());

    expect(pages.map(p => p.page_number)).toEqual([1, 3]);
    expect(pages[0].image_width).toBeCloseTo(595.28, 0);
    expect(pages[0].image_height).toBeCloseTo(841.89, 0);
    expect(pages[0].extraction_source).toBe('native_text');

    const texts = pages[0].elements.map(e => e.text);
    expect(texts).toContain('Example Laboratory Report');
    // Two lines close together are one paragraph; cells far apart are separate.
    expect(texts).toContain('The sample was received on the first of March and\nprocessed the same day without delay.');
    expect(texts).toContain('Glucose');
    expect(texts).toContain('5.1 mmol/L');

    const heading = pages[0].elements.find(e => e.text.startsWith('Example'))!;
    expect(heading.bbox!.y0).toBeGreaterThan(40);
    expect(heading.bbox!.y0).toBeLessThan(60);
    expect(heading.bbox!.y1).toBeGreaterThan(heading.bbox!.y0);
  });

  it('keeps a unit as the paper prints it: a raised digit and the micro sign stay, a ligature is undone', async () => {
    expect(printedText('Leucocite 7,73 10³/µL, suprafață 1,8 m², ﬁbrinogen')).toBe('Leucocite 7,73 10³/µL, suprafață 1,8 m², fibrinogen');
    const doc = new PDFDocument({ size: 'A4', margin: 50 });
    const chunks: Buffer[] = [];
    doc.on('data', c => chunks.push(c));
    const done = new Promise<void>(r => doc.on('end', () => r()));
    doc.fontSize(11).text('Platelets 251 10³/µL', 50, 50);
    doc.end();
    await done;
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'spine-pdf-')), 'u.pdf');
    writeFileSync(file, Buffer.concat(chunks));
    const { pages } = await parseDocument(file);
    // The font names the micro sign's glyph "mu", so PDF.js gives the Greek letter; the raised three is what was lost.
    expect(pages[0].elements.map(e => e.text)).toContainEqual(expect.stringMatching(/^Platelets 251 10³\/[µμ]L$/));
  });
});

/** One page with n single letters, each on a line of its own far from the others (a page may be 14,400 points tall). */
function crowdedPdf(n: number): Buffer {
  let c = 'BT /F1 1 Tf\n';
  for (let i = 0; i < n; i++) c += `1 0 0 1 ${(i % 400) * 12} ${14000 - Math.floor(i / 400) * 4} Tm (a) Tj\n`;
  const body = deflateSync(Buffer.from(c + 'ET'), { level: 9 });
  const objs = [Buffer.from('<< /Type /Catalog /Pages 2 0 R >>'), Buffer.from('<< /Type /Pages /Kids [3 0 R] /Count 1 >>'),
    Buffer.from('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 5000 14400] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>'),
    Buffer.concat([Buffer.from(`<< /Length ${body.length} /Filter /FlateDecode >>\nstream\n`), body, Buffer.from('\nendstream')]),
    Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')];
  const parts = [Buffer.from('%PDF-1.4\n')]; let at = parts[0].length; const off: number[] = [];
  objs.forEach((o, i) => { const b = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), o, Buffer.from('\nendobj\n')]); off.push(at); at += b.length; parts.push(b); });
  parts.push(Buffer.from(`xref\n0 6\n0000000000 65535 f \n${off.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${at}\n%%EOF\n`));
  return Buffer.concat(parts);
}

describe('a crafted page (SECURITY.md S-128)', () => {
  // Each letter was compared with every one before it: this page of 150 KB took some sixteen seconds in which the app answered nothing.
  it('reads a page of sixty thousand scattered letters whole, in time that follows its text', async () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'spine-pdf-')), 'crowded.pdf');
    writeFileSync(file, crowdedPdf(60_000));
    const started = performance.now();
    const { pages } = await parseDocument(file);
    expect(pages[0].elements).toHaveLength(60_000);
    expect(performance.now() - started).toBeLessThan(6_000);
  }, 60_000);
});
