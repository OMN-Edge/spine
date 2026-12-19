/**
 * Which documents the owner sees, as a rule rather than as SQL (the same rule a store writes in its own language: `sqlite/visibility.ts`
 * is SQLite's). Every listing of the owner's documents means this by "shown", and a store's rendering of it is checked against these
 * functions by the store contract (`__tests__/contract/store-contract.ts`), so a second store has the sentence to implement and a test to pass.
 *
 *  - A document is *set aside* when it has pages and the owner has hidden every one of them. A document with no pages at all is not set
 *    aside: nothing was hidden.
 *  - The documents of an upload are held back until the owner has confirmed how its pages were grouped.
 *  - A document is *blank* while nothing has been read from it and nobody has given it a title: it still `needs_reading` and has none. A blank document is not shown (what is shown of it
 *    would be nothing); it appears when it is read, or when its details are filled in by hand. One that was read before and is read again after an edit keeps its title, so it stays.
 *  - A document of a visit a clinic's app has since *replaced* is not shown while the replacing visit has a document that is shown (`replaced`: one is): the later visit's
 *    document stands for it. One still being read, unreadable, blank or set aside shows nothing, so the earlier version stays. It is still listed on its own upload's screen.
 *  - A document is shown when it is none of these.
 */
export function isSetAside(pages: ReadonlyArray<{ hidden: boolean }>): boolean {
  return pages.length > 0 && pages.every(p => p.hidden);
}

export function isBlank(document: { needsReading: boolean; title: string | null }): boolean {
  return document.needsReading && !(document.title ?? '').trim();
}

export function isVisible(document: { pages: ReadonlyArray<{ hidden: boolean }>; groupingConfirmed: boolean; blank?: boolean; replaced?: boolean }): boolean {
  return !isSetAside(document.pages) && document.groupingConfirmed && !document.blank && !document.replaced;
}

/** What `includeHidden` and `includeUnconfirmed` (the regrouping and upload screens) change about "shown". */
export function isListed(
  document: { pages: ReadonlyArray<{ hidden: boolean }>; groupingConfirmed: boolean; blank?: boolean; replaced?: boolean },
  options: { includeHidden?: boolean; includeUnconfirmed?: boolean } = {},
): boolean {
  if (options.includeHidden) return true;
  if (options.includeUnconfirmed) return !isSetAside(document.pages);
  return isVisible(document);
}
