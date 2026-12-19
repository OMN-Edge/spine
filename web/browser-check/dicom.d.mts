/** One invented DICOM slice of `n` × `n` values at height `z` (dicom.mjs); `rle` stores it compressed as RLE Lossless. */
export function dicomSlice(z: number, n: number, options?: { rle?: boolean }): File;
