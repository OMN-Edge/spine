import { visitorCode } from 'spine-core/share-code';
import type { DelegationRole } from 'spine-core/store/types';
import { fromB64, sodium, toB64 } from './sodium.js';
import { ConflictError } from './vault-errors.js';
import { keyMarkOf, listsAccess, newProfileKey, openProfileKey, readProfileJson, rewrapObjectKey, sealProfileJson, type UnlockedKeys } from './keys.js';
import { fromInviteCode, helloFor, inviteKeyFromBlob, makeInvite, openAccess, openGrantKey, openInvite, openInviteNote, openPin, readHello, sealAccess, sealGrantKey, sealPin, type Access, type InviteNote } from './delegation.js';
import type { Delegations, ObjectList } from './vault-client.js';

/**
 * Letting another account into a person's records, and everything that follows from it (SECURITY.md M-49): invitations, taking one up, the codes compared,
 * ending an access and replacing the key it opened, and taking one's own records over at eighteen. It works through the session it belongs to (`VaultSession`,
 * which forwards its calls here) and reaches only what `SessionCore` gives it of the session.
 */

/** What of the session the delegation half uses: its keys, its reads and writes, and a view of another account's person for a take-over. */
export interface SessionCore {
  readonly unlocked: UnlockedKeys;
  keyOf(profileId: string): Uint8Array;
  sealingKeyOf(profileId: string): Uint8Array;
  fetchObject(id: string): Promise<{ body: Uint8Array; wrappedKey: string; seq: number; profileId: string }>;
  send(id: string, kind: 'profile', profileId: string, body: Uint8Array, wrappedKey: string, baseSeq: number): Promise<number>;
  json<T>(path: string, method?: string, body?: unknown): Promise<T>;
  takeKey(profileId: string, key: Uint8Array, sealedKey?: string | null): Promise<void>;
  /** Holds a person's new key as this session's own, as it was just made here. */
  holdKey(profileId: string, key: Uint8Array, sealedKey: string): void;
  forgetCached(id: string): void;
  list(since?: number): Promise<ObjectList>;
  delegations(): Promise<Delegations>;
  /** The same reads over one person of another account's vault, through a grant. */
  viewOf(grantId: string, profileId: string, profileKey: Uint8Array): Pick<SessionCore, 'list' | 'fetchObject'>;
}

/** `work` again from the start while another of the account's devices writes first (`ConflictError`), `tries` times in all. */
async function onConflict<T>(work: () => Promise<T>, tries = 4): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try { return await work(); } catch (err) { if (!(err instanceof ConflictError) || attempt >= tries) throw err; }
  }
}

/**
 * Every object's data key under a profile's new key. One that does not open under the old key is left as it is: nobody could read it with that key before either, and
 * refusing would let whoever wrote it keep the key from ever being replaced (SECURITY.md S-109).
 */
const rewrapAll = (from: Uint8Array, to: Uint8Array, objects: ObjectList['objects']): Promise<Array<{ id: string; wrapped_key: string }>> =>
  Promise.all(objects.filter(o => o.kind !== 'profile').map(async o => ({ id: o.id, wrapped_key: await rewrapObjectKey(from, to, o.id, o.wrapped_key).catch(() => o.wrapped_key) })));

/** Whether a grant waits for this account to confirm the code its delegate's key makes: bound, paused, and not yet pinned. */
export function needsConfirmation(g: Pick<Delegations['owned'][number], 'state' | 'delegate_pin' | 'delegate_hello'>): boolean {
  return g.state === 'paused' && !g.delegate_pin && !!g.delegate_hello;
}

export class Delegation {
  constructor(private readonly session: SessionCore) {}

  /** Makes an invitation to one of my profiles. The code is for the person to tell the other; it is not kept. */
  async invite(profileId: string, role: DelegationRole, names?: InviteNote): Promise<{ code: string; expiresAt: string }> {
    // What the code opens holds this account's own public key, and the invitation's key is kept sealed under this account's key, so that the
    // other person's key reaches this account through the code and not through the server (SECURITY.md S-39, S-41).
    const made = await makeInvite(this.session.keyOf(profileId), this.session.unlocked.publicKey, this.session.unlocked.accountKey, names);
    const sent = await this.session.json<{ expires_at: string }>('/api/delegations/invites', 'POST', { id: made.id, profile_id: profileId, role, wrapped: made.wrapped, proof_hash: made.proofHash, owner_blob: made.ownerBlob, ...(made.note ? { note: made.note } : {}) });
    return { code: made.code, expiresAt: sent.expires_at };
  }

