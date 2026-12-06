import type { AccountsStore } from 'spine-core/store/types.js';
import type { Standing } from './seat.js';
import type { FairUse } from './fair-use.js';
import { countersOf, roomOf } from './counters.js';
import { topupLeft } from './addons.js';
import { monthKey } from './totals.js';
import { utcMonth } from './window.js';

/**
 * The hidden ceiling on what an account's AI use may cost in a month (`plans/fair-use.ts`), in millionths of a euro: a base for what is not counted in pages (questions,
 * translation, sorting) and a sum for each page the account may read that month, so that nobody who has pages left to read, a top-up's or a yearly plan's import included,
 * meets it, while an account that reads nothing it is allowed is held to the base. The pages are those read this month and those still open to it: the month's (with what
 * carried), the import's and a top-up's. On a plan with seats the household's pool has its own, from the pool's pages; a top-up is the account's own, and counts in both.
 */
export interface Ceiling { account: number; pool: number | null }

export async function euroCeiling(store: AccountsStore, standing: Standing, userId: string, fair: FairUse, now: Date): Promise<Ceiling> {
  const e = standing.entitlements;
  const month = utcMonth(now);
  const [pages, imports] = await Promise.all([countersOf(store, e, 'pages', userId, standing.holder, now), countersOf(store, e, 'import', userId, standing.holder, now)]);
  const topup = await topupLeft(store, userId);
  const of = async (i: number, pool: boolean): Promise<number> => {
    const read = await store.usage.aiUsed(pool ? standing.holder : userId, monthKey('pages', month, pool));
    const open = (await roomOf(store, pages[i]!)) + (e.allowance.import > 0 ? await roomOf(store, imports[i]!) : 0) + topup;
    return Math.round((fair.monthly.baseEuros + fair.monthly.euroPerPage * (read + open)) * 1e6);
  };
  return { account: await of(0, false), pool: e.memberCap ? await of(1, true) : null };
}
