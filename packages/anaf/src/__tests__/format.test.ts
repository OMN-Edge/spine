import { describe, expect, it } from 'vitest';
import { decimal, dotted, netOfGross, readable, romanianDate, vatOfNet } from '../format.js';

/**
 * The amounts, days and sums the XML, the buyer's PDF and the accountant's summary are written with (`format.ts`), which each of them had a copy of.
 * The copies as they were are written out here and must give the same text over the edges (zero, a cent, negative, thousands, millions).
 */
const before = {
  money: (minor: number) => `${minor < 0 ? '-' : ''}${Math.floor(Math.abs(minor) / 100)}.${String(Math.abs(minor) % 100).padStart(2, '0')}`,
  amount: (minor: number) => { const abs = Math.abs(minor); return `${minor < 0 ? '-' : ''}${String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')},${String(abs % 100).padStart(2, '0')}`; },
  plain: (minor: number) => `${minor < 0 ? '-' : ''}${Math.floor(Math.abs(minor) / 100)},${String(Math.abs(minor) % 100).padStart(2, '0')}`,
  romanianDay: (iso: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Europe/Bucharest' }),
};
const AMOUNTS = [0, 1, 5, 99, 100, 101, 999, 1000, 99999, 100000, 123456, 1234567, 123456789, 100000000];

describe('how the documents write amounts and days', () => {
  it('as each of them did', () => {
    for (const n of AMOUNTS.flatMap(a => [a, -a])) {
      expect(decimal(n), String(n)).toBe(before.money(n));
      expect(decimal(n, ','), String(n)).toBe(before.plain(n));
      expect(readable(n), String(n)).toBe(before.amount(n));
    }
    expect(readable(123456789)).toBe('1 234 567,89');
    expect(dotted('2026-12-06')).toBe('06.12.2026');
    for (const iso of ['2026-12-06', '2026-11-30T22:30:00Z', '2026-06-30T21:59:59Z', '2026-03-29T00:30:00Z']) expect(romanianDate(new Date(iso)), iso).toBe(before.romanianDay(iso));
    // A moment late in the evening in UTC is the next day in Romania.
    expect(romanianDate(new Date('2026-11-30T22:30:00Z'))).toBe('2026-12-01');
  });

  it('makes the VAT of a net amount and the net of a gross one as each did, rounded to the cent', () => {
    expect(vatOfNet(4050, 21)).toBe(851);
    expect(vatOfNet(1000, 0)).toBe(0);
    expect(netOfGross(1999, 21)).toBe(1652);
    expect(netOfGross(1999, 0)).toBe(1999);
    for (const gross of [1, 99, 1999, 4900, 8900, 123457]) for (const p of [5, 9, 19, 21]) expect(netOfGross(gross, p)).toBe(Math.round((gross * 100) / (100 + p)));
  });
});
