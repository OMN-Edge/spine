/**
 * The clinic backbone (docs/clinic-backbone.md, SECURITY.md **M-62**): a clinic's own records, kept by Spine for the clinic's app and sealed by the app
 * with the clinic's key, which Spine never holds. The server keeps who is in which clinic, each member's public key, the clinic's key sealed to each
 * of them and to the recovery key's public half, the sealed records (sizes, times, ids) and a log of who did what.
 */
export type BackboneRole = 'owner' | 'admin' | 'member';

export interface BackboneClinic {
  id: string;
  /** The owner's account. */
  user_id: string;
  app_id: string;
  name: string;
  key_version: number;
  /** The public half of the key pair the printed recovery key makes: each version of the clinic's key is sealed to it, once. */
  recovery_key: string;
  bytes: number;
  created_at: string;
  updated_at: string;
}

export interface BackboneMember {
  id: string;
  clinic_id: string;
  user_id: string;
  role: BackboneRole;
  public_key: string;
  state: 'active' | 'removed';
  created_at: string;
  removed_at: string | null;
}

export interface BackboneRecord { id: string; clinic_id: string; file_id: string; key_version: number; size: number; created_by: string; created_at: string }
export interface BackboneLogEntry { id: string; clinic_id: string; member_id: string; action: string; target_id: string | null; file_id: string | null; record_id: string | null; at: string }

export interface BackboneRepository {
  // Sessions of the clinic's app, made from a "Sign in with Spine" access token: each names the grant it was made from.
  putSession(userId: string, s: { token_hash: string; app_id: string; grant_id: string; expires_at: string; created_at: string }): Promise<void>;
  /** The session a token's hash names, if it has not passed its time (exception: before there is an acting user, as `apps.takeCode`). */
  session(tokenHash: string, now: string): Promise<{ user_id: string; app_id: string; grant_id: string } | null>;
  /** Ends every session made from a grant: the person ended what they allowed the app. */
  endSessions(userId: string, grantId: string): Promise<void>;

  // Clinics and members.
  createClinic(userId: string, c: Pick<BackboneClinic, 'id' | 'app_id' | 'name' | 'recovery_key'> & { recovery_wrapped: string; member: { id: string; public_key: string; wrapped: string } }, now: string): Promise<void>;
  /** The clinics this account is an active member of, with its membership. */
  clinicsOf(userId: string): Promise<Array<{ clinic: BackboneClinic; member: BackboneMember }>>;
  /** This account's membership of a clinic, and the clinic, if it is an active member. */
  memberOf(userId: string, clinicId: string): Promise<{ clinic: BackboneClinic; member: BackboneMember } | null>;
  /** The clinic's key of each version, as sealed to this member. */
  keysOf(memberId: string): Promise<Array<{ version: number; wrapped: string }>>;
  /** Each version of the clinic's key sealed to the recovery key, for the owner's new device. */
  recoveryOf(clinicId: string): Promise<Array<{ version: number; wrapped: string }>>;
  members(clinicId: string): Promise<BackboneMember[]>;
  invite(clinicId: string, i: { code_hash: string; role: BackboneRole; created_by: string; expires_at: string; created_at: string }): Promise<void>;
  /** Which clinic an invitation is for, without taking it: so one of another app's clinic is refused before it is spent. */
  invitedTo(codeHash: string, now: string): Promise<{ clinic_id: string; app_id: string } | null>;
  /** Takes an invitation once, and makes the account a member waiting for the key; null when there is none, it ended, or the account is a member already. */
  accept(userId: string, codeHash: string, m: { id: string; public_key: string }, now: string): Promise<BackboneMember | null>;
  /**
   * Keeps the clinic's key of a version sealed to an active member who has none of that version yet: what was sealed to someone is never replaced
   * here, so no admin can overwrite the owner's.
   */
  giveKey(clinicId: string, memberId: string, version: number, wrapped: string): Promise<boolean>;
  /** The owner's new device after every other was lost: a new public key, and the clinic's keys sealed to it (opened with the recovery key). */
  replaceOwnKey(userId: string, clinicId: string, publicKey: string, wrapped: Array<{ version: number; wrapped: string }>): Promise<boolean>;
  /** Removes a member (never the owner); what is sealed to them goes. */
  remove(clinicId: string, memberId: string, now: string): Promise<boolean>;
  /**
   * A new version of the clinic's key, sealed to every active member and to the recovery key's public half: refused unless it is the next version and
   * names every active member and no one else.
   */
  rotate(clinicId: string, version: number, wrapped: Array<{ member_id: string; wrapped: string }>, recoveryWrapped: string, now: string): Promise<'ok' | 'stale' | 'members'>;

  // Records.
  /** Whether the clinic can take `size` more bytes within `maxBytes` (checked before the bytes are stored; `putRecord` counts them for good). */
  hasRoom(clinicId: string, size: number, maxBytes: number): Promise<boolean>;
  /** Keeps a record's row and counts its bytes, unless the clinic would pass `maxBytes`. */
  putRecord(clinicId: string, r: BackboneRecord, maxBytes: number): Promise<'ok' | 'full'>;
  files(clinicId: string, limit: number, after: string | null): Promise<Array<{ file_id: string; records: number; updated_at: string }>>;
  /** A file's records, newest first, 500 at a time before a time. */
  records(clinicId: string, fileId: string, before: string | null): Promise<BackboneRecord[]>;
  record(clinicId: string, recordId: string): Promise<BackboneRecord | null>;

  // The log.
  log(e: BackboneLogEntry): Promise<void>;
  logOf(clinicId: string, before: string | null, limit: number): Promise<BackboneLogEntry[]>;

  // An owner's account deleted: each clinic passes to its next member (an admin with a key first, then whoever has one, then the oldest); one with
  // nobody else is given back to be deleted. `memberships` are the clinics the account was a member of, for the log.
  handOver(userId: string, now: string): Promise<{ passed: Array<{ clinic_id: string; from: string; to: string }>; alone: string[]; memberships: Array<{ clinic_id: string; member_id: string }> }>;
  /** Removes a clinic and every row of it; its records' bytes are the caller's to remove. */
  deleteClinic(clinicId: string): Promise<string[]>;
}
