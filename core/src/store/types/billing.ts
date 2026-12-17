/** The store interface, part of `../types.ts`: what an account pays for, the invoices, the catalog and the operator's counts. */

/** What an account pays for (`billing/plans.ts` says what that gives). One row per account; none means it has never subscribed. */
export interface SubscriptionRecord {
  user_id: string;
  /** Who bills it: `stripe`, or `operator` for an account the operator granted (CLI `grant-plan`). */
  provider: 'stripe' | 'operator';
  customer_id: string | null;
  subscription_id: string | null;
  interval: 'month' | 'year' | null;
  /** What it is a subscription to. */
  plan: 'essential' | 'premium' | 'family';
  /** The provider's word: active, trialing, past_due, paused, canceled. */
  status: string;
  /** Pays the founding price, locked for as long as the subscription runs. */
  founding: boolean;
  /** The end of what is paid for. */
  current_period_end: string | null;
  /** The subscription will end at `current_period_end` rather than renew. */
  cancel_scheduled: boolean;
  updated_at: string;
  /**
   * When this subscription was bought: the store writes it when the provider's subscription id first appears or changes, and keeps it through renewals and changes of plan.
   * The fourteen days to withdraw are counted from it. Null on a row made before it was kept. What `put` is given is used only when the id is new (else the time of the row), and never replaces the day of a subscription already held.
   */
  started_at?: string | null;
}

export interface BillingRepository {
  get(userId: string): Promise<SubscriptionRecord | null>;
  /** The accounts that have a subscription row, the most recently changed first: the operator's list on the admin page (plan, status, end; never what an account holds). */
  subscriptions(limit: number, offset?: number): Promise<SubscriptionRecord[]>;
  subscriptionCount(): Promise<number>;
  /** The provider's side (a webhook) names a subscription or a customer, not a user: the fifth and sixth lookups with no acting user (SECURITY.md **M-45**). */
  findBySubscription(subscriptionId: string): Promise<SubscriptionRecord | null>;
  findByCustomer(customerId: string): Promise<SubscriptionRecord | null>;
  /** Writes the account's row, replacing any. An account's subscription is one row. */
  put(record: SubscriptionRecord): Promise<void>;
  /** Founding places taken: every account that ever had the founding price, a cancelled subscription's too and a deleted account's (a place, once taken, stays taken for good). */
  foundingHeld(): Promise<number>;
  /** Records a provider event's id; false if it was already seen, so a repeated delivery is applied once. */
  recordEvent(eventId: string, at: string): Promise<boolean>;
  /** Forgets event ids older than this. */
  pruneEvents(before: string): Promise<number>;
  /** The payment provider's customer record for the account's billing details (none until it gave them): only its id; what it holds is at the provider. */
  customerOf(userId: string): Promise<string | null>;
  setCustomer(userId: string, customerId: string, at: string): Promise<void>;
  /** Puts a payment on the queue of invoices to issue (`billing/invoicing/queue.ts`), by the provider's reference for it; false if it was there already, so a payment told twice is invoiced once. The account may be gone or unknown: the invoice is owed all the same. */
  queueInvoice(ref: string, userId: string | null, at: string): Promise<boolean>;
  /** The invoices that are waiting (to be issued, or to be sent to e-Factura) and whose time has come, oldest first. */
  invoicesDue(now: string, limit: number): Promise<QueuedInvoice[]>;
  invoice(ref: string): Promise<QueuedInvoice | null>;
  /** The invoice as a person reads it (JSON), kept once for a payment whose invoice a service issued, and read for Spine's own PDF; the first one kept stands, since an invoice does not change. */
  keepInvoiceDocument(ref: string, document: string, at: string): Promise<void>;
  invoiceDocument(ref: string): Promise<string | null>;
  /** The kept documents made from `from` up to but not including `to` (ISO times), oldest first: for the month's summary, which keeps the ones whose own date is in the month. */
  invoiceDocumentsMadeBetween(from: string, to: string): Promise<Array<{ ref: string; document: string }>>;
  /** A buyer's request to withdraw from a purchase: one open at a time for an account (false if there is one). */
  requestWithdrawal(id: string, userId: string, at: string, subscriptionId?: string | null): Promise<boolean>;
  /** The requests in a state (every state if null), newest first. */
  withdrawals(state: WithdrawalState | null, limit: number, offset?: number): Promise<WithdrawalRecord[]>;
  withdrawalCount(state: WithdrawalState | null): Promise<number>;
  /** How many of the account's requests ended in a refund. */
  refundedWithdrawalsOf(userId: string): Promise<number>;
  withdrawal(id: string): Promise<WithdrawalRecord | null>;
  /** The account's request that has not been decided, if any. */
  openWithdrawalOf(userId: string): Promise<WithdrawalRecord | null>;
  decideWithdrawal(id: string, decision: { state: 'refunded' | 'declined'; refundedMinor: number | null; note: string | null }, at: string): Promise<void>;
  /** The account's invoices (and their stornos), newest first, and when its first payment was queued (the day a purchase began). */
  invoicesOf(userId: string): Promise<QueuedInvoice[]>;
  /** The invoices and credit notes that are made (they have a number), newest first, a page of them, and how many there are: the account's list. */
  invoicesMadeOf(userId: string, limit: number, offset?: number): Promise<QueuedInvoice[]>;
  invoicesMadeCountOf(userId: string): Promise<number>;
  firstPaymentAt(userId: string): Promise<string | null>;
  /** The invoices that stopped for the operator (`failed`, `check`), newest first, and how many there are in each state. */
  invoicesStopped(limit: number, offset?: number): Promise<QueuedInvoice[]>;
  invoiceCounts(): Promise<Record<InvoiceState, number>>;
  /** What the invoices made in a calendar year count for in the EU consumer threshold (minor units of EUR). */
  euSalesMinor(year: number): Promise<number>;
  updateInvoice(ref: string, patch: InvoicePatch, at: string): Promise<void>;
  /** Takes an invoice for one pass until `until`, if it still waits as it was read (`seen`, its `next_attempt_at`): false where another pass has taken it. */
  claimInvoice(ref: string, seen: string, until: string, at: string): Promise<boolean>;
  /** What the stornos of parts of a payment reverse in all, in minor units of its currency. */
  partsReversed(ref: string): Promise<number>;

