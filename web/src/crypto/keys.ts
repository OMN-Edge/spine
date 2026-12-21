import { fromB64, sodium, sodiumNow, toB64, type Sodium } from './sodium.js';
import { open, openWith, randomKey, seal } from './seal.js';

/**
 * The key hierarchy (docs/key-hierarchy.md, docs/crypto-design.md), all of it on the device.
 *
 *   password ──Argon2id(salt)──▶ root ──▶ master key        (never leaves the device)
 *                                    └──▶ authentication value (what the server gets, and hashes again)
 *   account key (random) ── sealed under the master key, and again under the recovery key
 *   account key pair (X25519) ── the private half sealed under the account key
 *   profile key (random, one per profile) ── sealed under the account key
 *   data key (random, one per object) ── sealed under the profile key
 *
 * The server stores the sealed forms and the public key. It cannot go from the authentication value to the master key: they are
 * separate subkeys of the root, and the root is not sent.
 */
export interface KdfParams {
  alg: 'argon2id13';
  ops: number;
  /** Memory in KiB. */
  memKiB: number;
}

/** 64 MiB and 3 passes: well above the OWASP minimum (19 MiB, 2) and still about a second on a phone. */
export const DEFAULT_KDF: KdfParams = { alg: 'argon2id13', ops: 3, memKiB: 65536 };

/** What is sent to the server and comes back from it. Every field is sealed or public. */
export interface VaultKeyPayload {
  kdf_salt: string;
  kdf_params: KdfParams;
  wrapped_by_master: string;
  wrapped_by_recovery: string;
  public_key: string;
  wrapped_private_key: string;
  /** The lock a reset must be signed for (`resetProof`): the public half of a key made from the account key. Absent on a vault from before it. */
  reset_verifier?: string;
}

/** What an unlocked device holds in memory. Never stored, never sent. */
export interface UnlockedKeys {
  accountKey: Uint8Array;
  publicKey: Uint8Array;
  privateKey: Uint8Array;
}

const CTX = {
  byMaster: 'spine/v1/account-key/master',
  byRecovery: 'spine/v1/account-key/recovery',
  byPasskey: (credentialId: string) => `spine/v1/account-key/passkey/${credentialId}`,
  privateKey: 'spine/v1/account-private-key',
  profileKey: (profileId: string) => `spine/v1/profile-key/${profileId}`,
  // The same, of a person whose record lists who is let in (`openAccess`): only the account can say so, and a server has no other sealed copy of that key (S-113).
  listedKey: (profileId: string) => `spine/v2/profile-key/${profileId}`,
  dataKey: (objectId: string) => `spine/v1/data-key/${objectId}`,
};

/** The same password typed on any device or keyboard layout gives the same bytes. */
const passwordBytes = (s: { from_string(t: string): Uint8Array }, password: string) => s.from_string(password.normalize('NFKC'));

export async function deriveFromPassword(password: string, salt: string, params: KdfParams): Promise<{ masterKey: Uint8Array; authValue: string }> {
  const s = await sodium();
  const root = s.crypto_pwhash(32, passwordBytes(s, password), fromB64(s, salt), params.ops, params.memKiB * 1024, s.crypto_pwhash_ALG_ARGON2ID13);
  const masterKey = s.crypto_kdf_derive_from_key(32, 1, 'spinemst', root);
  const authValue = toB64(s, s.crypto_kdf_derive_from_key(32, 2, 'spineaut', root));
  s.memzero(root);
  return { masterKey, authValue };
}

/**
 * A password's side of the keys: a new salt, the master key made from the password with it, and the account key sealed under that master key, which is
 * wiped whatever happens. Made the same way for a new account, a new password, and a reset with the kit.
 */
async function sealUnderPassword(accountKey: Uint8Array, password: string, params: KdfParams): Promise<{ authValue: string; keys: Pick<VaultKeyPayload, 'kdf_salt' | 'kdf_params' | 'wrapped_by_master'> }> {
  const s = await sodium();
  const salt = toB64(s, s.randombytes_buf(16));
  const { masterKey, authValue } = await deriveFromPassword(password, salt, params);
  try {
    return { authValue, keys: { kdf_salt: salt, kdf_params: params, wrapped_by_master: toB64(s, await seal(masterKey, accountKey, CTX.byMaster)) } };
  } finally {
    s.memzero(masterKey);
  }
}

export interface NewAccount {
  /** Sent as the credential. */
  authValue: string;
  keys: VaultKeyPayload;
  /** Shown once as the recovery kit; the device keeps nothing of it. */
  recoveryKey: Uint8Array;
  unlocked: UnlockedKeys;
}

