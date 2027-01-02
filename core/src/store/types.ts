import type { UserRepository, InvitationRepository, EnrolmentRepository, CookieSessionRepository, SessionRepository, UsageRepository } from './types/identity.js';
import type { BillingEventsRepository, MetricsRepository, OperatorSettingsRepository, WaitlistRepository, SignupAllowanceRepository } from './types/billing.js';
import type { FamilyRepository, ReminderDateRepository, DelegationRepository } from './types/people.js';
import type { StaffRepository, SupportRepository } from './types/operator.js';
import type { PlanStateRepository } from './types/plans.js';
import type { AppRepository, InboxRepository, PracticeRepository } from './types/practices.js';
import type { BackboneRepository } from './types/backbone.js';
import type { ClinicBillingRepository } from './types/clinic-billing.js';
import type { ClinicPatientsRepository } from './types/clinic-patients.js';
import type { ClinicPeopleRepository } from './types/clinic-people.js';
import type { VaultRepository, SharedRepository } from './types/sealed.js';
import type { SourceFileRepository, PageRepository, DocumentRepository, ExtractedFieldRepository, MeasurementRepository, DoctorRepository, MatchDecisionRepository, Change, ChangeLog, FileRegistryRepository, TagRepository, ShareLinkRepository, TermTranslationRepository, TranslationRepository, EmbeddingRepository, RegroupPlanRepository, ExportRestoreRepository, ReminderRepository, EmergencyRepository, GuideRepository, ImportReportRepository, KeptFileRepository, ConversationRepository, EpisodeRepository, LinkRepository } from './types/records.js';

export * from './types/identity.js';
export * from './types/billing.js';
export * from './types/people.js';
export * from './types/operator.js';
export * from './types/plans.js';
export * from './types/practices.js';
export * from './types/backbone.js';
export * from './types/clinic-billing.js';
export * from './types/clinic-patients.js';
export * from './types/clinic-people.js';
export * from './types/sealed.js';
export * from './types/records.js';

