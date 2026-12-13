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

  it('reads a name a Mac wrote as UTF-8 without the flag that says so, and gives it in composed form', async () => {
    const name = 'Adeverință școală.pdf';
    const bytes = Buffer.from(name.normalize('NFD'), 'utf8');
    const placeholder = 'x'.repeat(bytes.length);
    const zip = Buffer.from(zipSync({ [placeholder]: new Uint8Array([1, 2, 3]) }));
    for (let at = zip.indexOf(placeholder); at >= 0; at = zip.indexOf(placeholder, at + 1)) bytes.copy(zip, at);
    memory.put('/data/mac.zip', zip);
    const reader = await BrowserZipReader.open('/data/mac.zip');
    expect(reader.entries.map(e => e.name)).toEqual([name.normalize('NFC')]);
    expect([...(await reader.readBuffer(name.normalize('NFC'), 10))]).toEqual([1, 2, 3]);
  });

  it('keeps a name written with the UTF-8 flag as it is, an accented Latin letter too', async () => {
    const zip = Buffer.from(zipSync({ 'caf\u00e9.pdf': new Uint8Array(1) }));
    memory.put('/data/latin.zip', zip);
    expect((await BrowserZipReader.open('/data/latin.zip')).entries.map(e => e.name)).toEqual(['caf\u00e9.pdf']);
  });
});
