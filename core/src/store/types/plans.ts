/** The store interface, part of `../types.ts`: Spine's own copy of each account's plan, kept from what billing tells it. */

/**
 * An account's plan as Spine holds it (`server/src/billing/subscription.ts`): what its plans, seats, meters and gates read, so a limit never waits on billing. Written from billing's
 * `subscription.changed` events and, once, from billing's list at start-up; billing's own tables are never read for it. One row per account; none means it has never had a plan.
 */
export interface PlanState {
  user_id: string;
  plan: 'essential' | 'premium' | 'family';
  /** Billing's word: active, trialing, past_due, paused, canceled. */
  status: string;
  interval: 'month' | 'year' | null;
  /** It pays the founding price, locked for as long as it runs. */
  founding: boolean;
  /** The end of what is paid for (or given). */
  current_period_end: string | null;
  /** It ends at `current_period_end` rather than renew. */
  cancel_scheduled: boolean;
  /** When it was bought; null on one from before billing kept the day. */
  started_at: string | null;
  /** `paid`: a payment provider bills it; `granted`: the operator gave it without a payment. */
  kind: 'paid' | 'granted';
  /** Who bills it, as billing names it (shown to the operator and the account's page, never compared here); null for a plan the operator gave. */
  biller: string | null;
  /** A purchase whose subscription the payment provider has not confirmed yet: its end is the one given for the meantime. */
  awaiting: boolean;
  /** When billing told it: a later word replaces it, an earlier one (a delivery repeated or late) does not. */
  updated_at: string;
}

/** What is written of a plan: all of it but the account and the time, which the call names. */
export type PlanStateInput = Omit<PlanState, 'user_id' | 'updated_at'>;

export interface PlanStateRepository {
  get(userId: string): Promise<PlanState | null>;
  /** Writes the account's copy as billing told it at `at`, unless the copy already holds what billing told later; true where it was written. */
  put(userId: string, state: PlanStateInput, at: string): Promise<boolean>;
  /** Writes it only where the account has no copy yet (the fill from billing's list at start-up, which any number of instances may run at once); true where it was written. */
  fill(userId: string, state: PlanStateInput, at: string): Promise<boolean>;
  /** Every account's copy, the most recently told first, a page at a time, and how many there are (the hourly mails). */
  list(limit: number, offset?: number): Promise<PlanState[]>;
  count(): Promise<number>;
  /**
   * Marks that the account took a founding place: true the first time only, so the place is counted once. The mark stays when the plan ends or moves to another price (the founding
   * price is for the first who ever bought it); it goes with the account, whose place the daily count in `metrics` keeps.
   */
  takeFounding(userId: string): Promise<boolean>;
  /** Founding places taken: the accounts marked or paying the founding price now, or the places counted by the day (`founding_taken` in `metrics`, which deleted accounts' places stay in), whichever is more. */
  foundingTaken(): Promise<number>;
  /** The account's request to withdraw from its purchase that billing has not decided yet: when it was made, kept from Spine's own request and cleared when billing decides it. */
  setWithdrawal(userId: string, requestedAt: string | null): Promise<void>;
  withdrawalOf(userId: string): Promise<string | null>;
}
