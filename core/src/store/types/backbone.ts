/**
 * The clinic backbone (docs/clinic-backbone.md, SECURITY.md **M-62**): a clinic's own records, kept by Spine for the clinic's app and sealed by the app
 * with the clinic's key, which Spine never holds. The server keeps who is in which clinic, each member's public key, the clinic's key sealed to each
 * of them and to the recovery key's public half, the sealed records (sizes, times, ids) and a log of who did what.
 */
/**
 * Who someone is in the clinic: the owner and admins run it (people, keys, the log); a doctor (or anyone who treats: a nurse, an assistant) can be on
 * a patient's care team; the front desk works in the shared files and asks to open a patient's care file.
 */
export type BackboneRole = 'owner' | 'admin' | 'doctor' | 'desk';
/**
 * Who opens a patient's care file, chosen by the owner: `care_team_and_admins` (its care team, the owner and admins), or `care_team` (its care
 * team alone). Whoever else needs one asks, for some hours. Every patient has a care file: no choice opens them all to every member.
 */
export type BackboneAccess = 'care_team_and_admins' | 'care_team';

export interface BackboneClinic {
  id: string;
  /** Its owner, one of the app's people. */
  person_id: string;
  app_id: string;
  name: string;
  key_version: number;
  /** The public half of the key pair the printed recovery key makes: each version of the clinic's key is sealed to it, once. */
  recovery_key: string;
  access: BackboneAccess;
  bytes: number;
  /** The version of the drop box's key pair in use (0: none yet), whether it waits for a new one after a reviewer left, who may review deposits, and the size above which accepting needs a confirmation. */
  dropbox_version: number;
  dropbox_stale: boolean;
  deposit_roles: BackboneRole[];
  deposit_confirm_mb: number;
  created_at: string;
  updated_at: string;
  /** Which printed recovery key the clinic has now, from 1 (`recovery_key` is its public half), and who made it ('' for one made before it was kept). */
  recovery_set: number;
  recovery_by: string;
  /** The clinic's check code under a key only the printed recovery key makes; null for a clinic from before there were any. */
  recovery_mark: string | null;
}

/** What ties a version of a key to an earlier one: which it follows, and the proof made with that one's key. Spine keeps it and cannot make or check it. */
export interface BackboneKeyLink { follows: number; proof: string }
/** A version of a key as sealed to one person or to the recovery key; the first has no link. */
export interface BackboneSealedVersion { version: number; wrapped: string; link?: BackboneKeyLink }
/** A key sealed to a member, with the public key it was sealed to: one that is not the member's now is refused (`changed`). */
export interface BackboneSealedTo { member_id: string; public_key: string; wrapped: string }

export interface BackboneMember {
  id: string;
  clinic_id: string;
  person_id: string;
  role: BackboneRole;
  public_key: string;
  /** `suspended`: they began again with a new secret, and open nothing until the clinic lets them back in. */
  state: 'active' | 'suspended' | 'removed';
  created_at: string;
  removed_at: string | null;
  /**
   * The label of the member's key: their device makes the key from the person's own secret and this, so any device they sign in on has it, and Spine, which has the label and not the
   * secret, cannot. Null only for someone who has yet to come back since a clinic's people had Spine accounts.
   */
  key_slot: string | null;
  /** The clinic's check code under a key made from the member's private key, which their devices check version 1 of the clinic's key with; null from before there were any. */
  start_mark: string | null;
}

/**
 * A file of the clinic. A `shared` file is sealed with the clinic's key, which every member holds (the front desk's file of a patient). A `care` file has a key of its own, in versions, sealed to each person who opens it and to the recovery key; it is
 * `stale` when someone who held its key left it, until a new version is made.
 */
export interface BackboneFile { clinic_id: string; file_id: string; kind: 'shared' | 'care'; key_version: number; stale: boolean; created_by: string; created_at: string }
/** A member's ask to open a care file they are not on, and its answer: given for some hours, or declined. */
export interface BackboneAsk { id: string; clinic_id: string; file_id: string; member_id: string; state: 'waiting' | 'given' | 'declined' | 'lapsed'; decided_by: string | null; until: string | null; created_at: string; decided_at: string | null }