  /** The names an invitation of this account's carried (a waiting one, or the grant it became), opened with the key this account keeps for it. */
  async inviteNames(item: { owner_blob?: string | null; note?: string | null }): Promise<InviteNote | null> {
    if (!item.owner_blob || !item.note) return null;
    const key = await inviteKeyFromBlob(this.session.unlocked.accountKey, item.owner_blob);
    if (!key) return null;
    try { return await openInviteNote(key, item.note); } finally { (await sodium()).memzero(key); }
  }

  cancelInvite(id: string): Promise<unknown> { return this.session.json(`/api/delegations/invites/${encodeURIComponent(id)}`, 'DELETE'); }

  /** Who an invitation is from and what it lets this account do, without using it. Throws (404) if the code is not valid, used or ended. */
  async previewInvite(code: string): Promise<{ ownerEmail: string; role: DelegationRole; expiresAt: string; names: InviteNote | null }> {
    const invite = await fromInviteCode(code);
    try {
      const seen = await this.session.json<{ owner_email: string; role: DelegationRole; expires_at: string; note?: string | null }>('/api/delegations/invites/preview', 'POST', { id: invite.id, proof: invite.proof });
      return { ownerEmail: seen.owner_email, role: seen.role, expiresAt: seen.expires_at, names: await openInviteNote(invite.key, seen.note) };
    } finally {
      (await sodium()).memzero(invite.key);
    }
  }


  /** Takes up an invitation: opens the profile key with the code and seals it to this account's own key pair. Throws if the code is not valid. */
  async accept(code: string): Promise<{ grantId: string; ownerEmail: string; role: DelegationRole; waiting: boolean; code: string }> {
    const invite = await fromInviteCode(code);
    const s = await sodium();
    try {
      const claimed = await this.session.json<{ grant: { id: string; profile_id: string; role: DelegationRole; owner_email: string }; wrapped: string }>('/api/delegations/claim', 'POST', { id: invite.id, proof: invite.proof });
      const { profileKey, ownerPublicKey } = await openInvite(invite, claimed.wrapped);
      try {
        if (ownerPublicKey) {
          // The owner's key as the code carried it is kept, sealed under this account's key, and this account's own key is sent under the code's key:
          // each side then knows the other's key without the server's word. The first key is sealed to this account by this account, so a server
          // cannot put one of its own in its place later (S-39, S-41).
          await this.session.json(`/api/delegations/${encodeURIComponent(claimed.grant.id)}/key`, 'PUT', {
            wrapped_key: await sealGrantKey(this.session.unlocked, this.session.unlocked.publicKey, profileKey),
            hello: await helloFor(invite, this.session.unlocked.publicKey),
            owner_pin: await sealPin(this.session.unlocked.accountKey, claimed.grant.profile_id, ownerPublicKey),
          });
        } else {
          // An invitation made before the code carried the owner's key would make a grant whose keys cannot be told from a server's, and a
          // server could present any grant as one of those, so none is accepted: the owner makes a new invitation.
          throw Object.assign(new Error('this invitation is from an older version of Spine; ask for a new one'), { status: 410 });
        }
      } finally {
        s.memzero(profileKey);
      }
      // From a device that binds keys the grant waits until the owner has confirmed the code this account's key makes, which this account reads out to them.
      return { grantId: claimed.grant.id, ownerEmail: claimed.grant.owner_email, role: claimed.grant.role, waiting: ownerPublicKey !== null, code: await visitorCode(toB64(s, this.session.unlocked.publicKey)) };
    } finally {
      s.memzero(invite.key);
    }
  }

  setGrantState(id: string, state: 'active' | 'paused'): Promise<unknown> { return this.session.json(`/api/delegations/${encodeURIComponent(id)}/state`, 'POST', { state }); }

  /**
   * Ends a grant I gave without replacing the profile's key: for a profile about to be removed with everything in it, where a new key would protect nothing.
   * (`revoke` is the one for a profile that stays: the other person's key opened it, and must not any more.)
   */
  async endGrant(id: string): Promise<void> {
    await this.session.json(`/api/delegations/${encodeURIComponent(id)}/revoke`, 'POST');
  }

