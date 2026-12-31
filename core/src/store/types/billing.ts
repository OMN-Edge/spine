/** The store interface, part of `../types.ts`: the billing events applied, the operator's counts and settings, and the lists of addresses. */

/** The ids of the billing service's events already applied (`server/src/billing/receive.ts`): a random id and a time, never whose. */
export interface BillingEventsRepository {
  seen(eventId: string): Promise<boolean>;
  /** Notes an event as applied; false if it was noted already. */
  record(eventId: string, at: string): Promise<boolean>;
  /** Forgets the ids noted before `before`: the service gives up on an event long before. */
  prune(before: string): Promise<number>;
}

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
