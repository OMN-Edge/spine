import { useState } from 'react';

/** How long a saved file's address is kept: Safari reads the file after the click returns, and an address taken back at once (or after a few seconds) cancelled the download there. */
export const REVOKE_AFTER_MS = 60_000;

/**
 * Saves bytes made on the device as a file, the one way every screen does it: a link to them clicked, the link in the page while it is clicked (Firefox
 * ignored a click on one that was not), and the address taken back a minute later, never at once.
 */
export function saveBlob(content: Uint8Array | Blob | string, name: string, type = 'application/octet-stream'): void {
  const blob = content instanceof Blob ? content : new Blob([content as BlobPart], { type });
  const href = URL.createObjectURL(blob);
  const link = Object.assign(document.createElement('a'), { href, download: name });
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(href), REVOKE_AFTER_MS);
}

/**
 * An action that takes a while (making a PDF, an export): busy while it runs, so its button cannot be pressed twice, and failed when it threw, so the
 * screen can say so instead of nothing happening.
 */
export function useBusyAction(action: () => Promise<unknown>): { run: () => void; busy: boolean; failed: boolean } {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const run = () => {
    if (busy) return;
    setBusy(true); setFailed(false);
    void action().catch(() => setFailed(true)).finally(() => setBusy(false));
  };
  return { run, busy, failed };
}
