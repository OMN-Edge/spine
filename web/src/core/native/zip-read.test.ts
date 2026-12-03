import { describe, it, expect } from 'vitest';
import { zipSync } from 'fflate';
import { BrowserZipReader } from './zip-read';
import { memory } from '../shims/fs';

describe('a zip someone was given', () => {
  it('is refused when two entries share a name: reading one would inflate both, past the limit the first was checked against (S-132)', async () => {
    const zip = Buffer.from(zipSync({ 'a1.pdf': new Uint8Array(10), 'a2.pdf': new Uint8Array(3_000) }));
    memory.put('/data/x.zip', zip);
    expect((await BrowserZipReader.open('/data/x.zip')).entries).toHaveLength(2);
    for (let at = zip.indexOf('a2.pdf'); at >= 0; at = zip.indexOf('a2.pdf', at + 1)) zip.write('a1.pdf', at);
    memory.put('/data/x.zip', zip);
    await expect(BrowserZipReader.open('/data/x.zip')).rejects.toThrow(/one name/);
  });
});
