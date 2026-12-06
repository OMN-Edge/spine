import { getAccountsStore } from 'spine-core/store/index.js';
import type { AccountsStore } from 'spine-core/store/types.js';
import type { BillingStore } from 'billing-service/store/port.js';

/**
 * Billing's store port (`billing-service/store/port.ts`) satisfied by Spine's accounts store, while billing runs in this process (step 1 of docs/billing-service.md): the same tables,
 * reached through the repositories billing's own code asks for, which the compiler checks here. A customer is an account, by its id. Step 2 gives billing a database of its own and
 * this file goes.
 */
export function billingStoreOf(store: AccountsStore): BillingStore {
  return {
    billing: store.billing,
    catalog: store.catalog,
    settings: store.settings,
    metrics: store.metrics,
    customers: { exists: async ref => (await store.users.findById(ref)) !== null },
    // A mark under the account in the usage counters (numbers, never content), taken once.
    marks: { take: async (ref, key) => (await store.usage.aiUsed(ref, key)) === 0 && (await store.usage.aiAdd(ref, key, 1)) === 1 },
  };
}

/** The port over the store this process keeps, asked for at each use (a test replaces it). */
export const billingStore = (): BillingStore => billingStoreOf(getAccountsStore());
