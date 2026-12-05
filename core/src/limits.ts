/**
 * How long a value the owner writes may be, in one place: the document's edit, the doctors' directory, the tags and providers, a share's scope and the chat's
 * proposals (which are checked against the limits of the route they will call) all read these, so a value one of them takes is not refused by another. A tag is
 * kept cut to `tag` (`tags.ts`), so every tag that exists fits a share's scope.
 */
export const LIMITS = {
  title: 200, provider: 200, summary: 4000, notes: 10000, label: 80, value: 2000, tag: 60, tags: 30, fieldEdits: 200,
  measurementValue: 60, unit: 30, doctors: 20, doctorName: 120, specialty: 80, clinic: 120, licenseCode: 40,
};

/** A string within a length, or null for "not that". */
export const text = (value: unknown, max: number): string | null =>
  typeof value === 'string' && value.length <= max ? value : null;
