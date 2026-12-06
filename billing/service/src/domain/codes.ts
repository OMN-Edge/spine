import type { DiscountCode, ProviderCodes } from '../plugins/payments/provider.js';

/**
 * Discount codes at checkout (`api/app.ts`): the provider holds a code and applies it to what it charges; billing checks one before it is used, so the buyer is told on the app's
 * page why a code does not apply, and works out what the order then costs, to show it. The amounts here are what the page shows; what is charged is the provider's, made from the
 * same code and price.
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
 * Whether `typed` can be used for a purchase of the provider's product `productId` by a customer that has (or has not) paid before. The provider checks the same when it
 * charges; this is so the person is told before, in words of its own.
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

/** What the operator sent for a new code, checked; or what is wrong with it. `products` are the app's products a code may be for (`AppProfile.discountable`). */
export function readNewCode(body: unknown, products: readonly string[], now = new Date()): { ok: true; code: Omit<DiscountCode, 'id' | 'timesRedeemed' | 'active' | 'productIds'> & { products: string[] } } | { ok: false; error: string } {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const code = typeof b.code === 'string' ? b.code.trim().toUpperCase() : '';
  if (!CODE_TEXT.test(code)) return { ok: false, error: 'a code is 2 to 40 letters, digits and dashes' };
  const pct = b.percent_off;
  if (typeof pct !== 'number' || !Number.isFinite(pct) || pct <= 0 || pct > 100 || Math.round(pct * 100) !== pct * 100) return { ok: false, error: 'the discount is a percentage from 0.01 to 100' };
  const duration = b.duration;
  if (duration !== 'once' && duration !== 'repeating' && duration !== 'forever') return { ok: false, error: 'for how long is the first payment, a number of months, or as long as the plan runs' };
  const months = duration === 'repeating' ? b.months : null;
  if (duration === 'repeating' && !(typeof months === 'number' && Number.isInteger(months) && months >= 1 && months <= 36)) return { ok: false, error: 'the months are a whole number from 1 to 36' };
  const chosen = Array.isArray(b.products) ? b.products : [];
  if (chosen.some(p => !products.includes(p as string))) return { ok: false, error: `a code is for ${products.join(', ')}` };
  const max = b.max_redemptions ?? null;
  if (max !== null && !(typeof max === 'number' && Number.isInteger(max) && max >= 1 && max <= 100_000)) return { ok: false, error: 'the number of uses is a whole number from 1, or none for no limit' };
  const until = b.expires_on ?? null;
  let expiresAt: string | null = null;
  if (until !== null) {
    if (typeof until !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(until) || Number.isNaN(Date.parse(`${until}T23:59:59Z`))) return { ok: false, error: 'the last day is a date, YYYY-MM-DD' };
    expiresAt = `${until}T23:59:59.000Z`;
    if (Date.parse(expiresAt) <= now.getTime()) return { ok: false, error: 'the last day has passed' };
  }
  return { ok: true, code: { code, percentOff: pct, duration, months: duration === 'repeating' ? (months as number) : null, products: chosen as string[], firstTimeOnly: b.first_time_only === true, maxRedemptions: max as number | null, expiresAt } };
}
