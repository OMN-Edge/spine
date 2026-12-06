import type { PriceList, ProductTemplate } from 'billing-client/index.js';

/**
 * What Spine sells, as it declares its products to billing's catalog: which products there are and the periods and currency each is priced in. What each includes is
 * `core/src/billing/plans.ts`; the names and amounts are the operator's (the admin page), never written here. Euros are the one currency, as the pricing page shows one.
 */
export const CURRENCY = 'EUR';
const subscription: Pick<ProductTemplate, 'periods' | 'currencies'> = { periods: ['month', 'year'], currencies: [CURRENCY] };

export const SPINE_PRODUCTS: ProductTemplate[] = [
  { id: 'premium', ...subscription, name: 'Spine Premium', required: true },
  { id: 'essential', ...subscription, name: 'Spine Essential' },
  { id: 'family', ...subscription, name: 'Spine Family' },
  { id: 'founding', periods: ['year'], currencies: [CURRENCY], name: 'Spine Premium, founding price', required: true },
  { id: 'page_topup', periods: ['once'], currencies: [CURRENCY], name: '100 more pages' },
];

/** The products a discount code may be for, in the order the admin page lists them. */
export const DISCOUNTABLE = ['essential', 'premium', 'family', 'page_topup'] as const;

/** What the prefix of the provider's keys is, so Spine's products and prices are found again there and nothing else is touched. */
export const PROVIDER_PREFIX = 'spine';

/** What is on sale, by Spine's plans: billing's id of each plan's prices, or null where none is on sale. */
export interface Offer {
  /** Premium's two prices and the founding one. Without all three nothing is sold: Premium and the founding price cannot be taken off sale (`required`). */
  prices: { year: string | null; month: string | null; founding: string | null };
  /** The Essential plan's two prices, when it is on sale (both or neither). */
  essential: { year: string; month: string } | null;
  /** The family plan's two prices, when it is on sale (both or neither). */
  family: { year: string; month: string } | null;
  /** The thing bought once, by its own price when it is on sale (`plans/addons.ts`). */
  addons: { pageTopup: string | null };
}

/** What a plan costs, in the major unit of one currency (euros, not cents). */
export interface Amounts { year: number; month: number }
/** The prices a person is shown, as the pricing page and the account page take them. A plan the operator does not sell is absent. */
export interface Prices {
  currency: string;
  essential?: Amounts;
  premium: Amounts;
  founding: { year: number };
  family?: Amounts;
  /** What the things bought once cost, for the ones the operator sells. */
  addons?: { page_topup?: number };
}

const find = (list: PriceList | null, product: string, period: string) => list?.prices.find(p => p.product === product && p.period === period) ?? null;

/** Spine's plans in the prices billing has on sale. */
export function offerOf(list: PriceList | null): Offer {
  const id = (product: string, period: string) => find(list, product, period)?.id ?? null;
  const pair = (product: string): { year: string; month: string } | null => {
    const year = id(product, 'year'), month = id(product, 'month');
    return year && month ? { year, month } : null;
  };
  return {
    prices: { year: id('premium', 'year'), month: id('premium', 'month'), founding: id('founding', 'year') },
    essential: pair('essential'),
    family: pair('family'),
    addons: { pageTopup: id('page_topup', 'once') },
  };
}

/** Whether Premium and the founding price are on sale: without them nothing is offered, and the pricing page says nothing is on sale. */
export const onSale = (offer: Offer): boolean => !!(offer.prices.year && offer.prices.month && offer.prices.founding);

/** The amounts a page shows, or null where nothing is on sale or the payment provider's amounts cannot be read: the page then shows none rather than a guess. */
export function pricesOf(list: PriceList | null, offer: Offer = offerOf(list)): Prices | null {
  if (!list?.currency || !onSale(offer)) return null;
  const amount = (product: string, period: string) => find(list, product, period)?.amount ?? null;
  const pair = (product: string): Amounts | null => {
    const year = amount(product, 'year'), month = amount(product, 'month');
    return year !== null && month !== null ? { year, month } : null;
  };
  const premium = pair('premium');
  const founding = amount('founding', 'year');
  if (!premium || founding === null) return null;
  const essential = offer.essential ? pair('essential') : null;
  const family = offer.family ? pair('family') : null;
  const topup = offer.addons.pageTopup ? amount('page_topup', 'once') : null;
  return {
    currency: list.currency, premium, founding: { year: founding },
    ...(essential ? { essential } : {}), ...(family ? { family } : {}), ...(topup !== null ? { addons: { page_topup: topup } } : {}),
  };
}

/** The price of what is bought, by Spine's plan and interval (the founding price where it is offered), or of a thing bought once. */
export function priceFor(offer: Offer, plan: 'essential' | 'premium' | 'family', interval: 'month' | 'year', founding = false): string | null {
  if (plan === 'family') return offer.family?.[interval] ?? null;
  if (plan === 'essential') return offer.essential?.[interval] ?? null;
  return founding ? offer.prices.founding : interval === 'year' ? offer.prices.year : offer.prices.month;
}
