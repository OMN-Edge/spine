import { useCallback, useEffect, useState } from 'react';
import { api, type OwnPractice, type PublicPractice } from './api';
import { vaultState } from './crypto/vault-state';
import { openLinkKey, trustedKey, pinKey, type Trusted } from './crypto/practice';
import { sodium, toB64 } from './crypto/sodium';

/**
 * Doctors on Spine on this device (docs/doctors.md, SECURITY.md M-60): the account's own practice, read once and again when it changes, and the
 * few things every screen of it needs (a doctor's name as it is shown, the address a code opens, opening a patient's link).
 */
export const PRACTICE_CHANGED = 'spine:practice-changed';

let held: OwnPractice | null | undefined;
let reading: Promise<OwnPractice | null> | null = null;

/** The account's practice, null when it has none; a failed read rejects, so a screen says so and never takes it for "no practice". */
export async function readPractice(): Promise<OwnPractice | null> {
  reading ??= api.practice.mine().then(r => { held = r.practice; return held; }).finally(() => { reading = null; });
  return reading;
}

/** Forgets what was read, so the next screen asks again (after a save, a review, signing out). */
export function practiceChanged(): void {
  held = undefined;
  window.dispatchEvent(new Event(PRACTICE_CHANGED));
}

/**
 * The account's practice: undefined while it is read, null when it has none. `failed` when the last read failed, the first or one after a change:
 * `practice` is then what was read before, which may no longer be so, and a screen says the failure instead; `practiceChanged()` asks again.
 */
export function usePractice(enabled = true): { practice: OwnPractice | null | undefined; failed: boolean; refresh: () => Promise<void> } {
  const [practice, setPractice] = useState<OwnPractice | null | undefined>(enabled ? held : null);
  const [failed, setFailed] = useState(false);
  const refresh = useCallback(async () => {
    held = undefined;
    try { setPractice(await readPractice()); setFailed(false); } catch { setFailed(true); }
  }, []);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    const load = () => {
      setFailed(false);
      readPractice().then(p => { if (live) setPractice(p); }, () => { if (live) setFailed(true); });
    };
    if (held === undefined) load();
    window.addEventListener(PRACTICE_CHANGED, load);
    return () => { live = false; window.removeEventListener(PRACTICE_CHANGED, load); };
  }, [enabled]);
  return { practice, failed, refresh };
}

/** A doctor's name as patients read it: the title they gave and their name ("Dr. Ioana Mureșan"). */
/** Whether a page is one of a doctor's practice (`/practice/...`), where the records' own first steps are not offered. */
export const inPractice = (pathname: string): boolean => pathname === '/practice' || pathname.startsWith('/practice/');

export const doctorName = (p: Pick<PublicPractice, 'title' | 'name'>): string => `${p.title} ${p.name}`.trim();

/** The address a practice's code opens: its profile, with the whole fingerprint of its key after the `#` for the patient's device to compare. */
export const practiceAddress = (slug: string, keyPrint?: string): string => `${window.location.origin}/dr/${slug}${keyPrint ? `#k=${keyPrint}` : ''}`;

/** The key's fingerprint a scanned address carried, if any. */
export function keyPrintFromAddress(hash: string): string | null {
  const m = /^#k=([A-Za-z0-9_-]{43})$/.exec(hash);
  return m ? m[1] : null;
}

/**
 * This device's memory of the key it trusts for each connection (a public key, public), written as soon as it trusts one, whether or not the server
 * stored the pin: a server that drops the pin, or never stores it, and then hands out another key is noticed (`changed`), and one whose pin store
 * failed for the same key is not a lock-out. Best effort: storage may be off.
 */
const KEYS = 'spine.practice-keys';
/** The memory before it held the key: the connections seen pinned, the key unknown. Read, not written. */
const PINNED = 'spine.practice-pinned';
function keyHere(connectionId: string): string | null {
  try { return (JSON.parse(localStorage.getItem(KEYS) ?? '{}') as Record<string, string>)[connectionId] ?? null; } catch { return null; }
}
function pinnedHere(connectionId: string): boolean {
  try { return (JSON.parse(localStorage.getItem(PINNED) ?? '[]') as string[]).includes(connectionId); } catch { return false; }
}
function rememberKey(connectionId: string, key: string): void {
  try {
    const held = JSON.parse(localStorage.getItem(KEYS) ?? '{}') as Record<string, string>;
    if (held[connectionId] === key) return;
    delete held[connectionId];
    localStorage.setItem(KEYS, JSON.stringify(Object.fromEntries([...Object.entries(held), [connectionId, key]].slice(-500))));
  } catch { /* storage off: the pin at the server still holds the key */ }
}

/**
 * The key this device trusts for the other side of a connection: the one it pinned, or the server's, which it pins now (and keeps at the
 * server sealed under this account's key). `changed` when the server hands out a key that is not the pinned one.
 */
export async function keyForConnection(connectionId: string, pin: string | null, serverKey: string | null): Promise<Trusted | null> {
  const unlocked = vaultState.session()?.unlocked;
  if (!unlocked) return null;
  const remembered = keyHere(connectionId);
  // No pin at the server and a key remembered here: the same key is taken (its pin is stored again below), another is refused.
  if (!pin && remembered !== null && serverKey !== remembered) return { key: null, changed: true };
  // A connection remembered only as "pinned" (before the key was kept here) with no pin at the server is refused, as before.
  const trusted = await trustedKey(unlocked, connectionId, pin, serverKey, remembered === null && pinnedHere(connectionId));
  if (trusted && 'pinned' in trusted) {
    rememberKey(connectionId, toB64(await sodium(), trusted.key));
    if (!trusted.pinned && serverKey) await api.connections.pin(connectionId, await pinKey(unlocked, connectionId, serverKey)).catch(() => undefined);
  }
  return trusted;
}

/** Opens a link a patient addressed to this doctor, in a tab of its own, as any reader of it: its key, opened here, goes after the `#`. */
export async function openAddressedLink(connectionId: string, pin: string | null, patientKey: string | null, grant: { share_id: string; wrapped_key: string }): Promise<'opened' | 'changed' | 'broken'> {
  const unlocked = vaultState.session()?.unlocked;
  const trusted = await keyForConnection(connectionId, pin, patientKey);
  if (!unlocked || !trusted) return 'broken';
  if (trusted.key === null) return 'changed';
  const key = await openLinkKey(unlocked, trusted.key, grant.wrapped_key);
  if (!key) return 'broken';
  window.open(`/share/${grant.share_id}#${key}`, '_blank', 'noopener');
  return 'opened';
}

/** A link made for someone is still live although giving it to them failed: ending it failed too (`handOver`). */
export class LinkLeftLive extends Error {
  constructor() { super('the link made for it is still live'); this.name = 'LinkLeftLive'; }
}

/**
 * Gives a link just made to whoever it is for (`give`: its key sealed to them, a message, a reply to a clinic). When that fails the link is ended,
 * so no live link is left that nobody was given, and the failure is passed on: as `LinkLeftLive` when the link could not be ended either.
 */
export async function handOver(linkId: string, give: () => Promise<void>, revoke: (id: string) => Promise<unknown> = id => api.share.revoke(id)): Promise<void> {
  try {
    await give();
  } catch (err) {
    try { await revoke(linkId); } catch { throw new LinkLeftLive(); }
    throw err;
  }
}