/**
 * The store interface.
 *
 * SECURITY.md P12 — isolation is structural, not remembered. Every method takes
 * the acting user's id and scopes its query by owner. There is deliberately no
 * `find(id)` without a user: a method that *can* return a row the acting user
 * does not own is a defect, and the absence of such a signature is what makes
 * that checkable at review time rather than at runtime. Route handlers cannot
 * write queries, so isolation cannot be forgotten in one.
 *
 * What a method does with a record the user does not own:
 *  - a read returns null or an empty list, indistinguishable from "not found";
 *  - an update or delete changes nothing (and `revoke` says so by returning false);
 *  - a create that names such a record throws, because silently dropping a create
 *    would lose data. Ids are server-issued, so this is a bug at the call site.
 * Routes check existence first and answer 404, never 403, so a record cannot be
 * probed for.
 *
 * **Every method is async even though the only adapter is synchronous.** That
 * is the point of the interface: a networked store is async, and a synchronous
 * interface would weld it to `better-sqlite3`. The SQLite adapter returns
 * already-resolved values, which costs a microtask per call.
 *
 * Fourteen exceptions to the user-scoping rule, each named here so that a fifteenth
 * has to be argued for:
 *
 *  1. `shareLinks.findLive`, `shareLinks.createRequest` and `documents.listForShare` — scoped by the *link's* owner, resolved from
 *     the link's id, never from a session (P12).
 *  2. `shareLinks.logAccess` — the caller is an unauthenticated reader by
 *     definition (P7).
 *  3. `shared.get`, `shared.ownerOf`, `shared.createRequest`/`getRequest` and `shared.logOpen` — the public side of a sealed share: scoped
 *     by the bundle's id, which is random and in the link, and answering only what the link's holder may see (metadata and sealed bytes).
 *     `shared.take(callerId, …)` is scoped by the caller, and reaches another account's card only through a grant that made the caller its owner (M-51).
 *  4. `enrolments.request`, `enrolments.claim` and `delegations.peekNote` — the unauthenticated side of letting a new device in (SECURITY.md
 *     **M-41**) and of an invitation to share a profile: scoped by the offer's id, which the one-time code makes and the server cannot reverse,
 *     and answering only whether the holder may go on (and the invitation's sealed note).
 *  5. `maintenance.*` and the process's own jobs across all accounts, with no acting user: `shared.cardsToRemind`/`markReminded`/`endedWithFiles`/
 *     `forgetEnded`, `usage.waitingAlerts`, `invitations.due`/`sweep`. Each answers ids and times, never a record.
 *  6. `users.*` — the identity layer. Login has to find a user by email before
 *     there is an acting user, and every request resolves its session to a user
 *     here.
 *  7. `cookieSessions.*` — the cookie session's state, found by the digest of the cookie's random id before there is an acting
 *     user (it is what says who that is), and holding no record.
 *  8. `billingEvents.*` — the ids of the billing service's events already applied (SECURITY.md **M-45**): random ids and a time, naming nobody. Spine's own copy of the plans
 *     likewise: `plans.list`/`count` (the hourly mails, the operator's list) are across all accounts, and answer a plan, never a record.
 *  9. `metrics.*`, `waitlist.*`, `allowances.*` and `settings.*` — counts a day under a name, addresses of people who are not accounts (or not yet), and the few settings
 *     the operator changes from the admin page (targets, budgets): none of them belongs to a user.
 * 10. `staff.*` and the desk's side of `support.*` (`request`, `deskList`, `deskOf`, `addFromSupport`, `close`, `reopen`, `counts`, `withAccess`, `prune`) — the operator's side
 *     (SECURITY.md **M-57**, **M-58**): who holds which job, the operator's log, the support key, and the requests the people who answer see. The routes
 *     reach them only after the job is checked on the server, and what they answer of a request is its sealed bytes and its times. The review of doctors'
 *     practices is the same side (SECURITY.md **M-60**): `practices.waiting`, `decide`, `declineAsFraud`, `frauds`, `forgetFraud`, `trail` and
 *     `certificateHeld`, reached only after the support job is checked.
 * 11. `practices.bySlug` and `ofUsers` — a practice's profile is public on purpose (docs/doctors.md), read by its random address or by the accounts a
 *     caller is connected with; `seenBefore(callerId, …)` is scoped by the caller and answers other accounts' register entries to the support job only.
 * 12. `apps.byId`, `apps.takeCode` and `apps.grantById` — an app sends a person to Spine by its public id, exchanges a one-time code it holds, and asks
 *     who signed in with a token that names the grant, before there is an acting user; `apps.waiting`, `opened`, `decide` and `close` are the operator's
 *     side (support), as in 10.
 * 13. `backbone.session` (a session's token, before there is an acting user) and the backbone's methods that name only a clinic (`keysOf`, `members`,
 *     `invite`, `giveKey`, `remove`, `rotate`, `putRecord`, `files`, `records`, `record`, `log`, `logOf`, `deleteClinic`): the routes reach them only after
 *     `memberOf(acting account, clinic)` found an active member with the role the step needs (`server/src/routes/backbone.ts`).
 * 14. `clinicBilling.*` — what a clinic app's clinics cost and how it stands with paying: the app is the customer, not an account, and it outlives its developer's. Counts, days and
 *     clinics' names, never a record. The developer's routes find the app among the account's own first (`server/src/routes/clinic-billing.ts`); billing's events and the hourly job have
 *     no acting user.
 * 15. `clinicPeople.*` — a person of a clinic app's clinics, who has no account: found by the app and what they proved (a mailed code, a passkey, a password), before there is anyone acting.
 * 16. `clinicPatients.*` — a patient of a clinic app, whom Spine does not know: found by a random id the app's server named in a session it opened with its own key.
 */
/**
 * What the server keeps: accounts, sessions, the vault's sealed objects and the sealed copies of shares (SECURITY.md **M-37**). It is a
 * type of its own so that code written for the server cannot reach a record: there is nothing to call. The adapter gives the server a
 * store that has exactly these repositories and a database with exactly their tables.
 */
export interface AccountsStore {
  users: UserRepository;
  sessions: SessionRepository;
  usage: UsageRepository;
  vault: VaultRepository;
  shared: SharedRepository;
  enrolments: EnrolmentRepository;
  invitations: InvitationRepository;
  cookieSessions: CookieSessionRepository;
  maintenance: MaintenanceRepository;
  billingEvents: BillingEventsRepository;
  /** Spine's own copy of each account's plan, kept from billing's events (`types/plans.ts`): what the plans, seats and gates read. */
  plans: PlanStateRepository;
  metrics: MetricsRepository;
  waitlist: WaitlistRepository;
  /** Addresses let in before they ask, under `approval` (**M-44**). */
  allowances: SignupAllowanceRepository;
  settings: OperatorSettingsRepository;
  delegations: DelegationRepository;
  family: FamilyRepository;
  reminderDates: ReminderDateRepository;
  staff: StaffRepository;
  support: SupportRepository;
  /** Doctors on Spine: practices, the patients connected with them, the shares addressed to them and the sealed conversations (`types/practices.ts`). */
  practices: PracticeRepository;
  /** A clinic's software a patient connected: inboxes, sealed deliveries and replies (`types/practices.ts`). */
  inboxes: InboxRepository;
  /** Clinic apps registered with Spine, what people allowed them, and the codes of "Sign in with Spine" (`types/practices.ts`). */
  apps: AppRepository;
  /** The clinic backbone: clinics, members and their sealed keys, sealed records and the access log (`types/backbone.ts`). */
  backbone: BackboneRepository;
  /** What a clinic app's clinics cost, and how the app stands with paying for them (`types/clinic-billing.ts`). */
  clinicBilling: ClinicBillingRepository;
  clinicPeople: ClinicPeopleRepository;
  clinicPatients: ClinicPatientsRepository;

