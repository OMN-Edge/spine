// DICOM slices made at run time from nothing, for the checks and tests of a scan a clinic sent: invented values, never a real scan. Explicit VR, little endian,
// uncompressed: the form scan-kit draws. Used by check:clinic-app and by web/src/kept-scan.test.ts (dicom.d.mts gives its types).
const ascii = s => new TextEncoder().encode(s.length % 2 ? `${s} ` : s);
const u16 = v => { const b = new Uint8Array(2); new DataView(b.buffer).setUint16(0, v, true); return b; };
const LONG = new Set(['OB', 'OW']);

/** One slice of `n` × `n` values at height `z`, as a file named as a CD names it. */
export function dicomSlice(z, n) {
  const pixels = new Uint8Array(n * n * 2);
  const view = new DataView(pixels.buffer);
  for (let i = 0; i < n * n; i++) view.setInt16(i * 2, ((i + z) % 2000) - 1000, true);
  const els = [
    [0x0002, 0x0010, 'UI', ascii('1.2.840.10008.1.2.1')],
    [0x0020, 0x000e, 'UI', ascii('1.2.3.4')], [0x0020, 0x0013, 'IS', ascii(String(z))],
    [0x0020, 0x0032, 'DS', ascii(`0\\0\\${z}`)], [0x0020, 0x0037, 'DS', ascii('1\\0\\0\\0\\1\\0')],
    [0x0028, 0x0002, 'US', u16(1)], [0x0028, 0x0004, 'CS', ascii('MONOCHROME2')], [0x0028, 0x0010, 'US', u16(n)], [0x0028, 0x0011, 'US', u16(n)],
    [0x0028, 0x0100, 'US', u16(16)], [0x0028, 0x0103, 'US', u16(1)],
    [0x0028, 0x1050, 'DS', ascii('0')], [0x0028, 0x1051, 'DS', ascii('2000')], [0x0028, 0x1052, 'DS', ascii('0')], [0x0028, 0x1053, 'DS', ascii('1')],
    [0x7fe0, 0x0010, 'OW', pixels],
  ];
  const parts = [new Uint8Array(128), ascii('DICM')];
  for (const [g, e, vr, value] of els) {
    const head = new DataView(new ArrayBuffer(12));
    head.setUint16(0, g, true); head.setUint16(2, e, true); head.setUint8(4, vr.charCodeAt(0)); head.setUint8(5, vr.charCodeAt(1));
    if (LONG.has(vr)) { head.setUint32(8, value.length, true); parts.push(new Uint8Array(head.buffer, 0, 12)); } else { head.setUint16(6, value.length, true); parts.push(new Uint8Array(head.buffer, 0, 8)); }
    parts.push(value);
  }
  return new File(parts, `IMG${String(z).padStart(4, '0')}.dcm`);
}