/** A record as its writer sends it; Spine adds the role they held when it was stored. */
export interface NewBackboneRecord { id: string; clinic_id: string; file_id: string; key_version: number; size: number; created_by: string; created_at: string }
/**
 * A record as kept: `created_by_role` is the role its writer held when it was stored, read in the statement that stored it, so a role changed after (or
 * meanwhile) is not it. Null for a record kept before roles were, whose writer's role then the clinic's log cannot tell (docs/clinic-backbone.md, step 4).
 */
export interface BackboneRecord extends NewBackboneRecord { created_by_role: BackboneRole | null }
/** A large record on its way: its record's id and size fixed at the start; `session` a bucket's address, `token_hash` a disk's pieces' token. */
export interface BackboneUpload { id: string; clinic_id: string; file_id: string; member_id: string; record_id: string; key_version: number; size: number; session: string | null; token_hash: string | null; created_at: string; expires_at: string }
/** A file a patient sent to a clinic's drop box (docs/clinic-backbone.md, "Deposits from patients"). */
export type BackboneDepositState = 'uploading' | 'pending' | 'accepted' | 'rejected' | 'expired';
export interface BackboneDeposit {
  id: string; clinic_id: string;
  /** The hash of the drop-box session it was started in: no account and no patient is named. */
  opened_by: string | null;
  size: number; state: BackboneDepositState; dropbox_version: number;
  /** The file's name, type, size and key, sealed to the drop box's key: Spine reads none of it. Empty once the deposit was rejected or expired. */
  header: string;
  session: string | null; token_hash: string | null; file_id: string | null; record_id: string | null; decided_by: string | null; decided_at: string | null; created_at: string; expires_at: string;
  /** The hash of the deposit's own secret, which the patient's side sends with every call after the start; null for a deposit started before there were secrets. */
  secret_hash: string | null;
}
/**
 * The bounds a deposit's start is held to: within one drop-box session (`sessionBytes` and `sessionCount` waiting or on their way, `sessionUploading`
 * uploads open at once), the clinic's `clinicBytes` waiting, and of that the most that bytes still on their way count for (`uploadingBytes`). The room
 * of the clinic itself is `maxBytes`.
 */
export interface DepositCaps { maxBytes: number; sessionBytes: number; sessionCount: number; clinicBytes: number; sessionUploading: number; uploadingBytes: number }
/** A patient's copy of what a care file holds (docs/clinic-backbone.md, "A patient's copy"): its id is what the patient's browser reads it by. */
export interface BackboneCopy { id: string; clinic_id: string; file_id: string; version_id: string; created_by: string; created_at: string; items_version: number }
/**
 * An entry of the clinic's log. `role_before` and `role_after` are the role of whom it is about, for the entries that give or change one: `created` and
 * `joined` (after only), `role_changed` and `owner_changed` (both); none on the others, and none on entries written before roles were logged.
 */
/**
 * Where a page of a list read newest first ends: the rows before this one, by time and then by id, so two rows of the same millisecond at a page's edge
 * are both listed. `id` empty is every row before the time.
 */
export interface BackbonePageEdge { at: string; id: string }
export interface BackboneLogEntry { id: string; clinic_id: string; member_id: string; action: string; target_id: string | null; file_id: string | null; record_id: string | null; at: string; role_before?: BackboneRole | null; role_after?: BackboneRole | null }

export interface BackboneRepository {
  /** A drop-box session an app's server opened for one of its clinics: no account is named. Those past their time go at the same moment. */
  putDepositSession(s: { token_hash: string; app_id: string; clinic_id: string; expires_at: string; created_at: string }): Promise<void>;
  /** The drop-box session a token's hash names, if it has not passed its time. */
  depositSession(tokenHash: string, now: string): Promise<{ app_id: string; clinic_id: string } | null>;

