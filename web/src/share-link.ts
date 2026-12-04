/** What a button that copies or shares a link needs of the browser, so a test can give it one that is not there. */
export interface LinkTools {
  clipboard?: { writeText: (text: string) => Promise<void> };
  share?: (data: { url: string; title?: string; text?: string }) => Promise<void>;
}

/** Puts the link on the clipboard; false where the browser would not (no clipboard, or a refusal), so the page can show the link to be copied by hand. */
export async function copyLink(url: string, tools: LinkTools = navigator): Promise<boolean> {
  if (!tools.clipboard) return false;
  try { await tools.clipboard.writeText(url); return true; } catch { return false; }
}

/** Whether this browser has a sheet to share a link with (a phone's), so "Share" is offered only there. */
export const canShare = (tools: LinkTools = typeof navigator === 'undefined' ? {} : navigator): boolean => typeof tools.share === 'function';

/** Opens the sheet; a person closing it is not a failure. */
export async function shareLink(data: { url: string; title?: string; text?: string }, tools: LinkTools = navigator): Promise<void> {
  if (!tools.share) return;
  try { await tools.share(data); } catch { /* closed without choosing */ }
}

/** What a button that saves a picture needs of the browser, so a test can give it one that is not there. */
export interface PictureTools {
  phone: boolean;
  canShare?: (data: { files: File[] }) => boolean;
  share?: (data: { files: File[] }) => Promise<void>;
  download: (file: File) => void;
}
const browserTools = (): PictureTools => ({
  phone: window.matchMedia?.('(pointer: coarse)').matches ?? false,
  ...(navigator.canShare ? { canShare: d => navigator.canShare(d), share: d => navigator.share(d) } : {}),
  download: file => {
    const href = URL.createObjectURL(file);
    Object.assign(document.createElement('a'), { href, download: file.name }).click();
    setTimeout(() => URL.revokeObjectURL(href), 60_000);
  },
});

/**
 * Saves a picture: on a phone through its own sheet, whose "Save Image" puts it with the photos, where a wallpaper is chosen from (a download goes to
 * the files); elsewhere, or where the sheet will not open, as a download. False where the person closed the sheet.
 */
export async function savePicture(file: File, tools: PictureTools = browserTools()): Promise<boolean> {
  if (tools.phone && tools.share && tools.canShare?.({ files: [file] })) {
    try { await tools.share({ files: [file] }); return true; } catch (err) { if ((err as { name?: string }).name === 'AbortError') return false; }
  }
  tools.download(file);
  return true;
}