  /**
   * What the operator's own e-Factura link keeps (`packages/anaf/`): the sealed authorisation ANAF gave (only the operator's, never an account's), the numbered
   * documents it made, and the number each series has reached. None of these is about one account, so none takes a user.
   */
  efacturaTokens(): Promise<EfacturaTokens | null>;
  efacturaSaveTokens(tokens: EfacturaTokens): Promise<void>;
  /** Starts an authorisation: remembers the `state` the browser must come back with, replacing any earlier one. */
  efacturaBeginAuthorisation(state: string, at: string): Promise<void>;
  /** Ends it: true only if `state` is the one remembered and not older than `maxAgeMs`; it can be used once. */
  efacturaFinishAuthorisation(state: string, now: string, maxAgeMs: number): Promise<boolean>;
  /**
   * The numbered document for a draft: the one it has, or a new one with the series' next number. Done in one transaction, so the numbers have no gaps (a document is made
   * for a draft once, and a number is never given twice or given and lost).
   */
  efacturaReserve(draftId: string, kind: EfacturaKind, series: string, issueDate: string, at: string, reverses: string | null): Promise<EfacturaDocument>;
  efacturaDocument(draftId: string): Promise<EfacturaDocument | null>;
  efacturaUpdateDocument(draftId: string, patch: EfacturaDocumentPatch, at: string): Promise<void>;
  /** Every numbered document in a few words, for the operator's archive to search (`server/src/billing/invoicing/archive.ts`): Spine's own, and the queue's invoices that are made. */
  invoiceIndex(): Promise<InvoiceIndex>;
  /** The documents dated from `from` up to but not including `to` (`YYYY-MM-DD`), by date and number: for the month's summary (without the XML and ANAF's signed answer, which are large). */
  efacturaDocumentsDatedBetween(from: string, to: string): Promise<Array<Pick<EfacturaDocument, 'draft_id' | 'kind' | 'series' | 'number' | 'issue_date' | 'reverses' | 'input' | 'anaf_index' | 'anaf_state'>>>;
}

