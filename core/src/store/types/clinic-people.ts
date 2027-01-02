/**
 * The people of a clinic app's clinics (docs/clinic-backbone.md): each signs in inside the app, with a passkey or a password, and has no Spine account. A person is one app's alone: the
 * same address in two apps is two people, and neither is a row of `users`, so none enters an account's sign-in, its plan or any count of accounts.
 */
export interface ClinicPerson {
  id: string;
  app_id: string;
  /** Lower case, proved by a code mailed to it before the person is made. */
  email: string;
  name: string;
  language: string | null;
  /** Which secret the person has now, from 1: only the ways in made for it open anything, and a person who lost every way starts the next. */
  secret_version: number;
  created_at: string;
}

/**
 * One way a person signs in. Each seals the same secret, made on the person's device, under a key only that way makes (a passkey's own output, or the password through Argon2id), so Spine
 * keeps what it cannot open.
 */
export interface ClinicWay {
  /** A passkey's credential id, or a random id for a password. */
  id: string;
  person_id: string;
  kind: 'passkey' | 'password';
  secret_version: number;
  /** The person's secret, sealed by this way. */
  wrapped: string;
  name: string;
  /** A passkey's public key, its counter and how it is reached. */
  public_key: string | null;
  counter: number;
  transports: string[] | null;
  /** A password's: the hash of the value the page made from it, and what the page needs to make it again. */
  auth_hash: string | null;
  kdf_salt: string | null;
  kdf_params: string | null;
  created_at: string;
  last_used_at: string | null;
}
export type NewClinicWay = Omit<ClinicWay, 'person_id' | 'secret_version' | 'counter' | 'last_used_at'> & { counter?: number };

/** A six-digit code mailed to an address, kept as a keyed hash: for one app, one address and one purpose. */
export interface ClinicCode { id: string; app_id: string; email: string; purpose: string; code_hash: string; expires_at: string; created_at: string }

/** Who a session's token names, and when they signed in. */
export interface ClinicSession { person: ClinicPerson; jkt: string; created_at: string }

/** Every method names the app or the person: a route finds the person from what they proved first. */
export interface ClinicPeopleRepository {
  /** Makes the person of this address in this app; null where there is one already. */
  create(p: Pick<ClinicPerson, 'id' | 'app_id' | 'email' | 'name' | 'language' | 'created_at'>): Promise<ClinicPerson | null>;
  byId(id: string): Promise<ClinicPerson | null>;
  byEmail(appId: string, email: string): Promise<ClinicPerson | null>;
  /** The person's ways in that open their present secret. */
  ways(personId: string): Promise<ClinicWay[]>;
  /** A passkey of this app by its credential id, if it opens its person's present secret. */
  passkey(appId: string, credentialId: string): Promise<ClinicWay | null>;
  /** Whether a way in of this id is kept already, of anyone in any app. */
  wayTaken(id: string): Promise<boolean>;
  /** Adds a way to the secret of this version; false where the person has started another since, has a password already, or the passkey is known. */
  addWay(personId: string, secretVersion: number, way: NewClinicWay): Promise<boolean>;
  /** Starts a new secret with one way in; every earlier way ends at the same moment. False where another was started since `from`. */
  startAgain(personId: string, from: number, way: NewClinicWay): Promise<boolean>;
  /** Puts a new password in place of the one there, sealing the same secret; false where there is none, or the person began again since. */
  changePassword(personId: string, secretVersion: number, way: NewClinicWay): Promise<boolean>;
  touchWay(personId: string, wayId: string, counter: number, at: string): Promise<void>;
  /** Takes a way off; never the last one. */
  removeWay(personId: string, wayId: string): Promise<boolean>;
  /** Keeps a session of the person's present secret, if the way they signed in with still stands as it was read (`way_at`, when it was made or its password changed); those past their time go at the same moment. */
  putSession(s: { token_hash: string; person_id: string; secret_version: number; jkt: string; expires_at: string; created_at: string; way_id: string; way_at: string }): Promise<boolean>;
  /** The session a token's hash names, if it has not passed its time and its person has not started again since. */
  session(tokenHash: string, now: string): Promise<ClinicSession | null>;
  endSession(tokenHash: string): Promise<void>;
  /** Ends the person's sessions; `but` keeps the one that asks. */
  endSessions(personId: string, but?: string): Promise<void>;
  /** Deletes the person, their ways in and their places at clinics; a clinic of theirs must have been passed on first (`backbone.handOver`). Run again after a stop, it finishes. */
  erase(personId: string): Promise<void>;
  /** Keeps a code, and removes those past their time. */
  putCode(c: ClinicCode): Promise<void>;
  /** Counts a try at a code and gives it, while it has tries and time left. */
  tryCode(appId: string, id: string, most: number, now: string): Promise<ClinicCode | null>;
  /** Spends a code: true for one caller, once. */
  spendCode(id: string): Promise<boolean>;
}
