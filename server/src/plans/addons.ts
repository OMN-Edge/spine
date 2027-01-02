import type { AccountsStore } from 'spine-core/store/types.js';
import type { PlanId } from 'spine-core/billing/plans.js';
import { withinLimit } from './counters.js';

/**
 * The one thing that is bought once and not by subscription, and what it leaves behind: **the page top-up**, 100 more pages for adding, for Essential, Premium
 * and Family. They are used once the month's allowance (and what has carried) is, and they do not run out at the end of a month. The invitation bonus
 * (`invitations.ts`) adds pages the same way. They are counted on the buyer's own account in the usage counters (numbers, never content), apart from the
 * month's, so nothing forgets them. Each purchase is applied once, whatever number of times the payment provider tells of it (`grantOnce`).
 */
export type Addon = 'page_topup';
export const TOPUP_PAGES = 100;

const TOPUP_GRANTED = 'once:topup:granted';
const TOPUP_USED = 'once:topup:used';
/** How many top-ups were bought, and how many of them there were when a payment page for one was last opened. */
const TOPUP_BOUGHT = 'once:topup:bought';
const TOPUP_ASKED = 'once:topup:asked';

/** Who may buy it: the plans that add pages by the month. */
export const mayBuy = (_addon: Addon, plan: PlanId): boolean => plan === 'essential' || plan === 'premium' || plan === 'family';

/** Pages of the top-up that are left to add. */
export const topupLeft = async (store: AccountsStore, user: string): Promise<number> =>
  Math.max(0, (await store.usage.aiUsed(user, TOPUP_GRANTED)) - (await store.usage.aiUsed(user, TOPUP_USED)));
/** Pages that are not the month's and do not run out with it: a top-up's, and an invitation's. */
export const addExtraPages = (store: AccountsStore, user: string, pages: number): Promise<number> => store.usage.aiAdd(user, TOPUP_GRANTED, pages);
/** Uses pages of it, and answers how many of them there were (`counters.ts`). */
export const useTopup = async (store: AccountsStore, user: string, pages: number): Promise<number> =>
  withinLimit(await store.usage.aiUsed(user, TOPUP_GRANTED), await store.usage.aiAdd(user, TOPUP_USED, pages), pages);

/**
 * Takes back the pages of a purchase that was paid back (SECURITY.md S-135): the share of them that what was paid back so far is of what was paid, less what was taken for it before,
 * so several refunds of parts never take more than the purchase gave. `refund` names the refund (the event that told of it): one told again takes nothing more. Pages already used are
 * not owed: no more is taken than is left.
 */
export async function takeBack(store: AccountsStore, user: string, transactionId: string, refund: string, refundedMinor: number, paidMinor: number): Promise<number> {
  return store.transaction(async tx => {
    if (paidMinor <= 0 || refundedMinor <= 0) return 0;
    if ((await tx.usage.aiAdd(user, `addon-refund:${refund}:${transactionId}`, 1)) !== 1) return 0;
    // Kept against the payment whatever it was for and whether or not Spine has heard of it: events may come out of order, and the purchase's own then gives only what is left
    // (`grantOnce`). Adding to the count holds its row, so two refunds of one purchase are one after the other.
    await tx.usage.aiAdd(user, `addon:${transactionId}:refunded`, refundedMinor);
    if ((await tx.usage.aiUsed(user, `addon:${transactionId}:paid`)) === 0) await tx.usage.aiAdd(user, `addon:${transactionId}:paid`, paidMinor);
    return (await tx.usage.aiUsed(user, `addon:${transactionId}`)) === 0 ? 0 : takeWhatIsDue(tx, user, transactionId);
  });
}

/** Takes the pages of a purchase that what was paid back of it so far is worth, less those taken for it before, and no more than are left. */
async function takeWhatIsDue(tx: AccountsStore, user: string, transactionId: string): Promise<number> {
  const paid = await tx.usage.aiUsed(user, `addon:${transactionId}:paid`);
  if (paid === 0) return 0;
  const refunded = await tx.usage.aiUsed(user, `addon:${transactionId}:refunded`);
  const due = Math.round(TOPUP_PAGES * Math.min(1, refunded / paid)) - (await tx.usage.aiUsed(user, `addon:${transactionId}:back`));
  if (due <= 0) return 0;
  await tx.usage.aiAdd(user, `addon:${transactionId}:back`, due);
  const taken = Math.min(due, await topupLeft(tx, user));
  await tx.usage.aiAdd(user, TOPUP_USED, taken);
  return taken;
}