  // Clinics and members.
  createClinic(personId: string, c: Pick<BackboneClinic, 'id' | 'app_id' | 'name' | 'recovery_key' | 'access'> & { recovery_wrapped: string; recovery_mark: string; member: { id: string; public_key: string; wrapped: string; start_mark: string; key_slot: string } }, now: string): Promise<boolean>;
  /** A clinic by its id, for a patient's deposit (no membership asked: the route checks the clinic is its app's). */
  clinicById(clinicId: string): Promise<BackboneClinic | null>;
  /** The clinics this person is an active member of, with their membership; with `suspended`, those that wait to let them back in too. */
  clinicsOf(personId: string, suspended?: boolean): Promise<Array<{ clinic: BackboneClinic; member: BackboneMember }>>;
  /** This person's membership of a clinic, and the clinic, if they are an active member. */
  memberOf(personId: string, clinicId: string): Promise<{ clinic: BackboneClinic; member: BackboneMember } | null>;
  /** The clinic's key of each version, as sealed to this member. */
  keysOf(memberId: string): Promise<BackboneSealedVersion[]>;
  /** The active members who do not hold every version of the clinic's key: someone who holds it gives them what they lack. */
  lackingKeys(clinicId: string): Promise<string[]>;
  /** The versions, up to the latest, of the clinic's key (`fileId` empty) or of a care file's that were not passed over: the latest, what it follows, and so on to the first. */
  versionsNeeded(clinicId: string, fileId: string, latest: number): Promise<number[]>;
  /** Each version of the clinic's key sealed to the recovery key, for the owner's new device. */
  recoveryOf(clinicId: string): Promise<BackboneSealedVersion[]>;
  members(clinicId: string): Promise<BackboneMember[]>;
  invite(clinicId: string, i: { code_hash: string; role: BackboneRole; /** The suspended member it lets back in, and nobody else. */ member_id?: string | null; created_by: string; expires_at: string; created_at: string }): Promise<void>;
  /** Which clinic an invitation is for, without taking it: so one of another app's clinic is refused before it is spent. */
  invitedTo(codeHash: string, now: string): Promise<{ clinic_id: string; app_id: string } | null>;
  /** Takes an invitation once, and makes the person a member waiting for the key; null when there is none, it ended, it is not theirs, or they are a member already. */
  accept(personId: string, codeHash: string, m: { id: string; public_key: string; start_mark: string; key_slot: string }, now: string): Promise<BackboneMember | null>;
  /**
   * Keeps the clinic's key of a version sealed to an active member who has none of that version yet: what was sealed to someone is never replaced
   * here, so no admin can overwrite the owner's.
   */
  giveKey(clinicId: string, version: number, k: BackboneSealedTo): Promise<boolean>;
  /**
   * A member's new key pair (docs/clinic-backbone.md, "People"): their new public key and the label it is made from (`key_slot`), the clinic's key of versions they hold sealed to it (one they cannot open left out, to be given again; the owner, who opens every version with the printed key, any versions), and the
   * keys of the care files they hold sealed to it, each with every version they hold; a care file not sent goes from them, to be sealed to them again. Their keys of
   * the drop box go, and it waits for a new version. `versions` and `files` when what is sent is not what they hold.
   */
  rekey(clinicId: string, memberId: string, k: { public_key: string; start_mark: string; key_slot: string; wrapped: Array<{ version: number; wrapped: string }>; files: Array<{ file_id: string; keys: Array<{ version: number; wrapped: string }> }> }, owner: boolean): Promise<'ok' | 'not_found' | 'versions' | 'files'>;
  /**
   * Suspends the person in every clinic they work at, since they began again with a new secret: nothing is read, written or managed until each clinic lets them back in, and what was
   * sealed to their old keys goes. Their places on care teams stay.
   */
  suspend(personId: string): Promise<Array<{ clinic_id: string; member_id: string }>>;
  /** A suspended owner back, once the route saw the printed recovery key proved. */
  ownerBack(clinicId: string, memberId: string): Promise<boolean>;
  /** The owner hands the clinic to an active admin, who becomes its owner while the owner becomes an admin; false when either changed meanwhile. */
  passOwnership(clinicId: string, fromMemberId: string, toMemberId: string, toPersonId: string, now: string): Promise<boolean>;
  /**
   * A new printed recovery key: its public half, and every version of the clinic's key sealed to it, in place of those sealed to the old one. The next set's number,
   * or why not: `versions` (not every version, once), `changed` (the clinic's key or recovery key moved on meanwhile).
   */
  replaceRecovery(clinicId: string, personId: string, recoveryKey: string, mark: string, wrapped: Array<{ version: number; wrapped: string }>, now: string): Promise<number | 'not_found' | 'versions' | 'changed'>;
  /** A care file's key of each version as sealed to a recovery key, with which one (`recovery_set`): the present one's, or an earlier one's until the file is sealed again. */
  fileRecoveryOf(clinicId: string, fileId: string): Promise<Array<BackboneSealedVersion & { recovery_set: number }>>;
  /** Every version of a care file's key sealed to the clinic's present recovery key; what an earlier one held of the file then goes. */
  /**
   * Every version of a care file's key sealed to the clinic's present recovery key: by a member who holds the file's key, added where there is none, replacing nothing
   * and leaving the earlier key's copies (so nobody but the owner can take the owner's way back); by the owner (`byOwner`), in place of what was there, and the
   * earlier key's copies then go.
   */
  sealFileRecovery(clinicId: string, fileId: string, keys: Array<{ version: number; wrapped: string }>, recoverySet?: number, byOwner?: boolean): Promise<'ok' | 'not_found' | 'versions' | 'recovery_changed'>;
  /** Care files not yet sealed, every version, to the clinic's present recovery key, in order after `after`; with `withOlder`, also those still holding an earlier key's copies. */
  filesWithoutRecovery(clinicId: string, after: string, limit: number, withOlder?: boolean): Promise<string[]>;
  /** Removes a member (never the owner); what is sealed to them goes. */
  remove(clinicId: string, memberId: string, now: string): Promise<boolean>;
  /**
   * An active member's role changed in place (never to or from owner), only from `expected`, the role the caller checked: the role they had, or null when nothing changed. What the new role may not open
   * goes as when someone leaves it (care files whose key they held go stale, the desk leaves every care team, a reviewer who no longer reviews loses
   * the drop box's keys and it waits for a new version).
   */
  setRole(clinicId: string, memberId: string, expected: BackboneRole, role: BackboneRole, now: string): Promise<BackboneRole | null>;
  /**
   * A new version of the clinic's key, sealed to every active member and to the recovery key's public half: refused unless it is the next version and
   * names every active member and no one else, each by the public key they have now (`changed`). `link` ties it to an earlier version.
   */
  rotate(clinicId: string, version: number, link: BackboneKeyLink, wrapped: BackboneSealedTo[], recoveryWrapped: string, now: string, recoverySet?: number): Promise<'ok' | 'stale' | 'members' | 'changed' | 'recovery_changed'>;

