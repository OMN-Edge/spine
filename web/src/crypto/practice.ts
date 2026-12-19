import { sodium, toB64, fromB64 } from './sodium.js';
import { openGrantKey, openPin, sealGrantKey, sealPin } from './delegation.js';
import type { UnlockedKeys } from './keys.js';
import { visitorCode } from 'spine-core/share-code';

/**
 * Doctors on Spine, sealed on the device (SECURITY.md **M-60**). A patient and a doctor each have their account's X25519 key pair; a connection
 * pins the other side's public key on each side, sealed under that side's account key, so a server that changed the key it hands out is
 * noticed (S-39). A message, and a link's key addressed to a doctor, is a box from one account's private key to the other's public key
 * (`crypto_box_easy`), never an anonymous sealed box: only the two accounts open it, and whoever opens it knows which of them made it (S-41).
 */

const pinContext = (connectionId: string) => `practice:${connectionId}`;

/** The eight characters a public key makes, which a doctor's sign and profile show for a person to read (S-40). */
export const practiceKeyCode = (publicKey: string): Promise<string> => visitorCode(publicKey);

/** The whole fingerprint of a public key (32 bytes of BLAKE2b), which a doctor's code carries for a device to compare: eight characters are for people. */
export async function practiceKeyPrint(publicKey: string): Promise<string> {
  const s = await sodium();
  return toB64(s, s.crypto_generichash(32, s.from_string('spine/v1/practice/key'), fromB64(s, publicKey)));
}

/** This side's pin of the other side's key. */
export async function pinKey(unlocked: UnlockedKeys, connectionId: string, publicKey: string): Promise<string> {
  const s = await sodium();
  return sealPin(unlocked.accountKey, pinContext(connectionId), fromB64(s, publicKey));
}

export type Trusted = { key: Uint8Array; pinned: boolean } | { key: null; changed: true };

/**
 * The key this device trusts for the other side of a connection: the pinned one when there is a pin (a server's key that differs from it is
 * refused, `changed`), else the server's, which the caller then pins. `pinnedBefore` is this device's own memory that it saw a pin for this
 * connection: a server that drops the pin to hand out another key then finds the key refused, not trusted afresh.
 */
export async function trustedKey(unlocked: UnlockedKeys, connectionId: string, pin: string | null, serverKey: string | null, pinnedBefore = false): Promise<Trusted | null> {
  const s = await sodium();
  if (!pin && pinnedBefore) return { key: null, changed: true };
  if (pin) {
    const held = await openPin(unlocked.accountKey, pinContext(connectionId), pin);
    if (!held) return null;
    if (serverKey && toB64(s, held) !== serverKey) return { key: null, changed: true };
    return { key: held, pinned: true };
  }
  if (!serverKey) return null;
  try { return { key: fromB64(s, serverKey), pinned: false }; } catch { return null; }
}

/**
 * What a message holds once opened: words, a doctor's ask to see something, or the patient's answer to one. `by` is the side that wrote it, inside
 * the seal: a box between two keys opens the same for both sides, so it is what keeps a server from showing one side's message as the other's.
 */
export type PracticeMessage = { by: 'patient' | 'doctor' } & (
  | { kind: 'text'; text: string }
  | { kind: 'ask'; text: string }
  // `visit`: today's visit, shared on connecting (everything, for two hours); a message written before it was kept reads as everything.
  | { kind: 'shared'; text: string; ask: number | null; documents: number; until: string; visit?: boolean });

export async function sealPracticeMessage(unlocked: UnlockedKeys, theirKey: Uint8Array, message: PracticeMessage): Promise<string> {
  const s = await sodium();
  return sealGrantKey(unlocked, theirKey, s.from_string(JSON.stringify(message)));
}

/** A message of the connection, from either side (a box between two keys opens with either side's private key), or null if it does not open. */
export async function openPracticeMessage(unlocked: UnlockedKeys, theirKey: Uint8Array, body: string): Promise<PracticeMessage | null> {
  const s = await sodium();
  const plain = await openGrantKey(unlocked, body, [theirKey]);
  if (!plain) return null;
  try {
    const m = JSON.parse(s.to_string(plain)) as PracticeMessage;
    return m && typeof m.text === 'string' && ['text', 'ask', 'shared'].includes(m.kind) && (m.by === 'patient' || m.by === 'doctor') ? m : null;
  } catch { return null; }
}

/** A link's key, addressed to a doctor by the patient's device. */
export async function sealLinkKeyFor(unlocked: UnlockedKeys, doctorKey: Uint8Array, linkKey: string): Promise<string> {
  const s = await sodium();
  return sealGrantKey(unlocked, doctorKey, s.from_string(linkKey));
}

/** A link's key a patient addressed to this doctor, opened only if the patient's key (as this doctor pinned it) made the box. */
export async function openLinkKey(unlocked: UnlockedKeys, patientKey: Uint8Array, wrapped: string): Promise<string | null> {
  const s = await sodium();
  const plain = await openGrantKey(unlocked, wrapped, [patientKey]);
  return plain ? s.to_string(plain) : null;
}
