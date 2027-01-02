import { BillingError, onoratApi, type Customer, type OnoratApi, type PriceList } from '@omn-edge/onorat-client';
import { logFailure } from '../failure.js';
import { pageAddress } from './address.js';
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
  | 'withdrawalPage' | 'sayUsed' | 'invoices' | 'invoicePdf' | 'grant' | 'revokeGrant' | 'sendUse' | 'previewUse' | 'usePage'>;

const READ_MS = 4_000;
const CHANGE_MS = 25_000;

let fetching: typeof fetch | undefined;
/** For the tests: what the calls are made with, in place of the platform's `fetch`. Forgets what was kept. */
export function useBillingFetch(given: typeof fetch | undefined): void { fetching = given; forgetBilling(); }

const clientOf = (timeoutMs: number): BillingClient => {
  const { url, key } = settingsNow();
  const api = onoratApi({ url, key, timeoutMs, ...(fetching ? { fetch: fetching } : {}) });
  // Every address the service answers with, for a browser to be sent to, is checked here and nowhere else (`address.ts`).
  return {
    ...api,
    checkout: async (ref, input) => ({ url: pageAddress((await api.checkout(ref, input)).url) }),
    withdrawalPage: async (ref, input) => ({ url: pageAddress((await api.withdrawalPage(ref, input)).url) }),
    usePage: async (ref, input) => ({ url: pageAddress((await api.usePage(ref, input)).url) }),
    portal: async (ref, action) => ({ url: pageAddress((await api.portal(ref, action)).url) }),
    change: async (ref, input) => { const made = await api.change(ref, input); return made.changed ? made : { changed: false, confirm_url: pageAddress(made.confirm_url) }; },
    retry: async ref => { const tried = await api.retry(ref); return tried.status === 'confirm' ? { status: 'confirm', url: pageAddress(tried.url) } : tried; },
  };
};

/** The billing client, for what buys, changes or fetches a document. */
export const billing = (): BillingClient => clientOf(CHANGE_MS);
const reads = (): BillingClient => clientOf(READ_MS);

/** What a customer's month of a plan billed by use comes to, as the service has it: null where it has no such plan running. */
export async function useSoFar(ref: string) {
  try { return await reads().previewUse(ref); } catch (err) {
    if (err instanceof BillingError && err.status === 409) return null;
    throw err;
  }
}

/** How long a failure is remembered: while the service hangs, one caller in this many milliseconds waits for it to be given up, and the others are answered at once. */
const FAILED_MS = 15_000;

/**
 * An answer kept for a while, asked for once however many want it. Past `forMs` it is still given, at once, for `staleMs` more, and asked for again behind the answer: a page does not
 * wait on the service for something it has. A failure is remembered for some seconds.
 */
function kept<T>(ask: () => Promise<T>, forMs: number, staleMs: number) {
  let held: { value: T; at: number } | null = null;
  let asking: Promise<T> | null = null;
  let failed: { why: unknown; at: number } | null = null;
  const usable = () => (held && Date.now() - held.at < forMs + staleMs ? held : null);
  const fresh = () => (held && Date.now() - held.at < forMs ? held : null);
  const resting = () => failed !== null && Date.now() - failed.at < FAILED_MS;
  const again = (): Promise<T> => {
    if (asking) return asking;
    if (resting()) return Promise.reject(failed!.why);
    // What comes after `forget` is given to who asked for it, and not kept.
    const mine: Promise<T> = (async () => ask())().then(
      value => { if (asking === mine) { held = { value, at: Date.now() }; failed = null; } return value; },
      why => { if (asking === mine) failed = { why, at: Date.now() }; throw why; },
    ).finally(() => { if (asking === mine) asking = null; });
    asking = mine;
    return mine;
  };
  /** What is held now, with a newer answer asked for behind it where it is due; undefined where there is none. */
  const known = (): T | undefined => {
    if (!fresh() && !asking && !resting()) again().catch(logFailure('asking billing again behind an answer it gave before'));
    return usable()?.value;
  };
  return {
    known,
    /** The answer, at once where one is held; `fresh`: one no older than `forMs`, waited for, and the one held where it does not come. */
    async get({ fresh: wanted = false }: { fresh?: boolean } = {}): Promise<T> {
      const now = wanted ? fresh() : usable();
      if (now) { if (!wanted) known(); return now.value; }
      try { return await again(); } catch (err) {
        const last = usable();
        if (last) return last.value;
        throw err;
      }
    },
    forget() { held = null; asking = null; failed = null; },
  };
}

const HOUR = 3600e3;
const prices = kept<PriceList | null>(() => reads().prices(), 60_000, HOUR);
const seller = kept(() => reads().seller(), 10 * 60_000, 24 * HOUR);

/** The prices on sale, asked for at most once a minute: the pricing page is public, and each view of it is not a call. Null where selling is off. `fresh`, for a purchase: not older than that minute, unless the service gives no newer one. */
export const pricesNow = (options?: { fresh?: boolean }): Promise<PriceList | null> => prices.get(options);
/** Who sells, as the invoices name it, asked for at most every ten minutes: every page's footer names it. */
export const sellerNow = () => seller.get();
/** The same for a page that must not wait for it (the sign-in page): what is known, or undefined, with the answer asked for behind it. */
export const sellerKnown = () => seller.known();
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
