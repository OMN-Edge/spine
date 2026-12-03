import { fileSystem } from '../files.js';

export interface ImageSize { width: number; height: number }

/** Most JPEGs have their frame within the first few kilobytes; one that carries a profile or a preview before it has it further, and is read whole. */
const HEAD_BYTES = 64 * 1024;

/**
 * A page picture's size in pixels, read from the file as what its first bytes say it is: a PNG (a photo's page) or a JPEG (a PDF's page).
 * The name says nothing: for some days (from 73c2b83) every PDF page was a JPEG read as a PNG, and was stored as 65536 pixels wide and four thousand
 * million tall, which the grouping page then laid out. Anything else throws, as a missing file does.
 */
export function getPageImageDimensions(imagePath: string): ImageSize {
  const head = fileSystem().readHead(imagePath, HEAD_BYTES);
  const size = sizeIn(head) ?? (head.length === HEAD_BYTES ? sizeIn(fileSystem().readFileSync(imagePath)) : null);
  if (!size || size.width <= 0 || size.height <= 0) throw new Error('not a page picture whose size can be read (PNG or JPEG)');
  return size;
}

// Big-endian numbers, read from plain bytes (no Node type is named here: structure rule S2).
const u16 = (bytes: Uint8Array, at: number): number => (bytes[at] << 8) | bytes[at + 1];
const u32 = (bytes: Uint8Array, at: number): number => u16(bytes, at) * 0x10000 + u16(bytes, at + 2);

function sizeIn(bytes: Uint8Array): ImageSize | null {
  if (isPng(bytes)) return bytes.length >= 24 ? { width: u32(bytes, 16), height: u32(bytes, 20) } : null;
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8) return jpegFrame(bytes);
  throw new Error('not a page picture whose size can be read (PNG or JPEG)');
}

// 8 bytes of signature, 4 of the first chunk's length, 'IHDR', then the width and the height.
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const isPng = (bytes: Uint8Array): boolean => bytes.length >= PNG.length && PNG.every((byte, i) => bytes[i] === byte);

/** Walks a JPEG's segments to its frame header (a start of frame), which holds the height and then the width. Null if these bytes end before it. */
function jpegFrame(bytes: Uint8Array): ImageSize | null {
  let at = 2;
  while (at + 4 <= bytes.length) {
    if (bytes[at] !== 0xff) return null; // not at a marker: not a JPEG this can walk
    const marker = bytes[at + 1];
    if (marker === 0xff) { at += 1; continue; } // a fill byte before a marker
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) { at += 2; continue; } // markers that carry nothing
    if (marker === 0xd9 || marker === 0xda) return null; // the picture's data, or its end, with no frame before it
    const length = u16(bytes, at + 2);
    if (length < 2) return null;
    // A start of frame is C0 to CF, except the tables and the extension that share the range (C4, C8, CC).
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (at + 9 > bytes.length) return null;
      return { height: u16(bytes, at + 5), width: u16(bytes, at + 7) };
    }
    at += 2 + length;
  }
  return null;
}
