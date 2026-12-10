import { sodium, toB64, fromB64 } from './sodium.js';
import { open, seal } from './seal.js';
import { openPin, sealPin } from './delegation.js';
import type { UnlockedKeys } from './keys.js';

/**
 * A clinic's app a patient allowed to send them visits (docs/integrations.md, SECURITY.md **M-60**, **M-61**), on the patient's device. When they
 * allow it, the device makes an inbox: an X25519 key pair (the private half sealed under the account key, so every device of the account opens it)
 * and a random token. The server's address, the inbox's id, its public key and the token go to the app sealed with what else they ticked (`apps.ts`).
 *
 * A delivery is a sealed box to the inbox's key (`crypto_box_seal`) holding an envelope signed with the clinic's Ed25519 key
 * (`crypto_sign_detached` over the envelope's JSON as sent). Anyone could make a sealed box, so the signature is what says who sent it: the
 * device pins the app's registered signing key when the person allows it (or, for an inbox with no pin, the first delivery's), under the account key,
 * and opens nothing signed with another one after. A reply
 * (a link for the visit, or no) is a box from the inbox's private key to the clinic's box key (`crypto_box_easy`), so the clinic knows it came from
 * the inbox it scanned. The wire format is the guide's; `inbox.test.ts` plays the clinic from it.
 */

const keyContext = (inboxId: string) => `spine/v1/inbox/${inboxId}/key`;
const pinContext = (inboxId: string) => `inbox:${inboxId}`;

/** What a clinic's app is told of the inbox made for it, inside what the person's device sealed to it. */
export interface InboxCode { v: 1; server: string; inbox: string; key: string; token: string }

export interface NewInbox { id: string; publicKey: string; sealedPrivateKey: string; token: string; tokenHash: string; code: InboxCode }

/** A clinic, as its own envelope says: its name, the key it signs with and the key a reply is boxed to. */
export interface ClinicSaid { name: string; sign_key: string; box_key: string }
export interface DeliveredFile { name: string; type: string; data: string }
export type Envelope = { v: 1; clinic: ClinicSaid; at: string } & (
  | { kind: 'visit'; visit: { date: string; title: string; note?: string; files: DeliveredFile[] } }
  | { kind: 'link_request'; request: { hours: number; note?: string } }
);
export interface Signed { envelope: string; sig: string }

const hex = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, '0')).join('');

export async function newInbox(unlocked: UnlockedKeys, server: string): Promise<NewInbox> {
  const s = await sodium();
  const id = toB64(s, s.randombytes_buf(18));
  const pair = s.crypto_box_keypair();
  const token = toB64(s, s.randombytes_buf(32));
  const tokenHash = hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)));
  const publicKey = toB64(s, pair.publicKey);
  return {
    id, publicKey, token, tokenHash,
    sealedPrivateKey: toB64(s, await seal(unlocked.accountKey, pair.privateKey, keyContext(id))),
    code: { v: 1, server, inbox: id, key: publicKey, token },
  };
}

/** The inbox's private key, opened under the account key; null if it does not open (another account's, or damaged). */
export async function openInboxKey(unlocked: UnlockedKeys, inboxId: string, sealedPrivateKey: string): Promise<Uint8Array | null> {
  const s = await sodium();
  try { return await open(unlocked.accountKey, fromB64(s, sealedPrivateKey), keyContext(inboxId)); } catch { return null; }
}

export type Opened =
  | { ok: true; envelope: Envelope; pinNow: string | null }
  | { ok: false; why: 'does_not_open' | 'not_signed' | 'other_clinic' | 'malformed' };

/**
 * A delivery, opened and checked: the box opens with the inbox's key, the envelope is signed by the key it names, and that key is the pinned one
 * (or, on the first delivery, becomes it: `pinNow` is the pin to keep).
 */
