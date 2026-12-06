import { describe, expect, it } from 'vitest';
import { suggestedRefund } from '../domain/withdrawal-share.js';

const PAID = new Date('2026-11-01T10:00:00Z');
const at = (days: number) => new Date(PAID.getTime() + days * 86_400_000);
const base = { paidMinor: 36_500, currency: 'EUR', interval: 'year' as const, paidAt: PAID };

describe('what to pay back on a withdrawal', () => {
  it('keeps the share of the period that has run, a day begun counting', () => {
    // 3 days and a bit of a 365-day year: 4 days begun, a 4/365 share of 365.00.
    expect(suggestedRefund({ ...base, asked: at(3.2) })).toMatchObject({ keptMinor: 400, refundMinor: 36_100, days: 4, periodDays: 365 });
    expect(suggestedRefund({ ...base, paidMinor: 1000, interval: 'month', asked: at(10) })).toMatchObject({ keptMinor: 333, refundMinor: 667, days: 10, periodDays: 30 });
  });
  it('is the example the refund policy gives: 39,00 € by the year, withdrawn on its second day, pays back 38,79 €', () => {
    expect(suggestedRefund({ ...base, paidMinor: 3900, asked: at(1.5) })).toMatchObject({ refundMinor: 3879, keptMinor: 21, days: 2 });
  });
  it('counts the first day as begun, and never keeps more than was paid', () => {
    expect(suggestedRefund({ ...base, asked: at(0.1) })).toMatchObject({ days: 1, keptMinor: 100 });
    expect(suggestedRefund({ ...base, paidMinor: 500, interval: 'month', asked: at(90) })).toMatchObject({ keptMinor: 500, refundMinor: 0, days: 30 });
  });
});
