import { describe, expect, it } from 'vitest';
import { sodium, toB64 } from './crypto/sodium';
import { SEALED_CHUNK, STUDY_HEAD, sealedSizeOf } from './crypto/study';
import { StudyError, takeInStudy, type KeptOffered, type StudyDeps } from './study-take';
import { INBOX, STUDY, sealStudy } from './testing/study-seal';
import { PIECE_BYTES } from 'spine-core/kept-files';

/**
 * The patient's device taking in a large file a clinic sent (docs/integrations.md, "A large file in a visit"), played with a study sealed as the guide
 * says an app seals one: a chunk at a time, no more held than the piece being made and a chunk or two, a reload going on from the pieces in the vault, and
 * anything that is not what the visit named refused before it is kept. Invented bytes and names.
 */

/** A fake Spine and a fake core under the device: the sealed bytes by range, the pieces the core is handed. */
function deps(sealed: Uint8Array, over: Partial<StudyDeps> & { heldPieces?: number[]; peak?: { max: number } } = {}) {
  const calls = { ranges: [] as Array<[number, number]>, pieces: new Map<number, Uint8Array>(), finished: 0, discarded: 0, taken: 0 };
  const d: StudyDeps = {
    sealedSize: async () => sealed.length,
    range: async (start, end) => { calls.ranges.push([start, end]); return sealed.slice(start, end + 1); },
    accept: async () => ({ held: over.heldPieces ?? [] }),
    piece: async (n, bytes) => { calls.pieces.set(n, bytes.slice()); },
    finish: async () => { calls.finished++; },
    discard: async () => { calls.discarded++; },
    taken: async () => { calls.taken++; },
    held: bytes => { if (over.peak) over.peak.max = Math.max(over.peak.max, bytes); },
    ...over,
  };
  return { d, calls };
}

const file = (content: Uint8Array, made: { key: string; hash: string; chunks: number }, over: Partial<KeptOffered['offer']> = {}): KeptOffered => ({
  id: STUDY, size: content.length, pieces: Math.ceil(content.length / PIECE_BYTES),
  offer: { inbox: INBOX, study: STUDY, key: made.key, hash: made.hash, chunks: made.chunks, sealed: sealedSizeOf(content.length), ...over },
});

// Twenty megabytes and a bit: five chunks, in two pieces (sixteen, then the rest).
/** Compared as bytes, not by the matcher: it would walk twenty million elements. */
const same = (a: Uint8Array, b: Uint8Array) => Buffer.from(a.buffer, a.byteOffset, a.byteLength).equals(Buffer.from(b.buffer, b.byteOffset, b.byteLength));
const content = new Uint8Array(20 * 1024 * 1024 + 4321).map((_, i) => (i * 31 + (i >> 8)) & 0xff);

