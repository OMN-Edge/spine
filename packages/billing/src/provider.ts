import type { IncomingHttpHeaders } from 'node:http';
import { stripeProvider } from './providers/stripe.js';

export type ProviderId = 'stripe';

/** What an adapter needs of the application's settings: which provider, its key and the secret its messages are signed with. The application reads them (this package reads no environment). */
export interface ProviderSettings {
  provider: ProviderId;
  environment: 'sandbox' | 'production';
  apiKey: string;
  webhookSecret: string;
}
export type Enabled = ProviderSettings;

/** What an invoice needs to know of a buyer: collected by the application before a purchase, kept at the provider and never here. The application's own record has at least these. */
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

/** What the application says about how a checkout looks and where the buyer returns, since the words and the pages are its own. */
export interface Presentation {
  /** Where the provider's pages send the person back: after paying (`done`, told what was bought), on leaving the payment without paying (`back`), and from the customer's own page (none). */
  returnUrl(where?: 'done' | 'back', bought?: string): string;
  /** The words the buyer ticks before paying and the language of the provider's page, for the buyer's language (a code the application uses); `locale` null leaves the provider's own choice. */
  checkoutWords(language: string | null | undefined): { consent: string; locale: string | null };
  /** What a customer record holds, as billing details: the application's own rules for when they are complete; null if they are not. */
  parseDetails(raw: Record<string, string | undefined>): BillingDetails | null;
}

/**
 * What a payment provider's message says, in this package's own words: the one thing the plan engine (`events.ts`) understands, whoever sent it. A provider's adapter
 * turns its own events into these; nothing past this file names a provider's event, field or header.
 */
export type ProviderEvent =
  /** A subscription began, changed or ended. A field the message does not carry is null, and the engine keeps what it knew. */
  | {
      kind: 'subscription';
      /** The provider's id for this delivery: a delivery is applied once whatever its age, however many times it is sent. */
      id: string;
      /** When the provider made it happen (ISO), or null: a delivery older than what is known is not applied. */
      at: string | null;
      /** The account Spine put in the purchase, if the message names one. */
      userId: string | null;
      subscriptionId: string | null;
      customerId: string | null;
      status: string | null;
      /** The provider's ids of the prices on the subscription. */
      priceIds: string[];
      interval: 'month' | 'year' | null;
      /** The end of what is paid for (ISO), or null. */
      periodEnd: string | null;
      cancelScheduled: boolean;
    }
  /** A payment completed: a subscription's first one (it links the account to the provider's customer and subscription at once) or a thing bought once. */
  | {
      kind: 'payment'; id: string; at: string | null; userId: string | null; subscriptionId: string | null; customerId: string | null; transactionId: string | null; priceIds: string[];
      /** The provider's reference for what was paid, when the operator issues the invoice (the provider is not the seller); null when the provider does (`readSale` reads it). */
      saleRef: string | null;
    }
  /** A payment was refunded: the references (`saleRef`s) it may be queued under, and whether the whole of it was. */
  | {
    kind: 'refund'; id: string; at: string | null; /** The account the purchase named, where it was a checkout. */ userId?: string | null; saleRefs: string[]; full: boolean; refundedMinor: number; currency: string;
    /** What was paid, and each refund made of it so far (the provider's id and the amount), where the provider says: a refund of part of it is reversed by itself. */
    paidMinor?: number; refunds?: Array<{ id: string; minor: number }>;
  }
  /** A buyer disputes a payment with their bank: the references the operator finds it by at the provider. It changes no plan. */
  | { kind: 'dispute'; id: string; at: string | null; disputeId: string; chargeId: string | null }
  /** Anything else the provider tells of. It is acknowledged and recorded, and changes nothing. */
  | { kind: 'ignored'; id: string };

/** A delivery read: refused with the status to answer (a bad signature, or not a message at all), or what it says. */
export type WebhookRead = { ok: true; event: ProviderEvent } | { ok: false; status: 400 | 401; error: string };

/** Where on the provider's page the customer is sent: its overview (card, invoices, switching, cancelling), or straight to cancelling or to changing the card. */
export type ManageAction = 'overview' | 'cancel' | 'payment_method';
export const MANAGE_ACTIONS: readonly ManageAction[] = ['overview', 'cancel', 'payment_method'];

/** Who is buying, as far as the provider needs to know: the customer it already has for the account, if any, and the address of the account, to fill in the form. */
export interface Buyer { customerId: string | null; email: string; /** The account's language, for the words of the payment page. */ language?: string | null; /** The customer holds the billing details the account gave, so the provider's page need not ask for an address. */ hasDetails?: boolean }