  /**
   * Ingestion writes a document, its tags and its fields together; a partial
   * write leaves a document with no fields and no error.
   *
   * The callback receives a store, so repository code is identical inside and
   * outside a transaction and no caller ever needs the driver. It is async
   * because the repositories are — which rules out `better-sqlite3`'s own
   * `db.transaction()`, since that throws on a callback returning a promise.
   */
  transaction<T>(fn: (tx: AccountsStore) => Promise<T>): Promise<T>;

  close(): Promise<void>;
}

/**
 * What a share is made of (docs/crypto-design.md, stage 4): the part of one person's records a link shares, and what the recipient may
 * read of them. **Everything in it is readable by the recipient**, so what leaves is decided by `slice-policy.ts`, whatever holds the records.
 */
export interface SliceOptions {
  userId: string;
  /** What `documents.listForShare` gave for the link on the owner's device: the documents the link shares. */
  documentIds: string[];
  includeText: boolean;
  includeScans: boolean;
  link: { id: string; label: string | null; createdAt: string; expiresAt: string; language: string | null; allowChat: boolean;
    /** The reader may download a document's pages as a PDF (T-68). */
    allowDownload?: boolean;
    /** What the owner tells the doctor (`share-overview.ts`): required, so a copy made without it cannot be written by mistake (the doctor would see no name and no note). */
    overview: string | null;
    /** The patient's own texts in it (`overviewTexts`), whose kept translations the copy carries (T-65). */
    overviewTexts?: string[] };
  /** Where a page's image is in the share's own file system (when scans are included); an empty path leaves that page's image out. */
  imagePathOf: (pageId: string, from: string) => string;
  /**
   * What is written into the copy once it is made, by what knows more than the store does: the translations the owner kept, cut to what
   * the copy holds (`carryTranslations`). Given the copy as a store of its own; what it writes leaves with the rest.
   */
  finish?: (copy: Store) => Promise<void>;
}

export interface SliceResult {
  /** The page images to send with the copy: where each is now, and where the copy says it is. */
  images: Array<{ pageId: string; from: string; to: string }>;
}

/** What only the device keeps: the person's records, and what is needed to sync and save them. */
export interface RecordsStore {
  sourceFiles: SourceFileRepository;
  pages: PageRepository;
  documents: DocumentRepository;
  fields: ExtractedFieldRepository;
  measurements: MeasurementRepository;
  doctors: DoctorRepository;
  tags: TagRepository;
  shareLinks: ShareLinkRepository;
  translations: TranslationRepository;
  termTranslations: TermTranslationRepository;
  embeddings: EmbeddingRepository;
  links: LinkRepository;
  episodes: EpisodeRepository;
  conversations: ConversationRepository;
  regroupPlans: RegroupPlanRepository;
  guide: GuideRepository;
  importReports: ImportReportRepository;
  exportRestores: ExportRestoreRepository;
  keptFiles: KeptFileRepository;
  emergency: EmergencyRepository;
  reminders: ReminderRepository;
  matchDecisions: MatchDecisionRepository;
  changes: ChangeLog;
  files: FileRegistryRepository;
  /**
   * The part of the records a share holds, as the changes that make it up (the form in which records travel) and the page images it names.
   * Built in a store of its own, so the records are not touched; how is the adapter's business.
   */
  slice(options: SliceOptions): Promise<SliceResult & { changes: Change[] }>;
}

/** The device's store, and the tests' of what the device runs: the accounts' repositories and the records'. */
export interface Store extends AccountsStore, RecordsStore {
  transaction<T>(fn: (tx: Store) => Promise<T>): Promise<T>;
}

/** What `claimRequest` found of a key: new (go on), its first answer, still being made, or made with something else. */
export type RequestClaim = { state: 'new' } | { state: 'done'; status: number; answer: string } | { state: 'busy' } | { state: 'mismatch' };

/** Subscriptions a provider had not ended, invoices not made or not sent, withdrawals not decided, and the founding places sold. */
export interface OldBilling { subscriptions: number; invoices: number; withdrawals: number; founding: number }