  /** The owner's choice of who opens care files. Towards `care_team`, the
   * keys of care files sealed to the owner and admins who are not on their care teams go, and those files are marked stale. */
  setAccess(clinicId: string, access: BackboneAccess, now: string): Promise<'ok'>;

  // Files: shared ones are made by their first record (`putRecord`); a care file is made with its care team and its first key.
  file(clinicId: string, fileId: string): Promise<BackboneFile | null>;
  /** A new care file, with its care team and version 1 of its key sealed to each who opens it and to the recovery key; false when the id is taken. */
  /** `recovery_set`: the recovery key the writer sealed to, when it says: `recovery_changed` when it was replaced meanwhile (as for each write below that takes it). */
  createCareFile(clinicId: string, f: { file_id: string; created_by: string; care_team: string[]; keys: BackboneSealedTo[]; recovery_wrapped: string; stale?: boolean; recovery_set?: number }, now: string): Promise<boolean | 'changed' | 'recovery_changed'>;
  careTeam(clinicId: string, fileId: string): Promise<string[]>;
  /** The care file's key of each version, as sealed to one member (or to `recovery`). */
  fileKeysOf(clinicId: string, fileId: string, holder: string): Promise<BackboneSealedVersion[]>;
  /** Who holds every version of the care file's key up to the latest: each is checked against the one before, so the latest alone is not enough. */
  holders(clinicId: string, fileId: string, latest: number): Promise<string[]>;
  /** Puts a member on the care team (a no-op when they are on it). */
  addToCare(clinicId: string, fileId: string, memberId: string, addedBy: string, now: string): Promise<void>;
  /** Keeps the care file's key of each version sealed to a member, never replacing one sealed already; how many were new. */
  giveFileKeys(clinicId: string, fileId: string, to: Pick<BackboneSealedTo, 'member_id' | 'public_key'>, keys: Array<{ version: number; wrapped: string }>): Promise<number>;
  /** Takes a member off the care team, with the keys sealed to them, and marks the file stale. */
  removeFromCare(clinicId: string, fileId: string, memberId: string): Promise<void>;
  /** A new version of the care file's key, sealed to `keys` (the route checks they are everyone who opens it) and to the recovery key. */
  rotateFile(clinicId: string, fileId: string, version: number, link: BackboneKeyLink, keys: BackboneSealedTo[], recoveryWrapped: string, recoverySet?: number): Promise<'ok' | 'stale' | 'changed' | 'recovery_changed'>;

