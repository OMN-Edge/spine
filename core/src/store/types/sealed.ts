/** The store interface, part of `../types.ts`: the vault's sealed objects and the sealed copies of shares and emergency cards. */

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
  /** The SHA-256 of the sealed bytes as they were stored (base64url), which a read and a backup check them against; '' for an object stored before it was kept. */
  digest: string;
}

export interface NewVaultObject {
  id: string;
  profileId: string;
  kind: string;
  size: number;
  wrappedKey: string;
  /** The SHA-256 of the sealed bytes (base64url). */
  digest?: string;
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
   * The operator's (`check-vault --record`): the digest of a live object stored before digests were kept, once its bytes were found to agree with a
   * second copy. Never replaces one already kept; false when there was one, or no such live object.
   */
  recordDigest(userId: string, id: string, digest: string): Promise<boolean>;
  /**
   * The owner's: a profile's key was replaced. Every live object of the profile gets its data key sealed under the new profile key, and the
   * profile object its new wrapped key and size, in one step; the sequence advances for each, so other devices see them. `before` runs once the
   * objects named are known to be exactly the profile's live ones and before anything is changed (the new profile record is stored there), so a
   * failure of it changes nothing. `grants` are the people still let in, each with the new key sealed to them, in the same step. Null if an object is missing, not the profile's, or left out.
   */
  rotateProfile(userId: string, profileId: string, update: { profileWrapped: string; profileSize: number; profileDigest?: string; objects: Array<{ id: string; wrappedKey: string }>; grants: Array<{ id: string; wrappedKey: string }> }, now: string, before: () => Promise<void>): Promise<{ seq: number } | null>;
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
  /** When the copy starts to open (a link for an appointment); null: at once. A reader before then is refused. */
  opensAt: string | null;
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
  put(userId: string, bundle: { id: string; expiresAt: string; requireApproval: boolean; size: number; blobs: number; blobBytes: number; kind?: 'share' | 'card'; passCheck?: string | null; profileId?: string | null; opensAt?: string | null }, now: string): Promise<'ok' | 'taken' | 'revoked' | 'too_many_cards'>;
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
  /** The ids of the owner's live shares (not the emergency card): those whose copy may still name an object of their vault (SECURITY.md S-160). */
  liveIds(userId: string, now: string): Promise<string[]>;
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
