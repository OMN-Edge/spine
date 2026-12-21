/**
 * A link being made or sent again: its pages are sealed on this device and sent before it is ready, which can take a moment, longer on a phone or the
 * first time a photographed page is shared. Told around the request, whichever screen made it, so the app's one notice (`MakingLinkNotice`) says so.
 */
export const MAKING_LINK = 'spine:making-link';

let making = 0;

/** How many links are being made now. */
export const linksBeingMade = (): number => making;

export async function whileMakingLink<T>(work: () => Promise<T>): Promise<T> {
  making++;
  window.dispatchEvent(new CustomEvent<number>(MAKING_LINK, { detail: making }));
  try {
    return await work();
  } finally {
    making--;
    window.dispatchEvent(new CustomEvent<number>(MAKING_LINK, { detail: making }));
  }
}