  /** Ends a grant I gave, and replaces the profile's key so what the other person's key opened stays closed from now on. */
  async revoke(id: string): Promise<void> {
    // Someone not confirmed is on no list, and has the key from the code: that it must be replaced is written down first, in case this stops half way (S-109).
    const g = (await this.session.delegations()).owned.find(x => x.id === id);
    if (g && !g.delegate_pin) await this.changeAccess(g.profile_id, access => ({ ...access, replace: true }));
    const { profile_id: profileId } = await this.session.json<{ profile_id: string }>(`/api/delegations/${encodeURIComponent(id)}/revoke`, 'POST');
    await this.rotateProfile(profileId, id);
  }

  /**
   * The people of this account whose key still has to be replaced (SECURITY.md S-109): someone left, or an access was ended and what follows was not finished.
   * Known from the sealed list, which the server cannot change: someone on it whom the server no longer lists, or the mark that it must be done.
   */
  async keysToReplace(): Promise<string[]> {
    const { owned } = await this.session.delegations();
    const due: string[] = [];
    for (const { id } of (await this.session.list(0)).objects.filter(o => o.kind === 'profile' && !o.deleted)) {
      const got = await this.session.fetchObject(id);
      await this.session.takeKey(id, await openProfileKey(this.session.unlocked, id, got.wrappedKey), got.wrappedKey);
      const access = await this.accessOf(id, got, owned);
      if (access.replace || Object.keys(access.keys).some(grant => !owned.some(g => g.id === grant))) due.push(id);
      // Written down where the list does not have them yet, so that one who leaves is noticed.
      else if (access.unsealed) await this.changeAccess(id, known => known);
    }
    return due;
  }

  /** Who is let in to a person, from their record; for a key made before the record said, also those whose confirmed keys the server holds sealed: a page from before lets someone in without writing it down. */
  private async accessOf(profileId: string, got: { body: Uint8Array; wrappedKey: string }, owned: Delegations['owned']): Promise<Access & { unsealed?: boolean }> {
    const key = this.session.keyOf(profileId);
    const record = await readProfileJson(key, profileId, got.body);
    const held = await openAccess(this.session.unlocked.accountKey, profileId, await keyMarkOf(key), record.access);
    if (await listsAccess(this.session.unlocked, profileId, got.wrappedKey)) return held ?? { keys: {} };
    const s = await sodium();
    const keys: Access['keys'] = { ...held?.keys };
    let unsealed = false;
    for (const g of owned) {
      const pinned = g.profile_id === profileId && !keys[g.id] ? await this.verifiedKeyOf(g) : null;
      if (pinned) { keys[g.id] = toB64(s, pinned); unsealed = true; }
    }
    return { ...held, keys, ...(unsealed ? { unsealed } : {}) };
  }

  private changeAccess(profileId: string, change: (access: Access) => Access): Promise<void> {
    return onConflict(async () => {
      const got = await this.session.fetchObject(profileId);
      // The record may be under a key replaced by another of the account's devices since.
      await this.session.takeKey(profileId, await openProfileKey(this.session.unlocked, profileId, got.wrappedKey), got.wrappedKey);
      const key = this.session.sealingKeyOf(profileId);
      const record = await readProfileJson(key, profileId, got.body);
      const { unsealed: _first, ...held } = await this.accessOf(profileId, got, (await this.session.delegations()).owned);
      const access = change(held);
      const next = { ...record, access: await sealAccess(this.session.unlocked.accountKey, profileId, await keyMarkOf(key), access) };
      await this.session.send(profileId, 'profile', profileId, await sealProfileJson(key, profileId, next), got.wrappedKey, got.seq);
    });
  }

  /**
   * Promotion at eighteen (CR-FAM-02, SECURITY.md M-51): this account takes into its own vault a profile it was let into as the person it is
   * of. A new profile key is made under this account's key, every data key and the profile record are sealed under it, and it is sealed to
   * everyone else who had the profile, whose access then waits, paused, for the new owner's choice. One step at the server.
   */
  promote(entry: { grant: Delegations['received'][number]; profileKey: Uint8Array }): Promise<void> {
    return onConflict(() => this.promoteOnce(entry));
  }

