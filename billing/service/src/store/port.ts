import type { AnafStore, StoredDocument } from '../plugins/tax/anaf/store.js';

/**
 * What billing asks of its store, written here and not taken from an app's. Until billing has a database of its own (docs/billing-service.md, step 2) the app that runs it in its
 * process satisfies it with its own (Spine's adapter is `server/src/billing/store.ts`: the same tables), which is checked by the compiler where the adapter hands it over. Methods
 * are written as methods, so a store whose records are narrower (a plan that is one of the app's own names) fits. `user_id` on a row is the app's reference for its customer.
 */

/** What a customer pays for. One row per customer; none means it has never subscribed. */
export interface SubscriptionRecord {
  user_id: string;
  /** Who bills it: a payment provider's id, or `operator` for one the operator granted. */
  provider: string;
  customer_id: string | null;
  subscription_id: string | null;
  interval: 'month' | 'year' | null;
  /** What it is a subscription to: the app's own name for it. */
  plan: string;
  /** The provider's word: active, trialing, past_due, paused, canceled. */
  status: string;
  /** Pays the capped price, locked for as long as the subscription runs. */
  founding: boolean;
  current_period_end: string | null;
  cancel_scheduled: boolean;
  updated_at: string;
  /** When this subscription was bought; the store keeps it through renewals. Absent on a row from before it was kept. */
  started_at?: string | null;
}

export type InvoiceState = 'pending' | 'issued' | 'done' | 'failed' | 'check';

export interface QueuedInvoice {
  /** The provider's reference for the payment: one invoice for each. */
  ref: string;
  user_id: string | null;
  state: InvoiceState;
  attempts: number;
  /** Not before this (ISO). */
  next_attempt_at: string;
  /** What went wrong the last time, in the issuer's words (never what was sent), cut short. */
  last_error: string | null;
  /** The issuing service's own id, series and number of the invoice, once it is made. */
  issuer_ref: string | null;
  series: string | null;
  number: string | null;
  /** Where an invoice that stopped had got to (`pending` or `issued`), for the operator's retry. */
  resume: 'pending' | 'issued' | null;
  /** What the invoice counts for in the EU consumer threshold, in minor units of EUR (negative for a storno); null where it counts for nothing. */
  eu_minor: number | null;
  /** For a storno of part of a payment: what it reverses, in minor units of the payment's currency, tax included; null for a whole invoice. */
  refund_minor: number | null;
  /** The invoicing plugin that numbered the invoice (for a storno, the one that numbered the invoice it reverses). Null on a row queued before it was kept. */
  issuer: string | null;
  created_at: string;
  updated_at: string;
}

export type InvoicePatch = Partial<Pick<QueuedInvoice, 'state' | 'attempts' | 'next_attempt_at' | 'last_error' | 'issuer_ref' | 'series' | 'number' | 'resume' | 'eu_minor' | 'refund_minor' | 'issuer'>>;

export type WithdrawalState = 'requested' | 'refunded' | 'declined';

export interface WithdrawalRecord {
  id: string;
  user_id: string;
  state: WithdrawalState;
  requested_at: string;
  decided_at: string | null;
  refunded_minor: number | null;
  note: string | null;
  /** The subscription it withdraws from, so it is paid back though the customer has another since; null on a request from before this was kept. */
  subscription_id: string | null;
}

export interface InvoiceIndex {
  documents: Array<Pick<StoredDocument, 'draft_id' | 'kind' | 'series' | 'number' | 'issue_date' | 'anaf_state' | 'anaf_message'> & { buyer: string | null; reverses_number: string | null }>;
  queued: Array<{ ref: string; issuer_ref: string | null; series: string | null; number: string; created_at: string; issue_date: string | null; buyer: string | null; reverses_number: string | null }>;
}

/** A thing the operator sells, as the app declared it (its `id`) and the operator named it. */
export interface CatalogProduct { id: string; name: string; description: string | null; on_sale: number; updated_at: string }
/** One price of a product: an amount in minor units for a period in a currency, as a numbered version. A version is never changed. */
export interface CatalogPrice { id: string; product_id: string; period: 'month' | 'year' | 'once'; currency: string; amount_minor: number; version: number; created_at: string }
/** Where a version is at a provider, and when it was taken off sale there. */
export interface CatalogLink { price_id: string; provider: string; provider_product_id: string; provider_price_id: string; synced_at: string; archived_at: string | null }