export async function createAccountKeys(password: string, params: KdfParams = DEFAULT_KDF): Promise<NewAccount> {
  const s = await sodium();
  const accountKey = await randomKey();
  const { authValue, keys: byPassword } = await sealUnderPassword(accountKey, password, params);
  const recoveryKey = s.randombytes_buf(32);
  const pair = s.crypto_box_keypair();
  const keys: VaultKeyPayload = {
    ...byPassword,
    wrapped_by_recovery: toB64(s, await seal(recoveryKey, accountKey, CTX.byRecovery)),
    public_key: toB64(s, pair.publicKey),
    wrapped_private_key: toB64(s, await seal(accountKey, pair.privateKey, CTX.privateKey)),
    reset_verifier: await resetVerifierOf(accountKey),
  };
  return { authValue, keys, recoveryKey, unlocked: { accountKey, publicKey: pair.publicKey, privateKey: pair.privateKey } };
}

async function unlockWith(key: Uint8Array, context: string, wrapped: string, payload: Pick<VaultKeyPayload, 'wrapped_private_key'>): Promise<UnlockedKeys> {
  const s = await sodium();
  const accountKey = await open(key, fromB64(s, wrapped), context);
  const privateKey = await open(accountKey, fromB64(s, payload.wrapped_private_key), CTX.privateKey);
  // The public key is made from the private one and not taken from the server's copy, which could be a key of its own: every key this device
  // seals to itself, or shows another as its own, is then the one its private half opens (SECURITY.md S-39).
  return { accountKey, publicKey: s.crypto_scalarmult_base(privateKey), privateKey };
}

/** Throws `OpenError` for a wrong master key (that is, a wrong password). */
export const unlockWithMaster = (masterKey: Uint8Array, payload: VaultKeyPayload) => unlockWith(masterKey, CTX.byMaster, payload.wrapped_by_master, payload);

/** Throws `OpenError` for a wrong recovery key. */
export const unlockWithRecovery = (recoveryKey: Uint8Array, payload: Pick<VaultKeyPayload, 'wrapped_by_recovery' | 'wrapped_private_key' | 'public_key'>) =>
  unlockWith(recoveryKey, CTX.byRecovery, payload.wrapped_by_recovery, payload);

/**
 * A passkey that opens the vault: its PRF output (32 bytes the authenticator derives from a fixed input and never shows anyone else) makes
 * a key on the device, and the account key is sealed under it. The server keeps the sealed form on the passkey's row and cannot open it:
 * it never sees the PRF output. The account key does not change with the password, so this stays valid through a change of password.
 */
async function keyFromPrf(prf: Uint8Array): Promise<Uint8Array> {
  const s = await sodium();
  if (prf.length !== 32) throw new Error('the passkey gave an unexpected value');
  return s.crypto_kdf_derive_from_key(32, 1, 'spineprf', prf);
}

export async function wrapForPasskey(unlocked: UnlockedKeys, prf: Uint8Array, credentialId: string): Promise<string> {
  const s = await sodium();
  const key = await keyFromPrf(prf);
  try {
    return toB64(s, await seal(key, unlocked.accountKey, CTX.byPasskey(credentialId)));
  } finally {
    s.memzero(key);
  }
}

/** Throws `OpenError` for another passkey's output, a key sealed for another credential, or changed bytes. */
export async function unlockWithPasskey(prf: Uint8Array, credentialId: string, wrapped: string, payload: VaultKeyPayload): Promise<UnlockedKeys> {
  const s = await sodium();
  const key = await keyFromPrf(prf);
  try {
    return await unlockWith(key, CTX.byPasskey(credentialId), wrapped, payload);
  } finally {
    s.memzero(key);
  }
}

/** A new master password over the same account key: a new salt, a new master key, the recovery wrapping as it was. */
export async function rewrapForPassword(unlocked: UnlockedKeys, current: VaultKeyPayload, newPassword: string, params: KdfParams = DEFAULT_KDF): Promise<{ authValue: string; keys: VaultKeyPayload }> {
  const { authValue, keys } = await sealUnderPassword(unlocked.accountKey, newPassword, params);
  return { authValue, keys: { ...current, ...keys } };
}

/** A new recovery kit: the account key sealed under a new recovery key, the old kit useless from then on. */
export async function newRecoveryKit(unlocked: UnlockedKeys, current: VaultKeyPayload): Promise<{ recoveryKey: Uint8Array; keys: VaultKeyPayload }> {
  const s = await sodium();
  const recoveryKey = s.randombytes_buf(32);
  return { recoveryKey, keys: { ...current, wrapped_by_recovery: toB64(s, await seal(recoveryKey, unlocked.accountKey, CTX.byRecovery)) } };
}

