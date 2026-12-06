/**
 * What the billing service says to an app (docs/billing-service.md, "The app API"): its customers, their subscriptions, the prices on sale, the invoices and the withdrawals. JSON as it
 * goes over the wire, so names are snake_case and amounts are in the minor unit of their currency. A customer is the app's own reference for one of its users (Spine's user id): billing
 * knows nothing else of the person but the billing details the app collected for an invoice.
 */

/** How often a price is paid: a subscription's month or year, or once for a thing bought once. */
export type Period = 'month' | 'year' | 'once';

/** One price on sale, as the pricing page shows it: `id` is billing's own name for it, which a checkout and a change of plan are asked for by. */
export interface Price {
  id: string;
  /** The product it is a price of: the app's own key for it, as the app declared its products (`ProductTemplate`). */
  product: string;
  period: Period;
  /** What the payment provider says it is, in the minor unit and in the major unit (for a page to show); null while the provider cannot be read and nothing was read before. */
  amount_minor: number | null;
  amount: number | null;
}

/** Every price on sale, all in one currency (null while the amounts cannot be read: a page then shows no amount rather than a guess). `prices()` is null where billing is off. */
export interface PriceList { currency: string | null; prices: Price[] }

/** What an app declares it sells: billing's catalog holds the names, the amounts and whether each is on sale, which the operator edits; the app's code holds what each one gives. */
export interface ProductTemplate {
  /** The app's key for the product (`premium`): letters, digits and underscores. */
  id: string;
  periods: Period[];
  /** Three-letter currencies it may be priced in. */
  currencies: string[];
  /** What it is called until the operator says otherwise. */
  name: string;
  description?: string | null;
  /** The app cannot do without it, so it cannot be taken off sale. */
  required?: boolean;
}

/** A customer's subscription, as billing holds it. Absent fields of the provider keep what was known; nothing here is a card or a provider's id. */
export interface Subscription {
  /** The plan it gives: the app's own name, from the products of its prices (the app's mapping). */
  plan: string;
  /** active, trialing, past_due, paused or canceled. */
  status: string;
  interval: 'month' | 'year' | null;
  /** The end of what is paid for (ISO). */
  current_period_end: string | null;
  /** It ends at `current_period_end` rather than renew. */
  cancel_scheduled: boolean;
  /** When it was bought (ISO); null on one from before this was kept. */
  started_at: string | null;
  /** It pays the capped price (a limited number of places), locked for as long as it runs. */
  founding: boolean;
  /** The operator gave it without a payment (until `current_period_end`). */
  granted: boolean;
  /** Who bills it, as billing names its payment connection (for the app to show, as the operator's list does); null for a plan the operator gave. */
  biller: string | null;
  /** A purchase whose subscription the payment provider has not confirmed yet: its end is the one given for the meantime, not a renewal's day. */
  awaiting: boolean;
  /** When billing last changed it (ISO). */
  updated_at: string;
}

/** Whether the customer may withdraw from its purchase now (the EU's fourteen days), until when, and whether a request is open already. */
export interface WithdrawalStanding { allowed: boolean; until: string | null; requested: boolean }

/** What the app knows of one of its customers (`GET /v1/customers/:ref`). */
export interface Customer {
  ref: string;
  subscription: Subscription | null;
  withdrawal: WithdrawalStanding;
  /** When its first payment was made (ISO), where the invoices say. */
  first_payment: string | null;
  /** Billing holds its billing details (an invoice needs them before a purchase). */
  has_details: boolean;
  /** The subscription's next payment as the payment provider counts it today (the price it was bought at, less a discount that still runs); null where there is none to come or it cannot be said. */
  next_payment: { minor: number; currency: string; at: string | null } | null;
  /** There is a page at the payment provider where it changes its card or cancels (`portal`). */
  manageable: boolean;
  /** Its subscription is one the payment provider in use charges: a failed payment can be paid again (`retry`), and it can be changed (`change`). */
  payable: boolean;
}

/** What an invoice needs to know of a buyer: collected by the app before a purchase and held by billing. */
export interface BillingDetails {
  name: string;
  country: string;
  county?: string | undefined;
  sector?: string | undefined;
  city: string;
  address: string;
  postalCode?: string | undefined;
  taxId?: string | undefined;
}

/** A discount code as a buyer types it, checked for a purchase: its own words where it cannot be used. */
export type CodeProblem = 'code_unknown' | 'code_off' | 'code_expired' | 'code_used_up' | 'code_other_plan' | 'code_first_purchase';

