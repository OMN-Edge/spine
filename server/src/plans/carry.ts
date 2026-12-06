import type { AccountsStore } from 'spine-core/store/types.js';
import { meterKey, type Entitlements } from 'spine-core/billing/plans.js';
import { carriedMonths, carriedPages } from 'spine-core/billing/carry.js';
import { utcMonth } from './window.js';

/** The month a paid plan began to count pages for an account or a pool, kept as YYYYMM (a number, with no month in its name, so nothing forgets it). */
const SINCE = 'bank:since';
const encode = (month: string): number => Number(month.replace('-', ''));
const decode = (n: number): string => `${Math.floor(n / 100)}-${String(n % 100).padStart(2, '0')}`;

async function sinceOf(store: AccountsStore, user: string, month: string): Promise<string> {
  let n = await store.usage.aiUsed(user, SINCE);
  if (n === 0) { await store.usage.aiAdd(user, SINCE, encode(month)); n = await store.usage.aiUsed(user, SINCE); }
  // Calls made at once that found none each added it, so the count is the month so many times over: the first division of it that gives a month not ahead of this one is the month.
  for (let times = 1; n / times >= 200001; times++) {
    const one = n / times;
    if (Number.isInteger(one) && one % 100 >= 1 && one % 100 <= 12 && decode(one) <= month) return decode(one);
  }
  return month;
}

/**
 * The pages an account, or the plan's pool under the account that pays, may add by the end of this month: what carries from the months before and this
 * month's allowance (`plans/carry.ts`). On a plan that carries nothing it is the allowance. `user` is where the count is kept and `pool` says whether it is the pool's.
 */
export async function pagesAllowed(store: AccountsStore, user: string, e: Entitlements, grant: number, now: Date, pool: boolean): Promise<number> {
  if (e.carryMonths <= 1 || e.aiPeriod !== 'month') return grant;
  const month = utcMonth(now);
  const since = await sinceOf(store, user, month);
  const months = carriedMonths(since, month);
  const used = new Map<string, number>();
  for (const m of months) used.set(m, await store.usage.aiUsed(user, meterKey('pages', e, new Date(`${m}-15T00:00:00Z`), pool)));
  return carriedPages(grant, e.carryMonths, since, month, m => used.get(m) ?? 0);
}

/**
 * The one-off import an account, or the plan's pool, may read: **only a yearly plan has one**, and it has all of it at once. A monthly plan has none (a
 * person who pays by the month adds pages by the month; reading a whole archive is what the yearly plan is for), and so has the trial, whose 100 pages are
 * in all. `interval` is the paying account's subscription.
 */
export const importGrant = (grant: number, interval: 'month' | 'year' | null): number => (interval === 'year' ? grant : 0);
