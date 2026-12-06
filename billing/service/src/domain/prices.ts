import type { Period, Price, PriceList } from 'billing-client/index.js';
import { paymentProvider } from '../plugins/payments/index.js';
import type { BillingContext } from '../context.js';
import { reasonOf } from '../reason.js';
import { onSalePrices } from './products.js';

/**
 * The prices on sale, as a pricing page shows them (`GET /v1/prices`). Which prices are on sale is the catalog's (the newest version of each period of a product on sale that has been
 * sent to the payment provider); **every amount is what the payment provider says about that price**, so the page and the checkout (which charges that same price) cannot disagree.
 * What the provider said is kept ten minutes; where it cannot be reached the last answer is still used, and with none, or with prices not all in one currency, the prices are given
 * with no amount, and a page shows none rather than a guess.
 */
const FRESH_MS = 10 * 60 * 1000;
/** A provider that failed is not asked again for a little while, so a slow outage is not made worse by every visitor of a pricing page. */
const RETRY_MS = 30_000;
let cache: { at: number; key: string; list: PriceList } | null = null;
let failedAt = 0;
let inFlight: Promise<PriceList | null> | null = null;
/** Tests: forget what was read. */
export const resetPrices = (): void => { cache = null; failedAt = 0; inFlight = null; };

export function loadPrices(ctx: BillingContext, now = Date.now()): Promise<PriceList | null> {
  // When what the provider said has gone stale, every visitor at that moment would ask it again for every price. One reading serves them all.
  inFlight ??= readPrices(ctx, now).finally(() => { inFlight = null; });
  return inFlight;
}

/** What is on sale, from the catalog alone. */
async function sold(ctx: BillingContext): Promise<Array<{ id: string; product: string; period: Period }>> {
  if (!ctx.settings.enabled) return [];
  return [...(await onSalePrices(ctx.store, ctx.settings.payment.provider)).entries()].map(([key, id]) => {
    const [product, period] = key.split(':') as [string, Period];
    return { id, product, period };
  });
}

/** The prices on sale without their amounts, with no call to the payment provider. */
export async function onSaleOnly(ctx: BillingContext): Promise<PriceList | null> {
  return ctx.settings.enabled ? { currency: null, prices: (await sold(ctx)).map(s => ({ ...s, amount_minor: null, amount: null })) } : null;
}

async function readPrices(ctx: BillingContext, now: number): Promise<PriceList | null> {
  if (!ctx.settings.enabled) return null;
  const provider = paymentProvider(ctx.settings.payment, ctx.app.presentation);
  const sale = await sold(ctx);
  const key = sale.map(s => s.id).sort().join(',');
  if (cache && cache.key === key && now - cache.at < FRESH_MS) return cache.list;
  // What is on sale is the catalog's, known without the provider: where its amounts cannot be read, the prices are given without them.
  const stale = cache && cache.key === key ? cache.list : { currency: null, prices: sale.map(s => ({ ...s, amount_minor: null, amount: null })) };
  if (sale.length === 0) return stale;
  if (failedAt && now - failedAt < RETRY_MS) return stale;
  try {
    const prices: Price[] = [];
    const currencies = new Set<string>();
    for (const s of sale) {
      const read = await provider.readPrice(s.id);
      const repeats = s.period === 'once' ? null : s.period;
      if (read.interval !== repeats) throw new Error(`the price of ${s.product} for ${s.period} is not ${repeats ? `paid by the ${repeats}` : 'paid once'} at the provider`);
      prices.push({ id: s.id, product: s.product, period: s.period, amount_minor: read.amountMinor, amount: read.amount });
      currencies.add(read.currency.toUpperCase());
    }
    if (currencies.size !== 1) throw new Error('the prices are not all in one currency');
    const list: PriceList = { currency: [...currencies][0]!, prices };
    cache = { at: now, key, list };
    failedAt = 0;
    return list;
  } catch (err) {
    ctx.log.warn('the prices could not be read from the payment provider', { reason: reasonOf(err) });
    failedAt = now;
    return stale;
  }
}
