/**
 * A text's `{name}` placeholders filled in from `values`; one with no value is left as written, so a missing value shows rather than vanishes. It is
 * replaced through a function, so a value with `$&` or `$1` in it (a name) is written as it is. Imports nothing: the papers made on the device use it too.
 */
export const fill = (text: string, values?: Record<string, string | number>): string =>
  values ? text.replace(/\{(\w+)\}/g, (whole, name: string) => (name in values ? String(values[name]) : whole)) : text;
