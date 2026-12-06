/** The store interface, part of `../types.ts`: accounts, how they sign in, their sessions and devices, and what they used. */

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
