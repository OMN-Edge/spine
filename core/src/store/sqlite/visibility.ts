/**
 * A document is set aside when it has pages and the owner has hidden every one of them. It then leaves
 * the timeline, search, review queue, share links, a doctor's list and the trends, and stays on the
 * upload's regrouping screen, where it is marked and can be brought back by showing a page. A document
 * with no pages at all is not set aside: nothing was hidden.
 *
 * SQL, written for the alias `d` on `documents`, so every query that lists documents says it the same way. The rule itself is `../visibility.ts`,
 * and the store contract (`__tests__/contract/store-contract.ts`) holds this rendering to it.
 */
const PAGES_OF_D =
  'p.source_file_id = d.source_file_id AND p.user_id = d.user_id AND p.page_number BETWEEN d.page_start AND d.page_end';

export const NOT_SET_ASIDE = `NOT (
  EXISTS (SELECT 1 FROM pages p WHERE ${PAGES_OF_D})
  AND NOT EXISTS (SELECT 1 FROM pages p WHERE ${PAGES_OF_D} AND p.hidden = 0)
)`;

/**
 * The documents of an upload are held back until the owner has confirmed how its pages were grouped: a grouping that may
 * still change must not reach search, shares, trends, links or the review queue. The upload and regrouping screens ask for
 * them anyway (`includeUnconfirmed`).
 */
export const UPLOAD_CONFIRMED = `EXISTS (SELECT 1 FROM source_files sf WHERE sf.id = d.source_file_id AND sf.user_id = d.user_id AND sf.grouping_confirmed = 1)`;

/**
 * A document nothing has been read from and nobody has titled is blank: it is not shown until it is read (or titled by hand). A document read before and read again after an edit keeps its title and stays.
 * The upload and regrouping screens ask for blank ones anyway (`includeUnconfirmed`).
 */
export const NOT_BLANK = `(d.needs_reading = 0 OR (d.title IS NOT NULL AND TRIM(d.title) <> ''))`;

/**
 * The documents of a visit a clinic's app has since replaced (a corrected note, a new version) are not shown: the later visit's document stands for them, and lists them as its
 * earlier versions. They stay on their own upload's screen (`includeUnconfirmed`), and open by their address.
 */
export const NOT_REPLACED = `NOT EXISTS (SELECT 1 FROM source_files sf WHERE sf.id = d.source_file_id AND sf.user_id = d.user_id AND sf.replaced_by IS NOT NULL)`;

/** What every listing of the owner's documents means by "shown": not set aside, its upload's grouping confirmed, not blank, and not replaced by a later visit. */
export const VISIBLE = `(${NOT_SET_ASIDE} AND ${UPLOAD_CONFIRMED} AND ${NOT_BLANK} AND ${NOT_REPLACED})`;

/** A field or a result (`alias`) read from a page that is shown, not one set aside: what trends count and a model may be given (SECURITY.md S-142). */
export const onShownPage = (alias: string): string =>
  `EXISTS (SELECT 1 FROM pages sp WHERE sp.id = ${alias}.page_id AND sp.user_id = ${alias}.user_id AND sp.hidden = 0)`;
