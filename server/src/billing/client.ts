import { BillingError, onoratApi, type Customer, type OnoratApi, type PriceList } from '@omn-edge/onorat-client';
import { settingsNow } from './settings.js';

export { BillingError };
export type { BillingEvent, Company, Customer, PaymentReason, PriceList, Subscription, SubscriptionChange } from '@omn-edge/onorat-client';

/**
 * How Spine reaches billing: the service's app API over HTTP (`docs/billing.md`), and nothing of the payment, invoicing or tax providers behind it. This folder is the only place that
 * names the service's client (S16). A customer there is an account's id: the service is told the address to write to when something is bought, and nothing of the records.
 *
 * Two clients over the same settings: what a page waits for (prices, the seller, how a customer stands) is given up after four seconds, since Spine has its own copy of the plan
 * (`subscription.ts`) to show; what buys or changes something is given longer, because the service asks the payment provider before it answers and giving up says nothing of the outcome.
 */
export type BillingClient = Pick<OnoratApi, 'prices' | 'seller' | 'customer' | 'checkout' | 'changePreview' | 'change' | 'retry' | 'portal' | 'setRenewal' | 'deleteCustomer' | 'withdrawal'
  | 'requestWithdrawal' | 'endSubscription' | 'invoices' | 'invoicePdf' | 'grant' | 'revokeGrant'>;

const READ_MS = 4_000;
const CHANGE_MS = 25_000;

let fetching: typeof fetch | undefined;
/** For the tests: what the calls are made with, in place of the platform's `fetch`. Forgets what was kept. */
export function useBillingFetch(given: typeof fetch | undefined): void { fetching = given; forgetBilling(); }

const clientOf = (timeoutMs: number): BillingClient => {
  const { url, key } = settingsNow();
  return onoratApi({ url, key, timeoutMs, ...(fetching ? { fetch: fetching } : {}) });
};

/** The billing client, for what buys, changes or fetches a document. */
export const billing = (): BillingClient => clientOf(CHANGE_MS);
const reads = (): BillingClient => clientOf(READ_MS);

/** An answer kept for a while, asked for once however many wait for it. Where the service does not answer, the last answer stands for `staleMs` more. */
function kept<T>(ask: () => Promise<T>, forMs: number, staleMs: number) {
  let held: { value: T; at: number } | null = null;
  let asking: Promise<T> | null = null;
  return {
    async get(): Promise<T> {
      const now = Date.now();
      if (held && now - held.at < forMs) return held.value;
      if (!asking) {
        // An answer that comes after `forget` is given to who asked for it, and not kept.
        const mine: Promise<T> = ask().then(value => { if (asking === mine) held = { value, at: Date.now() }; return value; }).finally(() => { if (asking === mine) asking = null; });
        asking = mine;
      }
      try { return await asking; } catch (err) {
        if (held && now - held.at < forMs + staleMs) return held.value;
        throw err;
      }
    },
    forget() { held = null; asking = null; },
  };
}

const HOUR = 3600e3;
const prices = kept<PriceList | null>(() => reads().prices(), 60_000, HOUR);
const seller = kept(() => reads().seller(), 10 * 60_000, 24 * HOUR);

/** The prices on sale, asked for at most once a minute: the pricing page is public, and each view of it is not a call. Null where selling is off. */
export const pricesNow = (): Promise<PriceList | null> => prices.get();
/** Who sells, as the invoices name it, asked for at most every ten minutes: every page's footer names it. */
export const sellerNow = () => seller.get();
/** After a purchase was refused for want of places: the prices are asked for again. */
export const forgetPrices = (): void => prices.forget();

/** How a customer stands, kept for a few seconds per account: many screens ask for the plan, and one that opens four of them makes one call. */
const customers = new Map<string, { value: Promise<Customer>; at: number; refreshed: boolean }>();
const CUSTOMER_MS = 20_000;
/** A buyer just back from paying asks every two seconds; the payment provider is asked again at most this often. */
const REFRESH_MS = 5_000;
const MOST = 2_000;

export function customerNow(userId: string, { refresh = false }: { refresh?: boolean } = {}): Promise<Customer> {
  const now = Date.now();
  const hit = customers.get(userId);
  if (hit && now - hit.at < (refresh ? (hit.refreshed ? REFRESH_MS : 0) : CUSTOMER_MS)) return hit.value;
  const value = reads().customer(userId, refresh ? { refresh: true } : {});
  const entry = { value, at: now, refreshed: refresh };
  customers.delete(userId);
  customers.set(userId, entry);
  // The oldest go first (a Map keeps the order they were put in), so the map does not grow with the accounts.
  while (customers.size > MOST) customers.delete(customers.keys().next().value!);
  value.catch(() => { if (customers.get(userId) === entry) customers.delete(userId); });
  return value;
}
/** After anything that changes how the account stands: the next page asks again. */
export const forgetCustomer = (userId: string): void => { customers.delete(userId); };

function forgetBilling(): void { prices.forget(); seller.forget(); customers.clear(); }
