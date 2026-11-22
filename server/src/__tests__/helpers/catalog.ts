import { getAccountsStore } from 'spine-core/store/index.js';
import { SPINE_PRODUCTS } from '../../plans/products.js';

/** What the tests sell unless they say otherwise: Premium's two prices and the founding one, as the provider's ids. */
export const PREMIUM_SALE: Record<string, string> = { 'premium:year': 'pri_year', 'premium:month': 'pri_month', 'founding:year': 'pri_founding' };
export const ESSENTIAL_SALE: Record<string, string> = { 'essential:year': 'pri_essential_year', 'essential:month': 'pri_essential_month' };
export const FAMILY_SALE: Record<string, string> = { 'family:year': 'pri_family_year', 'family:month': 'pri_family_month' };
export const TOPUP_SALE: Record<string, string> = { 'page_topup:once': 'pri_topup' };

/**
 * Puts exactly these prices on sale in the operator's catalog, as if each had been sent to Stripe (`product:period` to the provider's price id): the catalog is where what is sold is
 * kept, and the environment names no price. A product the call does not name goes off sale. Where a price is already linked to the id it is left as it is.
 */
export async function setSale(sale: Record<string, string | [string, number]> = PREMIUM_SALE, provider = 'stripe'): Promise<void> {
  const catalog = getAccountsStore().catalog;
  const at = new Date().toISOString();
  const named = new Set(Object.keys(sale).map(k => k.split(':')[0]!));
  for (const t of SPINE_PRODUCTS) {
    const existing = (await catalog.products()).find(p => p.id === t.id);
    await catalog.saveProduct({ id: t.id, name: existing?.name ?? t.name, description: existing?.description ?? null, on_sale: named.has(t.id) ? 1 : 0 }, at);
  }
  for (const [key, given] of Object.entries(sale)) {
    const [providerPriceId, amountMinor] = typeof given === 'string' ? [given, 1000] : given;
    const [product, period] = key.split(':') as [string, 'month' | 'year' | 'once'];
    if ((await catalog.links(provider)).some(l => l.provider_price_id === providerPriceId && !l.archived_at)) continue;
    const version = await catalog.addPrice({ product_id: product, period, currency: 'EUR', amount_minor: amountMinor }, at);
    await catalog.saveLink({ price_id: version.id, provider, provider_product_id: `prod_${product}`, provider_price_id: providerPriceId, synced_at: at });
  }
}
