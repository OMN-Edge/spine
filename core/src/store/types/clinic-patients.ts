/**
 * A patient of a clinic's app who reads their copies with a passkey or a password and has no Spine account (docs/clinic-backbone.md, "A patient's copy"). Spine is told nobody: the app
 * keeps the id beside its own patient, and says with each session it opens which one the page is for.
 */
export interface ClinicPatient {
  /** 32 random bytes. */
  id: string;
  app_id: string;
  /** Which secret the patient has now, from 1: one who lost every way in starts the next. */
  version: number;
  created_at: string;
}

/** One way a patient opens their secret, which their key for the copies is made from: sealed under what only that way makes, so Spine keeps what it cannot open. */
export interface ClinicPatientWay {
  /** A passkey's credential id, or a random id for a password. */
  id: string;
  kind: 'passkey' | 'password';
  wrapped: string;
  transports: string[] | null;
  /** A password's: the hash of the value the page made from it, and what the page needs to make it again. */
  auth_hash: string | null;
  kdf_salt: string | null;
  kdf_params: string | null;
  created_at: string;
  last_used_at: string | null;
}
export type NewClinicPatientWay = Omit<ClinicPatientWay, 'last_used_at'>;

export interface ClinicPatientsRepository {
  byId(id: string): Promise<ClinicPatient | null>;
  /** The ways that open the patient's present secret. */
  ways(id: string): Promise<ClinicPatientWay[]>;
  /** Starts the secret after `from` (0: the patient's first) with one way in; every earlier way ends. False where another was started since. */
  begin(appId: string, id: string, from: number, way: NewClinicPatientWay): Promise<boolean>;
  /** Adds a way to the secret of this version, `most` of them at most; a password takes the place of the one there. False where another secret was started since, there is no room, or the passkey is known. */
  addWay(id: string, version: number, way: NewClinicPatientWay, most: number): Promise<boolean>;
  /** Takes a way off; never the last one. */
  removeWay(id: string, wayId: string): Promise<boolean>;
  touchWay(id: string, wayId: string, at: string): Promise<void>;
  /** Forgets the patient of this app with every way in; false where there is none. */
  erase(appId: string, id: string): Promise<boolean>;
}
