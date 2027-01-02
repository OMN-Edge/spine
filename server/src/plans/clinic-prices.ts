import type { ClinicCharge, ClinicPrices } from 'spine-core/billing/clinic-plans.js';
import type { PriceList } from '../billing/client.js';

/**
 * What keeping clinics' records costs, in the prices the billing service has on sale (docs/billing.md, "Clinics"): a plan billed by use (`clinics`) and what it counts, by the ids they have
 * there. What each size holds is `core/src/billing/clinic-plans.ts`.
 */
export const CLINICS_PLAN = 'clinics';
const ITEM = { small: 'clinic_small', medium: 'clinic_medium', large: 'clinic_large', storage: 'clinic_storage' } as const;

export interface ClinicOffer { price: string; currency: string; prices: ClinicPrices }

/** Null where clinic plans are not on sale: the plan, one of its sizes or the currency is missing. Nothing is then asked of an app. */
export function clinicOfferOf(list: PriceList | null): ClinicOffer | null {
  const plan = list?.prices.find(p => p.product === CLINICS_PLAN && p.by_use);
  if (!list?.currency || !plan) return null;
  const unit = (key: keyof typeof ITEM) => list.items.find(i => i.product === ITEM[key])?.unit_minor;
  const [small, medium, large, storage] = [unit('small'), unit('medium'), unit('large'), unit('storage')];
  if (small === undefined || medium === undefined || large === undefined || storage === undefined) return null;
  return { price: plan.id, currency: list.currency, prices: { small, medium, large, storage } };
}

/** What is told to billing of a month: how many clinics of each size, and the extras of them all. */
export function useLines(charges: Array<ClinicCharge | null>): Array<{ product: string; quantity: number }> {
  const count: Record<string, number> = {};
  const add = (product: string, n: number) => { if (n > 0) count[product] = (count[product] ?? 0) + n; };
  for (const c of charges) if (c) { add(ITEM[c.plan], 1); add(ITEM.storage, c.extra); }
  return Object.values(ITEM).filter(p => count[p]).map(product => ({ product, quantity: count[product]! }));
}
