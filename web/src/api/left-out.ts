/**
 * A link made without the picture of some pages: their image could not be read on this device (its file does not open, or the server says it is
 * damaged), and the link holds them without it rather than failing. The reply names them; the app's notice says which (`LeftOutNotice`).
 */
export interface LeftOut { document_id: string; title: string | null; pages: number[] }

export const PAGES_LEFT_OUT = 'spine:pages-left-out';

export function tellLeftOut(leftOut: LeftOut[]): void {
  window.dispatchEvent(new CustomEvent<LeftOut[]>(PAGES_LEFT_OUT, { detail: leftOut }));
}
