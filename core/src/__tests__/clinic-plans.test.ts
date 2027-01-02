import { describe, expect, it } from 'vitest';
import { chargeFor, CLINIC_EXTRA_BYTES, CLINIC_PLANS, monthsAfter } from '../billing/clinic-plans.js';

const GB = 1024 ** 3;
const prices = { small: 1900, medium: 4900, large: 9900, storage: 1500 };
const use = (treated: number, storedGb: number, readGb = 0, patients = Math.max(treated, 1)) => ({ treated, patients, stored_bytes: storedGb * GB, read_bytes: readGb * GB });

describe('what a clinic is charged for in a month', () => {
  it('is the size its patients and its room fit in', () => {
    expect(chargeFor(use(100, 50), prices)).toEqual({ plan: 'small', extra: 0, total_minor: 1900 });
    expect(chargeFor(use(101, 1), prices)).toEqual({ plan: 'medium', extra: 0, total_minor: 4900 });
    expect(chargeFor(use(401, 1), prices)).toEqual({ plan: 'large', extra: 0, total_minor: 9900 });
  });
  it('is the one that costs the least with the room it needs, and the larger at the same price', () => {
    expect(chargeFor(use(40, 51), prices)).toEqual({ plan: 'small', extra: 1, total_minor: 3400 });
    // Small and two extras cost what Medium does, and Medium holds more.
    expect(chargeFor(use(40, 200), prices)).toEqual({ plan: 'medium', extra: 0, total_minor: 4900 });
    expect(chargeFor(use(40, 501), prices)).toEqual({ plan: 'small', extra: 5, total_minor: 9400 });
  });
  it('counts downloads past the room paid for as the room is, and not twice', () => {
    expect(chargeFor(use(40, 10, 50), prices)).toMatchObject({ plan: 'small', extra: 0 });
    expect(chargeFor(use(40, 120, 130), prices)).toEqual({ plan: 'small', extra: 1, total_minor: 3400 });
    expect(chargeFor(use(40, 10, 151), prices)).toMatchObject({ plan: 'medium', extra: 0 });
  });
  it('keeps a clinic with more patients than the largest holds in the largest', () => {
    expect(chargeFor(use(5000, 601), prices)).toEqual({ plan: 'large', extra: 2, total_minor: 12900 });
  });
  it('charges for patients on file with none treated, and nothing for a clinic being tried out', () => {
    expect(chargeFor(use(0, 0, 0, 3), prices)).toMatchObject({ plan: 'small' });
    expect(chargeFor(use(0, 0.9, 0, 0), prices)).toBeNull();
    // Kept with no patient's file: not a way round.
    expect(chargeFor(use(0, 1, 0, 0), prices)).toMatchObject({ plan: 'small' });
  });
  it('finds a size without prices, and says no sum', () => {
    expect(chargeFor(use(40, 51), null)).toEqual({ plan: 'medium', extra: 0, total_minor: null });
    expect(chargeFor(use(40, 700), null)).toEqual({ plan: 'large', extra: 2, total_minor: null });
  });
  it('has sizes that grow, by a room an extra goes into', () => {
    for (const [i, p] of CLINIC_PLANS.entries()) if (i > 0) { expect(p.patients).toBeGreaterThan(CLINIC_PLANS[i - 1]!.patients); expect(p.bytes).toBeGreaterThan(CLINIC_PLANS[i - 1]!.bytes); }
    expect(CLINIC_EXTRA_BYTES).toBe(100 * GB);
  });
});

it('counts months by the calendar', () => {
  expect(monthsAfter(new Date('2027-01-15T10:00:00Z'), 3).toISOString()).toBe('2027-04-15T10:00:00.000Z');
  expect(monthsAfter(new Date('2026-11-30T10:00:00Z'), 3).toISOString()).toBe('2027-02-28T10:00:00.000Z');
});
