/**
 * How much room a document's reading is given to answer in, and what a reading cut at that room was.
 *
 * A reading copies a document's text into fields: its answer grows with the text, and on the documents measured it never took three tokens
 * for a character of it. An answer that runs away does not grow with anything: the model repeats a few lines inside one string until the cap
 * stops it, which at the task's own cap (65,536 tokens) is four to nine minutes of a document's place among the readings, and paid for. So a
 * reading is given room in proportion to its text, with a floor for a short document's fixed parts (the summary, the title, what the model
 * thinks first), and never more than the task's cap. A runaway then stops in seconds.
 *
 * A reading cut at its room is one of two things, told apart without asking a model: the longest piece of text in the cut answer (a number the
 * relay measures, `protocol.ts`) is either longer than the document could account for, which is a runaway, or it is not, and the answer was only
 * long (a table of two hundred results). The first is asked again in the same room, since more room is only more of the same; the second is
 * asked again with the task's whole cap.
 *
 * The cap is on one answer, not on a document. A long document is read in parts of whole pages, each small enough that the model reads
 * all of it and its answer fits (`partChars`), and the parts' answers are put together (`ingestion/document-reading.ts`): a document of a
 * hundred pages is read as a hundred pages, and nobody is asked to make it shorter.
 */

/** Tokens for the parts of an answer that do not depend on the document's length. */
const ROOM_FLOOR = 4000;
/** Tokens for each character of the document's text: twice the most a good answer was measured to take (2.9). */
const ROOM_PER_CHARACTER = 6;

export function answerAllowance(documentChars: number, cap: number): number {
  return Math.min(cap, ROOM_FLOOR + ROOM_PER_CHARACTER * Math.max(0, Math.floor(documentChars)));
}

/**
 * No field, snippet or summary of a document is longer than the document: one piece of text over twice its length was not copied from it.
 * The floor keeps a note of three lines, whose summary can be longer than itself, from counting.
 */
const SHORT_DOCUMENT = 1000;

export function ranAway(longestText: number, documentChars: number): boolean {
  return longestText > 2 * Math.max(documentChars, SHORT_DOCUMENT);
}

/**
 * Tokens of the cap for each character of a part's text. A good answer was measured to take 2.9 at most, so four would fit the cap; a part
 * is half that, because what limits it is not the cap but what the model reads whole. Asked about seven pages of a hospital file with a
 * sheet of the same thirty tests for each day, it gave the first sheet's rows and one or two of each sheet after it, with no error and
 * nothing cut, in sixteen asks of twenty; asked about three or four pages it gave every row (gemini-3.5-flash, 2026-11-25, forty-five
 * asks of up to 8,400 characters with two of them short, and none short of twenty-five once the prompt said a test printed again is
 * another result).
 */
const PART_TOKENS_PER_CHARACTER = 8;

/**
 * How much text one part of a long document holds, in characters (8,192 at the default cap of 65,536): little enough that the model reads
 * all of it, which is well under what an answer within the cap could account for. Pages are never cut for it: a page with more text than
 * this is a part of its own.
 */
export function partChars(cap: number): number {
  return Math.max(1, Math.floor(cap / PART_TOKENS_PER_CHARACTER));
}
