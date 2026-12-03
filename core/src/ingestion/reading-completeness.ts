/**
 * Whether a reading passed over a page's results, told without a model. A reading that leaves out most of a sheet raises no error: asked
 * about several sheets of the same tests at once, the model has given the first whole and a row or two of each one after it
 * (`llm/answer-room.ts`).
 *
 * What a page prints cannot be counted by its lines. A PDF's text layer gives a table a cell to a line, as often in the order of its
 * columns as of its rows, so a value is seldom beside its name (in one laboratory's bulletin, a number followed 1 to 3 of 15 names). The
 * names can be counted: the reading's own results say what a test is called in this document, and a page that prints many of those
 * names and has few results is one the model passed over. A test named nowhere else in the reading is not seen this way.
 */

/** Fewer names than this on a page, and a sheet of results is not told from a letter that mentions some tests. */
const MIN_NAMES = 8;
/** "K", "Na" and "pH" are in too many other places to be counted. */
const MIN_NAME_LENGTH = 3;

const flat = (text: string): string => text.toLowerCase().replace(/\s+/g, ' ').trim();
const IN_A_WORD = /[\p{L}\p{N}]/u;

/** Whether `name` is in `text` as words of its own: "fier" is not in "fierbinte". Both flat. */
function prints(text: string, name: string): boolean {
  for (let at = text.indexOf(name); at !== -1; at = text.indexOf(name, at + 1)) {
    const before = text[at - 1];
    const after = text[at + name.length];
    if (!(before && IN_A_WORD.test(before)) && !(after && IN_A_WORD.test(after))) return true;
  }
  return false;
}

/**
 * The pages (by their number in the upload) that print at least eight of the tests this reading named and have fewer results than half
 * of that. A name is counted once for a page, however often it is printed there, so the count errs low.
 */
export function pagesReadShort(
  pages: Array<{ page_number: number; raw_text: string | null }>,
  results: Array<{ name: string; page_number: number }>,
): number[] {
  const names = [...new Set(results.map(r => flat(r.name)))].filter(name => name.length >= MIN_NAME_LENGTH);
  if (names.length < MIN_NAMES) return [];
  const read = new Map<number, number>();
  for (const r of results) read.set(r.page_number, (read.get(r.page_number) ?? 0) + 1);
  return pages.flatMap(page => {
    const text = flat(page.raw_text ?? '');
    const printed = names.reduce((n, name) => n + (prints(text, name) ? 1 : 0), 0);
    return printed >= MIN_NAMES && (read.get(page.page_number) ?? 0) < printed / 2 ? [page.page_number] : [];
  });
}