/** What one payment was, for an invoice: when, in what currency, who paid and what for. The amounts are what the buyer paid, tax included as the provider charged it. */
export interface Sale {
  paidAt: string;
  currency: string;
  buyer: { name: string; email: string; country: string; city?: string; region?: string; sector?: string; address?: string; postalCode?: string; taxId?: string };
  lines: SaleLine[];
  /** What the payment was: a plan bought (`purchase`), a thing bought once (`once`), a plan's next period (`renewal`) or a move to another plan charged now (`change`): what the buyer is told of it. */
  reason: SaleReason;
  /** The subscription the payment is for, where it is for one: what the buyer is told of its next payment is asked for by it. */
  subscriptionId?: string | null;
}
/**
 * A line of a payment: what was charged for it (`amountMinor`, a discount already taken off), and what an invoice says beside the amount: the discount that was taken off (its
 * amount, and the code and percent where the provider names them), the time a subscription's line pays for, and, for a move to this plan charged now, the plan it was moved from.
 */
export interface SaleLine {
  name: string;
  amountMinor: number;
  quantity: number;
  discount?: { amountMinor: number; code?: string; percent?: number };
  period?: { from: string; to: string };
  replaces?: string;
}
export type SaleReason = 'purchase' | 'once' | 'renewal' | 'change';

/** What moving a subscription to another price costs now: what is due at once (the new price for the rest of the period, less what is left of the old), and what it renews at, when. */
export interface ChangePreview { dueNowMinor: number; currency: string; renewsMinor: number; renewsAt: string | null }

/**
 * A change made: applied (the payment went through, and what the subscription is now, as its message would say), or waiting for the buyer to confirm
 * the payment on the provider's page (a bank that asks, a card that was declined), when nothing has changed yet.
 */
export type ChangeOutcome = { status: 'done'; event: ProviderEvent } | { status: 'confirm'; url: string };

/**
 * What charging a failed payment again came to: `paid`; `declined` (the card was refused again, with the provider's fixed reason where it gave one); `confirm` (the bank asks
 * the buyer to confirm, on the provider's page at `url`); `nothing` (no payment is owed).
 */
export type RetryOutcome = { status: 'paid' } | { status: 'declined'; reason: string | null } | { status: 'confirm'; url: string } | { status: 'nothing' };

/** What the provider says one of its prices is: the amount in the major unit, its currency, and how often it repeats (null for a thing bought once). */
/** A price as the provider holds it: `amountMinor` in the currency's smallest unit, as the provider counts it (cents; yen for JPY), and `amount` in the major unit for a page to show. */
export interface PriceReading { amount: number; amountMinor: number; currency: string; interval: string | null; /** The provider's id of the product it belongs to, when it says. */ productId?: string | null }

/**
 * A discount code a buyer types: a percentage off, for the first payment (`once`), a number of months (`repeating`) or as long as the subscription runs (`forever`), for some products
 * or all, until a day, a number of times, and, where `firstTimeOnly`, only for a customer who has paid nothing before. The provider holds it and applies it to what it charges.
 */
/** A code checked for a purchase. `alwaysFree`: it takes the whole price for as long as the plan runs, so there is never anything to charge. */
export interface CheckoutCode { id: string; alwaysFree?: boolean }

export interface DiscountCode {
  id: string;
  code: string;
  percentOff: number;
  duration: 'once' | 'repeating' | 'forever';
  /** For `repeating`, how many months. */
  months: number | null;
  /** The provider's products it is for; null for all. */
  productIds: string[] | null;
  firstTimeOnly: boolean;
  maxRedemptions: number | null;
  timesRedeemed: number;
  /** An ISO time, or null for none. */
  expiresAt: string | null;
  active: boolean;
}
export type NewDiscountCode = Pick<DiscountCode, 'code' | 'percentOff' | 'duration' | 'months' | 'productIds' | 'firstTimeOnly' | 'maxRedemptions' | 'expiresAt'>;

/** The codes the provider holds (`codes` of a provider): made, found by what is typed, listed, and turned off (never deleted: the payments that used one still name it). */
export interface ProviderCodes {
  create(input: NewDiscountCode): Promise<DiscountCode>;
  /** The code a person typed, whatever its case, active or not; null where there is none. */
  find(code: string): Promise<DiscountCode | null>;
  list(): Promise<DiscountCode[]>;
  deactivate(id: string): Promise<void>;
  /** Ends, now, every running subscription that was bought with the code and pays nothing; how many there were. */
  endFor(id: string): Promise<number>;
}

/** What a price is, as the catalog sends it to a provider: the key it can be found again by, the product it belongs to, how often it repeats (`once` for a thing bought once) and its amount, tax included, in the minor unit. */
export interface ProviderPriceInput { key: string; productId: string; period: 'month' | 'year' | 'once'; currency: string; amountMinor: number }

/**
 * What a provider can be told about the catalog (`products.ts`): a product and a price are made once for a key, and asked again they are found, never made twice. 
 */
export interface ProviderCatalog {
  /** The provider's id of the product for `key`: made if it is not there, and its name and description made the same if they differ. */
  ensureProduct(input: { key: string; name: string; description: string | null }): Promise<string>;
  /** The provider's id of the price for `key`: made if it is not there. A price found under the key with another amount or product is refused, never changed. */
  ensurePrice(input: ProviderPriceInput): Promise<string>;
  /** Takes a price off sale. The subscriptions that bought it go on with it. */
  archivePrice(providerPriceId: string): Promise<void>;
}

