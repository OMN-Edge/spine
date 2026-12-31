/**
 * The rate of the National Bank of Romania (lei for one unit of a currency), from the file it publishes each business day: what a model's price in dollars is worth in euros
 * (`price-fetch.ts`). Read from the bank itself, so an instance with no plans has it too. Kept for an hour.
 */
const URL = 'https://curs.bnr.ro/nbrfxrates.xml';
const KEEP_MS = 3_600_000;
let kept: { at: number; rates: Map<string, number> } | null = null;

/** The rates in the file: `<Rate currency="EUR">4.9772</Rate>`, with a `multiplier="100"` where the quote is for a hundred units. */
export function parseRates(xml: string): Map<string, number> {
  const rates = new Map<string, number>();
  for (const m of xml.matchAll(/<Rate\s+currency="([A-Z]{3})"(?:\s+multiplier="(\d+)")?\s*>([0-9.]+)<\/Rate>/g)) {
    const value = Number(m[3]) / Number(m[2] ?? 1);
    if (Number.isFinite(value) && value > 0) rates.set(m[1]!, value);
  }
  return rates;
}

export async function bankRate(currency: string, fetcher: typeof fetch = fetch, now = Date.now()): Promise<number> {
  if (!kept || now - kept.at > KEEP_MS) {
    const res = await fetcher(URL, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`the National Bank's rates could not be read (${res.status})`);
    const text = await res.text();
    // An address the bank has moved answers with its web page, not an error: say what it is rather than "no rate for EUR".
    if (!/<DataSet[\s>]/.test(text)) throw new Error('the National Bank\'s rates file is not at the address it was (it answered with something other than the rates)');
    kept = { at: now, rates: parseRates(text) };
  }
  const rate = kept.rates.get(currency.toUpperCase());
  if (rate === undefined) throw new Error(`the National Bank publishes no rate for ${currency.toUpperCase()}`);
  return rate;
}

/** For the tests: forget the kept file. */
export function forgetRates(): void { kept = null; }
