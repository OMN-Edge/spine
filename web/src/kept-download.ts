/**
 * Saving a kept file to the person's computer (docs/integrations.md, "A large file in a visit"): its pieces are read back one at a time from the core and
 * written as they come, so the page holds one piece, never the file. Where the browser can write a file as a stream (the save dialog of Chrome and Edge)
 * it does; elsewhere the pieces are gathered into one download, which only a file of moderate size is, since a browser holds those in memory. A larger
 * one is not tried: it says so, and where it can be saved. Safari is not known to take a file of any size this way: it is untested (docs/integrations.md).
 */
/** The largest a file may be to be gathered into a download where the browser cannot write a stream. */
export const GATHERED_MAX = 256 * 1024 * 1024;

export class TooLargeToGather extends Error {
  constructor() { super('this browser cannot save a file this large without holding it: use Chrome or Edge on a computer'); }
}

interface SaveHandle { createWritable(): Promise<{ write(bytes: Uint8Array): Promise<void>; close(): Promise<void>; abort?(): Promise<void> }> }
export interface DownloadEnv {
  picker?: (options: { suggestedName: string }) => Promise<SaveHandle>;
  /** Hands the gathered pieces to the browser as a download. */
  gathered(parts: Uint8Array[], name: string, type: string): void;
}

export const browserEnv = (): DownloadEnv => ({
  picker: (window as unknown as { showSaveFilePicker?: DownloadEnv['picker'] }).showSaveFilePicker?.bind(window),
  gathered(parts, name, type) {
    const url = URL.createObjectURL(new Blob(parts as BlobPart[], { type: type || 'application/octet-stream' }));
    const a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  },
});

/** Reads every piece in order and saves them: written one at a time through the save dialog where there is one, else gathered if the file is small enough. */
export async function downloadKept(file: { name: string; type: string; size: number; pieces: number }, read: (n: number) => Promise<Uint8Array>, env: DownloadEnv = browserEnv()): Promise<void> {
  if (env.picker) {
    // Asked before the first piece, as a browser allows it only in answer to the person's press.
    const handle = await env.picker({ suggestedName: file.name });
    const out = await handle.createWritable();
    try {
      for (let n = 0; n < file.pieces; n++) await out.write(await read(n));
      await out.close();
    } catch (err) {
      await out.abort?.().catch(() => undefined);
      throw err;
    }
    return;
  }
  if (file.size > GATHERED_MAX) throw new TooLargeToGather();
  const parts: Uint8Array[] = [];
  for (let n = 0; n < file.pieces; n++) parts.push(await read(n));
  env.gathered(parts, file.name, file.type);
}
