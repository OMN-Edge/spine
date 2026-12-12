/**
 * A document is set aside when it has pages and the owner has hidden every one of them. It then leaves
 * the timeline, search, review queue, share links, a doctor's list and the trends, and stays on the
 * upload's regrouping screen, where it is marked and can be brought back by showing a page. A document
 * with no pages at all is not set aside: nothing was hidden.
 *
 * SQL, written for the alias `d` on `documents`, so every query that lists documents says it the same way. The rule itself is `../visibility.ts`,
 * and the store contract (`__tests__/contract/store-contract.ts`) holds this rendering to it.
 */
const pagesOf = (a: string) =>
  `p.source_file_id = ${a}.source_file_id AND p.user_id = ${a}.user_id AND p.page_number BETWEEN ${a}.page_start AND ${a}.page_end`;

/** The three parts of "shown", for a documents row under any alias: the rule for `d` is below, and the one for a replacing visit's document is the same words under another. */
const notSetAside = (a: string) => `NOT (
  EXISTS (SELECT 1 FROM pages p WHERE ${pagesOf(a)})
  AND NOT EXISTS (SELECT 1 FROM pages p WHERE ${pagesOf(a)} AND p.hidden = 0)
)`;
const uploadConfirmed = (a: string) => `EXISTS (SELECT 1 FROM source_files sf WHERE sf.id = ${a}.source_file_id AND sf.user_id = ${a}.user_id AND sf.grouping_confirmed = 1)`;
/**
 * A document nothing has been read from and nobody has titled is blank: it is not shown until it is read (or titled by hand). A document read before and read again after an edit keeps its title and stays.
 * The upload and regrouping screens ask for blank ones anyway (`includeUnconfirmed`).
 */
const notBlank = (a: string) => `(${a}.needs_reading = 0 OR (${a}.title IS NOT NULL AND TRIM(${a}.title) <> ''))`;
/** What a document is on its own, before any visit replaced it: not set aside, its upload's grouping confirmed, and not blank. */
const intrinsic = (a: string) => `(${notSetAside(a)} AND ${uploadConfirmed(a)} AND ${notBlank(a)})`;

export const NOT_SET_ASIDE = notSetAside('d');

/**
 * The documents of an upload are held back until the owner has confirmed how its pages were grouped: a grouping that may
 * still change must not reach search, shares, trends, links or the review queue. The upload and regrouping screens ask for
 * them anyway (`includeUnconfirmed`).
 */
export const UPLOAD_CONFIRMED = uploadConfirmed('d');

/**
 * The documents of a visit a clinic's app has since replaced (a corrected note, a new version) are not shown **while the visit that replaced them has a document that is**:
 * one still being read, one that could not be read, one set aside or one whose grouping waits shows nothing, so the earlier version stays; delete the correction, or set it
 * aside, and the earlier version is back. A mark naming no visit the owner holds (an import's) hides nothing. In a chain the replacing visit counts as it is on its own, so
 * a visit replaced by a later one still keeps the one before it hidden. The replaced documents stay on their own upload's screen (`includeUnconfirmed`), and open by their
 * address.
 */
export const NOT_REPLACED = `NOT EXISTS (
  SELECT 1 FROM source_files rf
  WHERE rf.id = d.source_file_id AND rf.user_id = d.user_id AND rf.replaced_by IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM source_files vf JOIN documents r ON r.source_file_id = vf.id AND r.user_id = vf.user_id
      WHERE vf.user_id = rf.user_id AND vf.delivery_id = rf.replaced_by AND vf.id <> rf.id AND ${intrinsic('r')}
    )
)`;

/** What every listing of the owner's documents means by "shown": not set aside, its upload's grouping confirmed, not blank, and not replaced by a later visit that is shown. */
export const VISIBLE = `(${intrinsic('d')} AND ${NOT_REPLACED})`;

/** A field or a result (`alias`) read from a page that is shown, not one set aside: what trends count and a model may be given (SECURITY.md S-142). */
export const onShownPage = (alias: string): string =>
  `EXISTS (SELECT 1 FROM pages sp WHERE sp.id = ${alias}.page_id AND sp.user_id = ${alias}.user_id AND sp.hidden = 0)`;