describe('taking in a large file', () => {
  it('opens it a chunk at a time into pieces of sixteen megabytes, holds no more than a piece and a chunk or two, and has Spine let it go', async () => {
    const made = await sealStudy(content);
    const peak = { max: 0 };
    const { d, calls } = deps(made.sealed, { peak });
    await takeInStudy(file(content, made), d);
    expect([...calls.pieces.keys()]).toEqual([0, 1]);
    const joined = new Uint8Array(content.length);
    joined.set(calls.pieces.get(0)!, 0);
    joined.set(calls.pieces.get(1)!, PIECE_BYTES);
    expect(same(joined, content)).toBe(true);
    expect(calls.pieces.get(0)!.length).toBe(PIECE_BYTES);
    expect([calls.finished, calls.taken, calls.discarded]).toEqual([1, 1, 0]);
    // The header, then each chunk on its own: never the whole object.
    expect(calls.ranges[0]).toEqual([0, STUDY_HEAD - 1]);
    expect(Math.max(...calls.ranges.map(([a, b]) => b - a + 1))).toBeLessThanOrEqual(SEALED_CHUNK);
    expect(peak.max).toBeLessThanOrEqual(PIECE_BYTES + 2 * SEALED_CHUNK);
  });

  it('goes on from the pieces already in the vault after a reload, and reads none of those again', async () => {
    const made = await sealStudy(content);
    const { d, calls } = deps(made.sealed, { heldPieces: [0] });
    await takeInStudy(file(content, made), d);
    expect([...calls.pieces.keys()]).toEqual([1]);
    expect(calls.ranges.every(([a]) => a === 0 || a >= STUDY_HEAD + 4 * SEALED_CHUNK)).toBe(true);
    expect([calls.finished, calls.taken]).toEqual([1, 1]);
    expect(same(calls.pieces.get(1)!, content.subarray(PIECE_BYTES))).toBe(true);
  });

  it('refuses a chunk that was changed, or moved to another place, before anything is kept as whole', async () => {
    const made = await sealStudy(content);
    const changed = made.sealed.slice();
    changed[STUDY_HEAD + SEALED_CHUNK + 100] ^= 1;
    const a = deps(changed);
    await expect(takeInStudy(file(content, made), a.d)).rejects.toMatchObject({ code: 'chunk' });
    expect([a.calls.finished, a.calls.taken]).toEqual([0, 0]);
    // Chunks 1 and 2 swapped: each is a sealed chunk, but not of its place.
    const swapped = made.sealed.slice();
    swapped.set(made.sealed.subarray(STUDY_HEAD + SEALED_CHUNK, STUDY_HEAD + 2 * SEALED_CHUNK), STUDY_HEAD + 2 * SEALED_CHUNK);
    swapped.set(made.sealed.subarray(STUDY_HEAD + 2 * SEALED_CHUNK, STUDY_HEAD + 3 * SEALED_CHUNK), STUDY_HEAD + SEALED_CHUNK);
    const b = deps(swapped);
    await expect(takeInStudy(file(content, made), b.d)).rejects.toBeInstanceOf(StudyError);
    expect(b.calls.taken).toBe(0);
  });

  it('refuses a whole that is not the one the visit named: its hash, its size, its study, its key', async () => {
    const made = await sealStudy(content);
    // A hash that is another's: every chunk opens, the whole is not what was named, and what was saved is removed.
    const a = deps(made.sealed);
    await expect(takeInStudy(file(content, made, { hash: 'h'.repeat(43) }), a.d)).rejects.toMatchObject({ code: 'hash' });
    expect([a.calls.finished, a.calls.discarded, a.calls.taken]).toEqual([1, 1, 0]);
    // Another size at Spine than the visit said.
    const b = deps(made.sealed, { sealedSize: async () => made.sealed.length + 16 });
    await expect(takeInStudy(file(content, made), b.d)).rejects.toMatchObject({ code: 'size' });
    expect(b.calls.pieces.size).toBe(0);
    // The study of another inbox, or another study of this one, sealed with the same key.
    const s = await sodium();
    const key = s.randombytes_buf(32);
    for (const over of [{ inbox: 'inbox-of-radu-00000001' }, { study: 'study-another-00000001' }]) {
      const other = await sealStudy(content, { ...over, key });
      const c = deps(other.sealed);
      await expect(takeInStudy(file(content, other), c.d)).rejects.toMatchObject({ code: 'other' });
      expect(c.calls.pieces.size).toBe(0);
    }
    // A key that does not open it.
    const d = deps(made.sealed);
    await expect(takeInStudy(file(content, made, { key: toB64(s, s.randombytes_buf(32)) }), d.d)).rejects.toMatchObject({ code: 'key' });
    // Not in the format at all.
    const e = deps(new Uint8Array(made.sealed.length));
    await expect(takeInStudy(file(content, made), e.d)).rejects.toMatchObject({ code: 'form' });
  });

  it('does not check the whole’s hash when it goes on after a reload, and still opens every chunk it reads', async () => {
    const made = await sealStudy(content);
    const { d, calls } = deps(made.sealed, { heldPieces: [0] });
    await takeInStudy(file(content, made, { hash: 'h'.repeat(43) }), d);
    expect([calls.finished, calls.discarded, calls.taken]).toEqual([1, 0, 1]);
  });
});
