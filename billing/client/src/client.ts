import type {
  AdminCounts, AdminReply, BillingDetails, Company, ChangeOutcome, ChangePreview, CheckoutInput, CheckoutPreview, ChecklistPart, Customer, Invoice, InvoicePdf, Page, PortalAction, PriceList,
  RetryOutcome, SubscriptionRow, WithdrawalRequest, WithdrawalStanding,
} from './types.js';

/**
 * How an app reaches billing (docs/billing-service.md): the app API, for its customers only, and the admin API, for the operator's pages. One method for each call of the contract,
 * so the HTTP client of the service (step 2) and the in-process one an app may run today are the same to the app. A refusal is a `BillingError` with the status and the body the
 * app passes on (a code the app's pages know, and billing's words); anything else that fails is the network's or billing's and is thrown as it is.
 */
export interface BillingClient {
  /**
   * `GET /v1/prices`: the products on sale with their prices, as the pricing page shows them; null where billing is off. `amounts: false` (`?amounts=false`) gives what is on sale without
   * asking the payment provider its amounts: what a checkout needs, which charges the price whatever it is.
   */
  prices(options?: { amounts?: boolean }): Promise<PriceList | null>;
  /** The company that sells the app, as its invoices name it; null where none is saved. */
  seller(): Promise<Company | null>;
  /** Lei for one unit of a currency at the National Bank of Romania's rate of the day (the rate billing's invoices use); throws where it cannot be had. */
  rate(currency: string): Promise<number>;
  /** `GET /v1/customers/:ref`. `refresh` asks the payment provider for the subscription first (before a change of plan, or after a purchase whose message is late). */
  customer(ref: string, options?: { refresh?: boolean }): Promise<Customer>;
  /** `GET /v1/customers/:ref/withdrawal`: whether the customer may withdraw now and whether a request is open, from billing's own records (no payment provider is asked). */
  withdrawal(ref: string): Promise<WithdrawalStanding>;
  /** The billing details held for the customer, to fill the form again; null where none are. */
  details(ref: string): Promise<BillingDetails | null>;
  /** `PUT /v1/customers/:ref/details`: keeps the billing details (checked by the app first), with the address and language the provider's own mails use. */
  saveDetails(ref: string, input: { details: BillingDetails; email: string; language?: string }): Promise<void>;
  /** What a purchase of a price, with a code, costs today and at the next payment, and the details held. */
  checkoutPreview(ref: string, input: { price: string; code?: string; interval: 'month' | 'year' | null }): Promise<CheckoutPreview>;
  /** `POST /v1/customers/:ref/checkout`: where to send the person to pay. */
  checkout(ref: string, input: CheckoutInput): Promise<{ url: string }>;
  /** `POST /v1/customers/:ref/change/preview`: what moving the subscription to `price` at `at` (unix seconds) costs now and renews at. */
  changePreview(ref: string, input: { price: string; at: number }): Promise<ChangePreview>;
  /** `POST /v1/customers/:ref/change`: moves it, charging what the preview at `at` said; once for one preview. */
  change(ref: string, input: { price: string; at: number }): Promise<ChangeOutcome>;
  /** `POST /v1/customers/:ref/retry`: charges a failed payment again now. */
  retry(ref: string): Promise<RetryOutcome>;
  /** `POST /v1/customers/:ref/portal`: the payment provider's page for the card or for cancelling. */
  portal(ref: string, action: PortalAction): Promise<{ url: string }>;
  /** `POST /v1/customers/:ref/withdrawal`: asks to withdraw from the purchase (the EU right). */
  requestWithdrawal(ref: string): Promise<{ id: string; requested_at: string }>;
  /** `POST /v1/customers/:ref/subscription/end`: ends now the subscription an open withdrawal is from; false where it could not be ended yet (billing tries again every hour). */
  endSubscription(ref: string): Promise<boolean>;
  /** `GET /v1/customers/:ref/invoices`: its invoices and credit notes that are made, newest first. */
  invoices(ref: string, page: Page): Promise<{ total: number; invoices: Invoice[] }>;
  /** `GET /v1/customers/:ref/invoices/:id/pdf`: one of its own, or null. */
  invoicePdf(ref: string, id: string): Promise<InvoicePdf | null>;
  /** `PUT /v1/customers/:ref/grant`: a plan the operator gives without payment, until a day. */
  grant(ref: string, input: { plan: string; until: string }): Promise<void>;
  /** `DELETE /v1/customers/:ref/grant`: ends a plan the operator gave. */
  revokeGrant(ref: string): Promise<void>;
  admin: BillingAdmin;
}

