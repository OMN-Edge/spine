/** What the reader is told when the list cannot be read, in their language and never in the server's words (T-62). */
export function readerFailure(err: unknown, t: (s: string) => string): string {
  const { status, message } = (err ?? {}) as { status?: number; message?: string };
  if (status === 410 && message === 'link is not usable') return t('There is nothing in this link to read. Ask the person who sent it.');
  if (status === 410 || status === 404) return t('This link has ended. Ask the person who sent it for a new one.');
  return t('This link is not available just now. Try again later.');
}

/** A part of the link that could not be read: the link's end said as the list says it, anything else in the page's own words. */
export function shownFailure(err: unknown, t: (s: string) => string, otherwise: string): string {
  return (err as { status?: number } | null)?.status === 410 ? readerFailure(err, t) : otherwise;
}
