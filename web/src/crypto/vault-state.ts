import { deriveFromPassword, unlockWithMaster, type KdfParams, type VaultKeyPayload } from './keys.js';
import { checkKdfAnswer, KdfRefusedError, rememberKdf, rememberVault } from './kdf-trust.js';
import { VaultSession, fetchKdf, fetchKeys, type KeysResponse, type PasskeyUnlock } from './vault-client.js';
import { sodium } from './sodium.js';
import { OpenError } from './seal.js';
import { device, forgetDeviceObjectUrls, rememberedProfile, coreStep } from '../core/client';
import { classifyOpenFailure, type OpenFailure } from '../core/open-failure';

/**
 * What the page holds about the vault between steps: the address signed in with, the master key from the sign-in until the vault has
 * been opened with it, and the open vault. All of it is memory: a reload forgets it, and the next use asks for the password again.
 */
let email = '';
let pendingMaster: Uint8Array | null = null;
let session: VaultSession | null = null;
/** The password this page signed in with as typed, for an account with no vault yet: the one password that may be sent as typed again, since the server has it. */
let typed: string | null = null;
/** The sign-in value of the password just typed to open the records: it stands for typing it again in what opening them has to finish (S-109). Used once. */
let proven: string | null = null;
/** Why the core did not open after the sign-in handed it the key, when it was not the key (`open-failure.ts`); the unlock screen says it. */
let failure: OpenFailure | null = null;
/**
 * The key a failed attempt used, kept for Try again: the page uses `pendingMaster` for its own copy of the vault meanwhile and lets go of it
 * then, so without this the second attempt would have no key and fall back to asking for the password. Memory only, gone when the records open
 * or are locked.
 */
let retryMaster: Uint8Array | null = null;

/**
 * What the unlock screen asks the server for before the password is typed (the key derivation's parameters and the sealed keys), so that
 * after it only the derivation and the opening of the records are left. A failure here is not an error: the unlock asks again.
 */
let prefetched: { email: string; kdf: Promise<Awaited<ReturnType<typeof fetchKdf>> | null>; keys: Promise<KeysResponse | null> } | null = null;

/**
 * Zeroes a copy of a key this page holds once it is not needed. One handed to the worker was moved there and its buffer is detached here: there is
 * nothing to zero, and writing to it throws (it did, and the records did not open after a reload), so it is left alone. It needs nothing loaded, since
 * the page may never have loaded the library (the worker derives the key).
 */
export const wipe = (key: Uint8Array | null): void => { if (key && key.buffer.byteLength > 0) key.fill(0); };

/** The master key for a password, made in the core's worker where there is one (so the screen keeps moving), else here. */
export async function deriveKey(password: string, salt: string, params: KdfParams): Promise<{ masterKey: Uint8Array; authValue: string }> {
  try {
    return await device.derive(password, salt, params);
  } catch {
    // No worker (a test, a browser that refuses one): in the page, after a moment so what is on screen has been drawn.
    await new Promise(resolve => setTimeout(resolve, 0));
    return deriveFromPassword(password, salt, params);
  }
}