/**
 * The operator's side (`/v1/admin/...`): what the operator's pages read and change. Most answers go to the page as they are (`AdminReply`), so the page and billing agree on their
 * shape and the app only passes them on; the few the app adds to (who a customer is, what it used) are typed.
 */
export interface BillingAdmin {
  /** The invoices: how many are in each state, the ones that stopped and why, and the EU consumer sales against the yearly threshold. */
  invoices(page: Page): Promise<AdminReply>;
  /** Retry or settle one that stopped. */
  invoiceAction(ref: string, action: 'retry' | 'settle'): Promise<AdminReply>;
  /** Every invoice and credit note that has a number, searched (the body as the page sent it: a search, a month, a tax authority's state). */
  findInvoices(filter: unknown, page: Page): Promise<AdminReply>;
  /** One document as the buyer has it, and the tax authority's signed copy of one. */
  invoiceFile(id: string, which: 'pdf' | 'signed'): Promise<AdminReply>;
  /** The period's invoices for the accountant, as a CSV or a PDF. */
  journal(period: string, format: string): Promise<AdminReply>;
  /** The link to the tax authority: its state, the authority's own drawing of a document, starting and finishing its authorisation, and its test. */
  taxLink(action: 'status' | 'authorise' | 'test'): Promise<AdminReply>;
  taxLinkView(id: string): Promise<AdminReply>;
  /** Ends the authorisation the operator started; answers whether it was completed. */
  taxLinkComplete(code: string, state: string): Promise<boolean>;
  /** The product catalog: read, a product changed, a price set, sent to the payment provider, and checked against it. */
  catalog(): Promise<AdminReply>;
  catalogProduct(id: string, patch: unknown): Promise<AdminReply>;
  catalogPrice(id: string, input: unknown): Promise<AdminReply>;
  catalogPublish(): Promise<AdminReply>;
  catalogCheck(): Promise<AdminReply>;
  /** Discount codes: listed, made, turned off, and ended for those who use one that makes a plan free. */
  codes(): Promise<AdminReply>;
  createCode(body: unknown): Promise<AdminReply>;
  codeOff(id: string): Promise<AdminReply>;
  codeEnd(id: string): Promise<AdminReply>;
  /** Open withdrawal requests, and paying one back (the amount in the major unit, or null for the suggestion). */
  withdrawals(page: Page): Promise<{ total: number; requests: WithdrawalRequest[] }>;
  refundWithdrawal(id: string, amount: number | null): Promise<AdminReply>;
  /** The seller on the invoices and the VAT settings: read and saved (whether the person may change them is the app's to say). */
  seller(): Promise<AdminReply>;
  saveSeller(body: unknown): Promise<AdminReply>;
  vat(): Promise<AdminReply>;
  saveVat(body: unknown): Promise<AdminReply>;
  /** What each customer with a subscription has. */
  subscriptions(page: Page): Promise<{ total: number; subscriptions: SubscriptionRow[] }>;
  /** Billing's part of the operator's checklist. */
  checklist(now?: Date): Promise<ChecklistPart>;
  /** What waits for the operator, in numbers. */
  counts(): Promise<AdminCounts>;
  /** What the EU consumer sales and the yearly threshold are, for the command line. */
  euSales(): Promise<{ year: number; this_year_minor: number; last_year_minor: number; limit_minor: number }>;
  /** A message of the payment provider, as it came (the raw body: its signature is over it): applied, and answered with what the provider is to be told. */
  providerWebhook(headers: Record<string, string | string[] | undefined>, body: string): Promise<{ status: number; body: unknown }>;
}

/** A call billing refused: the status and the body to pass on (`error` in billing's words, `code` for the app's page). */
export class BillingError extends Error {
  constructor(readonly status: number, readonly body: { error: string; code?: string; [key: string]: unknown }) {
    super(body.error);
    this.name = 'BillingError';
  }
}
