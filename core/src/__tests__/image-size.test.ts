import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getPageImageDimensions } from '../ingestion/image-size.js';
import { believablePageSize } from '../geometry.js';

/**
 * A page's picture is measured as what its bytes say it is. A PDF's pages are JPEGs since the rasteriser changed, and they were read as
 * PNGs: every one was stored 65536 pixels wide and 4293001688 tall, and the grouping page laid sixty of them out at that size.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spine-image-size-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const u16 = (n: number) => Buffer.from([n >> 8, n & 0xff]);
const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const segment = (marker: number, body: Buffer) => Buffer.concat([Buffer.from([0xff, marker]), u16(body.length + 2), body]);
const frame = (marker: number, width: number, height: number) =>
  segment(marker, Buffer.concat([Buffer.from([8]), u16(height), u16(width), Buffer.from([3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1])]));
/** A JPEG's head as an encoder writes it: the JFIF segment, whatever comes before the frame, the frame, and the start of the picture's data. */
const jpeg = (width: number, height: number, before: Buffer[] = [], marker = 0xc0) =>
  Buffer.concat([Buffer.from([0xff, 0xd8]), segment(0xe0, Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0', 'latin1')), ...before, frame(marker, width, height), Buffer.from([0xff, 0xda, 0, 2, 0xff, 0xd9])]);
const png = (width: number, height: number) =>
  Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), u32(13), Buffer.from('IHDR'), u32(width), u32(height), Buffer.from([8, 2, 0, 0, 0])]);
const kept = (name: string, bytes: Buffer) => { const file = path.join(dir, name); fs.writeFileSync(file, bytes); return file; };

describe('the size of a page picture', () => {
  it('is read from a JPEG’s frame, whatever the file is called', () => {
    // An A4 page at 150 dpi, kept under the name the pages have always had.
    expect(getPageImageDimensions(kept('page-1.png', jpeg(1240, 1754)))).toEqual({ width: 1240, height: 1754 });
    expect(believablePageSize(1240, 1754)).toBe(true);
  });

  it('is read from a PNG’s header, as a photo’s page is kept', () => {
    expect(getPageImageDimensions(kept('photo.png', png(3024, 4032)))).toEqual({ width: 3024, height: 4032 });
  });

  it('is the frame’s and not a table’s: the tables that share the frame’s range of markers are passed over, and a progressive frame counts', () => {
    const tables = [segment(0xdb, Buffer.alloc(65)), segment(0xc4, Buffer.concat([Buffer.from([0]), u16(900), u16(700), Buffer.alloc(20)]))];
    expect(getPageImageDimensions(kept('tables.jpg', jpeg(1654, 2339, tables, 0xc2)))).toEqual({ width: 1654, height: 2339 });
  });

  it('is found when a colour profile or a preview comes first and the frame is far into the file', () => {
    const profile = [segment(0xe2, Buffer.alloc(60000, 7)), segment(0xe1, Buffer.alloc(60000, 9))];
    expect(getPageImageDimensions(kept('profile.jpg', jpeg(2480, 3508, profile)))).toEqual({ width: 2480, height: 3508 });
  });

  it('is refused for a file that is neither, and for a JPEG with no frame, as for a file that is not there', () => {
    expect(() => getPageImageDimensions(kept('notes.txt', Buffer.from('not a picture at all, only words')))).toThrow(/PNG or JPEG/);
    expect(() => getPageImageDimensions(kept('cut.jpg', jpeg(1240, 1754).subarray(0, 24)))).toThrow(/PNG or JPEG/);
    expect(() => getPageImageDimensions(path.join(dir, 'missing.png'))).toThrow();
  });
});

describe('a stored size that cannot be a page’s', () => {
  it('is the one the wrong reading left, a missing side, a side no page has, or a strip', () => {
    expect(believablePageSize(65536, 4293001688)).toBe(false);
    expect(believablePageSize(0, 1754)).toBe(false);
    expect(believablePageSize(null, undefined)).toBe(false);
    expect(believablePageSize(1240, 25000)).toBe(false);
    expect(believablePageSize(150, 2400)).toBe(false);
    // A landscape page, and a long receipt, are pages.
    expect(believablePageSize(1754, 1240)).toBe(true);
    expect(believablePageSize(600, 2300)).toBe(true);
    expect(believablePageSize(420, 2500)).toBe(true); // a photo of a long receipt
  });
});