/**
 * What a reset must be signed for (SECURITY.md S-38). The email link proves the mailbox; the server cannot tell whether the recovery kit was
 * used, because everything the kit opens is sealed. So the device makes an Ed25519 key from the account key, which the kit and the password
 * both open, and the server keeps only its public half. A reset that replaces the keys carries a signature for it, over the link and the new
 * keys, which only a device that opened the account key can make. Nothing is stored on a device for this: it is made again whenever the account
 * key is open, so a lost device costs nothing and the kit on paper is enough.
 */
async function resetKeyPair(accountKey: Uint8Array) {
  const s = await sodium();
  const seed = s.crypto_kdf_derive_from_key(32, 3, 'spinersv', accountKey);
  try {
    return s.crypto_sign_seed_keypair(seed);
  } finally {
    s.memzero(seed);
  }
}

export async function resetVerifierOf(accountKey: Uint8Array): Promise<string> {
  const s = await sodium();
  return toB64(s, (await resetKeyPair(accountKey)).publicKey);
}

/** The bytes that are signed: the link, the credential and every field of the new keys, so none can be swapped on the way. The server builds the same (`reset-proof.ts`). */
export const resetMessage = (token: string, authValue: string, k: VaultKeyPayload): string =>
  ['spine/v1/reset', token, authValue, k.kdf_salt, k.kdf_params.ops, k.kdf_params.memKiB, k.wrapped_by_master, k.wrapped_by_recovery, k.public_key, k.wrapped_private_key].join('\n');

export async function resetProof(accountKey: Uint8Array, token: string, authValue: string, keys: VaultKeyPayload): Promise<string> {
  const s = await sodium();
  const pair = await resetKeyPair(accountKey);
  try {
    return toB64(s, s.crypto_sign_detached(s.from_string(resetMessage(token, authValue, keys)), pair.privateKey));
  } finally {
    s.memzero(pair.privateKey);
  }
}

/** A reset by the recovery kit: unlock with it, then wrap the same account key under a master key made from the new password. */
export async function resetWithRecovery(
  recoveryKey: Uint8Array,
  stored: Pick<VaultKeyPayload, 'wrapped_by_recovery' | 'wrapped_private_key' | 'public_key'>,
  newPassword: string,
  params: KdfParams = DEFAULT_KDF,
): Promise<{ authValue: string; keys: VaultKeyPayload; unlocked: UnlockedKeys }> {
  const unlocked = await unlockWithRecovery(recoveryKey, stored);
  const { authValue, keys: byPassword } = await sealUnderPassword(unlocked.accountKey, newPassword, params);
  const keys: VaultKeyPayload = {
    ...byPassword,
    wrapped_by_recovery: stored.wrapped_by_recovery,
    public_key: stored.public_key,
    wrapped_private_key: stored.wrapped_private_key,
  };
  return { authValue, keys, unlocked };
}

/** A profile's key, sealed under the account key. */
export async function newProfileKey(unlocked: UnlockedKeys, profileId: string): Promise<{ profileKey: Uint8Array; wrapped: string }> {
  const s = await sodium();
  const profileKey = await randomKey();
  return { profileKey, wrapped: toB64(s, await seal(unlocked.accountKey, profileKey, CTX.listedKey(profileId))) };
}

export async function openProfileKey(unlocked: UnlockedKeys, profileId: string, wrapped: string): Promise<Uint8Array> {
  const s = await sodium();
  const bytes = fromB64(s, wrapped);
  try { return await open(unlocked.accountKey, bytes, CTX.listedKey(profileId)); } catch { return open(unlocked.accountKey, bytes, CTX.profileKey(profileId)); }
}

/** Whether a profile's key was made since the record lists who is let in: without the list, nobody is. */
export async function listsAccess(unlocked: UnlockedKeys, profileId: string, wrapped: string): Promise<boolean> {
  const s = await sodium();
  try { s.memzero(await open(unlocked.accountKey, fromB64(s, wrapped), CTX.listedKey(profileId))); return true; } catch { return false; }
}

/**
 * Replacing a profile's key (SECURITY.md **M-49**, TR-CRY-07): one object's data key, sealed again under the new profile key. The data key is
 * the same, so the object's body is untouched; what changes is which profile key opens it.
 */
export async function rewrapObjectKey(oldProfileKey: Uint8Array, newProfileKey: Uint8Array, objectId: string, wrappedKey: string): Promise<string> {
  const s = await sodium();
  const dataKey = await open(oldProfileKey, fromB64(s, wrappedKey), CTX.dataKey(objectId));
  try {
    return toB64(s, await seal(newProfileKey, dataKey, CTX.dataKey(objectId)));
  } finally {
    s.memzero(dataKey);
  }
}

/** A sealed object: the bytes to upload and the data key that opens them, sealed under the profile key. */
export interface SealedObject {
  body: Uint8Array;
  wrappedKey: string;
}

const objectContext = (kind: string, id: string) => `spine/v1/object/${kind}/${id}`;

