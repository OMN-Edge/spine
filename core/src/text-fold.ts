/**
 * Text as it is compared rather than shown: one place for what "without accents" means, which many matchers need (a doctor's name, a test, a clinic, a heading, a search).
 * Only the marks that combine with a letter go (U+0300 to U+036F after canonical decomposition, so "ș", "ă", "ő", "é", "ü" lose them); a letter of its own, such as "ß", "ø" or "ł", stays.
 * A caller that wants compatibility forms folded too ("ﬁ" to "fi", "²" to "2") decomposes with NFKD first and passes the result: NFD of an NFKD string is that string.
 */

const COMBINING = /[̀-ͯ]/g;

/** The text without its accents, capitals kept. */
export const stripAccents = (text: string): string => text.normalize('NFD').replace(COMBINING, '');

/** Without accents and in lower case. */
export const fold = (text: string): string => stripAccents(text).toLowerCase();

/** Folded, with every run of what is not a plain letter or digit made one space, and trimmed: the words of a name, for comparing. */
export const foldWords = (text: string): string => fold(text).replace(/[^a-z0-9]+/g, ' ').trim();