/**
 * A payment provider, as far as Spine uses one: the server holds which plan an account has and never a card. One provider is active at a time
 * (`SPINE_PAYMENT_PROVIDER`); an account's own row says who bills it, so subscriptions made under another keep working.
 */
export interface BillingProvider {
  readonly id: ProviderId;
  /** Checks a delivery's signature over the raw body, and says what it means (a provider may need to ask something of its own API to say it). */
  readWebhook(headers: IncomingHttpHeaders, rawBody: string, now?: number): Promise<WebhookRead>;
  /** A purchase of one price by one account (and what for, when it is a thing bought once); the answer is where to send the person to pay it. */
  createCheckout(priceId: string, userId: string, addon?: string, buyer?: Buyer, code?: CheckoutCode): Promise<string>;
  /** The provider's page where the customer changes the card, switches plan, cancels and reads invoices, opened where `action` says. A link is made at once and not kept: it carries a login that does not last. */
  manageUrl(customerId: string, subscriptionId: string | null, action: ManageAction): Promise<string>;
  /** What a payment was, read from the provider by the reference its event gave (`saleRef`): nothing of the buyer is kept here between the event and the invoice. */
  readSale(ref: string): Promise<Sale>;
  /** Keeps the billing details the account gave as the provider's customer (made, or changed if the account has one), and says its id: where the details are kept, never here. */
  saveBuyer(input: { userId: string; email: string; customerId: string | null; details: BillingDetails; /** The language the provider's own mails to the buyer are written in (a renewal reminder, a card that expires), as a two-letter code. */ language?: string }): Promise<string>;
  /** The billing details held for a customer, to fill the form again; null where the provider holds none. */
  readBuyer(customerId: string): Promise<BillingDetails | null>;
  /**
   * Ends a subscription at once and pays back what was paid for it since `since` (the purchase: a change of plan in the fourteen days is a second payment of the same purchase),
   * in full or the part named, the newest payment first; with no `since`, the last payment alone. A buyer's withdrawal, decided by the operator. Done once for a key; says what was paid back.
   */
  withdraw(input: { subscriptionId: string; amountMinor: number | null; key: string; since?: string | null }): Promise<{ refundedMinor: number; currency: string }>;
  /** Ends a subscription at once, with nothing billed for the rest of the period and nothing paid back; one already ended is no error. What it is then, as its message would say it. */
  endSubscription(subscriptionId: string, key: string): Promise<ProviderEvent | null>;
  /** What was paid for the subscription since `since`, all of it, in the minor unit, and in how many payments, to suggest what to pay back on a withdrawal; null where the provider cannot say (the operator pays back there from its dashboard). */
  paidSince(subscriptionId: string, since: string): Promise<{ amountMinor: number; currency: string; payments: number } | null>;
  /**
   * What the subscription's next payment will be, as the provider counts it today (the price it was bought at, which may no longer be the one on sale, less a discount that
   * still runs), in the minor unit, and the day it is due; null where there is none to come (it is ending) or the provider cannot say.
   */
  nextPayment(subscriptionId: string): Promise<{ amountMinor: number; currency: string; at: string | null } | null>;
  /**
   * The subscription as the provider holds it now, as its message would say it (a `subscription` event dated when it was read), for a message that has not come: applied
   * like one (`events.ts`), it replaces what is older and an older message that comes after it is ignored. Null where the provider has no such subscription.
   */
  readSubscription(subscriptionId: string): Promise<ProviderEvent | null>;
  /** Charges the subscription's payment that failed again, now, to the payment method it has (a buyer who changed the card need not wait for the provider's next try). Made once for `key`. */
  retryPayment(subscriptionId: string, key: string): Promise<RetryOutcome>;
  /** What the provider says about one price the operator named (`catalog.ts` keeps it for a while and checks the set). */
  readPrice(id: string): Promise<PriceReading>;
  /** What moving the subscription to `priceId` at `at` (unix seconds, kept so the change costs what the preview said) costs now and renews at. */
  previewChange(subscriptionId: string, priceId: string, at: number): Promise<ChangePreview>;
  /**
   * Moves the subscription to `priceId` at once, charging what is left of the period at `at` to the saved payment method, and changes nothing unless that
   * payment goes through. Made once for `key`.
   */
  changePlan(subscriptionId: string, priceId: string, at: number, key: string): Promise<ChangeOutcome>;
  /** Where the catalog's products and prices are sent. */
  readonly catalog?: ProviderCatalog;
  /** The discount codes, where the provider holds them. */
  readonly codes?: ProviderCodes;
}

/** The active provider, from the settings. The one place that knows which adapters exist. */
export function billingProvider(config: ProviderSettings, presentation: Presentation): BillingProvider {
  return stripeProvider(config, presentation);
}
