/** The store interface, part of `../types.ts`: a family plan's seats, reminder dates, and grants of a profile to another account. */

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
   * and runs once the step is known to be possible and before anything changes (the caller, which copied the sealed files across before, checks there that they are what moves), so its failure changes
   * nothing. Not subject to the plan's limits on people or size: nothing is refused because of what a plan holds. Null if it is not possible
   * (the grant is not the caller's, active and `self`; the objects named are not exactly the profile's live ones; the grants are not exactly the
   * others held; the new owner's vault has, or had, an object of one of the ids, whose file would be written over); `no_vault` if the new owner has none.
   */
  promote(
    delegateId: string, grantId: string,
    update: { profileWrapped: string; profileSize: number; profileDigest?: string; objects: Array<{ id: string; wrappedKey: string }>; grants: Array<{ id: string; wrappedKey: string | null }>; former: { grantId: string; wrappedKey: string } },
    now: string, before: (move: { fromUserId: string; profileId: string; objectIds: string[] }) => Promise<void>,
  ): Promise<{ seq: number; fromUserId: string; objectIds: string[] } | null | 'no_vault'>;
  /** The owner's, after a profile key rotates: the new sealed key for each remaining grant of the profile. */
  rewrap(ownerId: string, profileId: string, keys: Array<{ id: string; wrappedKey: string }>, now: string): Promise<number>;
}
