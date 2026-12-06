/**
 * Whether a text is a day or a month that exists, written as Spine keeps them (`YYYY-MM-DD`, `YYYY-MM`). The one home of that check: `Date.parse` takes 31 February and
 * moves it into March, so a day is read back and compared. What a caller adds on top (a window of years, a day not in the future) stays with the caller.
 */

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const ISO_MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

/** A day written `YYYY-MM-DD` that is in the calendar: not 31 February, not month 13. */
export function isCalendarDay(value: unknown): value is string {
  if (typeof value !== 'string' || !ISO_DAY.test(value)) return false;
  const day = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(day.getTime()) && day.toISOString().slice(0, 10) === value;
}

/** A month written `YYYY-MM`, its month 01 to 12. */
export const isCalendarMonth = (value: unknown): value is string => typeof value === 'string' && ISO_MONTH.test(value);
