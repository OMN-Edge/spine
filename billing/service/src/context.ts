import { randomUUID } from 'node:crypto';
import type { BillingEvent, ProductTemplate } from 'billing-client/index.js';
import type { BillingStore, SubscriptionRecord } from './store/port.js';
import type { BillingSettings } from './settings.js';
import type { Presentation } from './plugins/payments/provider.js';
import type { DocumentBrand } from './plugins/tax/anaf/index.js';

/**
 * What every operation of billing runs with, given by whoever runs it, and nothing read from a global: its store, its settings, what it knows of the app it bills for, where a log
 * line goes, how the operator is told of what only a person can mend, and where an event for the app goes. In-process (step 1 of docs/billing-service.md) the app makes one; the
 * service of step 2 makes one per request from its own database (the app by its key).
 */
export interface Log {
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
}

/**
 * What the products of a subscription's prices are, in the app's terms: the plan they give, what a payment bought once, whether one of them is the capped price (a limited number of
 * places), and whether a subscription gives its plan now. The app's own rules, which billing asks and never writes.
 */
export interface PlanMapping {
  planOf(products: string[]): string;
  addonOf(products: string[]): string | null;
  capped(products: string[]): boolean;
  entitles(subscription: SubscriptionRecord, now: Date): boolean;
}

/** What billing knows of the app it bills for (step 2 keeps it as the app's row). */
export interface AppProfile {
  /** The products the app declares, and the one currency they are priced in. */
  products: ProductTemplate[];
  currency: string;
  /** What the provider's keys of the app's products and prices start with, so they are found again there and nothing else is touched. */
  keyPrefix: string;
  /** The products a discount code may be for. */
  discountable: string[];
  plans: PlanMapping;
  /** Where the provider's pages send the buyer back, the words beside the box ticked before paying, and when billing details are complete. */
  presentation: Presentation;
  /** What an invoice's header shows. */
  brand: DocumentBrand;
}

export interface BillingContext {
  store: BillingStore;
  settings: BillingSettings;
  app: AppProfile;
  log: Log;
  /** Tells the operator of something only a person can mend: references and the service's words, never a buyer. Never throws. */
  alert(subject: string, lines: string[]): Promise<void>;
  /** Delivers an event to the app. In-process it is the app's handler, awaited; a failure is the caller's to answer (a provider's message is then not acknowledged, and comes again). */
  emit(event: BillingEvent): Promise<void>;
}

/** The part of the context the domain's code asks for where it needs neither the settings nor the app. */
export type Core = Pick<BillingContext, 'store' | 'log' | 'alert'>;

/** The settings of a context where billing is on. */
export type Enabled = Extract<BillingSettings, { enabled: true }>;

/** An event of the contract, with its id and time. */
export function eventOf<T extends BillingEvent['type']>(type: T, data: Extract<BillingEvent, { type: T }>['data'], at = new Date().toISOString()): BillingEvent {
  return { id: randomUUID(), type, at, data } as BillingEvent;
}

export const day = (now = new Date()): string => now.toISOString().slice(0, 10);