export interface BillingStore {
  billing: AnafStore & {
    get(userId: string): Promise<SubscriptionRecord | null>;
    subscriptions(limit: number, offset?: number): Promise<SubscriptionRecord[]>;
    subscriptionCount(): Promise<number>;
    findBySubscription(subscriptionId: string): Promise<SubscriptionRecord | null>;
    findByCustomer(customerId: string): Promise<SubscriptionRecord | null>;
    /** Writes the customer's row, replacing any. */
    put(record: SubscriptionRecord): Promise<void>;
    /** Records a provider message's id; false if it was seen already. */
    recordEvent(eventId: string, at: string): Promise<boolean>;
    pruneEvents(before: string): Promise<number>;
    /** The payment provider's customer that holds the billing details the customer gave. */
    customerOf(userId: string): Promise<string | null>;
    setCustomer(userId: string, customerId: string, at: string): Promise<void>;
    queueInvoice(ref: string, userId: string | null, at: string): Promise<boolean>;
    invoicesDue(now: string, limit: number): Promise<QueuedInvoice[]>;
    invoice(ref: string): Promise<QueuedInvoice | null>;
    keepInvoiceDocument(ref: string, document: string, at: string): Promise<void>;
    invoiceDocument(ref: string): Promise<string | null>;
    invoiceDocumentsMadeBetween(from: string, to: string): Promise<Array<{ ref: string; document: string }>>;
    requestWithdrawal(id: string, userId: string, at: string, subscriptionId?: string | null): Promise<boolean>;
    withdrawals(state: WithdrawalState | null, limit: number, offset?: number): Promise<WithdrawalRecord[]>;
    withdrawalCount(state: WithdrawalState | null): Promise<number>;
    refundedWithdrawalsOf(userId: string): Promise<number>;
    withdrawal(id: string): Promise<WithdrawalRecord | null>;
    openWithdrawalOf(userId: string): Promise<WithdrawalRecord | null>;
    decideWithdrawal(id: string, decision: { state: 'refunded' | 'declined'; refundedMinor: number | null; note: string | null }, at: string): Promise<void>;
    invoicesOf(userId: string): Promise<QueuedInvoice[]>;
    invoicesMadeOf(userId: string, limit: number, offset?: number): Promise<QueuedInvoice[]>;
    invoicesMadeCountOf(userId: string): Promise<number>;
    firstPaymentAt(userId: string): Promise<string | null>;
    invoicesStopped(limit: number, offset?: number): Promise<QueuedInvoice[]>;
    invoiceCounts(): Promise<Record<InvoiceState, number>>;
    euSalesMinor(year: number): Promise<number>;
    updateInvoice(ref: string, patch: InvoicePatch, at: string): Promise<void>;
    claimInvoice(ref: string, seen: string, until: string, at: string): Promise<boolean>;
    partsReversed(ref: string): Promise<number>;
    invoiceIndex(): Promise<InvoiceIndex>;
    efacturaDocumentsDatedBetween(from: string, to: string): Promise<Array<Pick<StoredDocument, 'draft_id' | 'kind' | 'series' | 'number' | 'issue_date' | 'reverses' | 'input' | 'anaf_index' | 'anaf_state'>>>;
  };
  catalog: {
    products(): Promise<CatalogProduct[]>;
    saveProduct(product: Omit<CatalogProduct, 'updated_at'>, at: string): Promise<void>;
    prices(): Promise<CatalogPrice[]>;
    addPrice(price: Pick<CatalogPrice, 'product_id' | 'period' | 'currency' | 'amount_minor'>, at: string): Promise<CatalogPrice>;
    links(provider: string): Promise<CatalogLink[]>;
    saveLink(link: Omit<CatalogLink, 'archived_at'>): Promise<void>;
    archiveLink(priceId: string, provider: string, at: string): Promise<void>;
  };
  /** Billing's own settings kept by name (the seller, the VAT, which alerts were sent). */
  settings: { all(): Promise<Array<{ key: string; value: string }>>; set(key: string, value: string, at: string): Promise<void> };
  /** A count a day under a name (never who). */
  metrics: { bump(name: string, day: string): Promise<void> };
  /** Whether the app still has this customer (one gone has nobody left who could cancel what still charges). */
  customers: { exists(ref: string): Promise<boolean> };
  /** Something done once for a customer, by a key: true the first time it is taken. */
  marks: { take(ref: string, key: string): Promise<boolean> };
}