export async function sealObject(profileKey: Uint8Array, kind: string, id: string, plaintext: Uint8Array): Promise<SealedObject> {
  const s = await sodium();
  const dataKey = await randomKey();
  const body = await seal(dataKey, plaintext, objectContext(kind, id));
  const wrappedKey = toB64(s, await seal(profileKey, dataKey, CTX.dataKey(id)));
  s.memzero(dataKey);
  return { body, wrappedKey };
}

/** Opens an object with the library given: one body for `openObject` and `openObjectNow`, which differ only in how they come by it. */
function openObjectWith(s: Sodium, profileKey: Uint8Array, kind: string, id: string, body: Uint8Array, wrappedKey: string): Uint8Array {
  const dataKey = openWith(s, profileKey, fromB64(s, wrappedKey), CTX.dataKey(id));
  try {
    return openWith(s, dataKey, body, objectContext(kind, id));
  } finally {
    s.memzero(dataKey);
  }
}

export async function openObject(profileKey: Uint8Array, kind: string, id: string, body: Uint8Array, wrappedKey: string): Promise<Uint8Array> {
  return openObjectWith(await sodium(), profileKey, kind, id, body, wrappedKey);
}

/** `openObject` for a caller that cannot wait (the core's file system answers a read at once); libsodium must already be loaded. */
export function openObjectNow(profileKey: Uint8Array, kind: string, id: string, body: Uint8Array, wrappedKey: string): Uint8Array {
  return openObjectWith(sodiumNow(), profileKey, kind, id, body, wrappedKey);
}

/**
 * One object's own data key, opened from its wrapped key with the profile key, base64url. A link hands it to its reader for a page image the vault
 * already holds, so the page is not sealed and sent again for every link (SECURITY.md S-160): it opens that object and no other, since every object
 * is sealed under a key of its own, made for it alone, and a new one each time it is written.
 */
export async function objectDataKey(profileKey: Uint8Array, id: string, wrappedKey: string): Promise<string> {
  const s = await sodium();
  const dataKey = openWith(s, profileKey, fromB64(s, wrappedKey), CTX.dataKey(id));
  try { return toB64(s, dataKey); } finally { s.memzero(dataKey); }
}

/** A link's reader: opens a vault object with its data key (`objectDataKey`), bound to the object's kind and id. libsodium must already be loaded. */
export function openObjectWithDataKeyNow(dataKeyB64: string, kind: string, id: string, body: Uint8Array): Uint8Array {
  const s = sodiumNow();
  const dataKey = fromB64(s, dataKeyB64);
  try { return openWith(s, dataKey, body, objectContext(kind, id)); } finally { s.memzero(dataKey); }
}

/** Forget the keys held in memory (signing out). */
export async function lock(unlocked: UnlockedKeys): Promise<void> {
  const s = await sodium();
  s.memzero(unlocked.accountKey);
  s.memzero(unlocked.privateKey);
}

/**
 * A profile is itself an object (kind `profile`, id the profile's own id): its body is sealed under the profile key directly, and the
 * key sealed under the account key travels as the object's wrapped key. A device that has the account key finds every profile this way.
 */
export const sealProfileRecord = (profileKey: Uint8Array, profileId: string, plaintext: Uint8Array) => seal(profileKey, plaintext, objectContext('profile', profileId));
export const openProfileRecord = (profileKey: Uint8Array, profileId: string, body: Uint8Array) => open(profileKey, body, objectContext('profile', profileId));

/** A profile's record opened and read as what it is, an object of fields (what else it holds is kept as it is); anything else is refused, not taken for one. */
export async function readProfileJson(profileKey: Uint8Array, profileId: string, body: Uint8Array): Promise<Record<string, unknown>> {
  const record: unknown = JSON.parse(new TextDecoder().decode(await openProfileRecord(profileKey, profileId, body)));
  if (!record || typeof record !== 'object' || Array.isArray(record)) throw new Error('a profile record that is not one');
  return record as Record<string, unknown>;
}

/** A profile's record sealed as JSON under its key. */
export const sealProfileJson = (profileKey: Uint8Array, profileId: string, record: Record<string, unknown>) => sealProfileRecord(profileKey, profileId, new TextEncoder().encode(JSON.stringify(record)));

/** A mark of a profile's key: the same on every device that has it, different once it is replaced, and nothing of the key itself. */
export async function keyMarkOf(key: Uint8Array): Promise<string> {
  const s = await sodium();
  return toB64(s, s.crypto_generichash(16, s.from_string('spine/v1/profile-key-mark'), key));
}

/** A random id for an object or a profile: 16 bytes, 22 characters. */
export async function newId(): Promise<string> {
  const s = await sodium();
  return toB64(s, s.randombytes_buf(16));
}
