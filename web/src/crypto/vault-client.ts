import { observeServerClock } from 'spine-core/store/sync';
import { visitorCode } from 'spine-core/share-code';
import { askForPassword } from '../reauth.js';
import { fromB64, sodium, toB64 } from './sodium.js';
import type { SealedCache } from './sealed-cache.js';
import { checkKdfAnswer, type KdfAnswer } from './kdf-trust.js';
import { sawKey } from './freshness.js';
import type { DelegationRole, DelegationState as CoreDelegationState } from 'spine-core/store/types';
import {
  createAccountKeys, listsAccess, rewrapObjectKey, deriveFromPassword, lock, newId, newProfileKey, openObject, openObjectNow, openProfileKey, openProfileRecord, sealObject, sealProfileRecord,
  unlockWithMaster, unlockWithPasskey, type KdfParams, type UnlockedKeys, type VaultKeyPayload,
} from './keys.js';
import { fromInviteCode, helloFor, inviteKeyFromBlob, makeInvite, openAccess, openGrantKey, openInvite, openInviteNote, openPin, readHello, sealAccess, sealGrantKey, sealPin, type Access, type InviteNote } from './delegation.js';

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

function readRecord(plain: Uint8Array): Omit<ProfileSummary, 'id'> {
  const r = JSON.parse(new TextDecoder().decode(plain)) as { name?: unknown; kind?: unknown; born?: unknown; self?: unknown };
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

/** The object changed on another device since it was read; read it again and redo the change. */
export class ConflictError extends Error {
  constructor() {
    super('this object changed elsewhere');
    this.name = 'ConflictError';
  }
}

export class VaultFullError extends Error {
  constructor() {
    super('the vault is full');
    this.name = 'VaultFullError';
  }
}

type Fetch = typeof fetch;

/** `fetch` called on its own: kept as a field and called as `this.f(...)` the browser refuses it ("Illegal invocation"), so it is wrapped. */
const defaultFetch: Fetch = async (input, init) => {
  const sent = Date.now();
  const res = await fetch(input, init);
  // Every device sees the same server clock, and changes are stamped on it (see `observeServerClock`), so a wrong clock here does not decide a conflict.
  observeServerClock(res.headers.get('date'), sent, Date.now());
  return res;
};

async function fail(res: Response): Promise<never> {
  const body = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
  if (res.status === 409 && body.code !== 'key_replaced') throw new ConflictError();
  if (res.status === 413) throw new VaultFullError();
  throw Object.assign(new Error(body.error ?? `request failed (${res.status})`), { status: res.status, code: body.code });
}

/**
 * A read the server would not take just then: an account may have a few reads of sealed objects open at once (SECURITY.md S-58) and the rest are told to try again in a moment. A screen of
 * large page pictures asks for many together, so this is asked again, a few times, a little later each time, with a little chance in it so the asks do not all come back together.
 */
const READ_RETRIES = 8;
const readRetryDelay = (attempt: number): number => Math.min(3000, 200 * 2 ** attempt) * (0.5 + Math.random());
const refusedForNow = (res: Response): boolean => res.status === 429;

const json = (body: unknown): RequestInit => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

/** What a sign-in needs from the server before it can start. */
export async function fetchKdf(email: string, f: Fetch = defaultFetch): Promise<{ vault: false } | { vault: true; salt: string; params: KdfParams }> {
  const res = await f('/api/auth/kdf', json({ email }));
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
    const res = await f('/api/delegations/invites/note', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: invite.id, proof: invite.proof }) });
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

/** A mark of a profile's key: see `VaultSession.keyMark`. */
async function markOf(key: Uint8Array): Promise<string> {
  const s = await sodium();
  return toB64(s, s.crypto_generichash(16, s.from_string('spine/v1/profile-key-mark'), key));
}

/**
 * Every object's data key under a profile's new key. One that does not open under the old key is left as it is: nobody could read it with that key before either, and
 * refusing would let whoever wrote it keep the key from ever being replaced (SECURITY.md S-109).
 */
