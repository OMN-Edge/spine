import type { AccountsStore } from 'spine-core/store/types.js';
import { logger } from 'spine-core/logger.js';
import { reasonOf } from '../failure.js';
import { TOPUP_PAGES, closeTopup, topupClosed, topupUse } from '../plans/addons.js';
import { alertBilling } from '../staff/notices.js';
import { billing, BillingError, customerNow, forgetCustomer, type Customer } from './client.js';

/**
 * Withdrawing from a purchase (the EU's fourteen days; docs/billing.md, "Withdrawing"): the billing service's, on its page. What is Spine's is what only Spine knows: how many pages of
 * a top-up were used, which the service works the refund out from, and taking back the ones that were not.
 */
export interface Topup { payment: string; used: number; until: string | null; open: boolean; allowed: boolean }

/** The account's top-ups as billing lists them, newest first. A thing bought once whose product is not on billing's list any more is one too: nothing else is sold once. */
const topupsIn = (customer: Customer) => customer.purchases.filter(p => p.addon === 'page_topup' || p.addon === null);

/** Each top-up with the pages used of it: `open` while billing would take a withdrawal from it, `allowed` while there are pages of it left to withdraw from too. */
export async function topupsOf(store: AccountsStore, userId: string, customer: Customer): Promise<Topup[]> {
  const bought = topupsIn(customer);
  const use = await topupUse(store, userId, bought.map(p => p.payment));
  return bought.map((p, n) => ({ payment: p.payment, used: use[n]!.used, until: p.withdrawal.until, open: p.withdrawal.allowed, allowed: p.withdrawal.allowed && use[n]!.unused > 0 }));
}

/**
 * The address of the service's page to withdraw on, with the pages used until now said first; null where there is nothing to withdraw from. One used whole is said too: the service may
 * hold a lower use from before, and offers one used whole no more.
 */
export async function withdrawalPage(store: AccountsStore, userId: string, language: string): Promise<string | null> {
  forgetCustomer(userId);
  const customer = await customerNow(userId);
  const topups = await topupsOf(store, userId, customer);
  const used = topups.filter(t => t.open).map(t => ({ payment: t.payment, used: t.used, total: TOPUP_PAGES }));
  // How the account stands is about to change.
  forgetCustomer(userId);
  if (!customer.withdrawal.allowed && !topups.some(t => t.allowed)) {
    for (const { payment, ...said } of used) await billing().sayUsed(userId, payment, said);
    return null;
  }
  return (await billing().withdrawalPage(userId, { used, language })).url;
}

/**
 * A top-up was withdrawn from: the service is told what had been used, where it was told nothing (a buyer may withdraw on its own pages, without Spine's), and the rest is taken back,
 * once. What the buyer was shown stands: pages read between that and the withdrawal are not theirs to pay for, and the operator is told where there were any.
 */
export async function topupWithdrawn(store: AccountsStore, userId: string, payment: string): Promise<void> {
  forgetCustomer(userId);
  const customer = await customerNow(userId);
  const listed = topupsIn(customer).map(p => p.payment);
  // One the service lists no more is counted by itself, as the newest.
  const payments = listed.includes(payment) ? listed : [payment];
  const { used } = (await topupUse(store, userId, payments))[payments.indexOf(payment)]!;
  // Asked after the count: one closed has no pages to count, and its use was said then.
  if (await topupClosed(store, userId, payment)) return;
  let refused = false;
  try { await billing().sayUsed(userId, payment, { used, total: TOPUP_PAGES }); } catch (err) {
    // Refused because something was said before, or because the service has the purchase no more: the pages go back all the same. Anything else is tried again with the event.
    if (!(err instanceof BillingError) || (err.body.code !== 'already_withdrawn' && err.status !== 404)) throw err;
    refused = err.status !== 404;
  }
  forgetCustomer(userId);
  if (!(await closeTopup(store, userId, payment, payments)) || !refused) return;
  const shown = customer.purchases.find(p => p.payment === payment)?.used?.used;
  if (shown === undefined || used <= shown) return;
  await alertBilling('pages used after a withdrawal page was opened', [`Account ${userId} withdrew from a top-up. ${used} of its ${TOPUP_PAGES} pages are used, and the sum to pay back was shown for ${shown}.`, 'What was shown to the buyer stands on the billing service\'s dashboard.']);
}

/** Makes up for withdrawals whose event never came, from how billing says the account stands: a request from the plan is noted, and a top-up's pages are taken back. Never fails the page that asked. */
export async function withdrawalsInStep(store: AccountsStore, userId: string, customer: Customer): Promise<void> {
  try {
    const { requested, requested_at: at } = customer.withdrawal;
    if (requested && !(await store.plans.withdrawalOf(userId))) await store.plans.setWithdrawal(userId, at ?? new Date().toISOString());
    for (const { payment, withdrawal } of topupsIn(customer)) if (withdrawal.requested && !(await topupClosed(store, userId, payment))) await topupWithdrawn(store, userId, payment);
  } catch (err) { logger.warn('a withdrawal billing tells of could not be applied yet', { account: userId, reason: reasonOf(err) }); }
}
