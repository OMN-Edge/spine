/**
 * What a kept file is made of (docs/integrations.md, "A large file in a visit"): the pieces it is saved in, each at most 16 MiB, a vault file of its own. No
 * Node import, so the device's page reads it as the routes do (`routes/kept-files.ts`).
 */
export const PIECE_BYTES = 16 * 1024 * 1024;
/** The most a kept file may hold: the study limit, which is also what an upload may be. */
export const MAX_KEPT_BYTES = 2 * 1024 * 1024 * 1024;
export const MAX_PIECES = Math.ceil(MAX_KEPT_BYTES / PIECE_BYTES);
/** What piece `n` of a file of `size` bytes in `pieces` pieces must hold: a whole piece, or for the last one what is left. */
export const pieceSize = (f: { size: number; pieces: number }, n: number) => (n < f.pieces - 1 ? PIECE_BYTES : f.size - (f.pieces - 1) * PIECE_BYTES);
