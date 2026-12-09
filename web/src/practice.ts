import { useCallback, useEffect, useState } from 'react';
import { api, type OwnPractice, type PublicPractice } from './api';
import { vaultState } from './crypto/vault-state';
import { openLinkKey, trustedKey, pinKey, type Trusted } from './crypto/practice';

/**
 * Doctors on Spine on this device (docs/doctors.md, SECURITY.md M-60): the account's own practice, read once and again when it changes, and the
 * few things every screen of it needs (a doctor's name as it is shown, the address a code opens, opening a patient's link).
 */
export const PRACTICE_CHANGED = 'spine:practice-changed';

let held: OwnPractice | null | undefined;
let reading: Promise<OwnPractice | null> | null = null;

async function read(): Promise<OwnPractice | null> {
  reading ??= api.practice.mine().then(r => { held = r.practice; return held; }).catch(() => null).finally(() => { reading = null; });
  return reading;
}

/** Forgets what was read, so the next screen asks again (after a save, a review, signing out). */
export function practiceChanged(): void {
  held = undefined;
  window.dispatchEvent(new Event(PRACTICE_CHANGED));
}

/** The account's practice: undefined while it is read, null when it has none. */
export function usePractice(enabled = true): { practice: OwnPractice | null | undefined; refresh: () => Promise<void> } {
  const [practice, setPractice] = useState<OwnPractice | null | undefined>(enabled ? held : null);
  const refresh = useCallback(async () => { held = undefined; setPractice(await read()); }, []);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    const load = () => { void read().then(p => { if (live) setPractice(p); }); };
    if (held === undefined) load();
    window.addEventListener(PRACTICE_CHANGED, load);
    return () => { live = false; window.removeEventListener(PRACTICE_CHANGED, load); };
  }, [enabled]);
  return { practice, refresh };
}

/** A doctor's name as patients read it: the title they gave and their name ("Dr. Ioana Mureșan"). */
export const doctorName = (p: Pick<PublicPractice, 'title' | 'name'>): string => `${p.title} ${p.name}`.trim();

/** The address a practice's code opens: its profile, with the eight characters of its key after the `#` for the patient's device to compare. */
export const practiceAddress = (slug: string, keyCode?: string): string => `${window.location.origin}/dr/${slug}${keyCode ? `#k=${keyCode.replace('-', '')}` : ''}`;

/** The key code a scanned address carried, if any, in the form the screens show it (`ABCD-EFGH`). */
export function keyCodeFromAddress(hash: string): string | null {
  const m = /^#k=([A-Z0-9]{8})$/.exec(hash);
  return m ? `${m[1].slice(0, 4)}-${m[1].slice(4)}` : null;
}

/**
 * The key this device trusts for the other side of a connection: the one it pinned, or the server's, which it pins now (and keeps at the
 * server sealed under this account's key). `changed` when the server hands out a key that is not the pinned one.
 */
export async function keyForConnection(connectionId: string, pin: string | null, serverKey: string | null): Promise<Trusted | null> {
  const unlocked = vaultState.session()?.unlocked;
  if (!unlocked) return null;
  const trusted = await trustedKey(unlocked, connectionId, pin, serverKey);
  if (trusted && 'pinned' in trusted && !trusted.pinned && serverKey) {
    await api.connections.pin(connectionId, await pinKey(unlocked, connectionId, serverKey)).catch(() => undefined);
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