  // Asks to open a care file for some hours.
  ask(a: Pick<BackboneAsk, 'id' | 'clinic_id' | 'file_id' | 'member_id' | 'created_at'>): Promise<BackboneAsk>;
  askById(clinicId: string, askId: string): Promise<BackboneAsk | null>;
  /** The asks waiting on files whose key this member holds, and the member's own asks of the last day. */
  asksFor(clinicId: string, memberId: string, now: string): Promise<{ waiting: BackboneAsk[]; mine: BackboneAsk[] }>;
  /** Answers a waiting ask once: given (with the file's keys sealed to the member, any left from an earlier one replaced) or declined. */
  decide(clinicId: string, askId: string, d: { by: string; until: string | null; keys: Array<{ version: number; wrapped: string }> } & ({ state: 'given'; public_key: string } | { state: 'declined' }), now: string): Promise<boolean | 'changed'>;
  /** Until when a member may read a care file they asked for, if that is still ahead. */
  grantUntil(clinicId: string, fileId: string, memberId: string, now: string): Promise<string | null>;

  // Records.
  /** Whether the clinic can take `size` more bytes within `maxBytes` (checked before the bytes are stored; `putRecord` counts them for good). */
  hasRoom(clinicId: string, size: number, maxBytes: number): Promise<boolean>;
  /**
   * Keeps a record's row and counts its bytes, unless the clinic would pass `maxBytes`; a file the clinic has not got yet is made shared. `kind` is
   * what the caller checked the file was: `kind` comes back when it is not (a care file made at the same moment), and nothing is kept. With `state`,
   * the record becomes the file's current state only if `replaces` is the current one's id (null: it has none); `changed` otherwise, and nothing is kept.
   * Room counts what is kept and what is on its way; with `reserved`, the record is a large record whose room was kept when it started, and that room
   * becomes its stored bytes. The writer's role is read as the row goes in: `left` when `created_by` is no longer an active member, and nothing is kept.
   */
  putRecord(clinicId: string, r: NewBackboneRecord, maxBytes: number, kind: 'shared' | 'care', state?: { replaces: string | null }, reserved?: boolean): Promise<'ok' | 'full' | 'kind' | 'changed' | 'gone' | 'left'>;
  // Large records on their way (docs/clinic-backbone.md, "Large records").
  /** Keeps room for the upload (in one statement: `bytes + pending + size` within `maxBytes`) and its row; false, with nothing kept, when there is none. */
  startUpload(u: BackboneUpload, maxBytes: number): Promise<boolean>;
  upload(uploadId: string): Promise<BackboneUpload | null>;
  /** The bucket's session address, kept once the bucket made it (after the room was kept, so a session is never left without a row). */
  setUploadSession(uploadId: string, session: string): Promise<void>;
  /** A new token for a disk upload's pieces (the request that started it was sent again): the one given before stops working. */
  setUploadToken(uploadId: string, tokenHash: string): Promise<void>;
  /** The bytes of a clinic's uploads not finished yet: room is kept for them, though they are not counted as stored. */
  pendingBytes(clinicId: string): Promise<number>;
  /**
   * Takes a member's upload, still in its time, once: the row goes in this statement, so of two finishes only one has it. Its room stays kept until
   * `putRecord(…, reserved)` turns it into stored bytes or `release` gives it back.
   */
  claimUpload(clinicId: string, uploadId: string, memberId: string, now: string): Promise<BackboneUpload | null>;
  /** Gives back room kept for an upload that was taken and not kept. */
  release(clinicId: string, size: number): Promise<void>;
  /** Removes an upload's row and gives its room back; false when it had gone already. */
  endUpload(uploadId: string): Promise<boolean>;
  /** Uploads whose time has passed (500 at a time). */
  expiredUploads(now: string): Promise<BackboneUpload[]>;
  uploadsOf(clinicId: string): Promise<BackboneUpload[]>;
  /** Every upload this account started, in any clinic: what goes with the account or its membership. */
  uploadsBy(personId: string): Promise<BackboneUpload[]>;
  /** Removes a record's row and its bytes from the clinic's count: a large record whose bytes could not be put in place after its row was kept. */
  dropRecord(clinicId: string, recordId: string): Promise<void>;
  /** The files this member may open (shared ones, care files they are on or were given for now, and every care file when `allCare`), in order. */
  files(clinicId: string, who: { memberId: string; allCare: boolean; now: string }, limit: number, after: string | null): Promise<Array<{ file_id: string; kind: 'shared' | 'care'; key_version: number; stale: boolean; records: number; state_id: string | null; updated_at: string }>>;
  /** A file's records (its states apart), newest first, 500 at a time before an edge. */
  records(clinicId: string, fileId: string, before: BackbonePageEdge | null): Promise<BackboneRecord[]>;
  /** The file's current state, if it has one. */
  stateOf(clinicId: string, fileId: string): Promise<BackboneRecord | null>;
  /** Every state the file has had, the current one first, 500 at a time before an edge. */
  states(clinicId: string, fileId: string, before: BackbonePageEdge | null): Promise<BackboneRecord[]>;
  record(clinicId: string, recordId: string): Promise<BackboneRecord | null>;

