/**
 * A date the reading put down month first. A paper in Romanian, French or German prints "05.03.2024" for the fifth of March, and the model
 * sometimes returns 2024-05-03 (measured: one paper of fifteen whose day is 12 or less, on the sixty invented pages, 2026-11-26). No model is
 * asked here: a date the page's text does not print day first, whose swap it does print day first, is the swap.
 */

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

/** The ways a page prints a date day first: "05.03.2024", "5.3.2024", and with a slash or a dash where the paper is not in English. */
function printedDayFirst(text: string, iso: string, english: boolean): boolean {
  const m = ISO.exec(iso);
  if (!m) return false;
  const [, y, mo, d] = m;
  const day = `0?${Number(d)}`;
  const month = `0?${Number(mo)}`;
  const separators = english ? '\\.' : '[./-]';
  return new RegExp(`(?<![\\d.])${day}\\s?(${separators})\\s?${month}\\s?\\1\\s?${y}(?!\\d)`).test(text);
}

/** The date as the page prints it: `iso` unless only its day-and-month swap is printed (day first) on the page. */
export function dayFirst<T extends string | null | undefined>(iso: T, text: string, language: string | null | undefined): T | string {
  if (!iso) return iso;
  const m = ISO.exec(iso);
  if (!m) return iso;
  const [, y, mo, d] = m;
  if (Number(d) > 12 || mo === d) return iso;
  const english = (language ?? '').toLowerCase().startsWith('en');
  const swapped = `${y}-${d}-${mo}`;
  return !printedDayFirst(text, iso, english) && printedDayFirst(text, swapped, english) ? swapped : iso;
}
