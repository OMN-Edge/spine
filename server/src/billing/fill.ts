import type { BillingClient } from 'billing-client/index.js';
import { getAccountsStore } from 'spine-core/store/index.js';
import type { AccountsStore } from 'spine-core/store/types.js';
import { billing } from './client.js';
import { EARLIER_FOUNDING_MARK, planStateOf } from './subscription.js';

/**
 * Fills Spine's copy of the plans (`subscription.ts`) for every account billing has a subscription for and Spine has no copy of: a database from before the copy, or an event that
 * never arrived. Asked of billing through its client (the operator's list of subscriptions, a page at a time), never read from billing's tables. Run when the server and the jobs
 * process start: a copy that exists is never touched (`plans.fill` writes only where there is none, so an event that came first stands, and any number of instances may run it at
 * once), so after the first start it finds nothing to do. Where it filled any, the open withdrawals are noted from billing's list too, for the accounts with none noted.
 * Answers how many accounts it filled.
 */
export async function fillPlanCopies(store: AccountsStore = getAccountsStore(), client: BillingClient = billing(), page = 200): Promise<number> {
  // What billing says now: a word it gives after this moment (an event) is later, and replaces what is filled.
  const readAt = new Date().toISOString();
  let filled = 0;
  for (let offset = 0; ;) {
    const { total, subscriptions } = await client.admin.subscriptions({ limit: page, offset });
    for (const row of subscriptions) {
      if ((await store.plans.get(row.customer)) || !(await store.users.findById(row.customer))) continue;
      if (!(await store.plans.fill(row.customer, planStateOf(row.subscription), readAt))) continue;
      filled++;
      // A founding place this account holds, or held and marked before the copy, was counted when it was taken: it is marked here and not counted again.
      if (row.subscription.founding || (await store.usage.aiUsed(row.customer, EARLIER_FOUNDING_MARK)) > 0) await store.plans.takeFounding(row.customer);
    }
    offset += subscriptions.length;
    if (subscriptions.length === 0 || offset >= total) break;
  }
  if (filled > 0) {
    for (let offset = 0; ;) {
      const { total, requests } = await client.admin.withdrawals({ limit: page, offset });
      for (const request of requests) {
        if ((await store.plans.withdrawalOf(request.customer)) === null) await store.plans.setWithdrawal(request.customer, request.requested_at);
      }
      offset += requests.length;
      if (requests.length === 0 || offset >= total) break;
    }
  }
  return filled;
}
