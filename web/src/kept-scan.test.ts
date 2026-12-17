import { describe, expect, it } from 'vitest';
import { packScan, SERIES_TYPE } from '@omn-edge/scan-kit';
import { canOpen, closeKeptScan, keptScanFor, openKeptScan, pieceReader } from './kept-scan';
import { dicomSlice } from '../browser-check/dicom.mjs';

/** A scan a clinic sent, kept in pieces on the device and looked at a slice at a time. Invented slices. */
const bytesOf = async (b: Blob) => new Uint8Array(await b.arrayBuffer());
/** A file cut in pieces of `size`, read back as the device's store answers, counted. */
const pieces = (bytes: Uint8Array, size: number) => {
  const asked: number[] = [];
  return { asked, read: async (n: number) => { asked.push(n); return bytes.slice(n * size, (n + 1) * size); } };
};

describe('which kept files open', () => {
  it('opens a saved scan in scan-kit\'s packed form, and nothing else', () => {
    expect(canOpen({ type: SERIES_TYPE, state: 'ready' })).toBe(true);
    expect(canOpen({ type: SERIES_TYPE, state: 'saving' })).toBe(false);
    expect(canOpen({ type: 'application/zip', state: 'ready' })).toBe(false);
    expect(canOpen({ type: 'application/pdf', state: 'ready' })).toBe(false);
  });
});

describe('a file read from its pieces', () => {
  it('reads only the pieces the bytes lie in, across a boundary, and keeps the last few', async () => {
    const bytes = new Uint8Array(1000).map((_, i) => i % 251);
    const p = pieces(bytes, 100);
    const read = pieceReader(bytes.length, p.read, 100, 2);
    expect(await read(150, 260)).toEqual(bytes.slice(150, 260));
    expect(p.asked).toEqual([1, 2]);
    expect(await read(205, 210)).toEqual(bytes.slice(205, 210));
    expect(p.asked).toEqual([1, 2]);
    // A third piece pushes out the one least lately used.
    await read(900, 1000);
    await read(100, 101);
    expect(p.asked).toEqual([1, 2, 9, 1]);
    expect(await read(5, 5)).toEqual(new Uint8Array(0));
    await expect(read(990, 1001)).rejects.toThrow(RangeError);
  });

  it('reads a piece again after it failed, never keeping the failure', async () => {
    let fail = true;
    const read = pieceReader(200, async n => { if (fail) throw new Error('not now'); return new Uint8Array(100).fill(n); }, 100);
    await expect(read(0, 10)).rejects.toThrow('not now');
    fail = false;
    expect(await read(0, 3)).toEqual(new Uint8Array([0, 0, 0]));
  });
});

describe('a scan opened from its pieces', () => {
  it('shows a scan the clinic sent compressed (RLE Lossless), each slice the values it was stored with, and says it was not stored with loss', async () => {
    const plain = await packScan(Array.from({ length: 6 }, (_, i) => dicomSlice(6 - i, 32)));
    const packed = await packScan(Array.from({ length: 6 }, (_, i) => dicomSlice(6 - i, 32, { rle: true })));
    const open = async (blob: Blob) => {
      const bytes = await bytesOf(blob);
      const scan = await openKeptScan({ id: 'kf-rle', size: bytes.length }, pieces(bytes, 16 * 1024).read, 16 * 1024);
      if (!scan || scan === 'too_large') throw new Error('not opened');
      return scan;
    };
    const [a, b] = [await open(plain.blob), await open(packed.blob)];
    expect(b.count).toBe(6);
    for (const k of [0, 3, 5]) {
      const [x, y] = [await a.slice(k), await b.slice(k)];
      if (!x.ok || !y.ok) throw new Error('a slice did not open');
      expect(y.slice.lossy).toBe(false);
      expect(Array.from(y.slice.pixels)).toEqual(Array.from(x.slice.pixels));
      expect(y.slice.order).toBe(x.slice.order);
    }
  });

  it('shows a slice after reading the pieces that hold it and the index, not the whole scan', async () => {
    const { blob } = await packScan(Array.from({ length: 200 }, (_, i) => dicomSlice(200 - i, 32)));
    const bytes = await bytesOf(blob);
    const size = 16 * 1024;
    const p = pieces(bytes, size);
    const scan = await openKeptScan({ id: 'kf-1', size: bytes.length }, p.read, size);
    if (!scan || scan === 'too_large') throw new Error('not opened');
    expect(scan.count).toBe(200);
    const first = await scan.slice(0);
    expect(first.ok && first.slice.order).toBe(1);
    const all = Math.ceil(bytes.length / size);
    // The index (it spans a few of these small pieces; one of 16 MiB holds it) and the slice with the three after it: a few pieces of some thirty, none from the end.
    expect(all).toBeGreaterThan(25);
    expect(new Set(p.asked).size).toBeLessThan(all / 4);
    expect(Math.max(...p.asked)).toBeLessThan(all / 4);
    const last = await scan.slice(199);
    expect(last.ok && last.slice.order).toBe(200);
  });

  it('opens nothing that is not a scan', async () => {
    const junk = new Uint8Array(5000).fill(7);
    expect(await openKeptScan({ id: 'kf-2', size: junk.length }, pieces(junk, 1024).read, 1024)).toBeNull();
  });
});

describe('the scan open in the viewer', () => {
  it('stays the same scan when the list of kept files is read again, and is let go when the viewer closes', async () => {
    let opens = 0;
    const source = { count: 3 } as unknown as Awaited<ReturnType<typeof openKeptScan>>;
    const open = async () => { opens += 1; return source; };
    const a = await keptScanFor({ id: 'kf-held', size: 10 }, open);
    // A new copy of the same row, as a reload of the list gives.
    const b = await keptScanFor({ id: 'kf-held', size: 10 }, open);
    expect(b).toBe(a);
    expect(opens).toBe(1);
    closeKeptScan('kf-held');
    await keptScanFor({ id: 'kf-held', size: 10 }, open);
    expect(opens).toBe(2);
    closeKeptScan('kf-held');
  });

  it('opens again one that failed, rather than holding the failure', async () => {
    let opens = 0;
    const open = async () => { opens += 1; return null; };
    expect(await keptScanFor({ id: 'kf-bad', size: 10 }, open)).toBeNull();
    await keptScanFor({ id: 'kf-bad', size: 10 }, open);
    expect(opens).toBe(2);
  });
});