const rewrapAll = (from: Uint8Array, to: Uint8Array, objects: ObjectList['objects']): Promise<Array<{ id: string; wrapped_key: string }>> =>
  Promise.all(objects.filter(o => o.kind !== 'profile').map(async o => ({ id: o.id, wrapped_key: await rewrapObjectKey(from, to, o.id, o.wrapped_key).catch(() => o.wrapped_key) })));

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
    const res = await f('/api/vault/keys');
    if (!res.ok) return fail(res);
    const payload = (await res.json()) as VaultKeyPayload & { seq: number };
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
    return readRecord(await openProfileRecord(this.keyOf(profileId), profileId, got.body));
  }

  /**
   * Changes who a profile says it is: the name and, for a child, the birth date. The record is opened, changed and sealed again under the
   * same key, and stored over the old one (`ConflictError` if another device changed it first). Only the account that owns the profile can: a
   * person let in cannot write the record. Nothing else in the vault changes.
   */
  async updateProfile(profileId: string, change: { name?: string; born?: string; self?: true }): Promise<void> {
    const got = await this.fetchObject(profileId);
    const key = this.sealingKeyOf(profileId);
    const current = JSON.parse(new TextDecoder().decode(await openProfileRecord(key, profileId, got.body))) as Record<string, unknown>;
    const next = { ...current, ...(change.name !== undefined ? { name: change.name } : {}), ...(change.born !== undefined ? { born: change.born } : {}), ...(change.self ? { self: true } : {}) };
    await this.send(profileId, 'profile', profileId, await sealProfileRecord(key, profileId, new TextEncoder().encode(JSON.stringify(next))), got.wrappedKey, got.seq);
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
      return { id: meta.id, ...readRecord(await openProfileRecord(profileKey, meta.id, got.body)) };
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
    const body = await sealProfileRecord(profileKey, id, new TextEncoder().encode(JSON.stringify({ name, ...extra })));
    await this.send(id, 'profile', id, body, wrapped, 0);
    this.profileKeys.set(id, profileKey);
    this.sealedKeys.set(id, wrapped);
    return id;
  }

  /** A mark of a profile's key: the same on every device that has it, different once it is replaced, and nothing of the key itself. */
  keyMark(profileId: string): Promise<string> { return markOf(this.keyOf(profileId)); }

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
    if (xhr.status !== 200) throw Object.assign(new Error(`could not read an object of the vault (${xhr.status})`), { status: xhr.status });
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

  // --- Letting another account into a profile (SECURITY.md M-49) ------------------------------------------------------------

  private async json<T>(path: string, method = 'GET', body?: unknown, retried = false): Promise<T> {
    const res = await this.f(path, { method, headers: body === undefined ? undefined : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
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

  /** Makes an invitation to one of my profiles. The code is for the person to tell the other; it is not kept. */
  async invite(profileId: string, role: DelegationRole, names?: InviteNote): Promise<{ code: string; expiresAt: string }> {
    // What the code opens holds this account's own public key, and the invitation's key is kept sealed under this account's key, so that the
    // other person's key reaches this account through the code and not through the server (SECURITY.md S-39, S-41).
    const made = await makeInvite(this.keyOf(profileId), this.unlocked.publicKey, this.unlocked.accountKey, names);
    const sent = await this.json<{ expires_at: string }>('/api/delegations/invites', 'POST', { id: made.id, profile_id: profileId, role, wrapped: made.wrapped, proof_hash: made.proofHash, owner_blob: made.ownerBlob, ...(made.note ? { note: made.note } : {}) });
    return { code: made.code, expiresAt: sent.expires_at };
  }

  /** The names an invitation of this account's carried (a waiting one, or the grant it became), opened with the key this account keeps for it. */
  async inviteNames(item: { owner_blob?: string | null; note?: string | null }): Promise<InviteNote | null> {
    if (!item.owner_blob || !item.note) return null;
    const key = await inviteKeyFromBlob(this.unlocked.accountKey, item.owner_blob);
    if (!key) return null;
    try { return await openInviteNote(key, item.note); } finally { (await sodium()).memzero(key); }
  }

  cancelInvite(id: string): Promise<unknown> { return this.json(`/api/delegations/invites/${encodeURIComponent(id)}`, 'DELETE'); }

  /** Who an invitation is from and what it lets this account do, without using it. Throws (404) if the code is not valid, used or ended. */
  async previewInvite(code: string): Promise<{ ownerEmail: string; role: DelegationRole; expiresAt: string; names: InviteNote | null }> {
    const invite = await fromInviteCode(code);
    try {
      const seen = await this.json<{ owner_email: string; role: DelegationRole; expires_at: string; note?: string | null }>('/api/delegations/invites/preview', 'POST', { id: invite.id, proof: invite.proof });
      return { ownerEmail: seen.owner_email, role: seen.role, expiresAt: seen.expires_at, names: await openInviteNote(invite.key, seen.note) };
    } finally {
      (await sodium()).memzero(invite.key);
    }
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

  /** Takes up an invitation: opens the profile key with the code and seals it to this account's own key pair. Throws if the code is not valid. */
  async accept(code: string): Promise<{ grantId: string; ownerEmail: string; role: DelegationRole; waiting: boolean; code: string }> {
    const invite = await fromInviteCode(code);
    const s = await sodium();
    try {
      const claimed = await this.json<{ grant: { id: string; profile_id: string; role: DelegationRole; owner_email: string }; wrapped: string }>('/api/delegations/claim', 'POST', { id: invite.id, proof: invite.proof });
      const { profileKey, ownerPublicKey } = await openInvite(invite, claimed.wrapped);
      try {
        if (ownerPublicKey) {
          // The owner's key as the code carried it is kept, sealed under this account's key, and this account's own key is sent under the code's key:
          // each side then knows the other's key without the server's word. The first key is sealed to this account by this account, so a server
          // cannot put one of its own in its place later (S-39, S-41).
          await this.json(`/api/delegations/${encodeURIComponent(claimed.grant.id)}/key`, 'PUT', {
            wrapped_key: await sealGrantKey(this.unlocked, this.unlocked.publicKey, profileKey),
            hello: await helloFor(invite, this.unlocked.publicKey),
            owner_pin: await sealPin(this.unlocked.accountKey, claimed.grant.profile_id, ownerPublicKey),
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
      return { grantId: claimed.grant.id, ownerEmail: claimed.grant.owner_email, role: claimed.grant.role, waiting: ownerPublicKey !== null, code: await visitorCode(toB64(s, this.unlocked.publicKey)) };
    } finally {
      s.memzero(invite.key);
    }
  }

  setGrantState(id: string, state: 'active' | 'paused'): Promise<unknown> { return this.json(`/api/delegations/${encodeURIComponent(id)}/state`, 'POST', { state }); }

  /**
   * Ends a grant I gave without replacing the profile's key: for a profile about to be removed with everything in it, where a new key would protect nothing.
   * (`revoke` is the one for a profile that stays: the other person's key opened it, and must not any more.)
   */
  async endGrant(id: string): Promise<void> {
    await this.json(`/api/delegations/${encodeURIComponent(id)}/revoke`, 'POST');
  }

  /** Ends a grant I gave, and replaces the profile's key so what the other person's key opened stays closed from now on. */
  async revoke(id: string): Promise<void> {
    // Someone not confirmed is on no list, and has the key from the code: that it must be replaced is written down first, in case this stops half way (S-109).
    const g = (await this.delegations()).owned.find(x => x.id === id);
    if (g && !g.delegate_pin) await this.changeAccess(g.profile_id, access => ({ ...access, replace: true }));
    const { profile_id: profileId } = await this.json<{ profile_id: string }>(`/api/delegations/${encodeURIComponent(id)}/revoke`, 'POST');
    await this.rotateProfile(profileId, id);
  }

  /**
   * The people of this account whose key still has to be replaced (SECURITY.md S-109): someone left, or an access was ended and what follows was not finished.
   * Known from the sealed list, which the server cannot change: someone on it whom the server no longer lists, or the mark that it must be done.
   */
  async keysToReplace(): Promise<string[]> {
    const { owned } = await this.delegations();
    const due: string[] = [];
    for (const { id } of (await this.list(0)).objects.filter(o => o.kind === 'profile' && !o.deleted)) {
      const got = await this.fetchObject(id);
      await this.takeKey(id, await openProfileKey(this.unlocked, id, got.wrappedKey), got.wrappedKey);
      const access = await this.accessOf(id, got, owned);
      if (access.replace || Object.keys(access.keys).some(grant => !owned.some(g => g.id === grant))) due.push(id);
      // Written down where the list does not have them yet, so that one who leaves is noticed.
      else if (access.unsealed) await this.changeAccess(id, known => known);
    }
    return due;
  }

  /** Who is let in to a person, from their record; for a key made before the record said, also those whose confirmed keys the server holds sealed: a page from before lets someone in without writing it down. */
  private async accessOf(profileId: string, got: { body: Uint8Array; wrappedKey: string }, owned: Delegations['owned']): Promise<Access & { unsealed?: boolean }> {
    const key = this.keyOf(profileId);
    const record = JSON.parse(new TextDecoder().decode(await openProfileRecord(key, profileId, got.body))) as { access?: unknown };
    const held = await openAccess(this.unlocked.accountKey, profileId, await markOf(key), record.access);
    if (await listsAccess(this.unlocked, profileId, got.wrappedKey)) return held ?? { keys: {} };
    const s = await sodium();
    const keys: Access['keys'] = { ...held?.keys };
    let unsealed = false;
    for (const g of owned) {
      const pinned = g.profile_id === profileId && !keys[g.id] ? await this.verifiedKeyOf(g) : null;
      if (pinned) { keys[g.id] = toB64(s, pinned); unsealed = true; }
    }
    return { ...held, keys, ...(unsealed ? { unsealed } : {}) };
  }

  private async changeAccess(profileId: string, change: (access: Access) => Access): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      try {
        const got = await this.fetchObject(profileId);
        // The record may be under a key replaced by another of the account's devices since.
        await this.takeKey(profileId, await openProfileKey(this.unlocked, profileId, got.wrappedKey), got.wrappedKey);
        const key = this.sealingKeyOf(profileId);
        const record = JSON.parse(new TextDecoder().decode(await openProfileRecord(key, profileId, got.body))) as Record<string, unknown>;
        const { unsealed: _first, ...held } = await this.accessOf(profileId, got, (await this.delegations()).owned);
        const access = change(held);
        const next = { ...record, access: await sealAccess(this.unlocked.accountKey, profileId, await markOf(key), access) };
        await this.send(profileId, 'profile', profileId, await sealProfileRecord(key, profileId, new TextEncoder().encode(JSON.stringify(next))), got.wrappedKey, got.seq);
        return;
      } catch (err) { if (!(err instanceof ConflictError) || attempt >= 4) throw err; }
    }
  }

  /**
   * Promotion at eighteen (CR-FAM-02, SECURITY.md M-51): this account takes into its own vault a profile it was let into as the person it is
   * of. A new profile key is made under this account's key, every data key and the profile record are sealed under it, and it is sealed to
   * everyone else who had the profile, whose access then waits, paused, for the new owner's choice. One step at the server.
   */
  async promote(entry: { grant: Delegations['received'][number]; profileKey: Uint8Array }): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      try { return await this.promoteOnce(entry); } catch (err) { if (!(err instanceof ConflictError) || attempt >= 4) throw err; }
    }
  }

  private async promoteOnce({ grant, profileKey }: { grant: Delegations['received'][number]; profileKey: Uint8Array }): Promise<void> {
    const profileId = grant.profile_id;
    const view = VaultSession.delegated(this, grant.id, profileId, profileKey);
    const mine = (await view.list(0)).objects.filter(o => o.profile_id === profileId && !o.deleted);
    // The record is theirs now: no longer a child in someone's care, so it says so no more (the birth date stays).
    const { kind: _child, access: _theirs, ...own } = JSON.parse(new TextDecoder().decode(await openProfileRecord(profileKey, profileId, (await view.fetchObject(profileId)).body))) as Record<string, unknown>;
    const next = await newProfileKey(this.unlocked, profileId);
    const objects = await rewrapAll(profileKey, next.profileKey, mine);
    // The owner it came from is paused, holding the new key until let back in. The key it is sealed to is the one the code gave this account, not
    // the one the server lists; the box says it is from this account, which the old owner knows by the key it pinned for it (S-39, S-41).
    const ownerKey = grant.owner_pin ? await openPin(this.unlocked.accountKey, profileId, grant.owner_pin) : null;
    if (!ownerKey) throw new Error('the key of the owner of these records was not bound through the code, so the new one is not sealed to them');
    const formerWrappedKey = await sealGrantKey(this.unlocked, ownerKey, next.profileKey);
    const formerGrant = crypto.randomUUID();
    const access = await sealAccess(this.unlocked.accountKey, profileId, await markOf(next.profileKey), { keys: { [formerGrant]: toB64(await sodium(), ownerKey) } });
    const body = await sealProfileRecord(next.profileKey, profileId, new TextEncoder().encode(JSON.stringify({ ...own, access })));
    // Everyone else who looked after the person ends here: this account never met them and has no way to know their keys, so a key sealed to what
    // the server lists for them would be the server's to take. The new owner invites them again, and that carries each side's key through a code.
    const grants: Array<{ id: string; wrapped_key: string | null }> = grant.others.map(other => ({ id: other.id, wrapped_key: null }));
    const s = await sodium();
    await this.json(`/api/delegations/${encodeURIComponent(grant.id)}/promote`, 'POST', { profile_wrapped: next.wrapped, profile_body: toB64(s, body), objects, grants, former_wrapped_key: formerWrappedKey, former_grant_id: formerGrant });
    s.memzero(profileKey);
    this.profileKeys.set(profileId, next.profileKey);
    this.sealedKeys.set(profileId, next.wrapped);
    // A server from before names the old owner's access itself: the list takes that name, with the key confirmed here, or the next opening would end it. The records are taken over either way.
    const named = await this.delegations().then(d => d.owned.find(g => g.profile_id === profileId), () => undefined);
    if (named && named.id !== formerGrant) await this.changeAccess(profileId, () => ({ keys: { [named.id]: toB64(s, ownerKey) } })).catch(() => undefined);
  }

  /** Gives up an access I was given. */
  leave(id: string): Promise<unknown> { return this.json(`/api/delegations/${encodeURIComponent(id)}`, 'DELETE'); }

  /** The people let into my profiles whose own copy of the key is current, and the profiles let into me with their keys opened. */
  async openReceived(received: Delegations['received']): Promise<Array<{ grant: Delegations['received'][number]; profileKey: Uint8Array }>> {
    const out: Array<{ grant: Delegations['received'][number]; profileKey: Uint8Array }> = [];
    for (const grant of received) {
      if (grant.state !== 'active' || !grant.wrapped_key) continue;
      // A grant opens only from the owner's key as the code gave it, or from this account's own. One with no such pin is left shut, whether it
      // is from before or a server took the pin away, since the two look alike and an anonymous sealed box is what a server can make (S-39, S-41).
      const ownerKey = grant.owner_pin ? await openPin(this.unlocked.accountKey, grant.profile_id, grant.owner_pin) : null;
      if (!ownerKey) continue;
      const profileKey = await openGrantKey(this.unlocked, grant.wrapped_key, [ownerKey, this.unlocked.publicKey]);
      if (profileKey) out.push({ grant, profileKey });
    }
    return out;
  }

  /**
   * Replaces a profile's key (TR-CRY-07): a new key, every data key of the profile sealed under it, the profile record sealed again, and
   * the new key sealed to each person still let in; sent as one step. Content someone already read cannot be recalled, but what they hold
   * opens nothing stored from now on. The account's other sign-ins end at the server, so no device goes on writing under the old key.
   */
  async rotateProfile(profileId: string, without?: string): Promise<void> {
    // The account's own devices may write while this runs; a write that lands between the listing and the step makes the server answer that
    // the vault changed, and the whole step is done again with the new listing.
    for (let attempt = 1; ; attempt++) {
      try { return await this.rotateOnce(profileId, without); } catch (err) { if (!(err instanceof ConflictError) || attempt >= 4) throw err; }
    }
  }

  private async rotateOnce(profileId: string, without?: string): Promise<void> {
    const mine = (await this.list(0)).objects.filter(o => o.profile_id === profileId && !o.deleted);
    const got = await this.fetchObject(profileId);
    // The key as it is now: another of the account's devices may have replaced it since this one took it.
    await this.takeKey(profileId, await openProfileKey(this.unlocked, profileId, got.wrappedKey), got.wrappedKey);
    const old = this.sealingKeyOf(profileId);
    const record = JSON.parse(new TextDecoder().decode(await openProfileRecord(old, profileId, got.body))) as Record<string, unknown>;
    const next = await newProfileKey(this.unlocked, profileId);
    const objects = await rewrapAll(old, next.profileKey, mine);
    const s = await sodium();
    // Sealed to those this account confirmed and has not let out, by the keys on its own sealed list: the server's says only which of them to name (S-113).
    const { owned } = await this.delegations();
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
      grants.push({ id: g.id, wrapped_key: await sealGrantKey(this.unlocked, fromB64(s, key), next.profileKey) });
    }
    const access = await sealAccess(this.unlocked.accountKey, profileId, await markOf(next.profileKey), { keys: staying });
    const body = await sealProfileRecord(next.profileKey, profileId, new TextEncoder().encode(JSON.stringify({ ...record, access })));
    await this.json(`/api/vault/profiles/${encodeURIComponent(profileId)}/rotate`, 'POST', { profile_wrapped: next.wrapped, profile_body: toB64(s, body), objects, grants });
    s.memzero(old);
    await this.takeKey(profileId, next.profileKey, next.wrapped);
    // What this device kept of the profile's objects is sealed under keys that no longer open: read from the server again.
    for (const o of mine) void this.cache?.forget(o.id);
  }

  /**
   * The delegate's public key as this account has confirmed it (SECURITY.md S-39): the pin written when the owner checked the code the key makes
   * with the person. Null for a grant made before keys were bound, and for one whose code has not been confirmed yet.
   */
  private async verifiedKeyOf(g: Delegations['owned'][number]): Promise<Uint8Array | null> {
    return g.delegate_pin ? openPin(this.unlocked.accountKey, g.profile_id, g.delegate_pin) : null;
  }

  /** Whether a grant waits for this account to confirm the code its delegate's key makes: bound, paused, and not yet pinned. */
  static needsConfirmation(g: Pick<Delegations['owned'][number], 'state' | 'delegate_pin' | 'delegate_hello'>): boolean {
    return g.state === 'paused' && !g.delegate_pin && !!g.delegate_hello;
  }

  /** The delegate's key as the code carried it, read from what they sent under its key; null if it does not open. */
  private async helloKeyOf(g: Delegations['owned'][number]): Promise<Uint8Array | null> {
    if (!g.delegate_hello || !g.owner_blob) return null;
    const inviteKey = await inviteKeyFromBlob(this.unlocked.accountKey, g.owner_blob);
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
    const wrappedKey = await sealGrantKey(this.unlocked, key, this.sealingKeyOf(g.profile_id));
    // Pinned and started in one step, so the one let in is told once that their access started, not that it was resumed.
    await this.json(`/api/delegations/${encodeURIComponent(g.id)}/pin`, 'PUT', { pin: await sealPin(this.unlocked.accountKey, g.profile_id, key), wrapped_key: wrappedKey, activate: true });
  }

  /** Signing out: the keys are wiped from memory. */
  async close(): Promise<void> {
    if (this.owns) await lock(this.unlocked);
    for (const k of this.profileKeys.values()) (await sodium()).memzero(k);
    this.profileKeys.clear();
  }
}

