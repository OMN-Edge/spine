/** What an app's clinics cost and how it stands with paying for them (docs/billing.md, "Clinics"). Counts and days: no card, no address, and no person of a clinic. */
import type { ClinicUse } from '../../billing/clinic-plans.js';

/** How an app stands with paying for its clinics. */
export interface AppBilling {
  app_id: string;
  /** The end of its free months: a month of billing that began before it costs nothing. */
  free_until: string;
  /** Which payer it has, from 1: billing never takes a customer back once it has left, so the app's next developer is another. */
  payer: number;
  /** Its subscription as billing last said: null where it never had one (with this payer). */
  status: string | null;
  current_period_end: string | null;
  cancel_scheduled: boolean;
  /** When billing last changed the subscription: an earlier word never replaces a later one. */
  told_at: string | null;
  /** Whether this payer ever set billing up. */
  subscribed: boolean;
  /** Since when a month waits for the developer to agree to it, being above the most they said. */
  over_since: string | null;
  /** Since when something is owed for its clinics and not paid. */
  unpaid_since: string | null;
  /** Whether its last subscription ended with a month never paid: billing holds it no more, so it is settled with the operator before another is set up. */
  month_unpaid: boolean;
  /** The mails sent, each by its kind, with what it was about: the same one is sent once. */
  mailed: Record<string, string>;
}
export type AppSubscription = Pick<AppBilling, 'status' | 'current_period_end' | 'cancel_scheduled'>;
/** A clinic of an app, with what it did between two times. */
export interface ClinicUsed extends ClinicUse { id: string; name: string }

/** Not an account's: an app is the customer. A route checks that who asks is the app's developer first. */
export interface ClinicBillingRepository {
  get(appId: string): Promise<AppBilling | null>;
  /** Starts the app's free months, once: false where it has started already. */
  start(appId: string, freeUntil: string): Promise<boolean>;
  /** Keeps what billing says of the subscription of this payer, unless a later word is kept or the payer has left. */
  keep(appId: string, payer: number, sub: AppSubscription, toldAt: string): Promise<boolean>;
  setOver(appId: string, since: string | null): Promise<void>;
  /** Notes since when it is unpaid; one noted already keeps its day. Null: nothing is owed. */
  setUnpaid(appId: string, since: string | null): Promise<void>;
  /** What was owed is paid: no month waits, and none is left of a subscription that ended. */
  settled(appId: string): Promise<void>;
  /** The payer left billing: the app has no subscription, its next payer is another customer there, and nothing of the last one's is owed by it. */
  payerLeft(appId: string, payer: number): Promise<void>;
  /** Claims a mail about `what`: true for one caller, once. */
  claimMail(appId: string, kind: string, what: string): Promise<boolean>;
  /** The apps that are open, and those that were and have a row: one that waits for a second review is looked at as before. */
  apps(): Promise<Array<{ id: string; name: string; state: string; user_id: string | null }>>;
  /** The app's clinics and what each did from one time up to another. */
  use(appId: string, from: string, to: string): Promise<ClinicUsed[]>;
  countRead(clinicId: string, day: string, bytes: number): Promise<void>;
  pruneReads(beforeDay: string): Promise<number>;
}
