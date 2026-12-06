import type { AccountsStore } from 'spine-core/store/types.js';
import { logger } from 'spine-core/logger.js';
import { isEuCountry, VAT_CEILING_LEI } from 'billing-service/plugins/tax/anaf/index.js';
import { bnrRate } from 'billing-service/domain/bnr.js';
import { alertOperator } from './alert.js';
import { buildJournal } from './journal.js';
import { vatOf } from './vat.js';
import { reasonOf } from '../../failure.js';

/**
 * The ceiling that makes the company a VAT payer (art. 310 of the Fiscal Code, `VAT_CEILING_LEI`), watched as the EU threshold is (`spine-billing`, `threshold.ts`): the operator is told at 70%, 90% and
 * when it is reached, once each in a year, so that registering is never a surprise. What counts is the turnover of the year in lei, without VAT: the invoices (less the credit notes) to a person in Romania
 * or in another EU country, the places of supply that stay Romania; a buyer outside the EU does not count (art. 278 alin. (5) lit. h)), nor a company in another EU country. It is read from the documents
 * kept for each invoice, the ones the monthly summary lists (`journal.ts`), in lei at the National Bank's rate of each invoice's day. Nothing is told once the company is registered.
 */
export const CEILING_LEI_MINOR = VAT_CEILING_LEI * 100;

export interface RomaniaTurnover { year: number; minor: number; /** Documents whose rate could not be had: they are not in `minor`. */ unconverted: number }

export async function romaniaTurnover(year: number, now: () => Date = () => new Date(), rateOf: typeof bnrRate = bnrRate): Promise<RomaniaTurnover> {
  let minor = 0;
  let unconverted = 0;
  for (const quarter of [1, 2, 3, 4]) {
    const made = await buildJournal(`${year}-Q${quarter}`, now, rateOf);
    if (!made.ok) continue; // no seller and no invoice: nothing to count
    for (const row of made.journal.rows) {
      const country = row.country.toUpperCase();
      const person = row.taxId === '' || country === 'RO';
      if (country !== 'RO' && !(isEuCountry(country) && person)) continue;
      if (row.rate === null) { unconverted++; continue; }
      minor += Math.sign(row.netMinor) * Math.round(Math.abs(row.netMinor) * row.rate);
    }
  }
  return { year, minor, unconverted };
}

/** Tells the operator once for each of 70%, 90% and 100% of the ceiling in a year (only the highest reached; the lower ones are marked told). Answers how many it told of. */
export async function watchVatCeiling(store: AccountsStore, now: () => Date = () => new Date(), rateOf: typeof bnrRate = bnrRate): Promise<number> {
  const at = now();
  const vat = await vatOf(store);
  if (vat.registered && (!vat.from || vat.from <= at.toISOString().slice(0, 10))) return 0;
  const turnover = await romaniaTurnover(at.getUTCFullYear(), now, rateOf);
  const share = turnover.minor / CEILING_LEI_MINOR;
  const said = new Set((await store.settings.all()).map(s => s.key));
  for (const [percent, label] of [[100, 'has been reached'], [90, 'is at 90%'], [70, 'is at 70%']] as const) {
    if (share < percent / 100) continue;
    const key = `vat_ceiling_alerted:${turnover.year}:${percent}`;
    if (said.has(key)) return 0;
    for (const lower of [100, 90, 70]) if (lower <= percent) await store.settings.set(`vat_ceiling_alerted:${turnover.year}:${lower}`, '1', at.toISOString());
    await alertOperator('the ceiling for VAT registration', [
      `Turnover in ${turnover.year} (invoices to persons in Romania and the EU, in lei, without VAT) ${label}: ${(turnover.minor / 100).toFixed(2)} lei against ${VAT_CEILING_LEI} lei (art. 310 of the Fiscal Code).`,
      ...(percent === 100
        ? ['The company must apply for VAT registration (art. 310 alin. (6)); ask the accountant for the date it is due by and the day it applies from.',
          'Once registered, save the company’s VAT id with the seller and the day under "VAT on invoices" on /admin/billing/company: invoices dated from that day carry VAT, taken out of the price the buyer pays (the prices are VAT-inclusive, so the company keeps less of each sale unless the prices are raised).']
        : ['Past it the company must register for VAT. From then on VAT is taken out of the prices (they include it), so the company keeps less of each sale unless the prices are raised.']),
      ...(turnover.unconverted > 0 ? [`${turnover.unconverted} invoice(s) could not be converted to lei (the bank’s rate was not available) and are not counted.`] : []),
    ]).catch(err => logger.warn('the VAT ceiling alert could not be sent', { reason: reasonOf(err) }));
    return 1;
  }
  return 0;
}
