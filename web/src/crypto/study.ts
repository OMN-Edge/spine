import { MAX_KEPT_BYTES } from 'spine-core/kept-files';
import { sodium, fromB64 } from './sodium.js';

/**
 * A large file in a visit, as the patient's device opens it (docs/integrations.md, "A large file in a visit"; SECURITY.md M-60, M-61). The clinic's
 * app seals it in independent chunks (`SPS2`, the guide's format for any large file: docs/clinic-backbone.md, "Sealing a large record") and the
 * device opens one chunk at a time, so it never holds more than a few: the header, then each chunk with the nonce of its index. Spine's server holds
 * the sealed bytes and reads none of them.
 *
 * The sealed object: `SPS2`, a 16-byte prefix, the header (1,040 bytes), then the chunks of 4 MiB (each 16 bytes longer sealed). The key is
 * `crypto_kdf_derive_from_key(32, 1, "SPINEbig", <the study's key>)`, the study's key being 32 random bytes the envelope carries sealed to the inbox.
 */
export const STUDY_CHUNK = 4 * 1024 * 1024;
/** The sealed bytes before the first chunk: the marker, the prefix and the header. */
export const STUDY_HEAD = 4 + 16 + 1040;
/** A sealed chunk is its bytes and the 16 of the tag. */
export const SEALED_CHUNK = STUDY_CHUNK + 16;
/**
 * The most a study may hold that this device takes in: as much as a kept file may be (`spine-core/kept-files`), a bound of the format and not of the
 * product. How large one may be is the server's setting (`SPINE_INBOX_STUDY_MB`), which refuses a larger one before it is sent.
 */
export const MAX_STUDY_BYTES = MAX_KEPT_BYTES;

/** What the visit's envelope says of a study (docs/integrations.md): where Spine keeps it, and what opens and checks it. `size` is the content's bytes. */
export interface StudyOffered {
  /** The id Spine gave the study when the app started it. */
  id: string;
  /** The inbox it was sent to: a visit names only studies of the inbox it came to. */
  inbox: string;
  name: string;
  type: string;
  size: number;
  chunks: number;
  /** The study's key, 32 bytes, base64url. */
  key: string;
  /** BLAKE2b-256 of the whole sealed object, base64url. */
  hash: string;
}

export interface StudyHeader { v: 2; inbox: string; study: string; name: string; type: string; chunk: number; chunks: number; size: number }

export const chunksOf = (size: number) => Math.ceil(size / STUDY_CHUNK);
/** The sealed object's size for a content of `size` bytes: what the app declares to Spine. */
export const sealedSizeOf = (size: number) => STUDY_HEAD + size + 16 * chunksOf(size);
/** Where sealed chunk `index` starts, in the sealed object. */
export const chunkStart = (index: number) => STUDY_HEAD + index * SEALED_CHUNK;
/** The sealed bytes of chunk `index`, as a `Range` (inclusive), in a study of `size` content bytes. */
export function chunkRange(index: number, size: number): { start: number; end: number } {
  const start = chunkStart(index);
  const own = index === chunksOf(size) - 1 ? size - index * STUDY_CHUNK : STUDY_CHUNK;
  return { start, end: start + own + 16 - 1 };
}

const nonceOf = (s: Awaited<ReturnType<typeof sodium>>, prefix: Uint8Array, last: Uint8Array) => { const n = new Uint8Array(s.crypto_secretbox_NONCEBYTES); n.set(prefix, 0); n.set(last, 16); return n; };
const indexBytes = (index: number) => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, BigInt(index), false); return b; };

export type OpenedHeader = { ok: true; header: StudyHeader; prefix: Uint8Array; key: Uint8Array } | { ok: false; why: 'form' | 'key' | 'other' | 'size' };

/**
 * The first 1,060 sealed bytes, opened and checked against what the visit said: this is the study that was named (its inbox and id), of the size and
 * chunks the visit said, and the sealed object is exactly as long as those make it.
 */
export async function openStudyHeader(head: Uint8Array, studyKey: string, expect: { inbox: string; study: string; size: number; chunks: number; sealed: number }): Promise<OpenedHeader> {
  const s = await sodium();
  if (head.length < STUDY_HEAD || head[0] !== 0x53 || head[1] !== 0x50 || head[2] !== 0x53 || head[3] !== 0x32) return { ok: false, why: 'form' };
  let key: Uint8Array;
  try { key = s.crypto_kdf_derive_from_key(32, 1, 'SPINEbig', fromB64(s, studyKey)); } catch { return { ok: false, why: 'key' }; }
  const prefix = head.slice(4, 20);
  let header: StudyHeader;
  try {
    const plain = s.crypto_secretbox_open_easy(head.slice(20, STUDY_HEAD), nonceOf(s, prefix, new Uint8Array(8).fill(0xff)), key);
    header = JSON.parse(s.to_string(plain).trimEnd()) as StudyHeader;
  } catch { return { ok: false, why: 'key' }; }
  if (header?.v !== 2 || header.chunk !== STUDY_CHUNK || !Number.isSafeInteger(header.size) || header.size < 1 || header.size > MAX_STUDY_BYTES || header.chunks !== chunksOf(header.size)
    || typeof header.name !== 'string' || typeof header.type !== 'string') return { ok: false, why: 'form' };
  if (header.inbox !== expect.inbox || header.study !== expect.study) return { ok: false, why: 'other' };
  if (header.size !== expect.size || header.chunks !== expect.chunks || sealedSizeOf(header.size) !== expect.sealed) return { ok: false, why: 'size' };
  return { ok: true, header, prefix, key };
}

/** Chunk `index` opened with the nonce of that index of this study: a chunk moved, repeated or taken from another study does not open. Null when it does not. */
export async function openStudyChunk(opened: Extract<OpenedHeader, { ok: true }>, index: number, sealed: Uint8Array): Promise<Uint8Array | null> {
  const s = await sodium();
  try { return s.crypto_secretbox_open_easy(sealed, nonceOf(s, opened.prefix, indexBytes(index)), opened.key); } catch { return null; }
}
