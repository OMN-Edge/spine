import { sodium, toB64 } from './crypto/sodium';
import { STUDY_CHUNK, STUDY_HEAD, chunkRange, openStudyChunk, openStudyHeader } from './crypto/study';
import { PIECE_BYTES, pieceSize } from 'spine-core/kept-files';

/**
 * Taking a large file in (docs/integrations.md, "A large file in a visit"): the device reads the sealed study from Spine a chunk at a time (`Range`),
 * opens each chunk, and hands the file to its own core in pieces of 16 MiB (four chunks), each saved to the vault before the next is read. Nothing holds
 * more than the piece being made and the chunk being opened, however large the file. A reload goes on from the pieces already saved. The whole sealed
 * object is checked against the hash the visit named when it was read in one go; every chunk is authenticated for its place in the file either way.
 */
export interface KeptOffered {
  id: string;
  size: number;
  pieces: number;
  offer: { inbox: string; study: string; key: string; hash: string; chunks: number; sealed: number; delivery?: string };
}

export interface StudyDeps {
  /** The sealed study's size at Spine. */
  sealedSize(): Promise<number>;
  /** Sealed bytes `start` to `end`, both included. */
  range(start: number, end: number): Promise<Uint8Array>;
  /** The person took it in: starts the saving, and says which pieces are in the vault already. */
  accept(): Promise<{ held: number[] }>;
  piece(n: number, bytes: Uint8Array): Promise<void>;
  finish(): Promise<void>;
  /** Removes what was saved (the file did not check). */
  discard(): Promise<void>;
  /** Saved and checked: Spine need keep the sealed bytes no longer. */
  taken(): Promise<void>;
  progress?(done: number, total: number): void;
  /** For a test: the most bytes held at once (the piece being made, the chunk sealed and the chunk opened). */
  held?(bytes: number): void;
}

/** `size`: not the study that was named, or not the size the visit said; `form`: not the format; `key`: does not open; `other`: another study; `chunk`: a chunk that is not whole or does not open in its place; `hash`: the whole is not what was named. */
export class StudyError extends Error {
  constructor(readonly code: 'size' | 'form' | 'key' | 'other' | 'chunk' | 'hash') { super(`the study is not as the visit said (${code})`); }
}

const CHUNKS_PER_PIECE = PIECE_BYTES / STUDY_CHUNK;

export async function takeInStudy(file: KeptOffered, deps: StudyDeps): Promise<void> {
  const { offer } = file;
  const { held } = await deps.accept();
  const have = new Set(held);
  if ((await deps.sealedSize()) !== offer.sealed) throw new StudyError('size');
  const head = await deps.range(0, STUDY_HEAD - 1);
  const opened = await openStudyHeader(head, offer.key, { inbox: offer.inbox, study: offer.study, size: file.size, chunks: offer.chunks, sealed: offer.sealed });
  if (!opened.ok) throw new StudyError(opened.why);
  const s = await sodium();
  // The hash covers the sealed object from its first byte, so it can be checked only when every piece is read in this one go.
  const hashing = have.size === 0 ? s.crypto_generichash_init(null, 32) : null;
  if (hashing) s.crypto_generichash_update(hashing, head);
  for (let p = 0; p < file.pieces; p++) {
    if (have.has(p)) { deps.progress?.(p + 1, file.pieces); continue; }
    const buffer = new Uint8Array(pieceSize(file, p));
    let at = 0;
    for (let c = p * CHUNKS_PER_PIECE; c < Math.min((p + 1) * CHUNKS_PER_PIECE, offer.chunks); c++) {
      const r = chunkRange(c, file.size);
      const sealed = await deps.range(r.start, r.end);
      if (sealed.length !== r.end - r.start + 1) throw new StudyError('chunk');
      if (hashing) s.crypto_generichash_update(hashing, sealed);
      const plain = await openStudyChunk(opened, c, sealed);
      if (!plain) throw new StudyError('chunk');
      deps.held?.(buffer.length + sealed.length + plain.length);
      buffer.set(plain, at);
      at += plain.length;
    }
    if (at !== buffer.length) throw new StudyError('size');
    await deps.piece(p, buffer);
    deps.progress?.(p + 1, file.pieces);
  }
  await deps.finish();
  if (hashing && toB64(s, s.crypto_generichash_final(hashing, 32)) !== offer.hash) {
    await deps.discard();
    throw new StudyError('hash');
  }
  await deps.taken();
}
