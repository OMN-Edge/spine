import { describe, expect, it } from 'vitest';
import { localParts, nextReader, within } from '../staff/hours.js';

/** When a person who writes is told someone reads it: from each answerer's own days and hours, in their own zone, across a clock change. */
describe('the hours of the people who answer', () => {
  const ana = { days: '1111100', from: 480, to: 1080, zone: 'Europe/Bucharest' };
  const dan = { days: '1111111', from: 540, to: 1140, zone: 'Europe/Lisbon' };
  it('reads the time where each person is', () => {
    // 2026-11-30 is a Monday; 06:00 UTC is 08:00 in Bucharest.
    expect(localParts(new Date('2026-11-30T06:00:00Z'), 'Europe/Bucharest')).toEqual({ dow: 0, minute: 480, day: '2026-11-30' });
    expect(within(ana, new Date('2026-11-30T05:59:00Z'))).toBe(false);
    expect(within(ana, new Date('2026-11-30T06:00:00Z'))).toBe(true);
    expect(within(ana, new Date('2026-11-30T15:59:00Z'))).toBe(true);
    expect(within(ana, new Date('2026-11-30T16:00:00Z'))).toBe(false);
  });
  it('says now when anyone is within their hours, else the next start of anyone’s day', () => {
    expect(nextReader([ana], new Date('2026-11-30T10:00:00Z'))).toMatchObject({ now: true });
    // Monday 21:40 in Bucharest: Ana starts at 08:00 on Tuesday.
    expect(nextReader([ana], new Date('2026-11-30T19:40:00Z')).next?.toISOString()).toBe('2026-12-01T06:00:00.000Z');
    // Saturday: Ana does not answer at weekends; Dan in Lisbon does, from 09:00 his time.
    expect(nextReader([ana, dan], new Date('2026-12-05T06:30:00Z')).next?.toISOString()).toBe('2026-12-05T09:00:00.000Z');
    expect(nextReader([], new Date())).toEqual({ now: false, next: null });
  });
  it('keeps the hour across the zone’s change of clock', () => {
    // Bucharest moves to summer time on 2027-03-28; 08:00 there is 06:00 UTC before and 05:00 UTC after.
    expect(nextReader([{ ...ana, days: '1111111' }], new Date('2027-03-27T20:00:00Z')).next?.toISOString()).toBe('2027-03-28T05:00:00.000Z');
  });
});
