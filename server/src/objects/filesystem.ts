import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { checkKey, checkPrefix, RangeNotSatisfiable, spanOf, type ObjectStore } from './types.js';

/** Where the pieces of a large object wait, beside its place: never listed, never read as the object. */
const PIECES = '.upload';

/**
 * Objects as files under a directory (`<data>/` for the server): the adapter for a machine with a disk, such as the Pi. A write goes to a
 * file beside and is renamed over, so a reader never sees half an object and a failed write leaves the old one. The directory is given as a
 * function because the data directory is decided when the process starts, not when this is made.
 */
/** Kept on disk before it is called kept: the file's bytes, then the directory's entry for it, so a power cut cannot leave an empty object in its place. */
function durable(file: string): void {
  const fd = fs.openSync(file, 'r');
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
function durableEntry(dir: string): void {
  // A directory cannot be opened to sync on every platform (Windows); where it cannot, the file's own sync is what there is.
  let fd: number;
  try { fd = fs.openSync(dir, 'r'); } catch { return; }
  try { fs.fsyncSync(fd); } catch { /* not supported for a directory here */ } finally { fs.closeSync(fd); }
}

export function createFilesystemObjects(root: () => string, options: { pieceIdleMs?: number } = {}): ObjectStore {
  /** How long a piece may send nothing before it is given up: a client gone quiet must not hold the upload's turn. */
  const idleMs = options.pieceIdleMs ?? 60_000;
  const inside = (relative: string): string => {
    const base = path.resolve(root());
    const full = path.resolve(base, relative);
    if (full !== base && !full.startsWith(base + path.sep)) throw new Error('invalid object key');
    return full;
  };

  const staged = (key: string) => `${inside(checkKey(key))}${PIECES}`;
  const sizeOf = (file: string): number => {
    try { return fs.statSync(file).size; } catch (err) { if ((err as NodeJS.ErrnoException).code === 'ENOENT') return 0; throw err; }
  };

  return {
    kind: 'filesystem',

    resumable: {
      kind: 'pieces',
      async received(key) { return sizeOf(staged(key)); },
      async append(key, offset, body, length, skip = 0) {
        const file = staged(key);
        if (sizeOf(file) !== offset) throw new Error('a piece must follow what has come');
        fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
        let skipped = 0;
        let seen = 0;
        let idle: NodeJS.Timeout | null = null;
        // The bytes held already left out, then exactly `length` bytes: a body longer than it said is refused before its extra bytes are written.
        const counted = new Transform({
          transform(chunk: Buffer, _enc, done) {
            if (idle) idle.refresh();
            const left = Math.max(0, Math.min(chunk.length, skip - skipped));
            skipped += left;
            const rest = left === chunk.length ? null : chunk.subarray(left);
            if (!rest) return done();
            seen += rest.length;
            if (seen > length) return done(new Error('the piece is longer than it said'));
            done(null, rest);
          },
        });
        // One pipeline from the request to the file: a request cut off, or quiet too long, ends it with an error, never leaves it waiting.
        idle = setTimeout(() => counted.destroy(new Error('the piece sent nothing for too long')), idleMs);
        // What was written of a piece that failed is taken back, so the next try starts where the last whole piece ended.
        const takeBack = () => { try { fs.truncateSync(file, offset); } catch (err) { if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err; } };
        try {
          await pipeline(body, counted, fs.createWriteStream(file, { flags: 'a', mode: 0o600 }));
        } catch (err) {
          takeBack();
          throw err;
        } finally {
          clearTimeout(idle);
        }
        if (seen !== length) {
          takeBack();
          throw new Error('the piece is shorter than it said');
        }
        return offset + length;
      },
      async complete(key) {
        const target = inside(checkKey(key));
        durable(staged(key));
        fs.renameSync(staged(key), target);
        durableEntry(path.dirname(target));
      },
      async cancel(key) { fs.rmSync(staged(key), { force: true }); },
      async staged(prefix) {
        checkPrefix(prefix);
        const found: string[] = [];
        const walk = (relative: string) => {
          let entries: fs.Dirent[];
          try { entries = fs.readdirSync(inside(relative), { withFileTypes: true }); } catch { return; }
          for (const entry of entries) {
            const child = relative ? `${relative}/${entry.name}` : entry.name;
            if (entry.isDirectory()) walk(child);
            else if (entry.name.endsWith(PIECES) && child.startsWith(prefix)) found.push(child.slice(0, -PIECES.length));
          }
        };
        walk(prefix.slice(0, prefix.lastIndexOf('/') + 1).replace(/\/$/, ''));
        return found;
      },
    },

    async put(key, bytes) {
      const target = inside(checkKey(key));
      // Asked for, not left to the umask: a sealed object is for the server's user alone (SECURITY.md S-61).
      fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
      const staged = `${target}.${randomUUID()}.part`;
      fs.writeFileSync(staged, bytes, { mode: 0o600 });
      durable(staged);
      fs.renameSync(staged, target);
      durableEntry(path.dirname(target));
    },

    async get(key) {
      try {
        return fs.readFileSync(inside(checkKey(key)));
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT' || (err as NodeJS.ErrnoException).code === 'EISDIR') return null;
        throw err;
      }
    },

    async stream(key, range) {
      const file = inside(checkKey(key));
      let size: number;
      try {
        const stat = fs.statSync(file);
        if (!stat.isFile()) return null;
        size = stat.size;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw err;
      }
      if (!range) return { body: fs.createReadStream(file), size };
      const span = spanOf(range, size);
      if (!span) throw new RangeNotSatisfiable(size);
      return { body: fs.createReadStream(file, { start: span.start, end: span.end }), size, span };
    },

    async size(key) {
      try {
        const stat = fs.statSync(inside(checkKey(key)));
        return stat.isFile() ? stat.size : null;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw err;
      }
    },

    async remove(key) {
      fs.rmSync(inside(checkKey(key)), { force: true });
    },

    async list(prefix) {
      checkPrefix(prefix);
      const found: string[] = [];
      const walk = (relative: string) => {
        let entries: fs.Dirent[];
        try { entries = fs.readdirSync(inside(relative), { withFileTypes: true }); } catch { return; }
        for (const entry of entries) {
          const child = relative ? `${relative}/${entry.name}` : entry.name;
          if (entry.isDirectory()) walk(child);
          else if (!entry.name.endsWith('.part') && !entry.name.endsWith(PIECES) && child.startsWith(prefix)) found.push(child);
        }
      };
      walk(prefix.slice(0, prefix.lastIndexOf('/') + 1).replace(/\/$/, ''));
      return found;
    },

    async removeAll(prefix) {
      if (!prefix.endsWith('/')) throw new Error('invalid object prefix');
      fs.rmSync(inside(checkPrefix(prefix).replace(/\/$/, '')), { recursive: true, force: true });
    },
  };
}
