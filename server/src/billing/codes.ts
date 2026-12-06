import type { DiscountCode, ProviderCodes } from 'billing-service/plugins/payments/provider.js';

/**
 * Discount codes on Spine's checkout (`routes/billing.ts`, the page `web/src/pages/Checkout.tsx`): the provider holds a code and applies it to what it charges; Spine checks
 * one before it is used, so the person is told on its own page why a code does not apply, and works out what the order then costs, to show it. The amounts here are what the
 * page shows; what is charged is the provider's, made from the same code and price.
 */

/** Why a code cannot be used, as the page says it (the code typed is named by the page, not here). */
export const CODE_PROBLEMS = {
  code_unknown: 'there is no such code',
  code_off: 'this code is no longer valid',
  code_expired: 'this code has expired',
  code_used_up: 'this code has been used as many times as it may be',
  code_other_plan: 'this code is not for this purchase',
  code_first_purchase: 'this code is for a first purchase, and this account has paid for a plan before',
} as const;
export type CodeProblem = keyof typeof CODE_PROBLEMS;

/** What a code may look like when typed: the characters a provider takes, and a sensible length. */
export const CODE_TEXT = /^[A-Za-z0-9-]{2,40}$/;

export type CodeCheck = { ok: true; code: DiscountCode } | { ok: false; problem: CodeProblem };

/**
 * Whether `typed` can be used for a purchase of the provider's product `productId` by an account that has (or has not) paid before. The provider checks the same when it
 * charges; this is so the person is told here, in Spine's words.
 */
export async function checkCode(codes: ProviderCodes, typed: string, purchase: { productId: string | null; paidBefore: boolean; now?: Date }): Promise<CodeCheck> {
  if (!CODE_TEXT.test(typed)) return { ok: false, problem: 'code_unknown' };
  const code = await codes.find(typed);
  if (!code) return { ok: false, problem: 'code_unknown' };
  const now = purchase.now ?? new Date();
  if (code.expiresAt && Date.parse(code.expiresAt) <= now.getTime()) return { ok: false, problem: 'code_expired' };
  if (code.maxRedemptions !== null && code.timesRedeemed >= code.maxRedemptions) return { ok: false, problem: 'code_used_up' };
  if (!code.active) return { ok: false, problem: 'code_off' };
  if (code.productIds && (!purchase.productId || !code.productIds.includes(purchase.productId))) return { ok: false, problem: 'code_other_plan' };
  if (code.firstTimeOnly && purchase.paidBefore) return { ok: false, problem: 'code_first_purchase' };
  return { ok: true, code };
}

export interface Order {
  /** The price, in the minor unit. */
  priceMinor: number;
  discountMinor: number;
  /** What is paid now. */
  todayMinor: number;
  /** What the next payment will be, or null for a thing bought once. */
  renewsMinor: number | null;
}

/**
 * What an order costs with a code: a percentage off the price, rounded to the minor unit as the provider rounds it (a sandbox preview took 30% of 19,99 as 6,00). The next
 * payment keeps the discount where the code lasts beyond the first period: for as long as the plan runs, or for more months than the first period covers.
 */
export function orderOf(priceMinor: number, interval: 'month' | 'year' | null, code: Pick<DiscountCode, 'percentOff' | 'duration' | 'months'> | null): Order {
  const discountMinor = code ? Math.min(priceMinor, Math.round((priceMinor * code.percentOff) / 100)) : 0;
  const todayMinor = priceMinor - discountMinor;
  if (interval === null) return { priceMinor, discountMinor, todayMinor, renewsMinor: null };
  const periodMonths = interval === 'year' ? 12 : 1;
  const lasts = !!code && (code.duration === 'forever' || (code.duration === 'repeating' && (code.months ?? 0) > periodMonths));
  return { priceMinor, discountMinor, todayMinor, renewsMinor: lasts ? todayMinor : priceMinor };
}
