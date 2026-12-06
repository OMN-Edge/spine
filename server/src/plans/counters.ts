import type { AccountsStore } from 'spine-core/store/types.js';
import { meterKey, type Entitlements, type Meter } from 'spine-core/billing/plans.js';
import { importGrant, pagesAllowed } from './carry.js';
import { subscriptionOf } from '../billing/subscription.js';

/** A count kept under an account, and what it may hold. */
export interface Counter { user: string; key: string; limit: number }

/** What a meter allows: the plan's, or on a plan with seats what one account of it may use. */
function limitOf(e: Entitlements, meter: Meter, account: boolean): number {
  return account && e.memberCap ? e.memberCap[meter] : e.allowance[meter];
}

/**
 * The keys a call is counted under, and what each may hold: the account's own meter, and the plan's pool where the plan has seats (the account's first, the pool's
 * second). The pages carry from month to month (`plans/carry.ts`). Read by the relay's gate, which counts against them, and by the ceiling in euros, which grows with them.
 */
export async function countersOf(store: AccountsStore, e: Entitlements, meter: Meter, userId: string, holder: string, now: Date): Promise<Counter[]> {
  const limit = async (account: boolean, user: string): Promise<number> => (meter === 'pages'
    ? pagesAllowed(store, user, e, account && e.memberCap ? e.memberCap.pages : e.allowance.pages, now, !account && !!e.memberCap)
    // The one-off import is for yearly plans only (the paying account's subscription says which kind it is).
    : meter === 'import' && e.plan !== 'trial' ? importGrant(limitOf(e, meter, account), (await subscriptionOf(store, holder))?.interval ?? null)
    : limitOf(e, meter, account));
  if (!e.memberCap) return [{ user: userId, key: meterKey(meter, e, now), limit: await limit(false, userId) }];
  return [
    { user: userId, key: meterKey(meter, e, now), limit: await limit(true, userId) },
    { user: holder, key: meterKey(meter, e, now, true), limit: await limit(false, holder) },
  ];
}

/** Of `amount` just added to a count that is now `total`, how much was within its limit: from the total the store answered, so calls made at once cannot each take the same room. */
export const withinLimit = (limit: number, total: number, amount: number): number => Math.max(0, Math.min(amount, limit - (total - amount)));

/** What is left on a counter, never below nothing. */
export const roomOf = async (store: AccountsStore, c: Counter): Promise<number> => Math.max(0, c.limit - (await store.usage.aiUsed(c.user, c.key)));
