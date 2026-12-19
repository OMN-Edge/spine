import type { BackbonePageEdge } from 'spine-core/store/types.js';

/**
 * The pages of a list read newest first (a file's records and states, a copy's versions, the clinic's log; docs/clinic-backbone.md): `before` is the
 * `next` the page before answered, `<time>~<id>`, so two rows of the same millisecond at a page's edge are both listed; a time alone (`before=<time>`)
 * still reads the rows before it, as it always did. Anything else reads from the start.
 */
export function beforeOf(raw: unknown): BackbonePageEdge | null {
  if (typeof raw !== 'string') return null;
  const m = /^([^~\s]{1,40})(?:~([A-Za-z0-9_-]{1,64}))?$/.exec(raw);
  if (!m || Number.isNaN(Date.parse(m[1]))) return null;
  return { at: m[1], id: m[2] ?? '' };
}

/** A page of a file's records or states, or of a copy's versions: what the store reads at a time. */
export const LIST_PAGE = 500;

/** The `before` of the next page: the last row's time and id, or null when this page was not full (there is no next). */
export const nextOf = (rows: Array<{ id: string; at: string }>, limit: number): string | null =>
  rows.length < limit ? null : `${rows[rows.length - 1].at}~${rows[rows.length - 1].id}`;