  private async promoteOnce({ grant, profileKey }: { grant: Delegations['received'][number]; profileKey: Uint8Array }): Promise<void> {
    const profileId = grant.profile_id;
    const view = this.session.viewOf(grant.id, profileId, profileKey);
    const mine = (await view.list(0)).objects.filter(o => o.profile_id === profileId && !o.deleted);
    // The record is theirs now: no longer a child in someone's care, so it says so no more (the birth date stays).
    const { kind: _child, access: _theirs, ...own } = await readProfileJson(profileKey, profileId, (await view.fetchObject(profileId)).body);
    const next = await newProfileKey(this.session.unlocked, profileId);
    const objects = await rewrapAll(profileKey, next.profileKey, mine);
    // The owner it came from is paused, holding the new key until let back in. The key it is sealed to is the one the code gave this account, not
    // the one the server lists; the box says it is from this account, which the old owner knows by the key it pinned for it (S-39, S-41).
    const ownerKey = grant.owner_pin ? await openPin(this.session.unlocked.accountKey, profileId, grant.owner_pin) : null;
    if (!ownerKey) throw new Error('the key of the owner of these records was not bound through the code, so the new one is not sealed to them');
    const formerWrappedKey = await sealGrantKey(this.session.unlocked, ownerKey, next.profileKey);
    const formerGrant = crypto.randomUUID();
    const access = await sealAccess(this.session.unlocked.accountKey, profileId, await keyMarkOf(next.profileKey), { keys: { [formerGrant]: toB64(await sodium(), ownerKey) } });
    const body = await sealProfileJson(next.profileKey, profileId, { ...own, access });
    // Everyone else who looked after the person ends here: this account never met them and has no way to know their keys, so a key sealed to what
    // the server lists for them would be the server's to take. The new owner invites them again, and that carries each side's key through a code.
    const grants: Array<{ id: string; wrapped_key: string | null }> = grant.others.map(other => ({ id: other.id, wrapped_key: null }));
    const s = await sodium();
    await this.session.json(`/api/delegations/${encodeURIComponent(grant.id)}/promote`, 'POST', { profile_wrapped: next.wrapped, profile_body: toB64(s, body), objects, grants, former_wrapped_key: formerWrappedKey, former_grant_id: formerGrant });
    s.memzero(profileKey);
    this.session.holdKey(profileId, next.profileKey, next.wrapped);
    // A server from before names the old owner's access itself: the list takes that name, with the key confirmed here, or the next opening would end it. The records are taken over either way.
    const named = await this.session.delegations().then(d => d.owned.find(g => g.profile_id === profileId), () => undefined);
    if (named && named.id !== formerGrant) await this.changeAccess(profileId, () => ({ keys: { [named.id]: toB64(s, ownerKey) } })).catch(() => undefined);
  }

  /** Gives up an access I was given. */
  leave(id: string): Promise<unknown> { return this.session.json(`/api/delegations/${encodeURIComponent(id)}`, 'DELETE'); }

  /** The people let into my profiles whose own copy of the key is current, and the profiles let into me with their keys opened. */
  async openReceived(received: Delegations['received']): Promise<Array<{ grant: Delegations['received'][number]; profileKey: Uint8Array }>> {
    const out: Array<{ grant: Delegations['received'][number]; profileKey: Uint8Array }> = [];
    for (const grant of received) {
      if (grant.state !== 'active' || !grant.wrapped_key) continue;
      // A grant opens only from the owner's key as the code gave it, or from this account's own. One with no such pin is left shut, whether it
      // is from before or a server took the pin away, since the two look alike and an anonymous sealed box is what a server can make (S-39, S-41).
      const ownerKey = grant.owner_pin ? await openPin(this.session.unlocked.accountKey, grant.profile_id, grant.owner_pin) : null;
      if (!ownerKey) continue;
      const profileKey = await openGrantKey(this.session.unlocked, grant.wrapped_key, [ownerKey, this.session.unlocked.publicKey]);
      if (profileKey) out.push({ grant, profileKey });
    }
    return out;
  }

  /**
   * Replaces a profile's key (TR-CRY-07): a new key, every data key of the profile sealed under it, the profile record sealed again, and
   * the new key sealed to each person still let in; sent as one step. Content someone already read cannot be recalled, but what they hold
   * opens nothing stored from now on. The account's other sign-ins end at the server, so no device goes on writing under the old key.
   */
  rotateProfile(profileId: string, without?: string): Promise<void> {
    // The account's own devices may write while this runs; a write that lands between the listing and the step makes the server answer that
    // the vault changed, and the whole step is done again with the new listing.
    return onConflict(() => this.rotateOnce(profileId, without));
  }

