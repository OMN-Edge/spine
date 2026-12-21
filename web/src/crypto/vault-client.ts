import { observeServerClock } from 'spine-core/store/sync';
import { askForPassword } from '../reauth.js';
import { sodium } from './sodium.js';
import type { SealedCache } from './sealed-cache.js';
import { checkKdfAnswer, type KdfAnswer } from './kdf-trust.js';
import { sawKey } from './freshness.js';
import { jsonInit, responseError } from '../http.js';
import type { DelegationRole, DelegationState as CoreDelegationState } from 'spine-core/store/types';
import {
  createAccountKeys, deriveFromPassword, keyMarkOf, lock, newId, newProfileKey, objectDataKey, openObject, openObjectNow, openProfileKey, readProfileJson, sealObject, sealProfileJson,
  unlockWithMaster, unlockWithPasskey, type KdfParams, type UnlockedKeys, type VaultKeyPayload,
} from './keys.js';
import { fromInviteCode, openInviteNote, type InviteNote } from './delegation.js';
import { ConflictError, VaultFullError } from './vault-errors.js';
import { Delegation, needsConfirmation, type SessionCore } from './delegation-session.js';

/**
 * The device's side of the vault: derive the credential, unlock the keys, and move sealed objects to and from the server. Everything
 * the server is given is sealed or public; everything read back is opened here. `fetch` is a parameter so tests can stand in for it.
 */
export type ObjectKind = 'profile' | 'bundle' | 'blob' | 'library' | 'embedding' | 'log';

export interface ObjectMeta {
  id: string;
  profile_id: string;
  kind: ObjectKind;
  seq: number;
  size: number;
  wrapped_key: string;
  deleted: boolean;
  created_at: string;
  updated_at: string;
}

/**
 * What a profile's record says of who it is: a name, for a child a birth date, and whether it is the account holder's own person ("Me", one per account), whose name is
 * also the account's (sent to the server: `profiles.ts`). Sealed with it, so only devices that hold the key know it.
 */
export interface ProfileSummary { id: string; name: string; kind?: 'child'; born?: string; self?: true }

/** Who a profile's record says it is, from the record as `readProfileJson` gives it: only fields of the right kind are taken. */
function summaryOf(r: Record<string, unknown>): Omit<ProfileSummary, 'id'> {
  return { name: typeof r.name === 'string' ? r.name : '', ...(r.kind === 'child' ? { kind: 'child' as const } : {}), ...(typeof r.born === 'string' ? { born: r.born } : {}), ...(r.self === true ? { self: true as const } : {}) };
}

/** Where an access stands, as the server lists it (core's `DelegationState`: one taken over at eighteen is no longer listed). */
export type DelegationState = Exclude<CoreDelegationState, 'promoted'>;

/** What `GET /api/delegations` answers (SECURITY.md M-49). */
export interface Delegations {
  owned: Array<{ id: string; profile_id: string; delegate_email: string; delegate_public_key: string | null; role: DelegationRole; state: DelegationState; created_at: string; delegate_hello: string | null; owner_blob: string | null; delegate_pin: string | null; note?: string | null }>;
  invites: Array<{ id: string; profile_id: string; role: DelegationRole; expires_at: string; owner_blob?: string | null; note?: string | null }>;
  /** The profiles of this account someone was ever let in to; a server from before does not say. */
  ever_let_in?: string[];
  received: Array<{ id: string; owner_email: string; owner_name?: string | null; owner_public_key: string | null; profile_id: string; role: DelegationRole; state: DelegationState; wrapped_key: string | null; owner_pin: string | null; delegate_pinned: boolean; others: Array<{ id: string; role: DelegationRole; state: DelegationState; delegate_email: string; delegate_public_key: string | null }> }>;
}

export interface ObjectList {
  seq: number;
  usage: { objects: number; bytes: number };
  objects: ObjectMeta[];
}

export { ConflictError, VaultFullError };

type Fetch = typeof fetch;

