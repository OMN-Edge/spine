import { createHash } from 'crypto';
import { objects } from './objects/index.js';
import type { ByteRange } from './objects/types.js';

/**
 * The ciphertext of the vault's objects, one object each under `vault/<user>/<id>` in the object store (`objects/`: files, or a bucket).
 * The server cannot read them; this module only moves bytes. An id is the client's own and reaches the store as part of a key, so it is
 * held to a safe alphabet before it is used.
 */
export const OBJECT_ID = /^[A-Za-z0-9_-]{8,64}$/;

function keyOf(userId: string, id: string): string {
  if (!OBJECT_ID.test(id)) throw new Error('invalid object id');
  return `vault/${userId}/${id}`;
}

/** What a vault object's row keeps of its sealed bytes: their SHA-256, base64url. */
export const digestOf = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('base64url');

/**
 * Whether the bytes stored for an object are still those its row's digest names: read through once and hashed, held nowhere. Null when the store does
 * not have them. A row without a digest (stored before it was kept) is not checked, and answers true.
 */
export async function storedIntact(userId: string, id: string, digest: string): Promise<boolean | null> {
  if (!digest) return true;
  const opened = await objects().stream(keyOf(userId, id));
  if (!opened) return null;
  const hash = createHash('sha256');
  for await (const chunk of opened.body) hash.update(chunk as Buffer);
  return hash.digest('base64url') === digest;
}

/**
 * The objects this process is writing now. An object's row (with its new digest) is written before its bytes, so until they land the bytes on the
 * disk are the old ones: such an object is being written, not damaged. Another process (the backup, check-vault) waits and looks again instead.
 */
const writing = new Set<string>();
export const beingWritten = (userId: string, id: string): boolean => writing.has(keyOf(userId, id));

/** Thrown when bytes written to the disk did not read back as they were sent, twice: the write fails, and its caller takes it back. */
export class StoredBytesDiffer extends Error {
  constructor() { super('the stored bytes did not read back as they were sent'); this.name = 'StoredBytesDiffer'; }
}

/**
 * Stores an object's bytes. On a disk of the machine's own they are read back and compared once written, and written again once if they differ: a
 * disk can change what it is given without an error, and the sender still has the bytes now, later nobody may (SECURITY.md S-159). A bucket checks
 * what it receives itself.
 */
export async function writeObject(userId: string, id: string, bytes: Buffer): Promise<void> {
  const key = keyOf(userId, id);
  const store = objects();
  writing.add(key);
  try {
    await store.put(key, bytes);
    if (store.kind !== 'filesystem') return;
    const digest = digestOf(bytes);
    if ((await storedIntact(userId, id, digest)) === true) return;
    await store.put(key, bytes);
    if ((await storedIntact(userId, id, digest)) !== true) throw new StoredBytesDiffer();
  } finally { writing.delete(key); }
}

/** How long a process that is not the server waits before it looks again at an object that differs from its digest: a write may be landing. */
export const SETTLE_MS = 10_000;

/**
 * For the backup and check-vault, which do not see the server's writes: whether an object that differed from its digest still does after a while, with
 * the row read again (a write over it brings a new digest). False when it now matches, or was written over or removed meanwhile.
 */
export async function stillDamaged(userId: string, id: string, digest: string, wait = SETTLE_MS, intact: () => Promise<boolean | null> = () => storedIntact(userId, id, digest)): Promise<boolean> {
  await new Promise(resolve => setTimeout(resolve, wait));
  const { getAccountsStore } = await import('spine-core/store/index.js');
  const row = await getAccountsStore().vault.get(userId, id);
  if (!row || row.deleted || row.digest !== digest) return false;
  return (await intact()) === false;
}

export const readObject = (userId: string, id: string): Promise<Buffer | null> => objects().get(keyOf(userId, id));

/** The object as a stream with its size, for a read that does not hold it whole (S-58). */
export const streamObject = (userId: string, id: string, range?: ByteRange) => objects().stream(keyOf(userId, id), range);

export const removeObject = (userId: string, id: string): Promise<void> => objects().remove(keyOf(userId, id));

export const removeAllObjects = (userId: string): Promise<void> => objects().removeAll(`vault/${userId}/`);