export async function openDelivery(unlocked: UnlockedKeys, inbox: { id: string; public_key: string; clinic_pin: string | null }, privateKey: Uint8Array, body: string): Promise<Opened> {
  const s = await sodium();
  let signed: Signed;
  try {
    const plain = s.crypto_box_seal_open(fromB64(s, body), fromB64(s, inbox.public_key), privateKey);
    signed = JSON.parse(s.to_string(plain)) as Signed;
  } catch { return { ok: false, why: 'does_not_open' }; }
  let envelope: Envelope;
  try { envelope = JSON.parse(signed.envelope) as Envelope; } catch { return { ok: false, why: 'malformed' }; }
  if (envelope?.v !== 1 || typeof envelope.clinic?.sign_key !== 'string' || typeof envelope.clinic?.box_key !== 'string' || typeof envelope.clinic?.name !== 'string') return { ok: false, why: 'malformed' };
  // Each kind carries what it needs, in the form the guide gives: anything else is not taken in, whoever signed it.
  const isFile = (f: unknown) => !!f && typeof (f as DeliveredFile).name === 'string' && typeof (f as DeliveredFile).type === 'string' && typeof (f as DeliveredFile).data === 'string';
  const shaped = envelope.kind === 'visit'
    ? typeof envelope.visit?.date === 'string' && typeof envelope.visit?.title === 'string' && Array.isArray(envelope.visit?.files) && envelope.visit.files.every(isFile)
    : envelope.kind === 'link_request' && typeof envelope.request?.hours === 'number' && Number.isFinite(envelope.request.hours);
  if (!shaped) return { ok: false, why: 'malformed' };
  let signKey: Uint8Array;
  try {
    signKey = fromB64(s, envelope.clinic.sign_key);
    if (!s.crypto_sign_verify_detached(fromB64(s, signed.sig), s.from_string(signed.envelope), signKey)) return { ok: false, why: 'not_signed' };
  } catch { return { ok: false, why: 'not_signed' }; }
  if (inbox.clinic_pin) {
    const pinned = await openPin(unlocked.accountKey, pinContext(inbox.id), inbox.clinic_pin);
    if (!pinned || toB64(s, pinned) !== envelope.clinic.sign_key) return { ok: false, why: 'other_clinic' };
    return { ok: true, envelope, pinNow: null };
  }
  return { ok: true, envelope, pinNow: await sealPin(unlocked.accountKey, pinContext(inbox.id), signKey) };
}

/**
 * What the patient's device answers a clinic: the link's whole address and when it ends (and, for a link made when an appointment was booked, when it
 * opens and the appointment's time), or no.
 */
export type InboxReply = { v: 1; kind: 'link'; address: string; until: string; opens?: string; appointment?: string } | { v: 1; kind: 'declined' };

/** The app's signing key pinned for an inbox at once, when the app is registered with Spine and the person allows it: the first delivery has nothing to choose. */
export async function pinAppKey(unlocked: UnlockedKeys, inboxId: string, signKey: string): Promise<string> {
  const s = await sodium();
  return sealPin(unlocked.accountKey, pinContext(inboxId), fromB64(s, signKey));
}

export async function sealReply(privateKey: Uint8Array, clinicBoxKey: string, reply: InboxReply): Promise<string> {
  const s = await sodium();
  const nonce = s.randombytes_buf(s.crypto_box_NONCEBYTES);
  const boxed = s.crypto_box_easy(s.from_string(JSON.stringify(reply)), nonce, fromB64(s, clinicBoxKey), privateKey);
  const out = new Uint8Array(nonce.length + boxed.length);
  out.set(nonce, 0);
  out.set(boxed, nonce.length);
  return toB64(s, out);
}

/** A delivered file as bytes, for the device to take in as an upload. */
export async function fileOf(f: DeliveredFile): Promise<File> {
  const s = await sodium();
  const bytes = fromB64(s, f.data);
  return new File([new Uint8Array(bytes)], f.name.replace(/[/\\\u0000-\u001f]/g, '_').slice(0, 120) || 'document', { type: f.type || 'application/octet-stream' });
}
