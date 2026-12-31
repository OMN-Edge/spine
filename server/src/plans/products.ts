import type { PriceList } from '../billing/client.js';

/**
 * What Spine sells, in the prices the billing service has on sale: the products are found by the ids they have there (`essential`, `premium`, `family`, `founding`, `page_topup`). What
 * each includes is `core/src/billing/plans.ts`; the names, the amounts, the currency and how many founding places there are belong to the operator, on the service's dashboard.
 */

/** What is on sale, by Spine's plans: billing's id of each plan's prices, or null where none is on sale. */
export interface Offer {
  /** Premium's two prices. Without both nothing is sold. */
  prices: { year: string | null; month: string | null };
  /** The founding price of Premium by the year, while it may be bought: null once every place is taken (or held by a payment page open now), or where it is not sold. */
  founding: { price: string; places: FoundingPlaces } | null;
  /** The Essential plan's two prices, when it is on sale (both or neither). */
  essential: { year: string; month: string } | null;
  /** The family plan's two prices, when it is on sale (both or neither). */
  family: { year: string; month: string } | null;
  /** The thing bought once, by its own price when it is on sale (`plans/addons.ts`). */
  addons: { pageTopup: string | null };
}

/** The founding places, as a page tells them: how many there are and how many are left, or null where the seller does not want them shown (or sells without a limit). */
export type FoundingPlaces = { left: number; total: number } | null;

/** What a plan costs, in the major unit of one currency (euros, not cents). */
export interface Amounts { year: number; month: number }
/** The prices a person is shown, as the pricing page and the account page take them. A plan the operator does not sell is absent. */
export interface Prices {
  currency: string;
  essential?: Amounts;
  premium: Amounts;
  founding?: { year: number };
  family?: Amounts;
  /** What the things bought once cost, for the ones the operator sells. */
  addons?: { page_topup?: number };
}

const find = (list: PriceList | null, product: string, period: string) => list?.prices.find(p => p.product === product && p.period === period) ?? null;

/** The founding price while there is a place for one more. */
function foundingOf(list: PriceList | null): Offer['founding'] {
  const price = find(list, 'founding', 'year');
  if (!price || (price.places && (price.places.sold_out || price.places.left < 1))) return null;
  return { price: price.id, places: price.places?.shown ? { left: price.places.left, total: price.places.total } : null };
}

/** How many founding places are taken (sold, or held by a payment page open now) and how many there are; null where there is no such price or no limit. For the operator's numbers. */
export function foundingTaken(list: PriceList | null): { held: number; limit: number } | null {
  const places = find(list, 'founding', 'year')?.places;
  return places ? { held: places.total - places.left, limit: places.total } : null;
}

/** Spine's plans in the prices billing has on sale. */
export function offerOf(list: PriceList | null): Offer {
  const id = (product: string, period: string) => find(list, product, period)?.id ?? null;
  const pair = (product: string): { year: string; month: string } | null => {
    const year = id(product, 'year'), month = id(product, 'month');
    return year && month ? { year, month } : null;
  };
  return {
    prices: { year: id('premium', 'year'), month: id('premium', 'month') },
    founding: foundingOf(list),
    essential: pair('essential'),
    family: pair('family'),
    addons: { pageTopup: id('page_topup', 'once') },
  };
}

/** Whether Premium is on sale: without it nothing is offered, and the pricing page says nothing is on sale. */
export const onSale = (offer: Offer): boolean => !!(offer.prices.year && offer.prices.month);

/** The amounts a page shows, or null where nothing is on sale or billing did not say the amounts: the page then shows none rather than a guess. */
export function pricesOf(list: PriceList | null, offer: Offer = offerOf(list)): Prices | null {
  if (!list?.currency || !onSale(offer)) return null;
  const amount = (product: string, period: string) => find(list, product, period)?.amount ?? null;
  const pair = (product: string): Amounts | null => {
    const year = amount(product, 'year'), month = amount(product, 'month');
    return year !== null && month !== null ? { year, month } : null;
  };
  const premium = pair('premium');
  if (!premium) return null;
  const founding = offer.founding ? amount('founding', 'year') : null;
  const essential = offer.essential ? pair('essential') : null;
  const family = offer.family ? pair('family') : null;
  const topup = offer.addons.pageTopup ? amount('page_topup', 'once') : null;
  return {
    currency: list.currency, premium, ...(founding !== null ? { founding: { year: founding } } : {}),
    ...(essential ? { essential } : {}), ...(family ? { family } : {}), ...(topup !== null ? { addons: { page_topup: topup } } : {}),
  };
}

/** The price of what is bought, by Spine's plan and interval (the founding price where it is offered), or of a thing bought once. */
export function priceFor(offer: Offer, plan: 'essential' | 'premium' | 'family', interval: 'month' | 'year', founding = false): string | null {
  if (plan === 'family') return offer.family?.[interval] ?? null;
  if (plan === 'essential') return offer.essential?.[interval] ?? null;
  return founding ? offer.founding?.price ?? null : interval === 'year' ? offer.prices.year : offer.prices.month;
}
