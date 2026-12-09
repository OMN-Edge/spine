import { describe, it, expect } from 'vitest';
import { createAccountKeys } from './keys';
import { sodium, toB64 } from './sodium';
import { openLinkKey, openPracticeMessage, pinKey, practiceKeyCode, practiceKeyPrint, sealLinkKeyFor, sealPracticeMessage, trustedKey } from './practice';

/**
 * SECURITY.md M-60: a message between a patient and a doctor opens for those two accounts only, on either side; a link's key addressed to a
 * doctor opens only for that doctor and only if the patient they pinned made it; and a pin refuses a key the server changed.
 */
const FAST = { alg: 'argon2id13' as const, ops: 2, memKiB: 19456 };
const account = async () => (await createAccountKeys('a long enough master password', FAST)).unlocked;

describe('doctors on Spine, sealed on the device', () => {
  it('opens a message for both sides and for nobody else', async () => {
    const [sofia, ioana, stranger] = await Promise.all([account(), account(), account()]);
    const body = await sealPracticeMessage(sofia, ioana.publicKey, { by: 'patient', kind: 'text', text: 'Mă doare în partea stângă.' });
    expect(await openPracticeMessage(ioana, sofia.publicKey, body)).toEqual({ by: 'patient', kind: 'text', text: 'Mă doare în partea stângă.' });
    // The one who wrote it reads it back on her other devices.
    expect(await openPracticeMessage(sofia, ioana.publicKey, body)).toEqual({ by: 'patient', kind: 'text', text: 'Mă doare în partea stângă.' });
    expect(await openPracticeMessage(stranger, sofia.publicKey, body)).toBeNull();
    // A box the server made with its own key pair, claiming to be from Sofia, does not open as hers.
    expect(await openPracticeMessage(ioana, stranger.publicKey, body)).toBeNull();
    // A message without the side that wrote it inside the seal does not open.
    const s = await sodium();
    const { sealGrantKey } = await import('./delegation');
    expect(await openPracticeMessage(ioana, sofia.publicKey, await sealGrantKey(sofia, ioana.publicKey, s.from_string(JSON.stringify({ kind: 'text', text: 'x' }))))).toBeNull();
  });

  it('opens a link’s key only for the doctor it was addressed to, and only from the patient she pinned', async () => {
    const [sofia, ioana, mihai, server] = await Promise.all([account(), account(), account(), account()]);
    const wrapped = await sealLinkKeyFor(sofia, ioana.publicKey, 'link-key-AAAA');
    expect(await openLinkKey(ioana, sofia.publicKey, wrapped)).toBe('link-key-AAAA');
    expect(await openLinkKey(mihai, sofia.publicKey, wrapped)).toBeNull();
    const forged = await sealLinkKeyFor(server, ioana.publicKey, 'a-copy-the-server-made');
    expect(await openLinkKey(ioana, sofia.publicKey, forged)).toBeNull();
  });

  it('trusts a pinned key and refuses another the server hands out later', async () => {
    const [sofia, ioana, other] = await Promise.all([account(), account(), account()]);
    const s = await sodium();
    const ioanaKey = toB64(s, ioana.publicKey);
    expect(await trustedKey(sofia, 'conn-1', null, ioanaKey)).toEqual({ key: ioana.publicKey, pinned: false });
    const pin = await pinKey(sofia, 'conn-1', ioanaKey);
    expect(await trustedKey(sofia, 'conn-1', pin, ioanaKey)).toEqual({ key: ioana.publicKey, pinned: true });
    expect(await trustedKey(sofia, 'conn-1', pin, toB64(s, other.publicKey))).toEqual({ key: null, changed: true });
    // A pin this device saw and the server no longer hands out: the server's key is refused, not trusted afresh.
    expect(await trustedKey(sofia, 'conn-1', null, toB64(s, other.publicKey), true)).toEqual({ key: null, changed: true });
    // A pin is bound to its connection and to the account that made it.
    expect(await trustedKey(sofia, 'conn-2', pin, ioanaKey)).toBeNull();
    expect(await trustedKey(other, 'conn-1', pin, ioanaKey)).toBeNull();
    expect(await practiceKeyCode(ioanaKey)).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    // What a code carries for a device to compare is the whole fingerprint, not the eight characters a person reads.
    expect(await practiceKeyPrint(ioanaKey)).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(await practiceKeyPrint(toB64(s, other.publicKey))).not.toBe(await practiceKeyPrint(ioanaKey));
  });
});
