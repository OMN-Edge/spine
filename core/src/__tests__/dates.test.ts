import { describe, expect, it } from 'vitest';
import { isCalendarDay, isCalendarMonth } from '../dates.js';
import { parseBorn } from '../family.js';
import { validDay, validMonth } from '../ingestion/measurements.js';
import { isReminderDay } from '../reminders/index.js';
import { resolveScope, ScopeError } from '../share-scope.js';

const REAL = ['2026-02-28', '2024-02-29', '2000-02-29', '1999-12-31', '2026-12-31'];
const NOT = ['2026-02-29', '1900-02-29', '2026-02-31', '2026-04-31', '2026-13-01', '2026-00-10', '2026-01-00', '2026-1-01', '26-01-01', '2026-01-01x', ' 2026-01-01', '', 'soon'];

describe('a day or a month that exists', () => {
  it('takes a real day and nothing else', () => {
    for (const day of REAL) expect(isCalendarDay(day), day).toBe(true);
    for (const day of NOT) expect(isCalendarDay(day), day).toBe(false);
    for (const other of [20260101, null, undefined, {}]) expect(isCalendarDay(other)).toBe(false);
  });

  it('takes a month 01 to 12', () => {
    expect(isCalendarMonth('2026-03')).toBe(true);
    for (const bad of ['2026-13', '2026-00', '2026-3', '2026-03-01', null]) expect(isCalendarMonth(bad), String(bad)).toBe(false);
  });

  it('is what every check of a day is built on, each keeping its own bounds', () => {
    const now = new Date('2026-06-01T12:00:00Z');
    for (const day of NOT) {
      expect(validDay(day), day).toBeNull();
      expect(isReminderDay(day), day).toBe(false);
      // A birth date is typed, so the space around it is not part of it.
      if (day === day.trim()) expect(parseBorn(day, now), day).toBeNull();
      expect(() => resolveScope('date_range', { from: day, to: '2026-12-31' }), day).toThrow(ScopeError);
    }
    for (const day of REAL) {
      expect(validDay(day)).toBe(day);
      expect(resolveScope('date_range', { from: day, to: '2026-12-31' })).toEqual({ scope: 'date_range', from: day, to: '2026-12-31' });
    }
    // Their own bounds stay: a reminder from 2000 to 2100, a birth date from 1900 to today.
    expect(isReminderDay('1999-12-31')).toBe(false);
    expect(isReminderDay('2100-12-31')).toBe(true);
    expect(parseBorn('1899-12-31', now)).toBeNull();
    expect(parseBorn('1900-01-01', now)).toBe('1900-01-01');
    expect(parseBorn(' 2026-06-01 ', now)).toBe('2026-06-01');
    expect(parseBorn('2026-06-02', now)).toBeNull();
    expect(validMonth('2026-03')).toBe('2026-03');
  });
});