/** The authorisation ANAF gave: the access and refresh tokens sealed as one string (AES-GCM; the key is the operator's, not in the store), and when each ends. */
export interface EfacturaTokens {
  sealed: string;
  access_expires_at: string;
  refresh_expires_at: string;
  authorised_at: string;
  updated_at: string;
}

export type EfacturaKind = 'invoice' | 'credit';

/** A numbered invoice or credit note and how far it has got with ANAF. The XML is kept (an invoice is kept ten years), and the signed answer ANAF gives, which it keeps for 60 days only. */
export interface EfacturaDocument {
  draft_id: string;
  kind: EfacturaKind;
  series: string;
  number: number;
  issue_date: string;
  /** The draft id of the invoice a credit note reverses. */
  reverses: string | null;
  xml: string | null;
  /** What the document was made from (the issuer's own JSON), kept so a credit note, or the same invoice made again after ANAF refused it, is made from the same data. */
  input: string | null;
  /** ANAF's upload index, once it has the file. */
  anaf_index: string | null;
  /** `sent` (ANAF has it, undecided), `ok`, `nok`, or `abroad` (the buyer is outside Romania: nothing to send). */
  anaf_state: 'sent' | 'ok' | 'nok' | 'abroad' | null;
  anaf_message: string | null;
  /** ANAF's answer as it sent it (a zip: the invoice and the Ministry's signature), base64. */
  signed: string | null;
  created_at: string;
  updated_at: string;
}

export type EfacturaDocumentPatch = Partial<Pick<EfacturaDocument, 'xml' | 'input' | 'anaf_index' | 'anaf_state' | 'anaf_message' | 'signed'>>;

/**
 * Where a payment's invoice has got to. Only references and numbers, never the buyer: the name and address are read from the payment provider each
 * time they are needed. `pending`: not yet issued. `issued`: made, and waiting to be sent to e-Factura. `done`: nothing more to do. `failed`: refused, or tried
 * too often; the operator looks. `check`: an attempt ended with no answer at a service that cannot tell a repeat from a new invoice, so nothing is sent again until the operator has looked.
 */
export type InvoiceState = 'pending' | 'issued' | 'done' | 'failed' | 'check';

export interface InvoiceIndex {
  documents: Array<Pick<EfacturaDocument, 'draft_id' | 'kind' | 'series' | 'number' | 'issue_date' | 'anaf_state' | 'anaf_message'> & { buyer: string | null; reverses_number: string | null }>;
  /** `issue_date`, `buyer` and `reverses_number` are of the copy kept of the invoice; null where none was. */
  queued: Array<{ ref: string; issuer_ref: string | null; series: string | null; number: string; created_at: string; issue_date: string | null; buyer: string | null; reverses_number: string | null }>;
}

export interface QueuedInvoice {
  /** The provider's reference for the payment (a checkout session or an invoice of its own): one invoice for each. */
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
  /** The service that made the invoice (`InvoiceIssuer.id`; for a storno, the one that made the invoice it reverses): what reverses it, or sends it to e-Factura, though the settings name another since. Null for one queued before this was kept. */
  issuer: string | null;
  created_at: string;
  updated_at: string;
}

export type WithdrawalState = 'requested' | 'refunded' | 'declined';

export interface WithdrawalRecord {
  id: string;
  user_id: string;
  state: WithdrawalState;
  requested_at: string;
  decided_at: string | null;
  /** What was paid back, in minor units, once refunded. */
  refunded_minor: number | null;
  /** The operator's reason, for a request it declined. */
  note: string | null;
  /** The subscription it withdraws from, so it is paid back though the account is deleted or has another since; null on a request from before this was kept. */
  subscription_id: string | null;
}

