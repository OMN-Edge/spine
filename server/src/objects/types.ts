import type { Readable } from 'node:stream';

/**
 * Where the sealed bytes live: the vault's objects and the copies a share is made of. The server cannot read them (SECURITY.md **M-34**,
 * **M-36**); a store only moves bytes under keys the server builds from ids it has already checked (`vault-files.ts`, `shared-files.ts`).
 * The database holds who owns what, and sizes; this holds the ciphertext. A host that has no disk of its own (Cloud Run) uses a bucket;
 * a machine with a disk uses files. Everything is async because a bucket is.
 *
 * A key is slash-separated segments of `A-Za-z0-9_-` and a dot, never empty and never `..`; a store refuses any other, so a key that was not
 * checked cannot reach outside its root.
 */
/**
 * How a store takes one large object in pieces, resumably (docs/clinic-backbone.md, "Large records"): the client sends `Content-Range` pieces and
 * resumes from what the store says it holds. A bucket takes them itself at an address it makes for that one object (`direct`); a disk has Spine
 * take them (`pieces`), into a file beside the object's place that is moved into it when whole, so a reader never sees half an object.
 */
export type Resumable =
  | {
    kind: 'direct';
    /** Starts the store's own session for the object at `key`, `size` bytes, for a browser of `origin` (null for a server): its address, which is the capability. */
    start(key: string, size: number, origin: string | null): Promise<string>;
    /** How many bytes the session holds (`size` once it is whole), or null when the store no longer has it. */
    received(session: string, size: number): Promise<number | null>;
    /** Ends a session that will not be finished; one already gone is not an error. */
    cancel(session: string): Promise<void>;
  }
  | {
    kind: 'pieces';
    /** How many bytes of the object at `key` have come so far. */
    received(key: string): Promise<number>;
    /**
     * Adds `body` after what has come, leaving out its first `skip` bytes (held already): exactly `length` bytes are added, or none. Refused unless
     * what has come is `offset`. A body that errors, is cut off or sends nothing for a while settles it as refused. Answers how many bytes there are now.
     */
    append(key: string, offset: number, body: Readable, length: number, skip?: number): Promise<number>;
    /** Puts the pieces in the object's place: from now on it reads as any object. */
    complete(key: string): Promise<void>;
    /** Removes pieces that will not be finished; none is not an error. */
    cancel(key: string): Promise<void>;
    /** The keys, under `prefix`, that have pieces on their way and are not complete: `list` leaves them out, so nothing else finds them. */
    staged(prefix: string): Promise<string[]>;
  };

export interface ObjectStore {
  readonly kind: string;
  /** Large objects in pieces (above); every store has it. */
  readonly resumable: Resumable;
  /** Stores the bytes under the key, replacing any; a reader sees the old bytes or the new, never half. */
  put(key: string, bytes: Buffer): Promise<void>;
  /** The bytes, or null when there are none. A failure to reach the store throws: it is not "no such object". */
  get(key: string): Promise<Buffer | null>;
  /**
   * The object as a stream with its size, so that a read does not hold it whole in memory (SECURITY.md S-58); null when there is none. The caller
   * reads it to the end or destroys it. With `range`, only those bytes, and `span` says which (inclusive); without `span` the store sent the whole
   * object (a bucket may ignore a range). `size` is always the whole object's. A range that starts past the end throws `RangeNotSatisfiable`.
   */
  stream(key: string, range?: ByteRange): Promise<Streamed | null>;
  /** How many bytes the object holds, without reading it (a file's size, a bucket object's metadata); null when there is none. */
  size(key: string): Promise<number | null>;
  /** Removes one object; none to remove is not an error. */
  remove(key: string): Promise<void>;
  /** The keys that start with the prefix (`dir/`, or `dir/name-` for the names in a directory that begin so), in no order. */
  list(prefix: string): Promise<string[]>;
  /** Removes everything under a prefix that ends in `/`. */
  removeAll(prefix: string): Promise<void>;
}

/** One span of bytes asked for (an HTTP `Range`): `start` to `end` inclusive, or to the last byte without `end`; or the last `suffix` bytes. */
export type ByteRange = { start: number; end?: number } | { suffix: number };
/** An object read: its bytes, the whole object's size, and which bytes these are when only some were asked for. */
export interface Streamed { body: Readable; size: number; span?: { start: number; end: number } }
/** A range no byte of the object is in: answered `416` with the object's size. */
export class RangeNotSatisfiable extends Error {
  constructor(readonly size: number) { super('the range asked for is past the end of the object'); this.name = 'RangeNotSatisfiable'; }
}
/** Which bytes of an object of `size` a range names, inclusive; null when none (a start past the end, or an empty object). */
export function spanOf(range: ByteRange, size: number): { start: number; end: number } | null {
  if (size <= 0) return null;
  if ('suffix' in range) return range.suffix <= 0 ? null : { start: Math.max(0, size - range.suffix), end: size - 1 };
  if (range.start >= size) return null;
  return { start: range.start, end: Math.min(range.end ?? size - 1, size - 1) };
}

export const KEY = /^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*(\/[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*)*$/;

export function checkKey(key: string): string {
  if (!KEY.test(key)) throw new Error('invalid object key');
  return key;
}

/** A prefix is a key, a `dir/`, or the start of a name in a directory. */
export function checkPrefix(prefix: string): string {
  if (!/^[A-Za-z0-9_./-]+$/.test(prefix) || prefix.split('/').some(part => part === '..' || part === '.')) throw new Error('invalid object prefix');
  return prefix;
}

export class ObjectsConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ObjectsConfigError';
  }
}