export interface MaintenanceRepository {
  /**
   * A consistent copy of the whole store at `destination` (P11). Adapter
   * specific by nature — SQLite uses `VACUUM INTO`, because copying the file
   * under load is unsafe in WAL mode; another store would dump differently.
   */
  snapshotTo(destination: string): Promise<void>;
  /**
   * What the billing Spine ran itself before left in a database that is older than the billing service: counts alone, read from tables nothing else reads any more, so the operator knows
   * what to finish (docs/billing.md, "Upgrading"). Null where the database has none of them.
   */
  oldBilling(): Promise<OldBilling | null>;
  /** Startup: the uploads a closed page left reading or waiting (nothing can still be in flight, the registry is in-memory). */
  stalledSourceFiles(): Promise<Array<{ id: string; user_id: string; file_path: string; from_export: boolean }>>;
  /** Startup: fails the stalled uploads except the ones named, which are being started again. */
  failStalledSourceFiles(keep?: string[]): Promise<number>;
  /** Startup: the uploads, grouping confirmed and not set aside, that still hold a document never read (`needs_reading`) and not given up on (`read_failure`): their reading goes on. */
  uploadsWithUnreadDocuments(): Promise<Array<{ id: string; user_id: string }>>;
  /**
   * The reminders due on or before `today` and not mailed yet, marked mailed at `at` in the same step, as who to mail and how many each: the account, and
   * every account let in to the profile as a guardian or as the person themselves (a viewer is not mailed). Run by the process itself.
   */
  claimDueReminders(today: string, at: string): Promise<Array<{ recipient: string; n: number }>>;
  /** Takes back a claim (a mail could not be sent), so the next run tries again. */
  releaseReminders(at: string): Promise<number>;
  /** Every account's sign-in rows (browser, address) started before the first cutoff or idle since the second, so one that is never signed in again does not keep them (privacy notice). */
  pruneSessions(startedBefore: string, idleSince: string, devicesFirstSeenBefore?: string, cookiesExpiredBefore?: string): Promise<number>;
  /**
   * One more request in a limiter's fixed window, as the count in that window, which starts at the first and ends `windowMs` later (a request after the end
   * starts the next at 1). One statement, so any number of instances count into the same window and none lose a request to another: the limits of the
   * server hold across instances, not per instance (`SPINE_LIMITS=store`). `name` is the limiter's, `subject` what it counts (an address, an account). `by` is how
   * much one call adds (one request; for a budget, so many kilobytes).
   */
  hitWindow(name: string, subject: string, windowMs: number, now: number, by?: number): Promise<number>;
  /** Removes the windows that have ended, so a limiter's rows do not outlast the hour they count; returns how many. */
  pruneWindows(now: number): Promise<number>;
  /**
   * A request an app may send again with the same key (`Idempotency-Key`): taken for this caller (`scope`) when the key is new, or when its earlier
   * request ended without an answer before `abandonedBefore`, or was made before `expiredBefore` (a day); otherwise what the first made of it: its
   * answer, `busy` while it is still being made, or `mismatch` when it was made with something else (another body). One statement takes it, so two
   * instances never both make it.
   */
  claimRequest(scope: string, key: string, bodyHash: string, now: string, abandonedBefore: string, expiredBefore: string): Promise<RequestClaim>;
  /** Keeps the answer to a request taken with `claimRequest`, for the same key sent again. */
  answerRequest(scope: string, key: string, status: number, answer: string): Promise<void>;
  /** Lets go of a request taken with `claimRequest` that gave no answer to keep (it failed), so the same key can be sent again. */
  releaseRequest(scope: string, key: string): Promise<void>;
  /** Removes the requests made before `before` (a day ago), answered or not; returns how many. */
  pruneRequests(before: string): Promise<number>;
  /** Removes, for every account, the ids kept so a question, a translation or a page is counted once (`usage.see`) that were written before `before`: the two days the privacy notice gives them, also for an account that never asks again. Returns how many. */
  pruneSeen(before: string): Promise<number>;
  /** Removes, for every account, the invitations to a person's records that were used (the grant made from one holds what it carried) or whose week ended before `now`. Returns how many. */
  pruneInvites(now: string): Promise<number>;
}

export interface StoreConfig {
  adapter: string;
  /** Adapter-specific: a file path for SQLite, a DSN for a networked store. */
  location: string;
}

export class StoreConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StoreConfigError';
  }
}

/**
 * What an adapter offers. The two stores are different things (the server's has no repository of records and its database no table for
 * one), so the adapter makes them with different functions and nothing is chosen by a flag.
 */
export interface StoreAdapter {
  /** The accounts' and the records' repositories: the device, and the tests of what it runs. */
  records(config: StoreConfig): Store;
  /** The server's. */
  accounts(config: StoreConfig): AccountsStore;
}