export interface CheckoutInput {
  /** The price to buy (`Price.id`). */
  price: string;
  /** A discount code the buyer typed. */
  code?: string;
  /** What is bought once, by the app's own name for it, where it is a thing bought once. */
  addon?: string;
  /** Who is buying, as far as the provider's page needs it: the address and the language of its words. */
  email: string;
  language?: string | null;
  /** The purchase is of the highest of the app's plans, so a code that makes it free forever leaves nothing a later change could charge for (no card is asked). */
  top?: boolean;
}

/** What the checkout page shows before the person pays. */
export interface CheckoutPreview {
  currency: string;
  price_minor: number;
  discount_minor: number;
  today_minor: number;
  /** The next payment, or null for a thing bought once. */
  renews_minor: number | null;
  code: { code: string; percent_off: number; duration: 'once' | 'repeating' | 'forever'; months: number | null } | null;
  code_problem: { error: string; code: CodeProblem } | null;
  details: BillingDetails | null;
}

/** What moving a subscription to another price costs now, and what it renews at, when. */
export interface ChangePreview { due_now: { minor: number; currency: string }; renews: { minor: number; currency: string; at: string | null } }

/** A change made, or waiting for the buyer to confirm the payment on the provider's page. */
export type ChangeOutcome = { changed: true } | { changed: false; confirm_url: string };

/** What charging a failed payment again came to. */
export type RetryOutcome = { status: 'paid' } | { status: 'declined'; reason: string | null } | { status: 'confirm'; url: string } | { status: 'nothing' };

/** Where on the provider's page the customer is sent. */
export type PortalAction = 'overview' | 'cancel' | 'payment_method';
export const PORTAL_ACTIONS: readonly PortalAction[] = ['overview', 'cancel', 'payment_method'];

/** One of the customer's invoices or credit notes, as its list shows it. */
export interface Invoice {
  /** Billing's reference for it, which its PDF is asked for by. */
  ref: string;
  number: string;
  at: string;
  credit_note: boolean;
  what: string | null;
  total_minor: number | null;
  currency: string | null;
}

/** An invoice's PDF: the file, or (an invoice a service holds and billing kept no copy of) a link to it that does not last. */
export type InvoicePdf = { pdf: Uint8Array } | { url: string };

/** A page of a list: how many to give and from where. */
export interface Page { limit: number; offset: number }

/** A withdrawal request as the operator's list shows it (the app adds who the customer is and what it used). */
export interface WithdrawalRequest {
  id: string;
  customer: string;
  plan: string | null;
  interval: 'month' | 'year' | null;
  requested_at: string;
  /** When the purchase began: the subscription's own day, or the customer's first payment. */
  first_payment: string | null;
  /** What to pay back, as a suggestion, where the provider says what was paid since the purchase. */
  suggested: { refundMinor: number; keptMinor: number; currency: string; days: number; periodDays: number; payments: number } | null;
  earlier_refunds: number;
}

/** A subscription as the operator's list shows it (the app adds who the customer is). */
export interface SubscriptionRow {
  customer: string; plan: string; interval: 'month' | 'year' | null; provider: string; status: string; founding: boolean; until: string | null; ends: boolean;
  /** The subscription as `GET /v1/customers/:ref` gives it: what an app fills its own copy from where it has none (`subscription.changed` keeps it after). */
  subscription: Subscription;
}

export type InvoiceState = 'pending' | 'issued' | 'done' | 'failed' | 'check';

/** What waits for the operator, in numbers: for the app's own notices and the operator's command line. */
export interface AdminCounts { invoices: Record<InvoiceState, number>; withdrawals_open: number }

/** An answer of the admin API that the app passes to the operator's page as it is: its status and its JSON body (or a file). */
export interface AdminReply {
  status: number;
  body: unknown;
  /** A file instead of JSON: its bytes, its type and the name it is saved under. */
  file?: { bytes: Uint8Array; type: string; name: string; disposition: 'inline' | 'attachment' };
}

/** Billing's part of the operator's checklist: ids and numbers, the page holds the words. */
export interface ChecklistPart {
  /** The setup steps, done or not. */
  steps: Array<{ id: string; done: boolean; detail?: string | null; checking?: boolean }>;
  /** What is wrong with the setup (a link about to expire, prices that differ at the provider), and what waits for the operator now (invoices stopped, a threshold near, withdrawals). */
  setup: ChecklistIssue[];
  waiting: ChecklistIssue[];
}
export interface ChecklistIssue { id: string; count?: number; detail?: string | null }

/** The company that sells the app, as its invoices name it: what the app's footer, terms and pricing page say of who sells. */
export interface Company {
  name: string;
  /** The tax number (digits, without a country's prefix). */
  cif: string;
  vatId?: string;
  registerNo?: string;
  street: string;
  city: string;
  county: string;
  postalCode: string;
  sector?: string;
  tradeName?: string;
  email?: string;
  phone?: string;
}