  // The drop box (docs/clinic-backbone.md, "Deposits from patients").
  /** The public half of the drop box's latest key pair, if there is one, with the app's certificate of it (null for a version made before certificates). */
  dropboxKey(clinicId: string): Promise<{ version: number; public_key: string; certificate: string | null } | null>;
  /** The drop box's private key of each version, as sealed to one member who may review. */
  dropboxKeysOf(clinicId: string, memberId: string): Promise<Array<{ version: number; wrapped: string }>>;
  /**
   * Sets the drop box's key pair up (version 1) or moves it on (the next version): sealed to each active member whose role may review, and to no one else;
   * refused unless it names exactly them. A new version ends the wait a reviewer's leaving made. `certificate` is the app's signature over the key, checked by the route
   * (null is a version as one made before certificates was kept: the tests make one so).
   */
  setDropbox(clinicId: string, version: number, publicKey: string, certificate: string | null, wrapped: BackboneSealedTo[], by: string, now: string): Promise<'ok' | 'stale' | 'members' | 'changed'>;
  /** Who may review and the size above which accepting is confirmed. A role taken off takes its members' keys of the drop box, and the drop box waits for a new version. */
  setDepositSettings(clinicId: string, s: { roles?: BackboneRole[]; confirm_mb?: number }, now: string): Promise<void>;
  /** Keeps a deposit's row and the room for its bytes in one go (room within `caps.maxBytes`, then this patient's and the clinic's bounds): `room` or `caps` says which refused, and nothing is kept. */
  startDeposit(d: BackboneDeposit, caps: DepositCaps): Promise<'ok' | 'room' | 'caps' | 'uploads'>;
  /** An upload that has received bytes lives on, to `until`: only one still uploading. */
  extendDeposit(depositId: string, until: string): Promise<boolean>;
  deposit(depositId: string): Promise<BackboneDeposit | null>;
  setDepositSession(depositId: string, session: string): Promise<void>;
  setDepositToken(depositId: string, tokenHash: string): Promise<void>;
  /** A new secret for a deposit still uploading, by its hash: the start sent again gives one, and the one before stops working. False when it was no longer uploading. */
  setDepositSecret(depositId: string, secretHash: string): Promise<boolean>;
  /** Its bytes are all there: from uploading to pending (taken once, in one statement), the room becoming stored bytes, and waiting until `reviewUntil`. Null when it was not uploading or its time had passed. */
  finishDeposit(depositId: string, now: string, reviewUntil: string): Promise<BackboneDeposit | null>;
  /** Pending to accepted, once: a care file's record (`recordId`) names its bytes now, and the sealed header goes (the record holds what it said). False when it was not pending. */
  acceptDeposit(depositId: string, by: string, fileId: string, recordId: string, now: string): Promise<boolean>;
  /** Pending to rejected or expired, once: its bytes leave the clinic's count and its header goes. The row, or null when it was not pending. */
  closeDeposit(depositId: string, to: 'rejected' | 'expired', by: string | null, now: string): Promise<BackboneDeposit | null>;
  /** An upload that will not finish: the row goes with its room. The row, or null when it had gone or was not uploading. */
  endDeposit(depositId: string): Promise<BackboneDeposit | null>;
  /** A clinic's deposits by state, oldest first, after an id, up to `limit`. */
  depositsOf(clinicId: string, states: BackboneDepositState[], after: { at: string; id: string } | null, limit: number): Promise<BackboneDeposit[]>;
  /** The deposits started in one drop-box session, newest first. */
  depositsMine(clinicId: string, openedBy: string, limit: number): Promise<BackboneDeposit[]>;
  /** Every deposit of a clinic: what goes with the clinic. */
  depositsIn(clinicId: string): Promise<BackboneDeposit[]>;
  /** Deposits whose time has passed: uploading or pending (500 at a time). */
  expiredDeposits(now: string): Promise<BackboneDeposit[]>;
  /** Rejected and expired deposits decided since a time (500 at most): their bytes are removed again, in case a removal failed. */
  closedDepositsSince(since: string): Promise<BackboneDeposit[]>;
  /** Removes rejected and expired rows decided before a time. */
  pruneDeposits(before: string): Promise<number>;