/** `fetch` called on its own: kept as a field and called as `this.f(...)` the browser refuses it ("Illegal invocation"), so it is wrapped. */
const defaultFetch: Fetch = async (input, init) => {
  const sent = Date.now();
  const res = await fetch(input, init);
  // Every device sees the same server clock, and changes are stamped on it (see `observeServerClock`), so a wrong clock here does not decide a conflict.
  observeServerClock(res.headers.get('date'), sent, Date.now());
  return res;
};

/** The `code` of a refusal read synchronously as bytes (`{ error, code }`), such as `damaged`; none when it is not that. */
export function refusalCode(body: unknown): string | undefined {
  try {
    const code = (JSON.parse(new TextDecoder().decode(body as ArrayBuffer)) as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  } catch { return undefined; }
}

async function fail(res: Response): Promise<never> {
  const err = await responseError(res, `request failed (${res.status})`);
  if (res.status === 409 && err.code !== 'key_replaced') throw new ConflictError();
  if (res.status === 413) throw new VaultFullError();
  throw err;
}

/**
 * A read the server would not take just then: an account may have a few reads of sealed objects open at once (SECURITY.md S-58) and the rest are told to try again in a moment. A screen of
 * large page pictures asks for many together, so this is asked again, a few times, a little later each time, with a little chance in it so the asks do not all come back together.
 */
const READ_RETRIES = 8;
const readRetryDelay = (attempt: number): number => Math.min(3000, 200 * 2 ** attempt) * (0.5 + Math.random());
const refusedForNow = (res: Response): boolean => res.status === 429;

/** What a sign-in needs from the server before it can start. */
export async function fetchKdf(email: string, f: Fetch = defaultFetch): Promise<{ vault: false } | { vault: true; salt: string; params: KdfParams }> {
  const res = await f('/api/auth/kdf', jsonInit('POST', { email }));
  if (!res.ok) return fail(res);
  // The answer decides what is sent next, so it is not taken as it comes (kdf-trust.ts).
  return checkKdfAnswer(email, await res.json()) as Awaited<ReturnType<typeof fetchKdf>>;
}

/**
 * Step one of signing in: the credential to send in place of the password, and the master key to keep for step two. For an account
 * with no vault yet the password itself is the credential and there is no master key.
 */
export async function prepareSignIn(
  email: string,
  password: string,
  f: Fetch = defaultFetch,
  /** Where the (slow, memory-hungry) key derivation runs; the page gives its core's worker, so the screen keeps moving while it does. */
  derive: Derive = deriveFromPassword,
): Promise<{ credential: string; masterKey: Uint8Array | null; kdf: KdfAnswer }> {
  const kdf = await fetchKdf(email, f);
  if (!kdf.vault) return { credential: password, masterKey: null, kdf };
  const { masterKey, authValue } = await derive(password, kdf.salt, kdf.params);
  return { credential: authValue, masterKey, kdf };
}

/**
 * An invitation followed from its link, before signing in: what it allows, until when, and the names it carries, opened here with the code (the
 * server hands over a note it cannot read). Null if the code is not valid, used or ended.
 */
export async function readInvitation(code: string, f: Fetch = defaultFetch): Promise<{ role: DelegationRole; expiresAt: string; names: InviteNote | null } | null> {
  const invite = await fromInviteCode(code);
  try {
    const res = await f('/api/delegations/invites/note', jsonInit('POST', { id: invite.id, proof: invite.proof }));
    if (res.status === 404) return null;
    if (!res.ok) return fail(res);
    const seen = (await res.json()) as { role: DelegationRole; expires_at: string; note: string | null };
    return { role: seen.role, expiresAt: seen.expires_at, names: await openInviteNote(invite.key, seen.note) };
  } finally {
    (await sodium()).memzero(invite.key);
  }
}

/** The keys as the server holds them, sealed. Fetched alone so a page can have them ready before the password is typed. */
export type KeysResponse = VaultKeyPayload & { seq: number };
export async function fetchKeys(f: Fetch = defaultFetch): Promise<KeysResponse> {
  const res = await f('/api/vault/keys');
  if (!res.ok) return fail(res);
  return (await res.json()) as KeysResponse;
}

/** Everything sent to register: the credential, the keys, and the recovery key to show once. */
export async function prepareSignUp(password: string) {
  return createAccountKeys(password);
}

/** What a passkey sign-in leaves for opening the vault: its PRF output, which credential it came from, and the sealed key the server holds for it. */
export type Derive = (password: string, salt: string, params: KdfParams) => Promise<{ masterKey: Uint8Array; authValue: string }>;

export interface PasskeyUnlock { prf: Uint8Array; credentialId: string; wrapped: string }

/** Written once and never changed, so a copy kept on the device cannot be stale: everything but the index (`library`) and the profile. */
const WRITTEN_ONCE = (kind: ObjectKind) => kind !== 'library' && kind !== 'profile';

export class VaultSession {
  private profileKeys = new Map<string, Uint8Array>();
  private cache: SealedCache | null = null;
  /** The grant a session on another account's profile is for. */
  private grantId: string | null = null;
  /** Profiles whose key, as the server gave it, is one this device saw replaced: nothing is sealed under it (SECURITY.md S-107). */
  private oldKeys = new Set<string>();
  /** Each profile's key as the server holds it sealed, which says to it which key a write is under (SECURITY.md S-111). */
  private sealedKeys = new Map<string, string>();

  private constructor(
    readonly unlocked: UnlockedKeys,
    /** The keys as the server holds them; replaced after a change of password or of kit. */
    public keys: VaultKeyPayload,
    private readonly f: Fetch,
    /** Where this session's objects are: the account's own vault, or one profile of another account's (`delegated`). */
    private readonly base = '/api/vault',
    /** False for a session on a grant, which borrows the account's keys and must not wipe them when it ends. */
    private readonly owns = true,
  ) {}

  /** Step two, once the server has accepted the credential (and any second factor): fetch the keys and open them. */
  static async open(masterKey: Uint8Array, f: Fetch = defaultFetch, keys?: KeysResponse): Promise<VaultSession> {
    const payload = keys ?? (await fetchKeys(f));
    const unlocked = await unlockWithMaster(masterKey, payload);
    return new VaultSession(unlocked, payload, f);
  }

  /** The same step with a passkey's PRF output (`passkey-prf.ts`) in place of the master key. */
  static async openWithPasskey(unlock: PasskeyUnlock, f: Fetch = defaultFetch): Promise<VaultSession> {
    const payload = await fetchKeys(f);
    const unlocked = await unlockWithPasskey(unlock.prf, unlock.credentialId, unlock.wrapped, payload);
    return new VaultSession(unlocked, payload, f);
  }

  /**
   * A session on one profile of another account's vault, for a grant: the same calls over `/api/delegated/<grant>`, with the profile key the
   * grant held. It borrows this account's keys (they are not wiped when it ends) and holds a copy of the profile key of its own.
   */
  static delegated(parent: VaultSession, grantId: string, profileId: string, profileKey: Uint8Array, sealedKey?: string | null): VaultSession {
    const session = new VaultSession(parent.unlocked, parent.keys, parent.f, `/api/delegated/${encodeURIComponent(grantId)}`, false);
    session.profileKeys.set(profileId, profileKey);
    session.grantId = grantId;
    if (sealedKey) session.sealedKeys.set(profileId, sealedKey);
    return session;
  }

  /** A profile's record, read with the key held for it (for a person let in: the owner's record of who it is). */
  async profileRecord(profileId: string): Promise<Omit<ProfileSummary, 'id'>> {
    const got = await this.fetchObject(profileId);
    return summaryOf(await readProfileJson(this.keyOf(profileId), profileId, got.body));
  }

  /**
   * Changes who a profile says it is: the name and, for a child, the birth date. The record is opened, changed and sealed again under the
   * same key, and stored over the old one (`ConflictError` if another device changed it first). Only the account that owns the profile can: a
   * person let in cannot write the record. Nothing else in the vault changes.
   */
  async updateProfile(profileId: string, change: { name?: string; born?: string; self?: true }): Promise<void> {
    const got = await this.fetchObject(profileId);
    const key = this.sealingKeyOf(profileId);
    const current = await readProfileJson(key, profileId, got.body);
    const next = { ...current, ...(change.name !== undefined ? { name: change.name } : {}), ...(change.born !== undefined ? { born: change.born } : {}), ...(change.self ? { self: true } : {}) };
    await this.send(profileId, 'profile', profileId, await sealProfileJson(key, profileId, next), got.wrappedKey, got.seq);
  }

  /** Right after sign-up, when the keys are already in memory. */
  static adopt(unlocked: UnlockedKeys, keys: VaultKeyPayload, f: Fetch = defaultFetch): VaultSession {
    return new VaultSession(unlocked, keys, f);
  }

  /**
   * Where sealed objects are kept on this device, or none (the default): reads that find one there do not go to the server. `listed` is a
   * full listing the caller already holds, which says what the vault has, so what it no longer has is dropped from the copy.
   */
  useCache(cache: SealedCache | null, listed?: ObjectList): void {
    // The one it replaces (another person opened) lets go of the storage: an open one left behind keeps a sign-out waiting in Safari.
    if (this.cache && this.cache !== cache) this.cache.close();
    this.cache = cache;
    if (listed) this.dropUnlisted(listed);
  }

  private dropUnlisted(listed: ObjectList): void {
    if (this.cache) void this.cache.keepOnly(new Set(listed.objects.filter(o => !o.deleted).map(o => o.id)));
  }

  async list(since = 0): Promise<ObjectList> {
    const res = await this.f(`${this.base}/objects?since=${since}`);
    if (!res.ok) return fail(res);
    const listed = (await res.json()) as ObjectList;
    // A full listing says what the vault holds: what another device removed is not kept here any longer.
    if (since === 0) this.dropUnlisted(listed);
    return listed;
  }

  /** The profiles this account has, opened. `listed` is a listing the caller already has, so it is not asked for twice. */
  async loadProfiles(listed?: ObjectList): Promise<ProfileSummary[]> {
    // In the order they were made, whatever order the server lists them in: the first is the account's own records, which the people page says is "you", and it stayed first only
    // until the list was read again.
    const profiles = (listed ?? (await this.list(0))).objects.filter(meta => meta.kind === 'profile' && !meta.deleted).sort((a, b) => a.created_at.localeCompare(b.created_at));
    // Together, not one after the other: each is a round trip.
    return Promise.all(profiles.map(async meta => {
      const got = await this.fetchObject(meta.id);
      const profileKey = await openProfileKey(this.unlocked, meta.id, got.wrappedKey);
      await this.takeKey(meta.id, profileKey, got.wrappedKey);
      return { id: meta.id, ...summaryOf(await readProfileJson(profileKey, meta.id, got.body)) };
    }));
  }

  private inflight = new Map<string, ReturnType<VaultSession['fetchObject']>>();

  /** Starts fetching an object now, for a read that will come once the keys to open it are ready; the read takes what was started. */
  prefetch(id: string): void {
    if (this.inflight.has(id)) return;
    const started = this.fetchObject(id, true);
    started.catch(() => undefined); // said to whoever reads it, not here
    this.inflight.set(id, started);
  }

  async createProfile(name: string, extra: { kind?: 'child'; born?: string; self?: true } = {}): Promise<string> {
    const id = await newId();
    const { profileKey, wrapped } = await newProfileKey(this.unlocked, id);
    const body = await sealProfileJson(profileKey, id, { name, ...extra });
    await this.send(id, 'profile', id, body, wrapped, 0);
    this.profileKeys.set(id, profileKey);
    this.sealedKeys.set(id, wrapped);
    return id;
  }

  /** A mark of a profile's key: the same on every device that has it, different once it is replaced, and nothing of the key itself. */
  keyMark(profileId: string): Promise<string> { return keyMarkOf(this.keyOf(profileId)); }

  /** Holds a profile's key as the server gives it now. One that was replaced opens what there is and seals nothing: whoever was let out may have it. */
  async takeKey(profileId: string, key: Uint8Array, sealedKey?: string | null): Promise<void> {
    this.profileKeys.set(profileId, key);
    if (sealedKey) this.sealedKeys.set(profileId, sealedKey);
    if (await sawKey(profileId, await this.keyMark(profileId))) this.oldKeys.add(profileId); else this.oldKeys.delete(profileId);
  }
  hasOldKey(profileId: string): boolean { return this.oldKeys.has(profileId); }
  /** The person says an earlier state is expected (a restore): its key is the key again. */
  async acceptKey(profileId: string): Promise<void> {
    if (!this.oldKeys.delete(profileId)) return;
    await sawKey(profileId, await this.keyMark(profileId), true);
  }

  private sealingKeyOf(profileId: string): Uint8Array {
    if (this.oldKeys.has(profileId)) throw new Error('the key of these records is one that was replaced');
    return this.keyOf(profileId);
  }

  private keyOf(profileId: string): Uint8Array {
    const key = this.profileKeys.get(profileId);
    if (!key) throw new Error('profile not loaded');
    return key;
  }

  /** Seals and stores an object; returns its new sequence number. `baseSeq` is the one read last (0 for a new object). */
  async put(profileId: string, kind: Exclude<ObjectKind, 'profile'>, id: string, plaintext: Uint8Array, baseSeq = 0): Promise<number> {
    let sealed = await sealObject(this.sealingKeyOf(profileId), kind, id, plaintext);
    let seq: number;
    try { seq = await this.send(id, kind, profileId, sealed.body, sealed.wrappedKey, baseSeq); } catch (err) {
      // The key was replaced since this device took it (S-111): the new one is taken, and the write made again under it.
      if ((err as { code?: string }).code !== 'key_replaced' || !(await this.renewKey(profileId))) throw err;
      sealed = await sealObject(this.sealingKeyOf(profileId), kind, id, plaintext);
      seq = await this.send(id, kind, profileId, sealed.body, sealed.wrappedKey, baseSeq);
    }
    // What this device wrote is what it will read next time (its own segments, the files it saved).
    if (WRITTEN_ONCE(kind)) void this.cache?.put(id, { body: sealed.body, wrappedKey: sealed.wrappedKey, seq, profileId });
    return seq;
  }

  /** Takes a profile's key as it is now, from the vault or from the grant; false if there is none to take. */
  private async renewKey(profileId: string): Promise<boolean> {
    if (this.grantId === null) {
      const { wrappedKey } = await this.fetchObject(profileId);
      await this.takeKey(profileId, await openProfileKey(this.unlocked, profileId, wrappedKey), wrappedKey);
      return true;
    }
    const [now] = await this.openReceived((await this.delegations()).received.filter(g => g.id === this.grantId));
    if (now) await this.takeKey(profileId, now.profileKey, now.grant.wrapped_key);
    return !!now;
  }

  /**
   * The data keys of these page files, for a link that hands them to its reader in place of a copy (SECURITY.md S-160): of the objects of this
   * profile that the vault lists now as live files, so a key is never given for anything else. A file's object is written once, under an id made
   * for it, and its data key never changes (a replaced profile key seals the same data key again, under a new sequence): one found is kept for this
   * session, so a link made again, as it is after every change to the records, does not list the whole vault again. What is not found, or does not
   * open, is left out: its page is sealed and sent as before.
   */
  async dataKeys(profileId: string, wanted: readonly string[]): Promise<Map<string, string>> {
    const keys = new Map<string, string>();
    const missing = wanted.filter(id => { const had = this.dataKeyCache.get(`${profileId}:${id}`); if (had) keys.set(id, had); return !had; });
    if (missing.length === 0) return keys;
    const listed = new Map((await this.list(0)).objects.map(o => [o.id, o]));
    for (const id of missing) {
      const meta = listed.get(id);
      if (!meta || meta.deleted || meta.kind !== 'blob' || meta.profile_id !== profileId || keys.has(id)) continue;
      try {
        const key = await objectDataKey(this.keyOf(profileId), id, meta.wrapped_key);
        keys.set(id, key);
        this.dataKeyCache.set(`${profileId}:${id}`, key);
      } catch { /* not of this profile's key: sent as before */ }
    }
    return keys;
  }
  private dataKeyCache = new Map<string, string>();

  /** Reads and opens an object. */
  async get(id: string, kind: Exclude<ObjectKind, 'profile'>): Promise<{ plaintext: Uint8Array; seq: number; profileId: string }> {
    const keep = WRITTEN_ONCE(kind) ? this.cache : null;
    const kept = keep ? await keep.get(id) : null;
    if (kept) {
      try {
        return { plaintext: await openObject(this.keyOf(kept.profileId), kind, id, kept.body, kept.wrappedKey), seq: kept.seq, profileId: kept.profileId };
      } catch {
        // A copy that does not open (damaged, or of another vault) is not trusted and not kept: it is read from the server.
        void keep!.forget(id);
      }
    }
    const got = await this.fetchObject(id);
    const plaintext = await openObject(this.keyOf(got.profileId), kind, id, got.body, got.wrappedKey);
    if (keep) void keep.put(id, got);
    return { plaintext, seq: got.seq, profileId: got.profileId };
  }

  /**
   * `get` without waiting, for the core's file system, which must answer a read at once: a synchronous request, which a worker may make
   * (a page may not). Libsodium and the profile must already be loaded.
   */
  getSync(id: string, kind: Exclude<ObjectKind, 'profile'>): Uint8Array {
    const xhr = new XMLHttpRequest();
    xhr.open('GET', `${this.base}/objects/${encodeURIComponent(id)}`, false);
    xhr.responseType = 'arraybuffer';
    xhr.send();
    if (xhr.status !== 200) throw Object.assign(new Error(`could not read an object of the vault (${xhr.status})`), { status: xhr.status, code: refusalCode(xhr.response) });
    return openObjectNow(this.keyOf(xhr.getResponseHeader('x-spine-profile') ?? ''), kind, id, new Uint8Array(xhr.response as ArrayBuffer), xhr.getResponseHeader('x-spine-wrapped-key') ?? '');
  }

  async remove(id: string, baseSeq: number): Promise<number> {
    const res = await this.f(`${this.base}/objects/${encodeURIComponent(id)}?base=${baseSeq}`, { method: 'DELETE' });
    if (!res.ok) return fail(res);
    void this.cache?.forget(id);
    return ((await res.json()) as { seq: number }).seq;
  }

  private async send(id: string, kind: ObjectKind, profileId: string, body: Uint8Array, wrappedKey: string, baseSeq: number): Promise<number> {
    const res = await this.f(`${this.base}/objects/${encodeURIComponent(id)}`, {
      method: 'PUT',
      headers: {
        'content-type': 'application/octet-stream',
        'x-spine-kind': kind,
        'x-spine-profile': profileId,
        'x-spine-wrapped-key': wrappedKey,
        'x-spine-base-seq': String(baseSeq),
        ...(kind !== 'profile' && this.sealedKeys.has(profileId) ? { 'x-spine-profile-key': this.sealedKeys.get(profileId)! } : {}),
      },
      body: body as BodyInit,
    });
    if (!res.ok) return fail(res);
    return ((await res.json()) as { seq: number }).seq;
  }

  private async fetchObject(id: string, starting = false): Promise<{ body: Uint8Array; wrappedKey: string; seq: number; profileId: string }> {
    const started = starting ? undefined : this.inflight.get(id);
    if (started) { this.inflight.delete(id); return started; }
    let res = await this.f(`${this.base}/objects/${encodeURIComponent(id)}`);
    for (let attempt = 0; attempt < READ_RETRIES && refusedForNow(res); attempt++) {
      await new Promise(resolve => setTimeout(resolve, readRetryDelay(attempt)));
      res = await this.f(`${this.base}/objects/${encodeURIComponent(id)}`);
    }
    if (!res.ok) return fail(res);
    return {
      body: new Uint8Array(await res.arrayBuffer()),
      wrappedKey: res.headers.get('x-spine-wrapped-key') ?? '',
      seq: Number(res.headers.get('x-spine-seq')),
      profileId: res.headers.get('x-spine-profile') ?? '',
    };
  }

  // --- Letting another account into a profile (SECURITY.md M-49): the calls are `delegation-session.ts`'s, reaching only what `core()` gives it --------

  private delegation: Delegation | null = null;
  private get access(): Delegation { return (this.delegation ??= new Delegation(this.core())); }
  private core(): SessionCore {
    return {
      unlocked: this.unlocked,
      keyOf: id => this.keyOf(id),
      sealingKeyOf: id => this.sealingKeyOf(id),
      fetchObject: id => this.fetchObject(id),
      send: (id, kind, profileId, body, wrappedKey, baseSeq) => this.send(id, kind, profileId, body, wrappedKey, baseSeq),
      json: (path, method, body) => this.json(path, method, body),
      takeKey: (profileId, key, sealedKey) => this.takeKey(profileId, key, sealedKey),
      holdKey: (profileId, key, sealedKey) => { this.profileKeys.set(profileId, key); this.sealedKeys.set(profileId, sealedKey); },
      forgetCached: id => void this.cache?.forget(id),
      list: since => this.list(since),
      delegations: () => this.delegations(),
      viewOf: (grantId, profileId, profileKey) => {
        const view = VaultSession.delegated(this, grantId, profileId, profileKey);
        return { list: since => view.list(since), fetchObject: id => view.fetchObject(id) };
      },
    };
  }

  invite(profileId: string, role: DelegationRole, names?: InviteNote) { return this.access.invite(profileId, role, names); }
  inviteNames(item: { owner_blob?: string | null; note?: string | null }) { return this.access.inviteNames(item); }
  cancelInvite(id: string) { return this.access.cancelInvite(id); }
  previewInvite(code: string) { return this.access.previewInvite(code); }
  accept(code: string) { return this.access.accept(code); }
  setGrantState(id: string, state: 'active' | 'paused') { return this.access.setGrantState(id, state); }
  endGrant(id: string) { return this.access.endGrant(id); }
  revoke(id: string) { return this.access.revoke(id); }
  keysToReplace() { return this.access.keysToReplace(); }
  promote(entry: { grant: Delegations['received'][number]; profileKey: Uint8Array }) { return this.access.promote(entry); }
  leave(id: string) { return this.access.leave(id); }
  openReceived(received: Delegations['received']) { return this.access.openReceived(received); }
  rotateProfile(profileId: string, without?: string) { return this.access.rotateProfile(profileId, without); }
  pendingCode(g: Delegations['owned'][number]) { return this.access.pendingCode(g); }
  confirmGrant(g: Delegations['owned'][number]) { return this.access.confirmGrant(g); }
  static needsConfirmation = needsConfirmation;

  private async json<T>(path: string, method = 'GET', body?: unknown, retried = false): Promise<T> {
    const res = await this.f(path, jsonInit(method, body));
    if (!res.ok) {
      // A sensitive step asks for the password again; once it is typed the same request is sent again (S-33).
      if (res.status === 403 && !retried && ((await res.clone().json().catch(() => ({}))) as { code?: string }).code === 'reauth_required' && (await askForPassword())) return this.json<T>(path, method, body, true);
      return fail(res);
    }
    return (await res.json()) as T;
  }

  /** Who may reach what: grants of my profiles, invitations waiting, and grants made to me. */
  delegations(): Promise<Delegations> {
    return this.json<Delegations>('/api/delegations');
  }

  /** Whether nobody was ever let in to one of my profiles; false where the server does not say. */
  async neverLetIn(profileId: string): Promise<boolean> {
    const ever = (await this.delegations()).ever_let_in;
    return !!ever && !ever.includes(profileId);
  }

  /**
   * Removes one of this account's own people with everything kept for them: used only for the empty records an account starts with, when the
   * person joins their own records as themselves. The profile record goes last, so an interruption leaves the person listed, never half gone.
   */
  async removeProfile(profileId: string): Promise<void> {
    const mine = (await this.list(0)).objects.filter(o => o.profile_id === profileId && !o.deleted);
    for (const o of mine.filter(o => o.kind !== 'profile')) await this.remove(o.id, o.seq);
    for (const o of mine.filter(o => o.kind === 'profile')) await this.remove(o.id, o.seq);
    this.profileKeys.delete(profileId);
  }

  /** Signing out: the keys are wiped from memory. */
  async close(): Promise<void> {
    this.cache?.close();
    this.cache = null;
    if (this.owns) await lock(this.unlocked);
    for (const k of this.profileKeys.values()) (await sodium()).memzero(k);
    this.profileKeys.clear();
    // The data keys found for links go with the profile keys they were opened with.
    this.dataKeyCache.clear();
  }
}

