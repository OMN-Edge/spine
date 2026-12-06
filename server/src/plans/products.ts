import type { Enabled } from '../billing/provider.js';
import { offSale, onSalePrices, productOfPrice, type Period, type ProductTemplate } from 'billing-service/domain/products.js';

/**
 * What Spine sells, as the catalog's templates (`billing/products.ts`): which products there are and the periods and currency each is priced in. What each includes is `core/src/billing/plans.ts`;
 * the amounts are the operator's (the admin page), never written here. Euros are the one currency, as the pricing page shows one.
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

/** What the prefix of the provider's keys is, so Spine's products and prices are found again there and nothing else is touched. */
export const PROVIDER_PREFIX = 'spine';

/** What is on sale, from the catalog alone: the provider's price id of each plan's prices, or null where the catalog has none on sale. */
export interface Sale {
  /** Premium's two prices and the founding one. Without all three nothing is sold: Premium and the founding price cannot be taken off sale (`required`). */
  prices: { year: string | null; month: string | null; founding: string | null };
  /** The Essential plan's two prices, when it is on sale (both or neither). */
  essential: { year: string; month: string } | null;
  /** The family plan's two prices, when it is on sale (both or neither). */
  family: { year: string; month: string } | null;
  /** The thing bought once, by its own price when it is on sale (`plans/addons.ts`). */
  addons: { pageTopup: string | null };
}
export type Priced = Enabled & Sale;

/**
 * The configuration with what the operator's catalog has on sale: for each price a product has on sale that has been sent to the provider, that price's id. The catalog is the one
 * place prices are set (the admin page); the environment names none, so a catalog with nothing sent has nothing on sale and the pricing page and the checkout say so.
 */
export async function withCatalog(config: Enabled): Promise<Priced> {
  const [sale, gone] = await Promise.all([onSalePrices(config.provider), offSale()]);
  const at = (product: string, period: Period) => (gone.has(product) ? undefined : sale.get(`${product}:${period}:${CURRENCY}`));
  const pair = (product: string): { year: string; month: string } | null => {
    const year = at(product, 'year'), month = at(product, 'month');
    return year && month ? { year, month } : null;
  };
  return {
    ...config,
    prices: { year: at('premium', 'year') ?? null, month: at('premium', 'month') ?? null, founding: at('founding', 'year') ?? null },
    essential: pair('essential'),
    family: pair('family'),
    addons: { pageTopup: at('page_topup', 'once') ?? null },
  };
}

/** Every provider price the catalog has ever sent, by product: what a subscription on a price that has since been replaced is still known by. */
export const catalogProducts = (config: Enabled): Promise<Map<string, string>> => productOfPrice(config.provider);
