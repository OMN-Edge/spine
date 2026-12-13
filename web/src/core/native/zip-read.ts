import fs from '../shims/fs';
import { Buffer } from 'buffer';
import { unzipSync } from 'fflate';
import { sha256Hex } from 'spine-core/digest';
import { entryName, ZipTooLarge, type ZipEntryInfo, type ZipReader } from 'spine-core/archive/zip-read';

/**
 * The contract of core/src/archive/zip-read.ts (`ZipReader`, and the one `ZipTooLarge` it defines): a zip given to us, entries found by name, nothing extracted to a path the zip chose,
 * and every read capped whatever the zip claims. fflate lists the entries without inflating any, then inflates one at a time.
 */
export class BrowserZipReader implements ZipReader {
  private constructor(private readonly data: Uint8Array, readonly entries: ZipEntryInfo[], private readonly raw: Map<string, string>) {}

  static async open(filePath: string, maxEntries = 20_000): Promise<BrowserZipReader> {
    const data = new Uint8Array(fs.readFileSync(filePath) as Buffer);
    const entries: ZipEntryInfo[] = [];
    // The name shown (`entryName`: fflate gives an unflagged name one character a byte, and a flagged one as UTF-8, which has no character of that range that is not ASCII
    // in a name anyone types) to the one fflate finds the entry by.
    const raw = new Map<string, string>();
    const seen = new Set<string>();
    unzipSync(data, {
      filter: info => {
        if (entries.length >= maxEntries) throw new Error('the zip has too many entries');
        // Read by name, so two of one name would both be inflated, whatever the first says its size is (SECURITY.md S-132).
        if (seen.has(info.name)) throw new Error('the zip has two entries of one name');
        seen.add(info.name);
        const name = entryName(info.name, true);
        if (raw.has(name)) throw new Error('the zip has two entries of one name');
        raw.set(name, info.name);
        entries.push({ name, declaredSize: info.originalSize, isDirectory: name.endsWith('/') });
        return false;
      },
    });
    return new BrowserZipReader(data, entries, raw);
  }

  private bytes(name: string, maxBytes: number): Uint8Array {
    const info = this.entries.find(e => e.name === name);
    const stored = this.raw.get(name);
    if (!info || stored === undefined) throw new Error('no such entry');
    if (info.declaredSize > maxBytes) throw new ZipTooLarge();
    const found = unzipSync(this.data, { filter: f => f.name === stored })[stored];
    if (!found) throw new Error('cannot read the entry');
    if (found.length > maxBytes) throw new ZipTooLarge();
    return found;
  }

  async readBuffer(name: string, maxBytes: number): Promise<Buffer> {
    return Buffer.from(this.bytes(name, maxBytes));
  }

  async extractTo(name: string, destination: string, maxBytes: number): Promise<{ checksum: string; bytes: number }> {
    const bytes = this.bytes(name, maxBytes);
    fs.writeFileSync(destination, bytes);
    return { checksum: sha256Hex(bytes), bytes: bytes.length };
  }

  close(): void {}
}
