import { isSeries, openScan, type ScanSource } from '@omn-edge/scan-kit';
import { api } from './api';
import type { KeptFileView } from './api/records';
import { PIECE_BYTES } from 'spine-core/kept-files';

/**
 * A scan a clinic sent, looked at on the device (docs/integrations.md, "A large file in a visit"): one kept in scan-kit's packed form (`application/vnd.scan-kit.dicom-series`,
 * what a clinic's app that uses scan-kit sends), opened a slice at a time. The kept file is in pieces of 16 MiB, each a vault file; only the pieces that hold what is asked
 * are read and opened, and the last few are kept, so a scan of any size opens without being read whole. Nothing leaves the device and nothing reads it but the viewer.
 */
export const canOpen = (f: Pick<KeptFileView, 'type' | 'state'>) => f.state === 'ready' && isSeries(f.type);

/** How many opened pieces are kept (16 MiB each): the one a slice is in and its neighbours, never the whole file. */
export const KEEP_PIECES = 3;

/**
 * Bytes `from` to `to` (not included) of a file kept in pieces of `pieceBytes`, read through `readPiece`: only the pieces they lie in, each read once while it is kept, a
 * piece that failed read again when asked again.
 */
export function pieceReader(size: number, readPiece: (n: number) => Promise<Uint8Array>, pieceBytes = PIECE_BYTES, keep = KEEP_PIECES) {
  const kept = new Map<number, Promise<Uint8Array>>();
  const piece = (n: number) => {
    const had = kept.get(n);
    if (had) { kept.delete(n); kept.set(n, had); return had; }
    const p = readPiece(n);
    // A failed read is not kept (and a late failure never takes out a newer read of the same piece).
    p.catch(() => { if (kept.get(n) === p) kept.delete(n); });
    kept.set(n, p);
    while (kept.size > keep) kept.delete(kept.keys().next().value!);
    return p;
  };
  return async (from: number, to: number): Promise<Uint8Array> => {
    if (from < 0 || to > size || from > to) throw new RangeError(`bytes ${from} to ${to} are not in a file of ${size}`);
    const out = new Uint8Array(to - from);
    if (to === from) return out;
    const first = Math.floor(from / pieceBytes), last = Math.floor((to - 1) / pieceBytes);
    const parts = await Promise.all(Array.from({ length: last - first + 1 }, (_, k) => piece(first + k)));
    parts.forEach((bytes, k) => {
      const at = (first + k) * pieceBytes;
      const a = Math.max(from, at), b = Math.min(to, at + bytes.length);
      if (b > a) out.set(bytes.subarray(a - at, b - at), a - from);
    });
    return out;
  };
}

/** The scan, ready for the viewer; null when it is not a scan the viewer opens, 'too_large' for one kept whole (an older form) too large to open here. */
export async function openKeptScan(f: Pick<KeptFileView, 'id' | 'size'>, readPiece = (n: number) => api.keptFiles.readPiece(f.id, n), pieceBytes = PIECE_BYTES): Promise<ScanSource | 'too_large' | null> {
  return openScan({ size: f.size, read: pieceReader(f.size, readPiece, pieceBytes) });
}

/**
 * The scan open in the viewer, held by the file's id until the viewer closes (`closeKeptScan`): the list of kept files is read again whenever any of them changes (a piece
 * saved, one removed), and each reading gives the viewer a new copy of the file's row. Opened again each time, the scan would go back to its middle image and read its pieces
 * again; held here, the same row gives the same scan. One that failed to open is not held, so opening it again tries again.
 */
const opened = new Map<string, Promise<ScanSource | 'too_large' | null>>();
export function keptScanFor(f: Pick<KeptFileView, 'id' | 'size'>, open = openKeptScan): Promise<ScanSource | 'too_large' | null> {
  const had = opened.get(f.id);
  if (had) return had;
  const p = open(f);
  opened.set(f.id, p);
  p.then(s => { if (!s || s === 'too_large') opened.delete(f.id); }, () => { if (opened.get(f.id) === p) opened.delete(f.id); });
  return p;
}
/** The viewer closed: the scan and the pieces it kept are let go. */
export const closeKeptScan = (id: string) => { opened.delete(id); };