export type InvoicePatch = Partial<Pick<QueuedInvoice, 'state' | 'attempts' | 'next_attempt_at' | 'last_error' | 'issuer_ref' | 'series' | 'number' | 'resume' | 'eu_minor' | 'refund_minor' | 'issuer'>>;

/** Counts the sign-ups and share openings that tell whether the loops in the marketing plan work. A number a day under a name; never who. */
export interface MetricsRepository {
  bump(name: string, day: string): Promise<void>;
  /** Totals by name since the day (YYYY-MM-DD). */
  totals(sinceDay: string): Promise<Array<{ name: string; total: number }>>;
}

/** The operator's settings changed from the admin page (`server/src/operator-settings.ts` says which there are, and checks a value before it is kept). A name and its value as text; none belongs to a user. */
export interface OperatorSettingsRepository {
  all(): Promise<Array<{ key: string; value: string; updated_at: string }>>;
  set(key: string, value: string, at: string): Promise<void>;
  /** Forgets a setting, so its default applies again. */
  clear(key: string): Promise<void>;
}

/** A thing the operator sells, as the application declared it (its `id`) and the operator named it. */
export interface CatalogProduct { id: string; name: string; description: string | null; on_sale: number; updated_at: string }

/** One price of a product: an amount in minor units for a billing period (`once` for a thing bought once) in a currency, as a numbered version. A version is never changed. */
export interface CatalogPrice { id: string; product_id: string; period: 'month' | 'year' | 'once'; currency: string; amount_minor: number; version: number; created_at: string }

/** What a provider calls a price: where a version was sent, and when it was taken off sale there (`archived_at`; the provider keeps it for the subscribers who bought it). */
export interface CatalogLink { price_id: string; provider: string; provider_product_id: string; provider_price_id: string; synced_at: string; archived_at: string | null }

/** The operator's product catalog (`billing/service/src/domain/products.ts`): none of it belongs to a user. */
export interface CatalogRepository {
  products(): Promise<CatalogProduct[]>;
  /** Makes the product or changes what the operator may edit (name, description, whether it is on sale). */
  saveProduct(product: Omit<CatalogProduct, 'updated_at'>, at: string): Promise<void>;
  /** Every version of every price, oldest first. */
  prices(): Promise<CatalogPrice[]>;
  /** The next version of a price, made in one transaction so two writers do not make the same number. */
  addPrice(price: Pick<CatalogPrice, 'product_id' | 'period' | 'currency' | 'amount_minor'>, at: string): Promise<CatalogPrice>;
  links(provider: string): Promise<CatalogLink[]>;
  /** Records where a version is at a provider (made, or found there again). */
  saveLink(link: Omit<CatalogLink, 'archived_at'>): Promise<void>;
  /** Records that a version was taken off sale at the provider. */
  archiveLink(priceId: string, provider: string, at: string): Promise<void>;
}

/** People who asked to be told when Spine opens. Not accounts: an address and a time. */
export interface WaitlistRepository {
  /** False if the address was already on it. */
  add(email: string, at: string, source: string | null): Promise<boolean>;
  list(): Promise<Array<{ email: string; created_at: string; source: string | null }>>;
  /** How many addresses it holds, for the ceiling on it. */
  count(): Promise<number>;
  remove(email: string): Promise<boolean>;
}

/**
 * Addresses the operator let in before they asked, under `SPINE_REGISTRATION=approval` (SECURITY.md **M-44**): an address and until when.
 * One is spent when the confirmation link of an account at that address is used, which approves the account; the link decides whose it is.
 */
export interface SignupAllowanceRepository {
  /** Adds the address, or moves the end of one already there. */
  allow(email: string, at: string, until: string): Promise<void>;
  /** Those that have not ended, oldest first. */
  list(now: string): Promise<Array<{ email: string; created_at: string; until: string }>>;
  /** How many it holds, ended ones too, for the ceiling on it. */
  count(): Promise<number>;
  remove(email: string): Promise<boolean>;
  /** Removes the address's allowance and says whether one that had not ended was there: only one caller is told true. */
  take(email: string, now: string): Promise<boolean>;
  /** Removes those that have ended; how many. */
  prune(now: string): Promise<number>;
}
