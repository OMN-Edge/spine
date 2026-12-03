import { sodium, toB64, fromB64 } from './sodium.js';
import { open, randomKey, seal } from './seal.js';
import type { UnlockedKeys } from './keys.js';

/**
 * A conversation with support, sealed on the devices that write and read it (SECURITY.md M-58, docs/crypto-design.md "Support").
 *
 *   support key pair (X25519) ── made on an administrator's device; the public half is the server's to hand out, the private half is sealed under
 *                                each holder's account key, and given from one holder to the next in an authenticated box after both compared a code
 *   request key (random, one per request) ── sealed under the person's account key (their other devices read it), and in a sealed box to the
 *                                support key (the desk reads it)
 *   each message ── sealed under the request key, with the request, the author and the kind in the context, so the server cannot move a message
 *                   to another request or make a person's message look like support's
 *
 * The server holds sealed bytes, who wrote and when. What it can do and this cannot stop: give a person its own public key in place of the support
 * key (the key's code under the conversation, and on the desk of whoever answers, is what they can compare), and make up a request as a person (the desk cannot tell
 * one a server wrote, since the support key's public half is public); it cannot read or change what was said.
 */
export interface SupportKeyPair { id: string; publicKey: Uint8Array; privateKey: Uint8Array }
export type Author = 'person' | 'support';
export type Kind = 'text' | 'records_ask' | 'records_grant' | 'records_stop' | 'records_open';

const keyContext = (keyId: string) => `spine/v1/support/key/${keyId}`;
const requestKeyContext = (requestId: string) => `spine/v1/support/request-key/${requestId}`;
const contextContext = (requestId: string) => `spine/v1/support/context/${requestId}`;
const messageContext = (requestId: string, author: Author, kind: Kind) => `spine/v1/support/message/${requestId}/${author}/${kind}`;

/** A new support key: the public half for the server, the private half sealed under the maker's account key. */
export async function makeSupportKey(unlocked: UnlockedKeys): Promise<{ pair: SupportKeyPair; publicKey: string; sealed: string }> {
  const s = await sodium();
  const id = toB64(s, s.randombytes_buf(16));
  const k = s.crypto_box_keypair();
  return { pair: { id, publicKey: k.publicKey, privateKey: k.privateKey }, publicKey: toB64(s, k.publicKey), sealed: toB64(s, await seal(unlocked.accountKey, k.privateKey, keyContext(id))) };
}

/** The private half as a holder keeps it, sealed under their own account key. */
export async function sealSupportKey(unlocked: UnlockedKeys, pair: SupportKeyPair): Promise<string> {
  const s = await sodium();
  return toB64(s, await seal(unlocked.accountKey, pair.privateKey, keyContext(pair.id)));
}

/** The key pair from what this holder keeps; null if it does not open under this account's key. */
export async function openSupportKey(unlocked: UnlockedKeys, keyId: string, publicKey: string, sealed: string): Promise<SupportKeyPair | null> {
  const s = await sodium();
  try {
    const privateKey = await open(unlocked.accountKey, fromB64(s, sealed), keyContext(keyId));
    const pub = fromB64(s, publicKey);
    // The public half the server gave must be the private half's: a server that swapped it would have requests sealed to a key it holds.
    if (toB64(s, s.crypto_scalarmult_base(privateKey)) !== toB64(s, pub)) return null;
    return { id: keyId, publicKey: pub, privateKey };
  } catch { return null; }
}

/** The private half for another person who answers, in a box from the giver's key pair to theirs, made after both read the same code. */
export async function giveSupportKey(giver: UnlockedKeys, pair: SupportKeyPair, receiverPublicKey: string): Promise<string> {
  const s = await sodium();
  const nonce = s.randombytes_buf(s.crypto_box_NONCEBYTES);
  const boxed = s.crypto_box_easy(pair.privateKey, nonce, fromB64(s, receiverPublicKey), giver.privateKey);
  const out = new Uint8Array(nonce.length + boxed.length);
  out.set(nonce, 0);
  out.set(boxed, nonce.length);
  return toB64(s, out);
}

/** What the receiver does with the box: opens it with the giver's public key and checks it is the support key's private half. */
export async function receiveSupportKey(unlocked: UnlockedKeys, keyId: string, publicKey: string, boxed: string, giverPublicKey: string): Promise<SupportKeyPair | null> {
  const s = await sodium();
  try {
    const bytes = fromB64(s, boxed);
    const privateKey = s.crypto_box_open_easy(bytes.slice(s.crypto_box_NONCEBYTES), bytes.slice(0, s.crypto_box_NONCEBYTES), fromB64(s, giverPublicKey), unlocked.privateKey);
    const pub = fromB64(s, publicKey);
    if (toB64(s, s.crypto_scalarmult_base(privateKey)) !== toB64(s, pub)) return null;
    return { id: keyId, publicKey: pub, privateKey };
  } catch { return null; }
}

