import { describe, expect, it } from 'vitest';
import { downloadKept, GATHERED_MAX, TooLargeToGather, type DownloadEnv } from './kept-download';

/**
 * Saving a kept file (docs/integrations.md, "A large file in a visit"): through the save dialog a piece at a time where the browser has one, gathered into
 * one download where it has none and the file is small enough, and said plainly where it is not. Invented bytes.
 */
const file = (size: number, pieces: number) => ({ name: 'cbct-exemplu.zip', type: 'application/zip', size, pieces });
const read = (log: number[]) => async (n: number) => { log.push(n); return new Uint8Array([n, n + 1]); };

describe('downloading a kept file', () => {
  it('writes each piece to the file the person chose as it is read, holding none after', async () => {
    const written: number[][] = [];
    const log: number[] = [];
    const closed: string[] = [];
    const env: DownloadEnv = {
      picker: async options => { closed.push(`asked ${options.suggestedName}`); return { createWritable: async () => ({ write: async b => { written.push([...b]); }, close: async () => { closed.push('closed'); } }) }; },
      gathered: () => { throw new Error('gathered where a dialog could save'); },
    };
    await downloadKept(file(3 * 16 * 1024 * 1024, 3), read(log), env);
    expect(log).toEqual([0, 1, 2]);
    expect(written).toEqual([[0, 1], [1, 2], [2, 3]]);
    expect(closed).toEqual(['asked cbct-exemplu.zip', 'closed']);
  });

  it('gives up a write that failed part way, rather than leave a file that looks whole', async () => {
    const calls: string[] = [];
    const env: DownloadEnv = {
      picker: async () => ({ createWritable: async () => ({ write: async () => { throw new Error('the disk is full'); }, close: async () => { calls.push('closed'); }, abort: async () => { calls.push('aborted'); } }) }),
      gathered: () => undefined,
    };
    await expect(downloadKept(file(100, 1), read([]), env)).rejects.toThrow('disk is full');
    expect(calls).toEqual(['aborted']);
  });

  it('gathers the pieces into one download where the browser has no save dialog and the file is moderate', async () => {
    const got: { parts: number; name: string; type: string }[] = [];
    const env: DownloadEnv = { gathered: (parts, name, type) => got.push({ parts: parts.length, name, type }) };
    await downloadKept(file(GATHERED_MAX, 16), read([]), env);
    expect(got).toEqual([{ parts: 16, name: 'cbct-exemplu.zip', type: 'application/zip' }]);
  });

  it('says so, and reads nothing, where it would have to hold a file too large for the browser', async () => {
    const log: number[] = [];
    const env: DownloadEnv = { gathered: () => { throw new Error('should not gather'); } };
    await expect(downloadKept(file(GATHERED_MAX + 1, 17), read(log), env)).rejects.toBeInstanceOf(TooLargeToGather);
    expect(log).toEqual([]);
  });
});