export const vaultState = {
  setEmail(address: string) {
    email = address.trim().toLowerCase();
  },
  email: () => email,
  stashMaster(masterKey: Uint8Array | null) {
    pendingMaster = masterKey;
  },
  session: () => session,
  takeProven(): string | null { const value = proven; proven = null; return value; },
  /** Called when a sign-in was accepted: the password, if it was sent as typed (an account with no vault yet), else null. */
  signedInAsTyped(password: string | null) { typed = password; },

  /**
   * Hands the master key a sign-in left to the core, which opens the vault in its own worker and loads the records. The page keeps its
   * own copy until `openStashed` has used it, for the settings that change keys.
   */
  async startDevice(): Promise<'open' | 'locked'> {
    if (device.isOpen()) return 'open';
    const held = pendingMaster ?? retryMaster;
    if (!held) return 'locked';
    // A copy of its own, taken now: `openStashed` zeroes `pendingMaster` once the page's copy of the vault is open, which can be while this waits,
    // and Try again was then given a key of zeros (the app check: "Try again opens the records once the server answers").
    const master = held.slice();
    try {
      await device.unlock(master.slice(), undefined, rememberedProfile(email));
    } catch (err) {
      // A key that does not open asks for the password again; anything else is not the password's doing, and the screen says so.
      const found = classifyOpenFailure(err, coreStep());
      failure = found.kind === 'key' ? null : found;
      if (retryMaster !== master) wipe(retryMaster);
      retryMaster = failure ? master : null;
      if (!failure) wipe(master);
      console.error('could not open the records', err);
      throw err;
    }
    failure = null;
    wipe(master);
    wipe(retryMaster);
    retryMaster = null;
    return 'open';
  },
  openFailure: (): OpenFailure | null => failure,
  forgetOpenFailure() { failure = null; },

  /** Opens the vault with the master key a sign-in left, if there is one. Returns what happened. */
  async openStashed(): Promise<'open' | 'locked' | 'no_vault'> {
    if (session) return 'open';
    if (!pendingMaster) return 'locked';
    try {
      session = await VaultSession.open(pendingMaster);
      wipe(pendingMaster);
      pendingMaster = null;
      return 'open';
    } catch (err) {
      if ((err as { code?: string }).code === 'no_vault') return 'no_vault';
      throw err;
    }
  },

  /**
   * Called when the unlock screen appears: starts what does not need the password. The core's worker loads (it is 7 MB), the cryptography
   * library starts, and the server is asked for the derivation's parameters and the sealed keys, all while the person types.
   */
  prefetch() {
    device.warm();
    void sodium().catch(() => undefined);
    if (!email || prefetched?.email === email) return;
    prefetched = {
      email,
      kdf: fetchKdf(email).catch(() => null),
      keys: fetchKeys().catch(() => null),
    };
  },

  /** Opens it with a password typed now (a reload, or a change of password). Throws `OpenError` if the password is wrong. */
  async unlock(password: string): Promise<VaultSession> {
    const t0 = performance.now();
    const ahead = prefetched?.email === email ? prefetched : null;
    prefetched = null; // used once: a second unlock asks the server again
    const kdf = (await ahead?.kdf) ?? (await fetchKdf(email));
    if (!kdf.vault) throw new Error('this account has no vault yet');
    const t1 = performance.now();
    const { masterKey, authValue } = await deriveKey(password, kdf.salt, kdf.params);
    const t2 = performance.now();
    // Always opened from the key just made: that is what proves the password, even when a session is already held. Both copies are wiped at the end,
    // the one handed to the worker being empty here by then.
    const forDevice = masterKey.slice();
    let t3: number;
    try {
      let keys = (await ahead?.keys) ?? (await fetchKeys());
      let opened: VaultSession;
      try {
        opened = await VaultSession.open(masterKey, undefined, keys);
      } catch (err) {
        if (!(err instanceof OpenError) || !ahead) throw err;
        // The keys fetched ahead were changed since (a password changed on another device): the fresh ones decide.
        keys = await fetchKeys();
        opened = await VaultSession.open(masterKey, undefined, keys);
      }
      t3 = performance.now();
      await session?.close();
      session = opened;
      proven = authValue;
      rememberKdf(email, kdf);
      if (!device.isOpen()) await device.unlock(forDevice, keys, rememberedProfile(email));
    } finally {
      wipe(masterKey);
      wipe(forDevice);
    }
    // Where the time went, for whoever is finding out why opening is slow: milliseconds, never a key or a record.
    console.debug('[unlock]', { prefetched: !!ahead, kdfMs: Math.round(t1 - t0), deriveMs: Math.round(t2 - t1), keysMs: Math.round(t3 - t2), openMs: Math.round(performance.now() - t3), totalMs: Math.round(performance.now() - t0) });
    return session!;
  },

  /** Opens it with a passkey's PRF output (a sign-in with a passkey that opens the vault). Throws `OpenError` if the sealed key does not open. */
  async unlockWithPasskey(unlock: PasskeyUnlock): Promise<VaultSession> {
    const prf = unlock.prf.slice();
    let opened: VaultSession;
    try { opened = await VaultSession.openWithPasskey({ ...unlock, prf }); } finally { wipe(prf); }
    await session?.close();
    session = opened;
    rememberVault(email);
    prefetched = null; // fetched for a password that was not typed; by the time one is, they may be old (S-108)
    if (!device.isOpen()) await device.unlockWithPasskey({ credentialId: unlock.credentialId, wrapped: unlock.wrapped, prf: unlock.prf.slice() }, rememberedProfile(email));
    return session;
  },

  adopt(next: VaultSession) {
    session = next;
    pendingMaster = null;
    typed = null;
    prefetched = null;
  },

  /** Throws `UnsavedChangesError` if changes are not in the vault yet, and then nothing is lost or closed; `force` is the person's choice. */
  async lock(force = false) {
    await device.lock(force);
    forgetDeviceObjectUrls();
    await session?.close();
    session = null;
    wipe(pendingMaster);
    pendingMaster = null;
    wipe(retryMaster);
    retryMaster = null;
    failure = null;
    typed = null;
    proven = null;
  },
};

/**
 * What to send when the password is asked for again: the value derived from it, never the password (SECURITY.md S-103). With the records open, how it is
 * derived is not the server's word: the keys that go with it must open with what was derived, or nothing is sent. The address is not the person's word here
 * (after a reload the server names it), so an answer that the account has no vault is believed only for the password this page already signed in with as typed.
 */
export async function credentialFor(password: string): Promise<string> {
  if (session) {
    const held = await provenBy(password, session.keys);
    // The password may have been changed in another tab since these keys were fetched.
    const value = held ?? (await provenBy(password, await fetchKeys()));
    if (!value) throw new Error('That is not your password.');
    return value;
  }
  const kdf = await fetchKdf(email);
  if (kdf.vault) return (await deriveKey(password, kdf.salt, kdf.params)).authValue;
  if (typed === null) throw new KdfRefusedError('it says this account has no vault, and this page did not sign in to it that way');
  if (typed !== password) throw new Error('That is not your password.');
  return password;
}

/** The sign-in value, if the key made with it opens these keys; null for another password, or keys that are not this account's. */
async function provenBy(password: string, keys: VaultKeyPayload): Promise<string | null> {
  checkKdfAnswer('', { vault: true, salt: keys.kdf_salt, params: keys.kdf_params });
  const { masterKey, authValue } = await deriveKey(password, keys.kdf_salt, keys.kdf_params);
  try { await unlockWithMaster(masterKey, keys); return authValue; } catch (err) { if (err instanceof OpenError) return null; throw err; } finally { wipe(masterKey); }
}

export { OpenError };
