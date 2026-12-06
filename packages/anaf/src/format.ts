/**
 * How the documents write amounts and days, and the two sums every one of them makes: the VAT of a net amount and the net of a gross one. One place, so the XML ANAF reads, the
 * buyer's PDF and the accountant's summary cannot come to differ by a cent or a separator.
 */

/** Minor units as a decimal with two places and no grouping: ANAF's `12.50` (BR-DEC-RO), a spreadsheet's `12,50` with a comma. */
export const decimal = (minor: number, separator: '.' | ',' = '.'): string =>
  `${minor < 0 ? '-' : ''}${Math.floor(Math.abs(minor) / 100)}${separator}${String(Math.abs(minor) % 100).padStart(2, '0')}`;

/** An amount to read: thousands apart by a space, a comma before two decimals (`1 234,50`). */
export const readable = (minor: number): string => decimal(minor, ',').replace(/\B(?=(\d{3})+(?!\d),)/g, ' ');

/** A day (`2026-12-06`) as it is written in Romania: `06.12.2026`. */
export const dotted = (iso: string): string => iso.split('-').reverse().join('.');

/** The day a moment falls on in Romania (`2026-12-06`), which an invoice is dated by. */
export const romanianDate = (d: Date): string => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Bucharest', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);

/** The VAT of a net amount at a percent, rounded to the minor unit. */
export const vatOfNet = (netMinor: number, percent: number): number => Math.round((netMinor * percent) / 100);

/** The net of a gross amount at a percent, rounded to the minor unit; with no VAT the gross is the net. */
export const netOfGross = (grossMinor: number, percent: number): number => (percent > 0 ? Math.round((grossMinor * 100) / (100 + percent)) : grossMinor);