/** What a purchase of pages stands at: how many of its pages were read, and how many are left of it. Those taken back when it was paid back are neither. */
export interface TopupUse { used: number; unused: number }

/**
 * How many pages of each of these purchases were used, newest purchase first. Pages are counted together and not by purchase, so what is left is taken to be of the newest: the
 * oldest purchase's, and pages an invitation gave, are used first. One whose payment Spine has not been told of yet has all of its pages.
 */
export async function topupUse(store: AccountsStore, user: string, payments: string[]): Promise<TopupUse[]> {
  let left = await topupLeft(store, user);
  const found: TopupUse[] = [];
  for (const payment of payments) {
    const given = (await store.usage.aiUsed(user, `addon:${payment}`)) > 0;
    const own = Math.max(0, TOPUP_PAGES - (await store.usage.aiUsed(user, `addon:${payment}:back`)));
    const unused = given ? Math.min(own, left) : own;
    if (given) left -= unused;
    found.push({ used: own - unused, unused });
  }
  return found;
}

/** Whether the purchase was withdrawn from and its pages taken back already. */
export const topupClosed = async (store: AccountsStore, user: string, payment: string): Promise<boolean> => (await store.usage.aiUsed(user, `addon:${payment}:withdrawn`)) > 0;

/**
 * Closes a purchase that was withdrawn from: takes back the pages of it that are not used, counted here and not before, so a refund of it told meanwhile is not taken from another
 * purchase. `payments` are the account's purchases, newest first, this one among them. Nothing of it is taken again when it is paid back, and one Spine is told of only afterwards
 * gives nothing (`grantOnce`). False where it was closed before.
 */
export async function closeTopup(store: AccountsStore, user: string, payment: string, payments: string[]): Promise<boolean> {
  return store.transaction(async tx => {
    // The row a refund and the purchase's own event hold too (`takeBack`, `grantOnce`).
    await tx.usage.aiAdd(user, `addon:${payment}:refunded`, 0);
    if ((await tx.usage.aiAdd(user, `addon:${payment}:withdrawn`, 1)) !== 1) return false;
    const { unused } = (await topupUse(tx, user, payments))[payments.indexOf(payment)]!;
    const back = await tx.usage.aiUsed(user, `addon:${payment}:back`);
    await tx.usage.aiAdd(user, `addon:${payment}:back`, Math.max(0, TOPUP_PAGES - back));
    if ((await tx.usage.aiUsed(user, `addon:${payment}`)) > 0) await tx.usage.aiAdd(user, TOPUP_USED, unused);
    return true;
  });
}

/** Applies one purchase, once: the transaction's id is counted under the account and only the call that finds it first grants. One paid back before Spine heard of it gives what is left, and one withdrawn from gives nothing. */
export async function grantOnce(store: AccountsStore, user: string, _addon: Addon, transactionId: string): Promise<boolean> {
  // The mark and the pages are one step: a failure between them would otherwise leave a paid purchase marked as given and never given.
  return store.transaction(async tx => {
    // Holds the row a refund of it adds to, so a refund told at the same moment is wholly before this or wholly after.
    await tx.usage.aiAdd(user, `addon:${transactionId}:refunded`, 0);
    if ((await tx.usage.aiAdd(user, `addon:${transactionId}`, 1)) !== 1) return false;
    if ((await tx.usage.aiUsed(user, `addon:${transactionId}:withdrawn`)) === 0) await tx.usage.aiAdd(user, TOPUP_GRANTED, TOPUP_PAGES);
    await tx.usage.aiAdd(user, TOPUP_BOUGHT, 1);
    await takeWhatIsDue(tx, user, transactionId);
    return true;
  });
}

/** Notes that a payment page for a top-up is being opened: `topupArrived` then waits for a purchase later than those made so far. */
export const noteTopupAsked = (store: AccountsStore, user: string): Promise<void> => store.transaction(async tx => {
  const behind = (await tx.usage.aiUsed(user, TOPUP_BOUGHT)) - (await tx.usage.aiUsed(user, TOPUP_ASKED));
  if (behind !== 0) await tx.usage.aiAdd(user, TOPUP_ASKED, behind);
});
/** Whether the top-up whose payment page was opened last has been paid for: the page a buyer comes back to says so by this, and not by pages that were left before. */
export const topupArrived = async (store: AccountsStore, user: string): Promise<boolean> => (await store.usage.aiUsed(user, TOPUP_BOUGHT)) > (await store.usage.aiUsed(user, TOPUP_ASKED));
