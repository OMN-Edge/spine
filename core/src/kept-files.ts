/**
 * What a kept file is made of (docs/integrations.md, "A large file in a visit"): the pieces it is saved in, each at most 16 MiB, a vault file of its own. No
 * Node import, so the device's page reads it as the routes do (`routes/kept-files.ts`).
 */
export const PIECE_BYTES = 16 * 1024 * 1024;
/**
 * The most pieces a kept file is saved in: a bound of the format only (a piece's file is named with four digits, `routes/kept-files.ts`), some 156 GiB.
 * How large a study may be is the server's setting, `SPINE_INBOX_STUDY_MB` (docs/configuration.md), which refuses a larger one before any device sees
 * it: the device sets no size of its own (the file still counts against the person's storage). A file is never read whole: its pieces are written, read and downloaded one at a time.
 */
export const MAX_PIECES = 10_000;
/** The most a kept file may hold: as many whole pieces as a file may have. */
export const MAX_KEPT_BYTES = MAX_PIECES * PIECE_BYTES;
/** What piece `n` of a file of `size` bytes in `pieces` pieces must hold: a whole piece, or for the last one what is left. */
export const pieceSize = (f: { size: number; pieces: number }, n: number) => (n < f.pieces - 1 ? PIECE_BYTES : f.size - (f.pieces - 1) * PIECE_BYTES);