  // A patient's copy of a care file (docs/clinic-backbone.md, "A patient's copy").
  /**
   * Keeps a version of a copy: a new copy of the file when `copy` has no row yet (`replaces` null), or the copy's next version when `replaces` is its
   * current one. The record's bytes count toward the clinic's room (`full`, and nothing is kept); `changed` when the copy's current version is not
   * `replaces` (someone saved in between), `gone` when the copy is not this file's, `left` when its writer is no longer an active member.
   */
  putCopy(clinicId: string, copy: { id: string; file_id: string; created_by: string; created_at: string }, r: NewBackboneRecord, maxBytes: number, replaces: string | null): Promise<'ok' | 'full' | 'changed' | 'gone' | 'left'>;
  copy(copyId: string): Promise<BackboneCopy | null>;
  /** A care file's copies, oldest first. */
  copiesOf(clinicId: string, fileId: string): Promise<BackboneCopy[]>;
  /** One version of a copy, if the record is one of its versions. */
  copyVersion(copyId: string, recordId: string): Promise<BackboneRecord | null>;
  /** A copy's versions, the current one first, 500 at a time before an edge. */
  copyVersions(copyId: string, before: BackbonePageEdge | null): Promise<BackboneRecord[]>;
  /**
   * Which records of the care file the copy's reader may read besides the copy: exactly these from now on, and which were added and ended. `records`, and nothing changed, when one is not a
   * record of this file in its own right (its state and a copy's version are not); `gone` when the copy is not this file's.
   */
  setCopyItems(clinicId: string, copyId: string, fileId: string, records: readonly string[], from: number, by: string, at: string): Promise<{ added: string[]; ended: string[] } | 'changed' | 'records' | 'gone'>;
  /** The ids of those records, in the order they were shared. */
  copyItems(copyId: string): Promise<string[]>;
  /** The same for every copy of a care file, by the copy's id. */
  itemsOfFile(clinicId: string, fileId: string): Promise<Record<string, string[]>>;
  /** One of them, or null for a record not shared with this copy. */
  copyItem(copyId: string, recordId: string): Promise<BackboneRecord | null>;
  /**
   * A file deleted with everything it holds (docs/clinic-backbone.md, "Deleting a file"): its records, states and copies' versions, its care team, its
   * keys and asks, and the deposits accepted into it, the bytes they held given back to the clinic's room. Null when it had gone already. The caller
   * removes the records' and the deposits' bytes from the object store; the clinic's log keeps what was done to it.
   */
  deleteFile(clinicId: string, fileId: string): Promise<{ records: string[]; deposits: BackboneDeposit[] } | null>;
  /** Whether this id was a file of the clinic that was deleted: a late write to it is told so, rather than that it never was. */
  wasDeleted(clinicId: string, fileId: string): Promise<boolean>;
  /** Removes a copy with every version, and what it shared: the versions' record ids, whose bytes are the caller's to remove (their room is given back here). Empty when it had gone. */
  endCopy(clinicId: string, copyId: string): Promise<string[]>;

  // The log.
  log(e: BackboneLogEntry): Promise<void>;
  /** The clinic's log, newest first, `limit` at a time (500 at most) before an edge. */
  logOf(clinicId: string, before: BackbonePageEdge | null, limit: number): Promise<BackboneLogEntry[]>;

  // An owner's account deleted: each clinic passes to its next member (an admin with a key first, then whoever has one, then the oldest); one with
  // nobody else is given back to be deleted. `memberships` are the clinics the account was a member of, for the log.
  handOver(personId: string, now: string): Promise<{ passed: Array<{ clinic_id: string; from: string; to: string; role: BackboneRole }>; alone: string[]; memberships: Array<{ clinic_id: string; member_id: string }> }>;
  /** Removes a clinic and every row of it; its records' bytes are the caller's to remove. */
  deleteClinic(clinicId: string): Promise<string[]>;
}
