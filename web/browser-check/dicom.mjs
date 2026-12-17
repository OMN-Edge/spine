// DICOM slices made at run time from nothing, for the checks and tests of a scan a clinic sent: invented values, never a real scan. Explicit VR, little endian,
// uncompressed, or compressed as RLE Lossless (one of the forms scan-kit 0.3 decodes). Used by check:clinic-app and by web/src/kept-scan.test.ts (dicom.d.mts gives its types).
const ascii = s => new TextEncoder().encode(s.length % 2 ? `${s} ` : s);
const u16 = v => { const b = new Uint8Array(2); new DataView(b.buffer).setUint16(0, v, true); return b; };
const LONG = new Set(['OB', 'OW']);

/** RLE Lossless (PS3.5, Annex G) of 16-bit values: the high bytes, then the low, each PackBits-encoded as literal runs; one fragment, padded to an even length. */
function rle(pixels) {
  const count = pixels.length / 2;
  const planes = [new Uint8Array(count), new Uint8Array(count)];
  for (let i = 0; i < count; i++) { planes[0][i] = pixels[i * 2 + 1]; planes[1][i] = pixels[i * 2]; }
  const segments = planes.map(p => {
    const out = [];
    for (let i = 0; i < p.length; i += 128) { const run = p.subarray(i, i + 128); out.push(run.length - 1, ...run); }
    if (out.length % 2) out.push(0x80);
    return Uint8Array.from(out);
  });
  const header = new DataView(new ArrayBuffer(64));
  header.setUint32(0, 2, true);
  header.setUint32(4, 64, true);
  header.setUint32(8, 64 + segments[0].length, true);
  const fragment = new Uint8Array(64 + segments[0].length + segments[1].length);
  fragment.set(new Uint8Array(header.buffer), 0);
  fragment.set(segments[0], 64);
  fragment.set(segments[1], 64 + segments[0].length);
  return fragment;
}

/** An item of encapsulated pixel data: its tag, its length, its bytes. */
const item = (tag, bytes) => { const h = new DataView(new ArrayBuffer(8)); h.setUint16(0, 0xfffe, true); h.setUint16(2, tag, true); h.setUint32(4, bytes.length, true); return [new Uint8Array(h.buffer), bytes]; };

/** One slice of `n` × `n` values at height `z`, as a file named as a CD names it; `rle` stores it compressed as RLE Lossless. */
export function dicomSlice(z, n, { rle: compressed = false } = {}) {
  const pixels = new Uint8Array(n * n * 2);
  const view = new DataView(pixels.buffer);
  for (let i = 0; i < n * n; i++) view.setInt16(i * 2, ((i + z) % 2000) - 1000, true);
  const els = [
    [0x0002, 0x0010, 'UI', ascii(compressed ? '1.2.840.10008.1.2.5' : '1.2.840.10008.1.2.1')],
    [0x0020, 0x000e, 'UI', ascii('1.2.3.4')], [0x0020, 0x0013, 'IS', ascii(String(z))],
    [0x0020, 0x0032, 'DS', ascii(`0\\0\\${z}`)], [0x0020, 0x0037, 'DS', ascii('1\\0\\0\\0\\1\\0')],
    [0x0028, 0x0002, 'US', u16(1)], [0x0028, 0x0004, 'CS', ascii('MONOCHROME2')], [0x0028, 0x0010, 'US', u16(n)], [0x0028, 0x0011, 'US', u16(n)],
    [0x0028, 0x0100, 'US', u16(16)], [0x0028, 0x0103, 'US', u16(1)],
    [0x0028, 0x1050, 'DS', ascii('0')], [0x0028, 0x1051, 'DS', ascii('2000')], [0x0028, 0x1052, 'DS', ascii('0')], [0x0028, 0x1053, 'DS', ascii('1')],
    ...(compressed ? [] : [[0x7fe0, 0x0010, 'OW', pixels]]),
  ];
  const parts = [new Uint8Array(128), ascii('DICM')];
  for (const [g, e, vr, value] of els) {
    const head = new DataView(new ArrayBuffer(12));
    head.setUint16(0, g, true); head.setUint16(2, e, true); head.setUint8(4, vr.charCodeAt(0)); head.setUint8(5, vr.charCodeAt(1));
    if (LONG.has(vr)) { head.setUint32(8, value.length, true); parts.push(new Uint8Array(head.buffer, 0, 12)); } else { head.setUint16(6, value.length, true); parts.push(new Uint8Array(head.buffer, 0, 8)); }
    parts.push(value);
  }
  if (compressed) {
    // Encapsulated: OB of undefined length, an empty offset table, the one fragment, the end of the items.
    const head = new DataView(new ArrayBuffer(12));
    head.setUint16(0, 0x7fe0, true); head.setUint16(2, 0x0010, true); head.setUint8(4, 'O'.charCodeAt(0)); head.setUint8(5, 'B'.charCodeAt(0)); head.setUint32(8, 0xffffffff, true);
    parts.push(new Uint8Array(head.buffer), ...item(0xe000, new Uint8Array(0)), ...item(0xe000, rle(pixels)), ...item(0xe0dd, new Uint8Array(0)));
  }
  return new File(parts, `IMG${String(z).padStart(4, '0')}.dcm`);
}
