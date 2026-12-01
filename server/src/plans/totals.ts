import type { Count } from 'spine-core/billing/plans.js';

/**
 * What an account has done in all: the pages read for it, the questions answered and the pages translated, kept apart from the month counts (the key has no
 * month, so nothing forgets it) and always the account's own, never a pool's. Numbers only, shown on the account page as things done.
 */
export const totalKey = (count: Count): string => `total:${count}`;
/**
 * What an account, or a plan's pool under the account that pays, did in one month, whatever paid for it: the pages read (the month's, the import's or a top-up's), the
 * questions asked, the pages translated. The ceiling in euros counts the pages (`plans/ceiling.ts`), and the admin page divides what each kind of work cost by them.
 */
export const monthKey = (count: Count, month: string, pool = false): string => `${pool ? 'pool:' : ''}${month}:done:${count}`;

export const TOTALS = ['pages', 'messages', 'translated'] as const satisfies readonly Count[];