  private async rotateOnce(profileId: string, without?: string): Promise<void> {
    const mine = (await this.session.list(0)).objects.filter(o => o.profile_id === profileId && !o.deleted);
    const got = await this.session.fetchObject(profileId);
    // The key as it is now: another of the account's devices may have replaced it since this one took it.
    await this.session.takeKey(profileId, await openProfileKey(this.session.unlocked, profileId, got.wrappedKey), got.wrappedKey);
    const old = this.session.sealingKeyOf(profileId);
    const record = await readProfileJson(old, profileId, got.body);
    const next = await newProfileKey(this.session.unlocked, profileId);
    const objects = await rewrapAll(old, next.profileKey, mine);
    const s = await sodium();
    // Sealed to those this account confirmed and has not let out, by the keys on its own sealed list: the server's says only which of them to name (S-113).
    const { owned } = await this.session.delegations();
    const { keys } = await this.accessOf(profileId, got, owned);
    const grants: Array<{ id: string; wrapped_key: string }> = [];
    const staying: Access['keys'] = {};
    for (const g of owned) {
      // One who waits for the code to be compared gets the key when it is.
      if (g.profile_id !== profileId || (g.state !== 'active' && g.state !== 'paused') || !g.delegate_pin) continue;
      const key = g.id === without ? undefined : keys[g.id];
      // Listed by the server and not let in by this account: ended, and nothing is sealed to them.
      if (!key) { await this.endGrant(g.id); continue; }
      staying[g.id] = key;
      grants.push({ id: g.id, wrapped_key: await sealGrantKey(this.session.unlocked, fromB64(s, key), next.profileKey) });
    }
    const access = await sealAccess(this.session.unlocked.accountKey, profileId, await keyMarkOf(next.profileKey), { keys: staying });
    const body = await sealProfileJson(next.profileKey, profileId, { ...record, access });
    await this.session.json(`/api/vault/profiles/${encodeURIComponent(profileId)}/rotate`, 'POST', { profile_wrapped: next.wrapped, profile_body: toB64(s, body), objects, grants });
    s.memzero(old);
    await this.session.takeKey(profileId, next.profileKey, next.wrapped);
    // What this device kept of the profile's objects is sealed under keys that no longer open: read from the server again.
    for (const o of mine) this.session.forgetCached(o.id);
  }

  /**
   * The delegate's public key as this account has confirmed it (SECURITY.md S-39): the pin written when the owner checked the code the key makes
   * with the person. Null for a grant made before keys were bound, and for one whose code has not been confirmed yet.
   */
  private async verifiedKeyOf(g: Delegations['owned'][number]): Promise<Uint8Array | null> {
    return g.delegate_pin ? openPin(this.session.unlocked.accountKey, g.profile_id, g.delegate_pin) : null;
  }

  /** The delegate's key as the code carried it, read from what they sent under its key; null if it does not open. */
  private async helloKeyOf(g: Delegations['owned'][number]): Promise<Uint8Array | null> {
    if (!g.delegate_hello || !g.owner_blob) return null;
    const inviteKey = await inviteKeyFromBlob(this.session.unlocked.accountKey, g.owner_blob);
    if (!inviteKey) return null;
    const key = await readHello(inviteKey, g.delegate_hello);
    (await sodium()).memzero(inviteKey);
    return key;
  }

  /** The code the delegate's key makes, for the owner to compare with the one the delegate reads out; null if the hello does not open. */
  async pendingCode(g: Delegations['owned'][number]): Promise<string | null> {
    const key = await this.helloKeyOf(g);
    return key ? visitorCode(toB64(await sodium(), key)) : null;
  }

  /** The owner has asked the delegate for their code and it is the same: the key is pinned, sealed, and the grant resumes (S-39). */
  async confirmGrant(g: Delegations['owned'][number]): Promise<void> {
    const key = await this.helloKeyOf(g);
    if (!key) throw new Error('the key of this person could not be checked');
    // On this account's own list first: whoever is not on it gets no key later. With the pin goes the key as it is now, which may have been replaced since the invitation.
    const s = await sodium();
    await this.changeAccess(g.profile_id, access => ({ ...access, keys: { ...access.keys, [g.id]: toB64(s, key) } }));
    const wrappedKey = await sealGrantKey(this.session.unlocked, key, this.session.sealingKeyOf(g.profile_id));
    // Pinned and started in one step, so the one let in is told once that their access started, not that it was resumed.
    await this.session.json(`/api/delegations/${encodeURIComponent(g.id)}/pin`, 'PUT', { pin: await sealPin(this.session.unlocked.accountKey, g.profile_id, key), wrapped_key: wrappedKey, activate: true });
  }
}
