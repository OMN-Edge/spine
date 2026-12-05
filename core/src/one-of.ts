/**
 * "One of these" as a typed guard: the value is a string on the list, and the caller has it as the list's type with no cast. Written once, since a hand-written
 * `typeof v === 'string' && (LIST as readonly string[]).includes(v)` needed a cast after it, and a cast is where a wrong type slips through.
 */
export function oneOf<T extends string>(list: readonly T[]): (value: unknown) => value is T {
  return (value: unknown): value is T => typeof value === 'string' && (list as readonly string[]).includes(value);
}
