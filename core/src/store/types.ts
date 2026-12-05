import type { Turn } from '../geometry.js';
import type {
  Doctor,
  DoctorRole,
  Document,
  DocType,
  ExtractedField,
  Measurement,
  MeasurementFlag,
  Page,
  ReadFailure,
  ShareLink,
  SourceFile,
  UnstructuredElement,
} from '../types.js';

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
 * Ten exceptions to the user-scoping rule, each named here so that an eleventh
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
 *  8. `billing.findBySubscription`/`findByCustomer`/`recordEvent`/`pruneEvents`/`foundingHeld`/`subscriptions` (the operator's list of what accounts pay for) and the invoice queue (`queueInvoice`, `invoicesDue`, `invoice`, `updateInvoice`, `claimInvoice`, `partsReversed`) — the payment provider's side (SECURITY.md **M-45**):
 *     a webhook names the provider's own ids, which the server recorded when it first heard of them, and the count of founding prices is of
 *     all accounts. Nothing here answers more than a plan.
 *  9. `metrics.*`, `waitlist.*`, `settings.*` and `catalog.*` — counts a day under a name, addresses of people who are not accounts, the few settings
 *     the operator changes from the admin page (targets, budgets), and the products and prices the operator sells: none of them belongs to a user.
 * 10. `staff.*` and the desk's side of `support.*` (`request`, `deskList`, `deskOf`, `addFromSupport`, `close`, `reopen`, `counts`, `withAccess`, `prune`) — the operator's side
 *     (SECURITY.md **M-57**, **M-58**): who holds which job, the operator's log, the support key, and the requests the people who answer see. The routes
 *     reach them only after the job is checked on the server, and what they answer of a request is its sealed bytes and its times.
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
  billing: BillingRepository;
  metrics: MetricsRepository;
  waitlist: WaitlistRepository;
  settings: OperatorSettingsRepository;
  catalog: CatalogRepository;
  delegations: DelegationRepository;
  family: FamilyRepository;
  reminderDates: ReminderDateRepository;
  staff: StaffRepository;
  support: SupportRepository;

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
  /** Where a page's image is in the share's own file system (when scans are included). */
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

export interface UserRecord {
  id: string;
  email: string;
  password_hash: string;
  /** Bumped on a password change; a session issued under an older value is refused. */
  auth_version: number;
  email_verified_at: string | null;
  /** 0 until the administrator approves an account that signed up under `SPINE_REGISTRATION=approval`; such an account has no session. */
  approved: number;
  /** 1 unless the owner turned off recovery by email: then no recovery mail is sent and a link alone cannot start the records over (SECURITY.md S-38). */
  email_recovery: number;
  /** 1 when the owner turned on a code sent to the address as the second step (`SPINE_EMAIL_2FA`, SECURITY.md S-20); an authenticator, when there is one, is asked for instead. */
  email_second_factor: number;
  /** The language the account's mail and screens start in (one of `SUPPORTED_LANGUAGES`), or null until one is chosen or taken from the browser at sign-up. */
  language: string | null;
  /** The IANA time zone the account's browser reports, so a mail can say a time in it; null until a signed-in page has told it. */
  time_zone?: string | null;
  /** The account holder's own name: the one person in the records marked as them ("Me"), sent by the app when it is saved; null until then. Shown to those the account
   *  invites and shares a plan with, in its mail and to the operator, in place of an address. Never another person's name. */
  display_name?: string | null;
  created_at: string;
  /** When the administrator approved an account that had to wait (`SPINE_REGISTRATION=approval`); null for every other account. The trial is counted from it. */
  approved_at?: string | null;
  health_consent_at: string | null;
  health_consent_version: string | null;
  terms_accepted_at: string | null;
  terms_version: string | null;
}

export interface PasskeyRecord {
  id: string;
  user_id: string;
  public_key: string;
  counter: number;
  transports: string[] | null;
  name: string;
  backed_up: boolean;
  created_at: string;
  last_used_at: string | null;
  /** The account key sealed under a key this passkey's PRF output makes on the device (null: this passkey signs in but does not open the vault). Ciphertext; the server cannot open it. */
  wrapped_key: string | null;
}

export interface NewUser {
  id: string;
  /** Already normalised (trimmed, lower-cased) by the caller. */
  email: string;
  passwordHash: string;
  createdAt: string;
  /** Null for a self-registered account that has not confirmed its address yet. */
  verifiedAt: string | null;
  /** False for a sign-up waiting for the administrator (`SPINE_REGISTRATION=approval`). Default true. */
  approved?: boolean;
  /** Given at sign-up, by the person; absent for an account the operator creates, which is asked at its first sign-in. */
  consent?: { healthVersion: string; termsVersion: string };
  /** False for the one person a device holds, whose tags come from the vault (a deleted starter tag must not come back on every unlock). Default true. */
  starterTags?: boolean;
  /** The language at sign-up (the page's, else the browser's); absent leaves it unset. */
  language?: string | null;
}

/** A user's TOTP enrolment. `confirmed_at` is null until a first code has been accepted. */
export interface TotpRecord {
  secret_enc: string;
  confirmed_at: string | null;
  /** Newest time step already accepted. A code for this step or an older one is a replay. */
  last_step: number;
}

export type UserTokenKind = 'verify' | 'reset';

export interface NewUserToken {
  id: string;
  userId: string;
  kind: UserTokenKind;
  /** sha256 of the token. The token itself is never stored. */
  tokenHash: string;
  createdAt: string;
  expiresAt: string;
  /** The sign-up this link confirms (JSON, the server's own), where it is not the one the account was made with. */
  signup?: string | null;
}

export interface UserRepository {
  /** Also gives the user a starter tag vocabulary. Throws if the email is taken. */
  create(user: NewUser): Promise<void>;
  findByEmail(email: string): Promise<UserRecord | null>;
  findById(id: string): Promise<UserRecord | null>;
  /** When an account began, which is what its trial is counted from, and nothing else of it: all the relay's login may read (SECURITY.md S-143). */
  datesOf(id: string): Promise<Pick<UserRecord, 'id' | 'created_at' | 'approved_at'> | null>;
  /** Replaces the hash and bumps `auth_version`, ending the user's other sessions. */
  setPassword(id: string, passwordHash: string): Promise<number>;
  list(): Promise<Array<Pick<UserRecord, 'id' | 'email' | 'created_at' | 'email_verified_at' | 'approved'>>>;
  /** The accounts waiting for the administrator's approval, oldest first, a page of them and how many there are in all (the admin page's list: never every account). */
  listWaiting(limit: number, offset: number): Promise<Array<Pick<UserRecord, 'id' | 'email' | 'created_at' | 'email_verified_at' | 'approved'>>>;
  countWaiting(): Promise<number>;
  markVerified(id: string, at: string): Promise<void>;
  /** Approves an account that was waiting, and confirms its address if it was not (the administrator vouches for it). False if it was not waiting. */
  approve(id: string, at: string): Promise<boolean>;
  /** The owner's choice whether an emailed link may recover the account (`UserRecord.email_recovery`). */
  setEmailRecovery(id: string, on: boolean): Promise<void>;
  /** The owner's choice of a code sent to the address as the second step (`UserRecord.email_second_factor`). */
  setEmailSecondFactor(id: string, on: boolean): Promise<void>;
  /** The account's language (the caller has checked it is a supported one); null clears it. */
  setLanguage(id: string, language: string | null): Promise<void>;
  /** The time zone a mail writes times in (an IANA name, checked by the route), or null. */
  setTimeZone(id: string, timeZone: string | null): Promise<void>;
  /** The account holder's own name, the person in the records marked as them, as the app sends it (checked by the route), or null. */
  setDisplayName(id: string, name: string | null): Promise<void>;
  createToken(token: NewUserToken): Promise<void>;
  /**
   * Spends a token and returns whose it was, or null if it is unknown, the wrong
   * kind, already spent or expired. One atomic statement, so two requests with the
   * same token cannot both succeed.
   */
  consumeToken(tokenHash: string, kind: UserTokenKind, now: string): Promise<string | null>;
  /** Who a token is for if it is still good, without spending it (a reset page fetches the recovery-wrapped key first). */
  peekToken(tokenHash: string, kind: UserTokenKind, now: string): Promise<string | null>;
  /** Spends the unspent tokens of a kind, so a newer one replaces older ones: those of one sign-up (null: the account's own), or, with none named, all of them, and forgets the sign-ups that waited. */
  invalidateTokens(userId: string, kind: UserTokenKind, signup?: string | null): Promise<void>;
  /** The sign-up a link is for, and those that wait for an address to be confirmed. */
  signupOf(tokenHash: string): Promise<string | null>;
  signups(userId: string): Promise<string[]>;
  /** The user's passkeys, oldest first. The public keys are for the server; a client gets only the name and dates. */
  listPasskeys(userId: string): Promise<PasskeyRecord[]>;
  /** The passkey with this credential id, whoever's it is: sign-in finds the account from it, so it has no acting user. */
  findPasskey(credentialId: string): Promise<PasskeyRecord | null>;
  /** False if the credential id is already registered (to anyone). */
  addPasskey(userId: string, passkey: Omit<PasskeyRecord, 'user_id' | 'last_used_at' | 'wrapped_key'>): Promise<boolean>;
  /** After a sign-in: the counter the authenticator reported and when. Only ever moves a counter forward. */
  touchPasskey(credentialId: string, counter: number, at: string): Promise<void>;
  renamePasskey(userId: string, id: string, name: string): Promise<boolean>;
  removePasskey(userId: string, id: string): Promise<boolean>;
  /** Every passkey of the account, and the sealed account keys with them: a reset by link. */
  removePasskeys(userId: string): Promise<void>;
  /** Stores (or with null removes) the sealed account key a passkey opens the vault with. False if the passkey is not this user's. */
  setPasskeyWrappedKey(userId: string, id: string, wrapped: string | null): Promise<boolean>;
  /** Records consent to process health data and acceptance of the terms, each with the version of the text shown. */
  recordConsent(id: string, consent: { healthVersion: string; termsVersion: string }, at: string): Promise<void>;
  /** Removes the user and everything they own. Files on disk are the caller's. */
  delete(id: string): Promise<void>;
  /**
   * Starting over: everything the account holds is removed but the account itself (its address, password, second factor, passkeys,
   * plan and usage). The vault goes with its keys; a passkey keeps signing in but no longer opens a vault; every sign-in, device let in,
   * share and grant ends. The caller removes the files first and installs the new vault's keys and credential after (`wipeAccount`).
   */
  wipe(id: string): Promise<void>;

  /** The enrolment, confirmed or not; null if the user never started one. */
  getTotp(userId: string): Promise<TotpRecord | null>;
  /**
   * Starts (or restarts) enrolment with a new encrypted secret. Returns false, and
   * changes nothing, if a confirmed enrolment exists: that has to be disabled first.
   */
  beginTotp(userId: string, secretEnc: string, now: string): Promise<boolean>;
  /**
   * Confirms enrolment: records the accepted step, stores the recovery code hashes and
   * bumps `auth_version`, returning the new value. Null if there is nothing unconfirmed
   * to confirm. One transaction.
   */
  enableTotp(userId: string, step: number, codeHashes: string[], now: string): Promise<number | null>;
  /**
   * Accepts a time step only if it is newer than any accepted before. One atomic
   * statement, so two requests presenting the same code cannot both succeed.
   */
  claimTotpStep(userId: string, step: number): Promise<boolean>;
  /** Spends a recovery code. False if it is unknown or already used; atomic. */
  useRecoveryCode(userId: string, codeHash: string, now: string): Promise<boolean>;
  /** Replaces all of the user's recovery codes. */
  replaceRecoveryCodes(userId: string, codeHashes: string[]): Promise<void>;
  /** Unspent recovery codes. */
  countRecoveryCodes(userId: string): Promise<number>;
  /** Removes the secret and the codes and bumps `auth_version`, returning the new value. */
  disableTotp(userId: string): Promise<number>;
}

/** What a client may see of an upload: no server path, no checksum. */
export type SourceFileSummary = Omit<SourceFile, 'file_path' | 'checksum'>;

export interface SourceFileRepository {
  listFor(userId: string): Promise<SourceFileSummary[]>;
  /** How many unprocessed photos are kept beside this upload's PDF. */
  setRawCount(userId: string, id: string, count: number): Promise<void>;
  /** The full row, including the server path. For the pipeline — not for a response. */
  findFor(userId: string, id: string): Promise<SourceFile | null>;
  /** Upload de-duplication. Per user: the same scan may reach two accounts. */
  findByChecksumFor(userId: string, checksum: string): Promise<SourceFile | null>;
  create(userId: string, input: NewSourceFile): Promise<void>;
  setStatus(userId: string, id: string, status: SourceFile['status'], errorMessage?: string | null): Promise<void>;
  setPageCount(userId: string, id: string, pageCount: number): Promise<void>;
  /** The owner confirming (or an upload being read, which unconfirms) how an upload's pages are grouped. */
  setGroupingConfirmed(userId: string, id: string, confirmed: boolean): Promise<void>;
  /** Ties a file to the conversation it was attached in. Nothing happens if either is not the user's. */
  setChatConversation(userId: string, id: string, conversationId: string): Promise<void>;
  /**
   * Removes what ingestion produced from this upload — its documents, their fields and
   * tag links, and its pages — and keeps the upload itself and the user's tags. Returns
   * how many documents went. For re-reading a file.
   */
  clearDerived(userId: string, id: string): Promise<number>;
  /**
   * Removes the upload and everything made from it, in one transaction. The user's tags and
   * doctors stay. Returns false, and changes nothing, if the upload is not theirs. Files on
   * disk are the caller's.
   */
  delete(userId: string, id: string): Promise<boolean>;
}

export interface NewSourceFile {
  id: string;
  uploadedAt: string;
  originalFilename: string | null;
  filePath: string;
  mimeType: string | null;
  checksum: string;
  /** Set when the file is attached in a chat conversation. */
  chatConversationId?: string | null;
  /** Several photos bundled into one PDF. */
  photoSet?: boolean;
  /** One of the invented sample records. */
  sample?: boolean;
  /** Made by restoring an export. */
  fromExport?: boolean;
}

export interface PageRepository {
  create(userId: string, page: NewPage): Promise<void>;
  /** Ordered by page number — ingestion depends on that order. */
  listForSourceFile(userId: string, sourceFileId: string): Promise<PageSummary[]>;
  /** How many pages the person keeps, hidden ones and those of documents set aside or waiting to be read included: what a plan's limit on pages counts. */
  count(userId: string): Promise<number>;
  /** The document's pages the owner has not hidden. */
  listForDocument(userId: string, documentId: string): Promise<PageWithoutPath[]>;
  /**
   * Hides or shows a page. Returns the ids of the documents whose range holds it, or null, changing
   * nothing, if the page is not the user's.
   */
  setHidden(userId: string, pageId: string, hidden: boolean): Promise<string[] | null>;
  /**
   * Hides or shows every page of one document (the pages its range holds). Returns how many pages that was:
   * 0 if the document is not the user's or holds no pages, and nothing is changed then.
   */
  setHiddenForDocument(userId: string, documentId: string, hidden: boolean): Promise<number>;
  /** The upload a page is in; null if it is not the user's. */
  sourceFileOf(userId: string, pageId: string): Promise<string | null>;
  /**
   * Puts an upload's pages in this order: the first id becomes page 1, and so on. Every page of the upload must be
   * named, once. The file index (`source_page`) is untouched.
   */
  renumber(userId: string, sourceFileId: string, orderedPageIds: string[]): Promise<void>;
  findGroundingContext(userId: string, pageId: string): Promise<GroundingContext | null>;
  /** The absolute path is never returned to a client (S-8); this is for streaming. */
  findImagePathFor(userId: string, pageId: string): Promise<string | null>;
  /**
   * The page image was turned clockwise by `turn` (the file is already rewritten; this is the caller's transaction): its size
   * is now `width` by `height`, the boxes drawn on it (its text elements, and the fields and results read from it) are moved
   * with it, and it remembers how far it has turned. False if it is not the user's.
   */
  rotate(userId: string, pageId: string, turn: Turn, size: { width: number; height: number }): Promise<boolean>;
  /**
   * A page whose stored size was not its picture's gets the true one (`ingestion/page-size-repair.ts`; the caller's transaction), and
   * what was placed by the wrong one is placed again: the text layer's boxes, which were scaled to it, are scaled to the true one, and a
   * box of a field or a result that was placed against it from OCR's boxes (the picture's own pixels) is the fraction of the true one.
   * False if it is not the user's.
   */
  remeasure(userId: string, pageId: string, size: { width: number; height: number }): Promise<boolean>;
  /** A page read again: its text, where it is, and how it was read. False if it is not the user's. */
  updateReading(
    userId: string,
    pageId: string,
    reading: { rawText: string; elements: UnstructuredElement[]; extractionSource: Page['extraction_source'] },
  ): Promise<boolean>;
}

export interface NewPage {
  id: string;
  sourceFileId: string;
  pageNumber: number;
  imagePath: string;
  imageWidth: number;
  imageHeight: number;
  rawText: string | null;
  elements: UnstructuredElement[];
  extractionSource: Page['extraction_source'];
  isContinuation: boolean | null;
  continuationConfidence: number | null;
  continuationReasoning: string | null;
  /** How far its picture is turned already (a page restored from an export); 0 unless said. */
  rotation?: number;
}

export type PageSummary = Pick<
  Page,
  'id' | 'page_number' | 'source_page' | 'raw_text' | 'is_continuation' | 'continuation_confidence' | 'image_width' | 'image_height' | 'extraction_source' | 'hidden' | 'rotation'
>;
export type PageWithoutPath = Omit<Page, 'image_path'>;

export interface GroundingContext {
  elements: UnstructuredElement[];
  imageWidth: number;
  imageHeight: number;
}

export interface DocumentFilter {
  /** Full-text query. Must stay owner-aware when FTS does (M-2). */
  q?: string;
  /** With `q`: the language the screens are in, whose kept translations are searched beside the paper's own words; none, only the paper's. */
  qLanguage?: string;
  tag?: string;
  docType?: string;
  /** The facility (the document's provider), a part of its name. */
  provider?: string;
  /** A specialty (a part of its name) of a doctor named on the document. */
  specialty?: string;
  dateFrom?: string;
  dateTo?: string;
  reviewed?: boolean;
  /** The documents one upload produced. */
  sourceFileId?: string;
  /** The documents of one episode. */
  episodeId?: string;
  /** Also the documents whose every page the owner has hidden. Only the regrouping screen asks for them. */
  includeHidden?: boolean;
  /** Also the documents of an upload whose grouping the owner has not confirmed yet (not the set-aside ones). For the upload screens. */
  includeUnconfirmed?: boolean;
  limit: number;
  offset: number;
}

export interface RelatedSignal {
  document_id: string;
  /** The names of tests both have values for. */
  shared_tests: string[];
  shared_doctors: string[];
  shared_tags: string[];
  same_provider: boolean;
}

export interface DocumentRepository {
  /**
   * The user's documents that match, and nothing else's. **Order is part of the contract** (`__tests__/contract/store-contract.ts` holds every store to it):
   * without `q`, newest document date first, undated last, and documents with equal dates (or none) newest *created* first; with `q`, best
   * match first, a hit in the title ahead of one in a page, and each result carries `snippet` (the text around the match, each matched word
   * between \u0001 and \u0002, never markup). A `q` with no word in it matches nothing. Which documents are shown is `store/visibility.ts`.
   */
  listFor(userId: string, filter: DocumentFilter): Promise<Document[]>;
  findFor(userId: string, id: string): Promise<Document | null>;
  create(userId: string, doc: NewDocument): Promise<void>;
  /** Only the columns a client may write; the caller cannot name a column. */
  update(userId: string, id: string, patch: DocumentPatch): Promise<void>;
  setPageEnd(userId: string, id: string, pageEnd: number): Promise<void>;
  /** After pages were moved: the page numbers the document now holds. */
  setRange(userId: string, id: string, pageStart: number, pageEnd: number): Promise<void>;
  /** Removes the document and everything of its (`DOCUMENT_CHILDREN` of the SQLite adapter): what was read, its links, tags, translations, reminders. */
  delete(userId: string, id: string): Promise<void>;
  /**
   * Folds one document into another of the user's, in one transaction: what was read from `from` moves to `into`, its doctors are linked to
   * `into` as well, and `from` is removed with the rest of what was its (its tags among them). What a join, a regrouping and a moved page do.
   */
  foldInto(userId: string, from: string, into: string): Promise<void>;
  /**
   * What each other document has in common with this one, from the data alone: tests (by canonical name), doctors, tags
   * and provider. Documents set aside are left out. For "related documents"; meaning is added by `similarity/`.
   */
  relatedSignals(userId: string, documentId: string): Promise<RelatedSignal[]>;
  /** The headline columns (title, doc_date, provider, doc_type, ai_summary) the owner has set, and `tags` or `doctors` where the owner changed the document's tags or doctors: a new reading leaves them alone. */
  editedColumns(userId: string, id: string): Promise<string[]>;
  setEditedColumns(userId: string, id: string, columns: string[]): Promise<void>;
  /** Each provider name used on the user's shown documents, with how many (one set aside is neither listed nor counted, as the timeline's filter counts and S-142 asks of what a model is given). */
  providers(userId: string): Promise<Array<{ name: string; document_count: number }>>;
  /** Every document of the user whose provider is `from` gets `to` (null clears it). How many changed. */
  renameProvider(userId: string, from: string, to: string | null): Promise<number>;
  /** Those of these documents that are the user's and shown (not set aside, grouping confirmed), in the order given. */
  listShownByIds(userId: string, ids: string[]): Promise<Document[]>;
  /** Which of these ids are the user's. For checking a share link names only their own. */
  ownedIds(userId: string, ids: string[]): Promise<string[]>;
  /** Resolved from the link and scoped by the link's owner — P12's exception. */
  listForShare(link: ResolvedShareLink): Promise<Document[]>;
}

export interface NewDocument {
  id: string;
  sourceFileId: string;
  pageStart: number;
  pageEnd: number;
  title?: string | null;
  docDate?: string | null;
  provider?: string | null;
  docType?: DocType | null;
  aiSummary?: string | null;
  language?: string | null;
  /** Made from the pages' grouping alone: nothing is read from its text until the owner confirms the grouping. */
  needsReading?: boolean;
}

export interface DocumentPatch {
  title?: string | null;
  doc_date?: string | null;
  provider?: string | null;
  doc_type?: string;
  ai_summary?: string | null;
  user_notes?: string | null;
  reviewed?: boolean;
  language?: string | null;
  /** Setting it (a document whose pages changed, or that is to be read again) clears `read_failure` unless the patch names that too. */
  needs_reading?: boolean;
  /** Why it could not be read; null once it is read, or is to be read again. */
  read_failure?: ReadFailure | null;
}

export interface ExtractedFieldRepository {
  listForDocument(userId: string, documentId: string): Promise<ExtractedField[]>;
  /** The same without those of a page set aside: what may go to a model (SECURITY.md S-142). */
  listShown(userId: string, documentId: string): Promise<ExtractedField[]>;
  create(userId: string, field: NewExtractedField): Promise<void>;
  /** Merging two documents moves the fields of one onto the other. */
  reassignDocument(userId: string, fromDocumentId: string, toDocumentId: string): Promise<void>;
  /**
   * Splitting a document moves the fields on its pages from `fromPageNumber` on to the new
   * document, so each field stays with the page it was read from.
   */
  reassignFromPage(userId: string, fromDocumentId: string, toDocumentId: string, fromPageNumber: number): Promise<void>;
  /** A page moved to another document: the values read from it go with it. */
  reassignPage(userId: string, pageId: string, toDocumentId: string): Promise<void>;
  /** Before a document is read again, its old fields go. */
  deleteForDocument(userId: string, documentId: string): Promise<void>;
  /** The same, except what the owner added or changed (and so keeps through a new reading). */
  deleteUnedited(userId: string, documentId: string): Promise<void>;
  /** Keys (`reading-keys.ts`) of the fields the owner removed, so a new reading does not bring them back. */
  removedKeys(userId: string, documentId: string): Promise<Set<string>>;
  /** Ids of the fields the owner added or changed, which a new reading keeps (for an export, which carries the flag). */
  editedIds(userId: string, documentId: string): Promise<Set<string>>;
  /** Fields the owner removed, restored from an export so a new reading still does not bring them back. */
  rememberRemoved(userId: string, documentId: string, keys: string[]): Promise<void>;
  /** The owner correcting a field. False if it is not this user's, or not on this document. */
  update(userId: string, documentId: string, fieldId: string, change: { label: string; value: string }): Promise<boolean>;
  /** The owner removing a field. False if it is not this user's, or not on this document. */
  remove(userId: string, documentId: string, fieldId: string): Promise<boolean>;
}

export interface NewExtractedField {
  id: string;
  documentId: string;
  pageId: string;
  label: string;
  value: string;
  /** Fields that belong together share a number within a document; null if on its own. */
  groupNo?: number | null;
  sourceSnippet: string | null;
  bbox: { x0: number; y0: number; x1: number; y1: number } | null;
  confidence: number | null;
  /** Added or changed by the owner: reading the document again keeps it. */
  ownerEdited?: boolean;
}

export interface NewMeasurement {
  id: string;
  documentId: string;
  pageId: string;
  name: string;
  canonical: string;
  valueText: string;
  valueNum: number | null;
  unit: string | null;
  refLow: number | null;
  refHigh: number | null;
  flag: MeasurementFlag | null;
  takenOn: string | null;
  sourceSnippet: string | null;
  bbox: { x0: number; y0: number; x1: number; y1: number } | null;
  confidence: number | null;
  /** Added or changed by the owner: reading the document again keeps it. */
  ownerEdited?: boolean;
  /** The test it was read as, when a remembered join filed it under another (`resolveCanonical`): what "Separate" takes it back to. */
  mergedFrom?: string | null;
}

/** What the owner can correct on a measurement. */
export interface MeasurementChange {
  name: string;
  canonical: string;
  valueText: string;
  valueNum: number | null;
  unit: string | null;
  refLow: number | null;
  refHigh: number | null;
  flag: MeasurementFlag | null;
  takenOn: string | null;
}

/** One test across all documents: what the list of trends shows. */
export interface MeasurementName {
  canonical: string;
  /** The name as most recently printed. */
  name: string;
  unit: string | null;
  count: number;
  latest_value_text: string;
  latest_taken_on: string | null;
  latest_flag: MeasurementFlag | null;
  /** How many of its values are numbers, which is what a trend is made of. */
  numeric_count: number;
}

/** One value of one test, with the document it came from: one point on a chart. */
export interface MeasurementPoint {
  id: string;
  document_id: string;
  document_title: string | null;
  taken_on: string | null;
  name: string;
  value_text: string;
  value_num: number | null;
  unit: string | null;
  ref_low: number | null;
  ref_high: number | null;
  flag: MeasurementFlag | null;
}

export interface MeasurementRepository {
  listForDocument(userId: string, documentId: string): Promise<Measurement[]>;
  /** The same without those of a page set aside: what may go to a model (SECURITY.md S-142). */
  listShown(userId: string, documentId: string): Promise<Measurement[]>;
  create(userId: string, measurement: NewMeasurement): Promise<void>;
  /** The owner correcting a value. False if it is not this user's, or not on this document. */
  update(userId: string, documentId: string, id: string, change: MeasurementChange): Promise<boolean>;
  remove(userId: string, documentId: string, id: string): Promise<boolean>;
  /** Before a document is read again. */
  deleteForDocument(userId: string, documentId: string): Promise<void>;
  /** The same, except what the owner added or changed (and so keeps through a new reading). */
  deleteUnedited(userId: string, documentId: string): Promise<void>;
  /** Keys (`reading-keys.ts`) of the values the owner removed, so a new reading does not bring them back. */
  removedKeys(userId: string, documentId: string): Promise<Set<string>>;
  /** Ids of the values the owner added or changed, which a new reading keeps (for an export, which carries the flag). */
  editedIds(userId: string, documentId: string): Promise<Set<string>>;
  /** Values the owner removed, restored from an export so a new reading still does not bring them back. */
  rememberRemoved(userId: string, documentId: string, keys: string[]): Promise<void>;
  /** Every name the person merged into another (`alias` is filed under `canonical`), for an export. */
  aliases(userId: string): Promise<Array<{ alias: string; canonical: string }>>;
  /** An alias restored from an export. An alias that is already held keeps the owner's choice. */
  addAlias(userId: string, alias: string, canonical: string): Promise<void>;
  /** Merging two documents. */
  reassignDocument(userId: string, fromDocumentId: string, toDocumentId: string): Promise<void>;
  /** Splitting a document: the values on its pages from this one on go with them. */
  reassignFromPage(userId: string, fromDocumentId: string, toDocumentId: string, fromPageNumber: number): Promise<void>;
  /** A page moved to another document: the values read from it go with it. */
  reassignPage(userId: string, pageId: string, toDocumentId: string): Promise<void>;
  /** The name a test is filed under: the name given, or the one it was merged into. */
  resolveCanonical(userId: string, canonical: string): Promise<string>;
  /**
   * Two names for one test become one: every value under `from` moves to `into`, and `from` is
   * remembered so later documents that use it land under `into`. Both must be tests this user has.
   */
  mergeTests(userId: string, from: string, into: string): Promise<'ok' | 'same' | 'not_found'>;
  /**
   * A test called something else everywhere: its values take the new name, and later documents that use the old one are
   * filed under the new. `merged` if that name is another test's, whose values then include these. The old name must be a
   * test this user has.
   */
  renameTest(userId: string, from: string, to: string): Promise<'ok' | 'merged' | 'same' | 'not_found' | 'invalid'>;
  /** Removes every value of a test and what remembers its old names. How many values went. */
  removeTest(userId: string, canonical: string): Promise<number>;
  /** The tests joined into this one, each with how many of its values came from it and the name they carry most: what "Separate" offers. */
  joinedInto(userId: string, canonical: string): Promise<Array<{ canonical: string; name: string; count: number }>>;
  /** Takes a join back: the values that came from `part` are filed under it again, and later documents that use it are no longer filed here. */
  separate(userId: string, canonical: string, part: string): Promise<number>;
  /** Every test this user has a value for on a page that is shown, named by the name most of its values carry. */
  names(userId: string): Promise<MeasurementName[]>;
  /** Every value of one test on a page that is shown, oldest first. */
  series(userId: string, canonical: string): Promise<MeasurementPoint[]>;
}

export interface DoctorWithCounts extends Doctor {
  document_count: number;
  /** The newest document date they appear on. */
  last_seen: string | null;
}

export interface DoctorOnDocument extends Doctor {
  role: DoctorRole;
  /** A digital signature on the file named this person and its certificates chain to an anchor the operator trusts. */
  signature_verified: boolean;
}

export interface DoctorDocument {
  id: string;
  title: string | null;
  doc_type: DocType | null;
  doc_date: string | null;
  provider: string | null;
  role: DoctorRole;
}

export interface DoctorRepository {
  /**
   * The directory entry for this name, made if there is none. A name that reduces to the same key as an
   * existing doctor is that doctor, and so is a doctor with the same professional code under another spelling
   * (the code wins); a blank specialty, clinic or code is filled in from what is now known, never overwritten.
   * Two people may share a name: with several of that name the one without a code is taken, then the oldest.
   * `id` is exactly that entry (the owner chose it), `newPerson` makes another entry even though the name is held, and
   * `exactCode` says a code that differs from the namesake's is a different person (a restore).
   */
  upsert(userId: string, doctor: { name: string; specialty?: string | null; clinic?: string | null; licenseCode?: string | null; id?: string; newPerson?: boolean; exactCode?: boolean }, now: string): Promise<string | null>;
  /**
   * Names a doctor on a document. False if either is not the user's. `source` is where it came from: a
   * stamp wins over text if both name the same doctor in the same role.
   */
  link(userId: string, documentId: string, doctorId: string, role: DoctorRole, source?: 'text' | 'stamp' | 'signature' | 'verified_signature', printedCode?: string | null): Promise<boolean>;
  /**
   * Doctors whom one of these documents gave a professional code other than the one the directory holds (the directory keeps one per
   * doctor, and a name match leaves it as it is). One row per doctor and printed code.
   */
  codeClashes(userId: string, documentIds: string[]): Promise<Array<{ doctor_id: string; name: string; directory_code: string; printed_code: string; document_ids: string[] }>>;
  /** Every link, however it was made: the owner replacing the list. */
  /** How each doctor is tied to the document now: the role, where it was read (text, a stamp, a signature) and the code the document printed. For keeping them through an edit. */
  linkInfo(userId: string, documentId: string): Promise<Array<{ doctor_id: string; role: DoctorRole; source: 'text' | 'stamp' | 'signature' | 'verified_signature'; printed_code: string | null }>>;
  unlinkAll(userId: string, documentId: string): Promise<void>;
  /** Only the links made from the document's text, so reading the text again leaves what a stamp gave. */
  unlinkRead(userId: string, documentId: string): Promise<void>;
  forDocument(userId: string, documentId: string): Promise<DoctorOnDocument[]>;
  /** Splitting a document: the new half names the same doctors. */
  copyLinks(userId: string, fromDocumentId: string, toDocumentId: string): Promise<void>;
  listFor(userId: string): Promise<DoctorWithCounts[]>;
  find(userId: string, id: string): Promise<Doctor | null>;
  documentsFor(userId: string, doctorId: string): Promise<DoctorDocument[]>;
  /** 'code_taken' if the new code is another doctor's. A name may be another's: two people can share one. */
  update(userId: string, id: string, change: { name?: string; specialty?: string | null; clinic?: string | null; licenseCode?: string | null }): Promise<'ok' | 'not_found' | 'code_taken'>;
  /** Two entries for one person become one. False if either is not the user's, or they are the same. */
  merge(userId: string, fromId: string, intoId: string): Promise<boolean>;
  /**
   * Only a doctor no document names, unless `evenIfNamed`: then the entry is taken off every document that names it and deleted, in one
   * transaction (a role read as a name, "de familie", is not a doctor). False if it is not the user's.
   */
  remove(userId: string, id: string, options?: { evenIfNamed?: boolean }): Promise<boolean>;
}

/** What the owner answered when asked whether two entries are the same. Kept so the question is not asked again. */
export interface MatchDecisionRepository {
  has(userId: string, kind: string, pairKey: string): Promise<boolean>;
  add(userId: string, kind: string, pairKey: string, at: string): Promise<void>;
  /** Every pair key decided for a kind, to filter a list of questions in one read. */
  list(userId: string, kind: string): Promise<Set<string>>;
  /** Forgets every answer, so the questions are asked afresh. */
  removeAll(userId: string): Promise<number>;
}

/** A sign-in the owner can see and end (SECURITY.md S-33). */
export interface SessionRecord {
  id: string;
  created_at: string;
  last_seen_at: string;
  user_agent: string;
  address: string;
}

/** An offer to let a new device in, as the signed-in side sees it. Never the sealed key. */
/**
 * Who invited an account, kept only until the account first buys a plan (the inviter is then rewarded, `server/src/plans/invitations.ts`) or the link is too old.
 * The row is the invitee's (`user_id`); the inviter has no list of the people they invited, and is told nothing of who bought, only the day a reward of theirs arrives (`awaitedBy`). Deleting either account deletes the row.
 */
export interface InvitationRepository {
  /** Notes that `inviterId` invited the account, once: false where the account already has a row. */
  record(userId: string, inviterId: string, at: string): Promise<boolean>;
  /** The account's inviter, if it has one made at `notBefore` or later (or one it has bought by), and forgets it: only one call gets the answer. */
  take(userId: string, notBefore: string): Promise<string | null>;
  /** Notes when the account first bought a plan, if its link was made at `notBefore` or later and no purchase is noted yet: the reward waits for the withdrawal window. */
  markBought(userId: string, at: string, notBefore: string): Promise<boolean>;
  /** The accounts whose purchase was noted at `before` or earlier: their inviters' rewards are due (the whole instance, for the hourly work). */
  due(before: string): Promise<string[]>;
  /**
   * The accounts the acting account invited whose reward still waits, with when each first bought a plan, oldest first: what lets the server tell it that pages
   * are on their way and when. The server tells the inviter the days, never who.
   */
  awaitedBy(userId: string): Promise<Array<{ buyerId: string; boughtAt: string }>>;
  /** Forgets every link made before `before` that nobody bought by; answers how many. */
  sweep(before: string): Promise<number>;
}

export interface EnrolmentOffer {
  id: string;
  state: 'offered' | 'requested' | 'approved' | 'denied';
  expires_at: string;
  requested_at: string | null;
  /** What the asking browser reported and where it was, for the owner to recognise it by. */
  requester_agent: string | null;
  requester_country: string | null;
}

export type EnrolmentClaim =
  | { status: 'approved'; userId: string; authVersion: number; wrapped: string }
  | { status: 'waiting' | 'denied' | 'gone' };

export interface EnrolmentRepository {
  /** Makes the account's one offer (a second replaces the first). */
  offer(userId: string, offer: { id: string; wrapped: string; authVersion: number; at: string; expiresAt: string }): Promise<void>;
  /** The account's offer if it is still good. */
  current(userId: string, now: string): Promise<EnrolmentOffer | null>;
  /** Approves or refuses the browser that asked; false when none is waiting. */
  decide(userId: string, approve: boolean, now: string): Promise<boolean>;
  cancel(userId: string): Promise<void>;
  /** A browser says it holds the code: only the first to ask gets the offer, and only while it is good. */
  request(id: string, tokenHash: string, who: { agent: string; country: string | null; at: string }, now: string): Promise<boolean>;
  /** The asking browser collects what the owner approved, once. */
  claim(id: string, tokenHash: string, now: string): Promise<EnrolmentClaim>;
  /** Offers past their time, and used ones. */
  sweep(now: string): Promise<number>;
}

/**
 * The state of a cookie session (SECURITY.md S-16), by the sha256 of its id: never the id itself. `data` is the session as JSON;
 * an expired row reads as none.
 */
export interface CookieSessionRepository {
  get(sidHash: string, now: string): Promise<string | null>;
  set(sidHash: string, row: { userId: string | null; data: string; expiresAt: string }): Promise<void>;
  destroy(sidHash: string): Promise<void>;
}

export interface SessionRepository {
  open(userId: string, session: { id: string; at: string; userAgent: string; address: string }): Promise<void>;
  get(userId: string, id: string): Promise<SessionRecord | null>;
  touch(userId: string, id: string, at: string): Promise<void>;
  /** Newest activity first. */
  list(userId: string): Promise<SessionRecord[]>;
  /** False for one that is not the user's or is already gone. */
  revoke(userId: string, id: string): Promise<boolean>;
  /** Every session but one (a password change, a second-factor change); returns how many ended. */
  revokeExcept(userId: string, keepId: string | null): Promise<number>;
  /** Rows started before the cutoff or idle since it, so the table does not keep what could never be valid. */
  prune(userId: string, startedBefore: string, idleSince: string): Promise<number>;
  /**
   * Records a browser by the digest of its device cookie. `first` when this account had none yet (nobody to tell),
   * `known` when this browser has signed in before, `new` when others have but this one has not.
   */
  rememberDevice(userId: string, deviceHash: string, at: string): Promise<'first' | 'known' | 'new'>;
}

/** A value in a change: what a column holds. A blob is its hex digits. */
export type Cell = string | number | null;

/**
 * One row changing: `t` the table, `k` its key columns, `r` the whole row after the change (null: it was deleted) and `h` when, as a
 * hybrid logical clock that sorts as text and that no two devices produce twice. This is the form in which records travel between
 * devices; it names tables and columns of the domain, not an engine's pages (docs/crypto-design.md, "Syncing devices").
 */
export interface Change {
  t: string;
  k: Record<string, Cell>;
  r: Record<string, Cell> | null;
  h: string;
  /**
   * The columns this write changed, when it changed some of an existing row (`r` is still the whole row). A device that holds a newer value
   * for a column not named here keeps it. Absent: the write is of the whole row (a new row, a restored one, or a change made before this field
   * existed), and every column of it competes at `h`.
   */
  c?: string[];
}

/** The writes this device has made and the writes other devices made, kept apart from how the store holds them. */
export interface ChangeLog {
  /** The writes made here since the last call, each row once with its last state, stamped. Empty when nothing changed. Not inside a transaction. */
  drain(): Promise<Change[]>;
  /** Whether a transaction is open. A save waits for it to end, so that what it writes is not part of someone else's half-done work. */
  busy(): Promise<boolean>;
  /** Whether writes were made that no `drain` has taken yet: what a device that must not lose them (it holds the only copy) asks before it lets go. */
  pending(): Promise<boolean>;
  /** The latest time any row held was written, deletions included ('' for none). Written inside the records, so only rises as long as nothing is taken away. */
  newest(): string;
  /**
   * Brings other devices' changes in: a row changes only if the change is newer than what is held for it (a deletion is a change too).
   * Drain first: it refuses while unsent local changes wait. Returns how many rows it changed.
   */
  apply(changes: Change[]): Promise<number>;
  /** Every row held as a change, and every deletion remembered: what a new device or a snapshot starts from. */
  dump(): Promise<Change[]>;
}

/** A file the device holds, as the vault keeps it: the sealed object that has its bytes, and what the bytes must hash to. */
export interface RegisteredFile { path: string; objectId: string; hash: string; size: number; seq: number }

export interface FileRegistryRepository {
  list(userId: string): Promise<RegisteredFile[]>;
  put(userId: string, file: RegisteredFile): Promise<void>;
  remove(userId: string, path: string): Promise<void>;
}

/** What the relay has let a user's device do today, so a restart or a second instance does not give the day again. */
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

/**
 * The accounts that share one subscription (SECURITY.md **M-52**). The account that pays is the organizer; every other account holds a
 * seat by accepting an invitation. Nothing here is a record, a key or a card: the server learns which accounts belong together and how many
 * profiles they hold (the number, which it already sees as the kind of each sealed object), and an organizer is told nothing of what a
 * member keeps. Every method names the acting account first: the organizer for what is the plan's, the member for what is their own.
 */
export interface FamilyMember { id: string; email: string; /** The member's own name (`users.display_name`), where they have one. */ name: string | null; joined_at: string }
export interface FamilyInvite { id: string; created_at: string; expires_at: string }
/** Why an invitation could not be accepted. `invalid` covers a wrong, spent or expired code and an invitation from oneself. */
export type SeatRefusal = 'invalid' | 'already_member' | 'is_organizer' | 'cooldown' | 'full';
export interface FamilyRepository {
  /** The seat the account holds in someone else's plan, or null. */
  membership(userId: string): Promise<{ organizer_id: string; joined_at: string } | null>;
  /** The accounts that hold a seat in the organizer's plan, the organizer not counted. */
  members(organizerId: string): Promise<FamilyMember[]>;
  /** Profiles held now by the organizer and every member: sealed objects of the kind `profile` not deleted. A number, nothing more. */
  profilesHeld(organizerId: string): Promise<number>;
  /** What the organizer and every member keep together, for the limits a plan with seats shares: bytes of sealed objects, and share links live at `now`. Two numbers. */
  pool(organizerId: string, now: string): Promise<{ bytes: number; links: number }>;
  invites(organizerId: string, now: string): Promise<FamilyInvite[]>;
  /** Leaves an invitation: an id and a hash of the secret that goes with it, which is told to the invited person and never kept. */
  invite(organizerId: string, invite: { id: string; secretHash: string; now: string; expiresAt: string }): Promise<void>;
  cancelInvite(organizerId: string, id: string): Promise<boolean>;
  /** Who an invitation is from, for the person who holds its secret; changes nothing. */
  peek(userId: string, id: string, secretHash: string, now: string): Promise<{ organizer_id: string; expires_at: string } | null>;
  /**
   * Takes a seat with the invitation, in one step that checks everything first and spends it last: the secret, the end, a seat left (`seats`
   * counts the organizer), the account not already holding one or paying for a plan others share, and the wait after leaving another plan
   * (`cooldownDays`; coming back to the same plan is not held). The account's own invitations to others end with it.
   */
  join(userId: string, id: string, secretHash: string, now: string, rules: { seats: number; cooldownDays: number }): Promise<{ organizer_id: string } | SeatRefusal>;
  /** The organizer ends a member's seat. */
  remove(organizerId: string, memberId: string, now: string): Promise<boolean>;
  /** A member gives their seat up. */
  leave(userId: string, now: string): Promise<boolean>;
}

/**
 * The dates of the follow-up reminders an account's devices have told the server (SECURITY.md **M-53**): an id and a day for each, with the profile it is
 * of. Never the words. The server mails the account, and whoever looks after the profile, on the day, without saying what it is about.
 */
export interface ReminderDateRepository {
  /**
   * Makes the dates held for one profile of the account these: a date not named is dropped, a changed one is mailed again. `max` bounds all the
   * account holds; past it nothing is changed and `too_many` is answered.
   */
  replace(userId: string, profileId: string, items: Array<{ id: string; dueOn: string }>, max: number): Promise<'ok' | 'too_many'>;
  count(userId: string): Promise<number>;
}

/** How far a person may go in a job: not at all, read, or read and change. */
export type JobLevel = 'off' | 'look' | 'change';
export type NoticeMode = 'each' | 'hourly' | 'morning';

/** One person's jobs on the operator's side, and their notice hours (`server/src/staff/`). The administrator is named in the settings, not here. */
export interface StaffRecord {
  user_id: string;
  support: boolean;
  billing: JobLevel;
  marketing: JobLevel;
  given_by: string | null;
  given_at: string;
  /** Seven characters, Monday first, `1` for a day the person answers. */
  notice_days: string;
  /** Minutes after midnight in the person's own time zone. */
  notice_from: number;
  notice_to: number;
  notice_mode: NoticeMode;
  /** The languages this person reads, besides the one their screens are in, comma separated: a support message in one of them is not translated for them. */
  read_languages: string;
  /** The person's local day the morning mail was claimed for, and when the last daytime mail was. */
  morning_on: string | null;
  last_notice_at: string | null;
}

/** A line of the operator's log: who did what to whom, when. Never what a request said. */
export interface OperatorLogRecord {
  id: number;
  at: string;
  /** Who did it (an administrator, or the person themselves); null for the service. */
  actor_id: string | null;
  subject_id: string | null;
  kind: string;
  /** A small JSON object of times and names of jobs; never a word of a request. */
  detail: string | null;
}

/** The desk's key pair: the public half, and who made it. Its private half is with each holder, sealed. */
export interface SupportKeyRecord { id: string; public_key: string; made_by: string; made_at: string; retired_at: string | null }
/**
 * A person who answers and the support key, as they hold it: `sealed` under their own account key once they have opened it, or `boxed` from the one who
 * gave it until then (an authenticated box from the giver's key pair to theirs).
 */
export interface SupportHolderRecord { key_id: string; user_id: string; sealed: string | null; boxed: string | null; given_by: string | null; given_at: string }

export interface StaffRepository {
  get(userId: string): Promise<StaffRecord | null>;
  list(): Promise<StaffRecord[]>;
  /** Gives or changes a person's jobs, keeping their notice hours. */
  put(userId: string, jobs: { support: boolean; billing: JobLevel; marketing: JobLevel }, by: string, at: string): Promise<void>;
  remove(userId: string): Promise<void>;
  /** A person's notice hours; makes a row with no job for one who has none (the administrator). */
  setNotices(userId: string, n: { days: string; from: number; to: number; mode: NoticeMode; languages?: string }, at: string): Promise<void>;
  /** True once for a person and a local day: the morning mail is theirs to send. */
  claimMorning(userId: string, day: string): Promise<boolean>;
  /** True if no daytime mail was sent to the person since `notBefore`, and then `at` is the last one. */
  claimNotice(userId: string, at: string, notBefore: string): Promise<boolean>;
  log(entry: Omit<OperatorLogRecord, 'id'>): Promise<void>;
  logPage(limit: number, offset?: number): Promise<OperatorLogRecord[]>;
  logCount(): Promise<number>;
  pruneLog(before: string): Promise<number>;
  /** The support key new requests are sealed to, if one has been made. */
  supportKey(): Promise<SupportKeyRecord | null>;
  supportKeys(): Promise<SupportKeyRecord[]>;
  /** Makes the first key, or a new one in place of the current, which is retired (still held, for the requests sealed to it). False if `replacing` is not the current one. */
  makeSupportKey(key: Omit<SupportKeyRecord, 'retired_at'>, replacing: string | null): Promise<boolean>;
  holders(keyId: string): Promise<SupportHolderRecord[]>;
  heldBy(userId: string): Promise<SupportHolderRecord[]>;
  putHolder(h: SupportHolderRecord): Promise<void>;
  removeHolder(userId: string): Promise<void>;
}

export type SupportState = 'waiting' | 'answered' | 'closed';
export type SupportAuthor = 'person' | 'support';
export type SupportKind = 'text' | 'records_ask' | 'records_grant' | 'records_stop' | 'records_open';

/** One request for help, as the server keeps it: who, which key, the times and its state; everything said in it is sealed (`web/src/crypto/support.ts`). */
export interface SupportRequestRecord {
  id: string;
  user_id: string;
  key_id: string;
  /** The request's key sealed under the person's account key, and wrapped to the support key. */
  wrapped_user: string;
  wrapped_support: string;
  /** What came with it (the page, the device, the help texts shown), sealed under the request's key. */
  context: string;
  state: SupportState;
  opened_at: string;
  last_at: string;
  last_from: SupportAuthor;
  answered_by: string | null;
  closed_at: string | null;
  closed_by: string | null;
  person_seen_at: string | null;
  /** Records opened to the one who asked (T-174): a small JSON of who, the share's id and until when; null when there is none. */
  access: string | null;
}

export interface SupportMessageRecord {
  request_id: string;
  user_id: string;
  seq: number;
  author: SupportAuthor;
  /** Who of the people who answer wrote it; null for the person. */
  author_id: string | null;
  kind: SupportKind;
  body: string;
  at: string;
}

export interface SupportRepository {
  /** Opens a request with its first message; refused while the account has one that is not closed. */
  open(userId: string, request: Omit<SupportRequestRecord, 'user_id' | 'state' | 'last_at' | 'last_from' | 'answered_by' | 'closed_at' | 'closed_by' | 'person_seen_at' | 'access'>, body: string): Promise<'ok' | 'open_exists'>;
  ofUser(userId: string): Promise<SupportRequestRecord[]>;
  get(userId: string, id: string): Promise<SupportRequestRecord | null>;
  messages(userId: string, id: string): Promise<SupportMessageRecord[]>;
  /** The person writes: the request waits for an answer again, a closed one opens. Null if there is no such request, or for letting someone read the records in a closed one. */
  addFromPerson(userId: string, id: string, kind: SupportKind, body: string, at: string): Promise<number | null>;
  seen(userId: string, id: string, at: string): Promise<void>;
  /** Removes a request, its messages and its keys; what it was, or null. */
  remove(userId: string, id: string): Promise<SupportRequestRecord | null>;
  /** Records the share opened to the one who answers, in place of any before it (`before`, for the caller to end). Null if there is no such request or it is closed. */
  openAccess(userId: string, id: string, access: string): Promise<{ before: string | null } | null>;
  /** Forgets that share once it is ended, unless another took its place. */
  clearAccess(userId: string, id: string, access: string): Promise<void>;
  /** The operator's side: every request with records opened to someone who answers. */
  withAccess(): Promise<SupportRequestRecord[]>;
  /** The desk: one request, any account's. */
  request(id: string): Promise<SupportRequestRecord | null>;
  /** The desk: requests by state, the oldest waiting first, the latest answered first. */
  deskList(state: SupportState, limit: number, offset?: number): Promise<SupportRequestRecord[]>;
  /** The desk: every request of one account, oldest first, with its messages. */
  deskOf(userId: string): Promise<Array<SupportRequestRecord & { messages: SupportMessageRecord[] }>>;
  /** Someone who answers writes; the request is answered (or stays as it is for a message of another kind). */
  addFromSupport(id: string, authorId: string, kind: SupportKind, body: string, at: string): Promise<number | null>;
  close(id: string, by: string, at: string): Promise<boolean>;
  reopen(id: string, at: string): Promise<boolean>;
  counts(): Promise<{ waiting: number; answered: number; oldest_waiting_at: string | null }>;
  /** Removes the requests closed before `before`; how many. */
  prune(before: string): Promise<number>;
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

/**
 * Letting another account see (and, for a guardian, write to) one profile of the owner's vault (FR-PRF-02, SECURITY.md **M-49**). The
 * invitation holds the profile key sealed under a key only the code makes; a grant holds it sealed to the delegate's own key pair. The
 * server learns who may open which profile, never a key.
 */
/** `guardian` reads and writes; `viewer` reads; `self` is the person the profile is of, with an account of their own (a teenager, from sixteen), who reads and writes. */
export type DelegationRole = 'guardian' | 'viewer' | 'self';
/** `promoted`: the person's own grant, ended because they took the profile into their own vault (**M-51**); it is theirs alone to see and does nothing but allow them to take over the cards published for it. */
export type DelegationState = 'pending' | 'active' | 'paused' | 'revoked' | 'promoted';

export interface DelegationRecord {
  id: string;
  owner_user_id: string;
  profile_id: string;
  delegate_user_id: string;
  role: DelegationRole;
  /** The profile key sealed to the delegate's public key; null until the delegate has completed the grant. */
  wrapped_key: string | null;
  state: DelegationState;
  created_at: string;
  updated_at: string;
  /**
   * What binds each side's key to the other through the invitation code, never through the server (SECURITY.md S-39, S-41). All of it is sealed
   * on a device and opaque here; null for a grant made before it existed.
   * `delegate_hello`: the delegate's public key sealed under the key the code makes. `owner_blob`: that invitation key sealed under the owner's
   * account key, so any of the owner's devices can open the hello later. `delegate_pin`: the delegate's key as the owner verified it, sealed under
   * the owner's account key. `owner_pin`: the owner's key (as the code carried it) sealed under the delegate's account key.
   */
  delegate_hello: string | null;
  owner_blob: string | null;
  delegate_pin: string | null;
  owner_pin: string | null;
  /** The names the invitation carried, sealed under its key (the owner's devices open it with `owner_blob`): who the owner let in, by the name they gave. */
  note: string | null;
}

/** A waiting invitation, with what lets the owner's devices read the names it carries (`owner_blob` opens `note`). */
export interface DelegationInvite { id: string; profile_id: string; role: DelegationRole; expires_at: string; owner_blob: string | null; note: string | null }

export interface DelegationRepository {
  /** The owner's: leaves an invitation for a profile. `proofHash` is what the claimant must show the hash of. */
  invite(ownerId: string, invite: { id: string; profileId: string; role: DelegationRole; wrapped: string; proofHash: string; ownerBlob?: string | null; note?: string | null; now: string; expiresAt: string }): Promise<void>;
  invites(ownerId: string, now: string): Promise<DelegationInvite[]>;
  cancelInvite(ownerId: string, id: string): Promise<boolean>;
  /**
   * The delegate's: spends an invitation (once, before it ends, to the one who shows the proof) and makes a pending grant to the acting
   * account. Null if the code is wrong, used, ended, or is the owner's own. Answers the sealed profile key the code opens.
   */
  claim(delegateId: string, id: string, proofHash: string, now: string, grantId: string): Promise<{ grant: DelegationRecord; wrapped: string } | null>;
  /** The delegate's, before claiming: who an invitation is from and what it lets them do, under the same conditions as `claim`; it changes nothing. */
  peek(delegateId: string, id: string, proofHash: string, now: string): Promise<{ owner_user_id: string; role: DelegationRole; expires_at: string; note: string | null } | null>;
  /**
   * Whoever holds the code, signed in or not, before anything else: what the invitation allows, until when, and its note (the names, sealed under
   * a key only the code makes; the server cannot read it). Null if the code is wrong, used or ended. Changes nothing.
   */
  peekNote(id: string, proofHash: string, now: string): Promise<{ role: DelegationRole; expires_at: string; note: string | null } | null>;
  /**
   * The delegate completes a pending grant with the profile key sealed to their own key, and, from a device that binds keys through the code,
   * the hello and the pin of the owner's key; false if it is not theirs or not pending. A bound grant starts `paused`: the owner confirms the
   * code the delegate's key makes, which pins it and resumes the grant (SECURITY.md S-39); one with no binding starts `active`, as it did.
   */
  complete(delegateId: string, id: string, wrappedKey: string, now: string, binding: { hello: string; ownerPin: string }): Promise<boolean>;
  /** The owner's: records the delegate's key as this device verified it (`DelegationRecord.delegate_pin`); false if it is not the owner's live grant. */
  setPin(ownerId: string, id: string, pin: string): Promise<boolean>;
  /** One grant, by its id, only for the account that owns it or holds it; any other account's is not found. It holds a sealed profile key, so there is no lookup without the acting account (SECURITY.md S-63, P12). */
  getFor(actingUserId: string, id: string): Promise<DelegationRecord | null>;
  /** Grants of the owner's profiles, with the delegate's address and public key (to seal a replaced profile key to them). */
  ownedBy(ownerId: string): Promise<Array<DelegationRecord & { delegate_email: string; delegate_public_key: string | null }>>;
  /** The owner's profiles someone was ever let in to, whatever became of it. */
  everLetIn(ownerId: string): Promise<string[]>;
  /**
   * Grants made to this account that are active or paused, with the owner's address; for the person themselves (`self`), also who else is let
   * in and the owner's public key, which a promotion seals the new key to (null otherwise).
   */
  madeTo(delegateId: string): Promise<Array<DelegationRecord & { owner_email: string; owner_public_key: string | null; others: Array<{ id: string; role: DelegationRole; state: DelegationState; delegate_email: string; delegate_public_key: string | null }> }>>;
  /** The owner's: pauses, resumes or ends a grant (one already ended, or promoted, is not theirs to change). False if it is not theirs. */
  setState(ownerId: string, id: string, state: DelegationState, now: string): Promise<boolean>;
  /** The delegate's: gives the grant up. */
  leave(delegateId: string, id: string, now: string): Promise<boolean>;
  /**
   * Promotion at eighteen (CR-FAM-02, SECURITY.md **M-51**): the person the profile is of (the `self` grant's delegate) takes it into a vault of
   * their own, in one step. Every live object moves from the owner's vault to theirs with its data key sealed under the new profile key (the
   * new profile record likewise); the owner's rows become tombstones; every other grant of the profile moves to the new owner and ends (`wrappedKey` null), because the new owner
   * has no way to know their keys and they never met, so they are invited again, or, given a key, is paused holding it (the one the old owner's
   * pin of the new owner makes authentic); the owner it came from gets a grant of their own (`former.grantId`), a guardian's, paused, with the new
   * key sealed to them, so the new owner decides whether they come back; the old `self` grant ends; invitations for the profile are cancelled. `before` receives what is to move
   * and runs once the step is known to be possible and before anything changes (it copies the sealed files across), so its failure changes
   * nothing. Not subject to the plan's limits on people or size: nothing is refused because of what a plan holds. Null if it is not possible
   * (the grant is not the caller's, active and `self`; the objects named are not exactly the profile's live ones; the grants are not exactly the
   * others held; the new owner's vault has, or had, an object of one of the ids, whose file would be written over); `no_vault` if the new owner has none.
   */
  promote(
    delegateId: string, grantId: string,
    update: { profileWrapped: string; profileSize: number; objects: Array<{ id: string; wrappedKey: string }>; grants: Array<{ id: string; wrappedKey: string | null }>; former: { grantId: string; wrappedKey: string } },
    now: string, before: (move: { fromUserId: string; profileId: string; objectIds: string[] }) => Promise<void>,
  ): Promise<{ seq: number; fromUserId: string; objectIds: string[] } | null | 'no_vault'>;
  /** The owner's, after a profile key rotates: the new sealed key for each remaining grant of the profile. */
  rewrap(ownerId: string, profileId: string, keys: Array<{ id: string; wrappedKey: string }>, now: string): Promise<number>;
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

/** A thing the operator sells, as the application declared it (its `id`) and the operator named it. */
export interface CatalogProduct { id: string; name: string; description: string | null; on_sale: number; updated_at: string }
/** One price of a product: an amount in minor units for a billing period (`once` for a thing bought once) in a currency, as a numbered version. A version is never changed. */
export interface CatalogPrice { id: string; product_id: string; period: 'month' | 'year' | 'once'; currency: string; amount_minor: number; version: number; created_at: string }
/** What a provider calls a price: where a version was sent, and when it was taken off sale there (`archived_at`; the provider keeps it for the subscribers who bought it). */
export interface CatalogLink { price_id: string; provider: string; provider_product_id: string; provider_price_id: string; synced_at: string; archived_at: string | null }

/** The operator's product catalog (`packages/billing/src/products.ts`): none of it belongs to a user. */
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

export interface UsageRepository {
  /**
   * Counts one model call for the user on `day` (YYYY-MM-DD) and answers how many are counted now, or answers null with nothing counted
   * when `limit` calls already are (or `limit` is not above zero). Atomic. The model budget uses the reserved name `instance` for the
   * whole instance.
   */
  spend(userId: string, day: string, limit: number): Promise<number | null>;
  /** AI processing the account has used under a key (`billing/plans.ts`: `meterKey`: a meter's, and a plan's pool under the account that pays), in thousandths of a page. */
  aiUsed(userId: string, period: string): Promise<number>;
  /** Adds what a finished call cost; answers the new total. Keys of the account's that are more than thirteen months old are forgotten (a yearly ceiling sums the twelve months behind it). */
  aiAdd(userId: string, period: string, amount: number): Promise<number>;
  /** The sum of an account's counts under several keys (the months of a window), 0 for any it has none under. */
  aiUsedMany(userId: string, periods: string[]): Promise<number>;
  /** Whether the account has already been counted for this random id (a chat question), without counting it. */
  seen(userId: string, key: string): Promise<boolean>;
  /**
   * Claims a piece of the account's work (a waiting upload, by its id) for one of its devices until `until`: granted when nobody holds it, the holder's
   * claim ran out (`until` before `now`), or the device already holds it (a renewal). Atomic. Answers whether `device` holds it now.
   */
  claimWork(userId: string, workId: string, device: string, until: string, now: string): Promise<boolean>;
  /** Lets go of a claim the device holds; one another device holds is left alone. Claims that ran out a day ago are forgotten. */
  releaseWork(userId: string, workId: string, device: string, now: string): Promise<void>;
  /** Keeps what the relay noticed of an account until the server mails it (`plans/watch.ts`); once for a key. */
  leaveAlert(userId: string, key: string, value: string, at: string): Promise<void>;
  /** Those waiting, of every account: the hourly work's. */
  waitingAlerts(): Promise<Array<{ user_id: string; key: string; value: string }>>;
  forgetAlert(userId: string, key: string): Promise<void>;
  /** Notes the id at `at` and answers whether it is new (true) or was there already; ids older than two days are forgotten. Atomic. */
  see(userId: string, key: string, at: string): Promise<boolean>;
}

export interface TagWithCount { id: number; name: string; document_count: number }

export interface TagRepository {
  /** Each tag with how many documents carry it (set aside ones included). */
  listWithCounts(userId: string): Promise<TagWithCount[]>;
  /**
   * Renames a tag. If another tag already has the new name the two become one (`merged`): the documents keep
   * their tag, none twice. Links that share by this tag follow it. `invalid` for a name with nothing in it.
   */
  rename(userId: string, id: number, name: string): Promise<'ok' | 'merged' | 'not_found' | 'invalid'>;
  /** One tag folded into another. Links that share by the first now share by the second. */
  merge(userId: string, fromId: number, intoId: number): Promise<'ok' | 'same' | 'not_found'>;
  /** Removes the tag from every document and from the vocabulary. Links that share by it then share nothing. */
  remove(userId: string, id: number): Promise<boolean>;
  /** Per-user vocabulary: a shared one would leak other users' categories. */
  listFor(userId: string): Promise<Array<{ id: number; name: string }>>;
  namesForDocument(userId: string, documentId: string): Promise<string[]>;
  /** Replaces the document's tags, creating any that do not exist yet. */
  setForDocument(userId: string, documentId: string, names: string[]): Promise<void>;
  removeAllForDocument(userId: string, documentId: string): Promise<void>;
  /** Adds tags to the vocabulary with no document (a restore brings the ones no document carries). Existing ones are left. */
  ensure(userId: string, names: string[]): Promise<void>;
}

export interface ShareLinkRepository {
  listFor(userId: string): Promise<ShareLinkSummary[]>;
  create(userId: string, link: NewShareLink): Promise<void>;
  /** False if the link is not the user's (or does not exist). `now` is when, for the link's history. */
  revoke(userId: string, id: string, now: string): Promise<boolean>;
  /** A link that is not revoked and has not ended at `now`, by its id. No user: the link is the identity, and the recipient's copy holds one. */
  findLive(id: string, now: string): Promise<ResolvedShareLink | null>;
  /** P7. The reader is unauthenticated by definition. */
  logAccess(linkId: string, accessedAt: string, ipAddress: string | null, countView: boolean, where?: { country?: string | null; documentId?: string | null }): Promise<void>;
  /**
   * The audit trail for one of the owner's links, oldest first and at most `limit` reads. SECURITY.md's operational
   * response for a leaked link is to read this.
   */
  accessLogFor(userId: string, linkId: string, limit: number): Promise<AccessLogEntry[]>;

  /**
   * Approval of a visitor's browser (SECURITY.md M-19). `createRequest` is how the owner's device records a request the server held for
   * it; it is keyed by the link and can reach only that one row. The rest are the owner's and take the acting user.
   */
  /**
   * Records a first request. False, and nothing written, when the link already holds `maxPending` waiting requests,
   * so a visitor cannot make the owner's list or inbox grow without bound.
   */
  createRequest(linkId: string, request: NewShareRequest, maxPending: number): Promise<boolean>;
  listRequests(userId: string, now: string, linkId?: string): Promise<ShareRequest[]>;
  getRequest(userId: string, id: string, now: string): Promise<ShareRequest | null>;
  /** False if the request is not the user's. Deciding again is allowed, so an approval can be withdrawn. */
  decideRequest(userId: string, id: string, status: 'approved' | 'denied', at: string): Promise<boolean>;

  /** One of the user's links, or null. */
  findFor(userId: string, id: string): Promise<ShareLinkSummary | null>;
  /** The key the link's sealed copy was made with (kept in the owner's own records), or null. */
  keyFor(userId: string, linkId: string): Promise<string | null>;
  /** `madeUnder`: the mark of the key the records have now (`ShareHost.recordsMark`). */
  setKey(userId: string, linkId: string, key: string, madeUnder?: string | null): Promise<void>;
  /** The mark the link's key was made under, or null where it is not known. */
  keyMadeUnder(userId: string, linkId: string): Promise<string | null>;
  /** A keyed hash of the copy last sent for the link, or null if none was. */
  copyDigest(userId: string, linkId: string): Promise<string | null>;
  setCopyDigest(userId: string, linkId: string, digest: string): Promise<void>;
  /** What a request holds in place of the cookie digest: the visitor browser's public key, for wrapping the share key to it. Null if not the user's. */
  requestKey(userId: string, id: string): Promise<string | null>;
  /**
   * Changes a link after it was made. A revoked link cannot be changed. What changed is written to the link's history, and
   * turning approval on drops the requests it already held, so a browser approved under an earlier setting is not let back in.
   */
  update(userId: string, id: string, patch: ShareLinkPatch, at: string): Promise<'ok' | 'not_found' | 'revoked'>;
  /** Who has read the link: counts, addresses and the latest reads. */
  accessSummary(userId: string, linkId: string): Promise<AccessSummary>;
  /** What happened to the link, newest first. */
  eventsFor(userId: string, linkId: string, limit: number): Promise<ShareLinkEvent[]>;
}

export interface ShareLinkPatch {
  label?: string | null;
  expiresAt?: string;
  includeScans?: boolean;
  requireApproval?: boolean;
  allowChat?: boolean;
  allowDownload?: boolean;
  language?: string | null;
  scope?: ShareLink['scope'];
  scopeValue?: string | null;
  /** The stored text of the overview (`share-overview.ts`), or null to clear it. */
  overview?: string | null;
}

export interface AccessSummary {
  total: number;
  first_at: string | null;
  last_at: string | null;
  /** The addresses that read it, most reads first. */
  addresses: Array<{ ip_address: string | null; country: string | null; count: number; last_at: string }>;
  recent: AccessLogEntry[];
}

export interface ShareLinkEvent {
  at: string;
  kind: 'created' | 'changed' | 'revoked' | 'approved' | 'denied';
  /** JSON: for `changed`, `{ changes: [{ field, from, to }] }`. */
  detail: string | null;
}

export interface NewShareRequest {
  id: string;
  visitorHash: string;
  note: string | null;
  ipAddress: string | null;
  userAgent: string | null;
  requestedAt: string;
}

/** What the owner sees of a request. Never the visitor's digest. */
export interface ShareRequest {
  id: string;
  share_link_id: string;
  link_label: string | null;
  /** The link can still be opened: not revoked, not expired. Approving a request on a dead link changes nothing. */
  link_active: boolean;
  status: 'pending' | 'approved' | 'denied';
  note: string | null;
  ip_address: string | null;
  user_agent: string | null;
  requested_at: string;
  decided_at: string | null;
}

export interface AccessLogEntry {
  accessed_at: string;
  ip_address: string | null;
  /** ISO 3166-1 alpha-2, from the address; null when unknown or from before countries were recorded. */
  country: string | null;
  /** The shared document this read opened; null for any other read. */
  document_id: string | null;
}

/** What the owner's list view may see. */
export type ShareLinkSummary = ShareLink & { pending_requests: number };

export interface NewShareLink {
  id: string;
  label: string | null;
  scope: ShareLink['scope'];
  scopeValue: string | null;
  createdAt: string;
  expiresAt: string;
  includeScans: boolean;
  language: string | null;
  requireApproval: boolean;
  allowChat: boolean;
  /** The reader may download a document's pages as a PDF (only with scans; T-68). */
  allowDownload?: boolean;
  overview?: string | null;
}

/** A live link with its owner resolved, which is what scopes a share read. */
export interface ResolvedShareLink {
  id: string;
  /** The owner's own name for the link. Context for the shared chat; never shown to the recipient. */
  label?: string | null;
  userId: string;
  scope: string;
  scopeValue: string | null;
  expiresAt: string;
  includeScans: boolean;
  language: string | null;
  requireApproval: boolean;
  allowChat: boolean;
  /** The reader may download a document's pages as a PDF (T-68). */
  allowDownload?: boolean;
  /** When the link was made, for the page the recipient opens. */
  createdAt?: string;
  /** What the owner tells the doctor (`share-overview.ts`), as stored. */
  overview?: string | null;
}

/** A document's details in another language, kept until what was translated changes (see the schema files). */
/** What a doctor's specialty or a test's name is called in a language, by the text it translates. */
/** `title`: a document's title as printed, so two papers with the same heading have the same name in a language (never in a share's copy). */
/** `overview`: what the patient wrote for a link's reader (its note, what they take and have now), translated when the link is prepared (T-65). */
export type TermKind = 'specialty' | 'test' | 'tag' | 'episode' | 'reminder' | 'title' | 'overview' | 'card';
export interface TermTranslationRepository {
  forLanguage(userId: string, language: string): Promise<Array<{ kind: TermKind; sourceText: string; translated: string }>>;
  /** Adds or replaces these (by kind, language and text). */
  put(userId: string, language: string, rows: Array<{ kind: TermKind; sourceText: string; translated: string }>, createdAt: string): Promise<void>;
}

export interface TranslationRepository {
  get(userId: string, documentId: string, language: string): Promise<{ sourceHash: string; content: string; createdAt: string } | null>;
  /** The languages a document has a translation kept in. */
  languagesFor(userId: string, documentId: string): Promise<string[]>;
  /** Replaces any earlier translation into that language. Nothing is written if the document is not the user's. */
  put(userId: string, documentId: string, language: string, sourceHash: string, content: string, createdAt: string): Promise<void>;
}

/** A document's vector from one model. `vector` is float32 bytes; `textHash` is a digest of the text that was embedded. */
export interface StoredEmbedding {
  documentId: string;
  model: string;
  dims: number;
  textHash: string;
  vector: Buffer;
}

export interface EmbeddingRepository {
  /** The vectors of one model for the user's documents that are not set aside. */
  listFor(userId: string, model: string): Promise<StoredEmbedding[]>;
  /** What a document has from a model, to tell whether it is current. */
  hashesFor(userId: string, model: string): Promise<Map<string, string>>;
  /** Replaces the document's vector from that model. Nothing is written if the document is not the user's. */
  put(userId: string, embedding: StoredEmbedding, createdAt: string): Promise<void>;
  /** Vectors from any other model: after a switch is complete, the old space is not kept. How many. */
  pruneOtherModels(userId: string, keepModel: string): Promise<number>;
}

/** What the analysis of a mixed upload found, kept until the owner applies it or the upload changes. The plan is JSON the analysis owns. */
export interface RegroupPlanRepository {
  /** Replaces any earlier plan for the upload. Nothing is written if the upload is not the user's. */
  save(userId: string, sourceFileId: string, plan: unknown, createdAt: string): Promise<boolean>;
  get(userId: string, sourceFileId: string): Promise<{ plan: unknown; created_at: string } | null>;
  remove(userId: string, sourceFileId: string): Promise<void>;
}

/** What the app has shown the owner to help them start, by a key of the app's (`welcome`, `tip.grouping`, ...). */
export interface GuideMark {
  key: string;
  /** How many times it was shown: once per time the app is opened, not per page drawn. */
  shown: number;
  last_shown_at: string | null;
  /** When they acted on it or put it away; it is not shown again. */
  done_at: string | null;
}

/** The owner's emergency card and the record of its being opened (src/emergency.ts). Owner only. */
export interface EmergencyCardRow {
  /** The card's JSON (`CardContent`), as normalised when it was saved. */
  content: string;
  card_id: string | null;
  card_key: string | null;
  published_at: string | null;
  updated_at: string;
  /** When the owner last saved the card or said it is still right. */
  reviewed_at: string | null;
}

export interface EmergencyScan { id: string; at: string; country: string | null }

/** A reminder: a follow-up a document asks for, as the document words it, and when. */
export interface ReminderRow {
  id: string;
  document_id: string;
  text: string;
  due_on: string;
  /**
   * `proposed` until the owner confirms its date and words; `dismissed` is never proposed again; `done` is kept for the record; `passed` is what a
   * document asked for on a date already behind when it was read: listed, never sent, and a reminder only if the owner sets one.
   */
  status: 'proposed' | 'confirmed' | 'dismissed' | 'done' | 'passed';
  on_page: number | null;
  created_at: string;
  updated_at: string;
}

export interface ReminderRepository {
  list(userId: string): Promise<ReminderRow[]>;
  get(userId: string, id: string): Promise<ReminderRow | null>;
  /** Proposes reminders for a document. One with the same words is left as it is, whatever became of it, so a document read again proposes nothing twice. Answers how many were new. */
  propose(userId: string, documentId: string, items: Array<{ id: string; text: string; dueOn: string; sourcePage: number | null; status?: 'proposed' | 'passed' }>, now: string): Promise<number>;
  /** Changes the words, the date or the state; answers the row, or null when there is none. */
  update(userId: string, id: string, changes: { text?: string; dueOn?: string; status?: ReminderRow['status'] }, now: string): Promise<ReminderRow | null>;
  remove(userId: string, id: string): Promise<boolean>;
  /** The confirmed ones whose document is still shown: what the server is told (a date, never the words). */
  confirmed(userId: string): Promise<Array<{ id: string; due_on: string }>>;
}

export interface EmergencyRepository {
  get(userId: string): Promise<EmergencyCardRow | null>;
  /** Saves what is written on the card; the published id and key are kept. */
  save(userId: string, content: string, now: string): Promise<void>;
  /** The owner looked at the card and it is still right. */
  markReviewed(userId: string, now: string): Promise<void>;
  /** Records that the card is published under an id and key, or (null) that it is not. */
  setPublished(userId: string, published: { id: string; key: string } | null, now: string): Promise<void>;
  addScan(userId: string, scan: EmergencyScan): Promise<void>;
  scans(userId: string, limit: number): Promise<EmergencyScan[]>;
}

export interface GuideRepository {
  list(userId: string): Promise<GuideMark[]>;
  /** Counts one more showing. */
  shown(userId: string, key: string, at: string): Promise<void>;
  /** Marks it done; a second call keeps the first time. */
  done(userId: string, key: string, at: string): Promise<void>;
}

export type ConversationOrigin = 'upload' | 'regroup' | 'activity' | 'guide';

/** `upload`/`regroup`: a notice the app wrote; `attachment`: files the owner attached; `help`: a question about Spine and its fixed answer (`data.topic`). */
export type MessageKind = 'upload' | 'regroup' | 'attachment' | 'help';

export interface ConversationSummary {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
  message_count: number;
  /** The app started it and the owner has not opened it. */
  unread: boolean;
  /**
   * Null: the owner started it. `activity`: the app's reports on uploads, one conversation for all of them (`upload` and `regroup`: the
   * conversation of one report each, as they were before). `guide`: the answers about how Spine works the owner asked for from the welcome.
   */
  origin: ConversationOrigin | null;
}

export interface StoredMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  /** The documents an answer cited, as it showed them. */
  sources: unknown[];
  /** Set on a reply with nothing to say (nothing matched). */
  note: 'none' | 'failed' | 'off' | 'empty' | 'plans' | null;
  created_at: string;
  /** Set for a message the page draws from `data` (`MessageKind`); `content` says the same in English for the model. */
  kind: MessageKind | null;
  data: unknown | null;
}

export interface NewMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  sources: unknown[];
  note: StoredMessage['note'];
  createdAt: string;
  kind?: MessageKind | null;
  data?: unknown;
}

/** The most conversations kept per person (the oldest go) and messages in one. */
export const MAX_CONVERSATIONS = 200;
export const MAX_MESSAGES = 200;

export interface ConversationRepository {
  /** Most recently active first. */
  list(userId: string, limit: number): Promise<ConversationSummary[]>;
  find(userId: string, id: string): Promise<ConversationSummary | null>;
  /** Starts a conversation; the oldest beyond `MAX_CONVERSATIONS` are removed with their messages. */
  create(userId: string, conversation: { id: string; title: string; createdAt: string; origin?: ConversationOrigin }): Promise<void>;
  /** The most recent conversation of this origin that is not full, if there is one. */
  findByOrigin(userId: string, origin: ConversationOrigin): Promise<ConversationSummary | null>;
  /** All of a conversation's messages in order, or only the last few. Empty if it is not the user's. */
  messages(userId: string, id: string, last?: number): Promise<StoredMessage[]>;
  /** Adds messages and marks the conversation as active now. False, and nothing written, if it is not the user's. */
  append(userId: string, id: string, messages: NewMessage[]): Promise<boolean>;
  rename(userId: string, id: string, title: string): Promise<boolean>;
  remove(userId: string, id: string): Promise<boolean>;
  /** Every conversation of the user. How many. */
  removeAll(userId: string): Promise<number>;
  /** The app starts a conversation with one message from the assistant, unread. */
  createNotice(userId: string, notice: { id: string; title: string; origin: ConversationOrigin; createdAt: string; message: { id: string; content: string; kind: 'upload' | 'regroup'; data: unknown } }): Promise<void>;
  /** The app reports on something in a conversation the owner is already having (a file they attached): added there, and unread until they look. False if it is not the user's. */
  appendNotice(userId: string, conversationId: string, message: { id: string; content: string; kind: 'upload' | 'regroup'; data: unknown; createdAt: string }): Promise<boolean>;
  /** How many conversations the app started that the owner has not opened. */
  unreadCount(userId: string): Promise<number>;
  /** False if it is not the user's. */
  markRead(userId: string, id: string): Promise<boolean>;
}

export const LINK_KINDS = ['requests', 'follow_up', 'same_episode'] as const;
export type LinkKind = (typeof LINK_KINDS)[number];
export type LinkState = 'proposed' | 'confirmed' | 'dismissed';

/** `from` is the earlier document and `to` the later one (for `same_episode`, only an order). */
export interface DocumentLink {
  from_document_id: string;
  to_document_id: string;
  kind: LinkKind;
  source: 'auto' | 'owner';
  state: LinkState;
  reason: string | null;
  confidence: number | null;
}

export type EpisodeState = 'proposed' | 'confirmed' | 'dismissed';

export interface Episode {
  id: string;
  /** Empty means untitled: shown as the provider and the dates, which the documents themselves give. */
  title: string;
  state: EpisodeState;
  source: 'auto' | 'owner';
  created_at: string;
  /** Its documents that are shown (not set aside), oldest first. */
  document_ids: string[];
  /** The earliest and latest dates among them, and the provider most of them share (a stay's place where it holds one). */
  first_date: string | null;
  last_date: string | null;
  provider: string | null;
  /** The kinds of document it holds, in date order, once each: what an untitled episode is named by ("Referral, lab result and discharge"). */
  kinds: DocType[];
  /** Its documents' titles, kinds and places, so every screen names an untitled episode by what its papers say it was about, alike. */
  papers: Array<{ id: string; title: string | null; doc_type: DocType | null; provider: string | null }>;
}

export interface EpisodeRepository {
  /** The user's episodes, in the states asked for (all by default): the newest care first (by its last document's date, undated last), then the newest made. */
  list(userId: string, states?: EpisodeState[]): Promise<Episode[]>;
  find(userId: string, id: string): Promise<Episode | null>;
  /**
   * Makes an episode of these documents, which must all be the user's. A document already in a proposed or confirmed episode
   * leaves it for this one (and an episode left with fewer than one document goes). Returns false, changing nothing, if a
   * document is not the user's.
   */
  create(userId: string, episode: { id: string; title: string; state: EpisodeState; source: 'auto' | 'owner'; documentIds: string[] }, createdAt: string): Promise<boolean>;
  /** The title (may be empty). False if the episode is not the user's. */
  rename(userId: string, id: string, title: string): Promise<boolean>;
  setState(userId: string, id: string, state: EpisodeState): Promise<boolean>;
  /** Replaces its documents; the same rules as `create`. False if the episode or a document is not the user's. */
  setDocuments(userId: string, id: string, documentIds: string[]): Promise<boolean>;
  remove(userId: string, id: string): Promise<boolean>;
  /** Of these ids, the ones that are the user's confirmed episodes (what a share link may name). */
  confirmedAmong(userId: string, ids: string[]): Promise<string[]>;
}

export interface LinkRepository {
  /** Every link with the document at either end, any state, whose other end is also not set aside. */
  forDocument(userId: string, documentId: string): Promise<DocumentLink[]>;
  /** Links whose two ends are both among these documents (the user's, not set aside); dismissed ones included, for the caller to filter. */
  among(userId: string, documentIds: string[]): Promise<DocumentLink[]>;
  /**
   * Adds a link between two of the user's documents. A pair and kind that exist are left as they are, except that the owner
   * adding one confirms it, even after a dismissal. False if either document is not the user's, or they are the same.
   */
  add(userId: string, link: Omit<DocumentLink, 'confidence'> & { confidence?: number | null }, createdAt: string): Promise<boolean>;
  /** The owner's decision on a link. False if there is no such link. */
  setState(userId: string, fromDocumentId: string, toDocumentId: string, kind: LinkKind, state: 'confirmed' | 'dismissed'): Promise<boolean>;
  /**
   * Removes the automatic links still waiting for an answer between the document and each of these others, in either
   * direction: the pairs a search has just judged again. Confirmed and dismissed links, and suggestions about any other
   * pair, are not touched. How many.
   */
  clearProposedBetween(userId: string, documentId: string, otherIds: string[]): Promise<number>;
  /** Deletes one automatic link (never an owner's, never a dismissed one: that is a decision). False if there is none. For tidying redundant ones. */
  removeAuto(userId: string, fromDocumentId: string, toDocumentId: string, kind: LinkKind): Promise<boolean>;
  /** Pairs the owner dismissed, in either direction and any kind, among these documents: never proposed again. */
  dismissedPairs(userId: string, documentId: string): Promise<Set<string>>;
  /** Every link the user has, in any state, including those at a document that is set aside: for an export. */
  all(userId: string): Promise<DocumentLink[]>;
  /**
   * Writes a link as it was exported, source and state as they were (`add` would confirm an owner's, even a dismissed one).
   * A pair and kind that exist are left as they are. False if either document is not the user's, or they are the same.
   */
  restore(userId: string, link: DocumentLink, createdAt: string): Promise<boolean>;
}

export interface MaintenanceRepository {
  /**
   * A consistent copy of the whole store at `destination` (P11). Adapter
   * specific by nature — SQLite uses `VACUUM INTO`, because copying the file
   * under load is unsafe in WAL mode; another store would dump differently.
   */
  snapshotTo(destination: string): Promise<void>;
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
   * server hold across instances, not per instance (`SPINE_LIMITS=store`). `name` is the limiter's, `subject` what it counts (an address, an account).
   */
  hitWindow(name: string, subject: string, windowMs: number, now: number): Promise<number>;
  /** Removes the windows that have ended, so a limiter's rows do not outlast the hour they count; returns how many. */
  pruneWindows(now: number): Promise<number>;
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

/** What a device needs to open an account's vault. Every value is opaque to the server: sealed, or public. */
export interface VaultKeys {
  kdf_salt: string;
  kdf_params: string;
  wrapped_by_master: string;
  wrapped_by_recovery: string;
  public_key: string;
  wrapped_private_key: string;
  /**
   * An Ed25519 public key the device derives from the account key: the lock a reset must be signed for, so that holding the recovery kit is
   * what the server checks, not only the mailbox (SECURITY.md S-38). Absent on a vault made before it existed, until a device adds it.
   */
  reset_verifier?: string | null;
}

/** The keys again with the counters the server keeps. */
export interface VaultKeysRecord extends VaultKeys {
  reset_verifier: string | null;
  user_id: string;
  seq: number;
  created_at: string;
  updated_at: string;
}

export interface VaultObjectMeta {
  id: string;
  profile_id: string;
  kind: string;
  seq: number;
  size: number;
  wrapped_key: string;
  deleted: boolean;
  created_at: string;
  updated_at: string;
}

export interface NewVaultObject {
  id: string;
  profileId: string;
  kind: string;
  size: number;
  wrappedKey: string;
  /** The `seq` the writer last saw for this object, 0 for a new one. A different current value is a conflict. */
  baseSeq: number;
  /** The profile's sealed key as it was when the writer took its own from it: a different current one answers `key_replaced` (SECURITY.md S-111). */
  profileWrapped?: string;
}

export type VaultPut = { seq: number } | 'conflict' | 'no_vault' | 'quota' | 'key_replaced';

export interface VaultRepository {
  getKeys(userId: string): Promise<VaultKeysRecord | null>;
  /** Only when the account has none; false otherwise. */
  putKeys(userId: string, keys: VaultKeys, now: string): Promise<boolean>;
  /** The same account key under new wrappings (a new master password, a new recovery kit). Objects are untouched. The verifier is not changed here. */
  replaceKeys(userId: string, keys: VaultKeys, now: string): Promise<boolean>;
  /** Everything changed after `since`, deletions included, oldest change first. */
  list(userId: string, since: number): Promise<VaultObjectMeta[]>;
  get(userId: string, id: string): Promise<VaultObjectMeta | null>;
  /** Writes the row only. `maxBytes` is the account's allowance over its live objects, counting this one's new size. */
  put(userId: string, object: NewVaultObject, now: string, maxBytes: number): Promise<VaultPut>;
  /** A tombstone, so another device learns of the deletion; false if there is no such live object or `baseSeq` is stale. */
  remove(userId: string, id: string, baseSeq: number, now: string): Promise<{ seq: number } | false>;
  /** Puts an object's row back as it was before the write numbered `seq`, whose bytes could not be stored, under a new number so devices look again. False if it changed since. */
  restore(userId: string, before: VaultObjectMeta, seq: number, now: string): Promise<boolean>;
  usage(userId: string): Promise<{ objects: number; bytes: number }>;
  /**
   * The owner's: a profile's key was replaced. Every live object of the profile gets its data key sealed under the new profile key, and the
   * profile object its new wrapped key and size, in one step; the sequence advances for each, so other devices see them. `before` runs once the
   * objects named are known to be exactly the profile's live ones and before anything is changed (the new profile record is stored there), so a
   * failure of it changes nothing. `grants` are the people still let in, each with the new key sealed to them, in the same step. Null if an object is missing, not the profile's, or left out.
   */
  rotateProfile(userId: string, profileId: string, update: { profileWrapped: string; profileSize: number; objects: Array<{ id: string; wrappedKey: string }>; grants: Array<{ id: string; wrappedKey: string }> }, now: string, before: () => Promise<void>): Promise<{ seq: number } | null>;
  /** Removes the vault and every object row; the ids, so the caller can delete the files. */
  erase(userId: string): Promise<string[]>;
}

/** A link's sealed copy, as the server knows it: when it ends, whether it needs approval, how big it is. Nothing of what is in it. */
export interface SharedBundle {
  id: string;
  userId: string;
  createdAt: string;
  expiresAt: string;
  requireApproval: boolean;
  size: number;
  blobs: number;
  blobBytes: number;
  revokedAt: string | null;
  /** What a recipient's browser must show to get the pass for its model calls: a value only the share's key makes, sent with the copy (S-48). Null for a copy made before it. */
  passCheck: string | null;
  /** `share`: a copy of chosen records with an end time. `card`: an emergency card (one for each person the account keeps records for), with no end (its own switch is the owner's). */
  kind: 'share' | 'card';
  /**
   * Which person's records a share is of, by the profile's random id, sent by the device that made it (null for a card, or a share made before
   * it was kept): the owner of that person may end it, and it ends with the access of whoever made it (T-101).
   */
  profileId: string | null;
}

/** A card the server will remind its owner about: the account and the card's id. Nothing of what is on it is known here. */
export interface CardDue { id: string; userId: string }

export interface SharedRequest {
  id: string;
  bundleId: string;
  visitorKey: string;
  status: 'pending' | 'approved' | 'denied';
  wrappedKey: string | null;
  note: string | null;
  country: string | null;
  requestedAt: string;
  decidedAt: string | null;
}

export interface SharedOpen {
  id: number;
  bundleId: string;
  at: string;
  country: string | null;
  documentId: string | null;
  countView: boolean;
}

export interface SharedRepository {
  /** The account a link is of; null if there is none or it was ended. All the relay's login may read of a share (SECURITY.md S-143). */
  ownerOf(id: string): Promise<string | null>;
  /** Public: by the id in the link. Revoked and expired ones are returned as they are; the caller decides. */
  get(id: string): Promise<SharedBundle | null>;
  /** The owner's: makes the row, or replaces its metadata when the same owner publishes again; 'taken' if the id is someone else's or is of the other kind (a share never becomes a card, which has no end), 'revoked' for one that ended, however long ago. */
  put(userId: string, bundle: { id: string; expiresAt: string; requireApproval: boolean; size: number; blobs: number; blobBytes: number; kind?: 'share' | 'card'; passCheck?: string | null; profileId?: string | null }, now: string): Promise<'ok' | 'taken' | 'revoked' | 'too_many_cards'>;
  /** The owner says the card is still right (or sends it again): the year for the yearly reminder starts over. False if it is not theirs, not a card, or off. */
  touchCard(userId: string, id: string, now: string): Promise<boolean>;
  /** Live cards last reviewed before one date and not reminded since another: whom to remind. */
  cardsToRemind(reviewedBefore: string, remindedBefore: string): Promise<CardDue[]>;
  /** Claims the reminder: true for the one caller that moved it from 'not reminded since `remindedBefore`' to now, false for any other that asked at the same time (several instances run the hourly pass). */
  markReminded(id: string, now: string, remindedBefore: string): Promise<boolean>;
  /**
   * After a promotion (**M-51**): the new owner takes over an emergency card bundle published, for the profile they took, by the old owner's
   * account, so the printed code keeps working and is theirs to turn off or replace. Allowed only to an account that holds a `promoted`
   * grant from the bundle's owner, and who names the bundle's id, which is unguessable and known to them only from the records they took.
   * `ok` also when the bundle is already theirs.
   */
  take(callerId: string, id: string, now: string): Promise<'ok' | 'not_found' | 'too_many'>;
  /** Counts a sealed file uploaded beside the database. */
  addBlob(userId: string, id: string, bytes: number): Promise<boolean>;
  /** Stops counting one that was removed (an image the copy no longer uses, or one replaced); the counts never go below 0. */
  removeBlob(userId: string, id: string, bytes: number): Promise<boolean>;
  /** A change of end date or approval, for the owner's own live bundle. */
  update(userId: string, id: string, patch: { expiresAt?: string; requireApproval?: boolean }): Promise<boolean>;
  /** Ends it now and forgets every wrapped key; false if it is not this owner's or already revoked. */
  revoke(userId: string, id: string, now: string): Promise<boolean>;
  /** Ends every live share this account made of one person's records, when its access to them ends; answers their ids, whose files go. */
  revokeOf(userId: string, profileId: string, now: string): Promise<string[]>;
  /** When someone's access to a person ends, the emergency cards they published of that person become the owner's: the printed code goes on working, and is the owner's to replace or turn off (S-85). */
  handBackCards(userId: string, profileId: string, ownerId: string): Promise<void>;
  /** Live shares (not the emergency card) and the bytes they hold, for the owner's limits. */
  usage(userId: string, now: string): Promise<{ bundles: number; bytes: number }>;
  /** Bundles that have ended (past their end, or revoked) and still have files: their wrapped keys are forgotten and their sizes zeroed, and the ids come back so the caller deletes the files. */
  endedWithFiles(now: string): Promise<Array<{ id: string; userId: string }>>;
  /** Removes the rows of bundles that ended more than `graceMs` ago (the row is what tells a late visitor that it ended). */
  forgetEnded(now: string, graceMs: number): Promise<number>;
  /** Every bundle id of one owner, for deleting an account; the rows are removed. */
  eraseFor(userId: string): Promise<string[]>;

  /** Public: a browser asks. Null when too many wait already, or the browser asked before (then `getRequest` has the answer). */
  createRequest(bundleId: string, request: { id: string; visitorKey: string; note: string | null; country: string | null; requestedAt: string }, maxWaiting: number): Promise<SharedRequest | 'waiting' | 'known'>;
  getRequest(bundleId: string, id: string): Promise<SharedRequest | null>;
  /** The owner's: requests their device has not collected; with `profileId`, those of that person's links (and of links that name no person). */
  pendingRequests(userId: string, profileId?: string): Promise<SharedRequest[]>;
  ackRequests(userId: string, ids: string[]): Promise<void>;
  /** Answers one that waits, or one approved before: again, with the key of a copy made under a new one, or to withdraw it. One denied stays so. */
  decide(userId: string, id: string, status: 'approved' | 'denied', wrappedKey: string | null, now: string): Promise<boolean>;

  logOpen(bundleId: string, at: string, country: string | null, documentId: string | null, countView: boolean): Promise<void>;
  pendingOpens(userId: string, limit: number, profileId?: string): Promise<SharedOpen[]>;
  ackOpens(userId: string, ids: number[]): Promise<void>;
}