/** A public key this device holds, as text: what a code is made from and what is told to another device, never the server's copy of it (SECURITY.md S-117). */
export const keyText = async (publicKey: Uint8Array): Promise<string> => toB64(await sodium(), publicKey);

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
/**
 * Eight characters made from a public key, read aloud or compared on two screens: the support key's (under a conversation, and on the desk), and a
 * person's account key when the key is given to them (both screens show the code of the key the receiver holds). Like a share visitor's code (S-40).
 */
export async function keyCode(publicKey: string, what: 'support' | 'person'): Promise<string> {
  const bytes = new TextEncoder().encode(`spine/v1/support/${what}-code:${publicKey}`);
  const hash = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes));
  let code = '';
  for (let i = 0; i < 8; i++) code += ALPHABET[hash[i]! & 31];
  return `${code.slice(0, 4)} ${code.slice(4)}`;
}

export interface NewRequest { id: string; key_id: string; wrapped_user: string; wrapped_support: string; context: string; body: string; requestKey: Uint8Array }

/** A request: its key, sealed for the person and for the desk, what came with it, and the first message. */
export async function newRequest(unlocked: UnlockedKeys, support: { id: string; public_key: string }, text: string, context: unknown): Promise<NewRequest> {
  const s = await sodium();
  const id = toB64(s, s.randombytes_buf(16));
  const requestKey = await randomKey();
  return {
    id, key_id: support.id, requestKey,
    wrapped_user: toB64(s, await seal(unlocked.accountKey, requestKey, requestKeyContext(id))),
    wrapped_support: toB64(s, s.crypto_box_seal(requestKey, fromB64(s, support.public_key))),
    context: toB64(s, await seal(requestKey, s.from_string(JSON.stringify(context)), contextContext(id))),
    body: await sealMessage(requestKey, id, 'person', 'text', { text }),
  };
}

/** The request's key on the person's devices. */
export async function requestKeyForPerson(unlocked: UnlockedKeys, requestId: string, wrappedUser: string): Promise<Uint8Array | null> {
  const s = await sodium();
  try { return await open(unlocked.accountKey, fromB64(s, wrappedUser), requestKeyContext(requestId)); } catch { return null; }
}

/** The request's key on the desk. */
export async function requestKeyForSupport(pair: SupportKeyPair, wrappedSupport: string): Promise<Uint8Array | null> {
  const s = await sodium();
  try { return s.crypto_box_seal_open(fromB64(s, wrappedSupport), pair.publicKey, pair.privateKey); } catch { return null; }
}

export async function sealMessage(requestKey: Uint8Array, requestId: string, author: Author, kind: Kind, payload: Record<string, unknown>): Promise<string> {
  const s = await sodium();
  return toB64(s, await seal(requestKey, s.from_string(JSON.stringify(payload)), messageContext(requestId, author, kind)));
}

/** A message's payload, or null if it does not open as a message of this request, author and kind. */
export async function openMessage<T = { text?: string }>(requestKey: Uint8Array, requestId: string, author: Author, kind: Kind, body: string): Promise<T | null> {
  const s = await sodium();
  try { return JSON.parse(s.to_string(await open(requestKey, fromB64(s, body), messageContext(requestId, author, kind)))) as T; } catch { return null; }
}

export async function openContext<T = Record<string, unknown>>(requestKey: Uint8Array, requestId: string, context: string): Promise<T | null> {
  const s = await sodium();
  try { return JSON.parse(s.to_string(await open(requestKey, fromB64(s, context), contextContext(requestId)))) as T; } catch { return null; }
}

/**
 * Records opened to the one who answers (T-174): the share's key, in a sealed box to the account key of the one who asked, whose public half came inside
 * their sealed message, so the server could not put its own in its place. Only that person opens it; another holder of the support key does not.
 */
export async function sealForAnswerer(shareKey: string, answererPublicKey: string): Promise<string> {
  const s = await sodium();
  return toB64(s, s.crypto_box_seal(s.from_string(shareKey), fromB64(s, answererPublicKey)));
}

export async function openForAnswerer(unlocked: UnlockedKeys, boxed: string): Promise<string | null> {
  const s = await sodium();
  try { return s.to_string(s.crypto_box_seal_open(fromB64(s, boxed), unlocked.publicKey, unlocked.privateKey)); } catch { return null; }
}
