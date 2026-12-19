import { sodium, toB64, fromB64 } from './sodium.js';
import { open, seal } from './seal.js';
import type { UnlockedKeys } from './keys.js';

/**
 * The app's signing and box keys, pinned (SECURITY.md M-61 and M-62, as M-60 pins it for an inbox and S-146 remembers a connection's): the device takes the key the server shows
 * for an app at the person's first approval, keeps it sealed under the account key with the approval (the server holds it and cannot change it, only drop it),
 * and remembers it in this browser too, so a pin that went missing is noticed here. The key for the app's copies is made only for a page key the pinned key
 * signed, so a server that names a page key of its own, or shows another key for the app, gets nothing without the window, and the window says the key changed.
 */

/**
 * What the app's server signs for its page's key (`page_key_sig`): the app, where the person goes back, the page's key and this sign-in's challenge, one to a line, and
 * (`v2`) the public half and version of the key for the copies the app holds for its signed-in patient. Signed for a patient, it is good for that patient's device alone:
 * someone who opens the app's page as anyone else (a Spine operator among them) is given a signature for their own key, which no other device accepts. The unbound form
 * (`v1`) is the app's before it knows the patient, and is taken only at an approval of an app this account never pinned.
 */
export const pageKeyMessage = (r: { client_id: string; redirect_uri: string; page_key: string; code_challenge: string }, bound?: { public_key: string; version: number }): string =>
  bound
    ? `spine-page-key:v2\n${r.client_id}\n${r.redirect_uri}\n${r.page_key}\n${r.code_challenge}\n${bound.public_key}\n${bound.version}`
    : `spine-page-key:v1\n${r.client_id}\n${r.redirect_uri}\n${r.page_key}\n${r.code_challenge}`;

/** Whether the app's signing key signed this page key for this sign-in, for this patient's key when `bound` is given. */
export async function pageKeySigned(r: { client_id: string; redirect_uri: string; page_key: string; code_challenge: string; page_key_sig: string }, signKey: string, bound?: { public_key: string; version: number }): Promise<boolean> {
  const s = await sodium();
  try {
    return s.crypto_sign_verify_detached(fromB64(s, r.page_key_sig), s.from_string(pageKeyMessage(r, bound)), fromB64(s, signKey));
  } catch {
    return false;
  }
}

const context = (appId: string) => `spine/v1/app-pin/${appId}`;

/** The two keys as one value, to compare: the signing key, a dot, the box key. */
const pair = (app: { sign_key: string; box_key: string }) => `${app.sign_key}.${app.box_key}`;

/**
 * The app's two keys sealed under the account key, for the server to keep with the approval: the signing key (what the app signs with) and the box key (what the device
 * seals the person's name, health summary, inbox and key for the copies to), so the server can show neither another one unnoticed.
 */
export async function sealAppPin(unlocked: UnlockedKeys, app: { id: string; sign_key: string; box_key: string }): Promise<string> {
  const s = await sodium();
  const both = new Uint8Array(64);
  both.set(fromB64(s, app.sign_key), 0);
  both.set(fromB64(s, app.box_key), 32);
  return toB64(s, await seal(unlocked.accountKey, both, context(app.id)));
}

async function openAppPin(unlocked: UnlockedKeys, appId: string, pin: string): Promise<string | null> {
  const s = await sodium();
  try {
    const both = await open(unlocked.accountKey, fromB64(s, pin), context(appId));
    return both.length === 64 ? `${toB64(s, both.slice(0, 32))}.${toB64(s, both.slice(32))}` : null;
  } catch {
    return null;
  }
}

const slot = (accountPublic: Uint8Array, appId: string) => `spine.app-keys:${Array.from(accountPublic.slice(0, 12), b => b.toString(16).padStart(2, '0')).join('')}:${appId}`;

/** Remembers in this browser the keys the person approved for an app, best effort (a store that cannot be written remembers nothing, as `support-pin.ts`). */
export function rememberAppKey(unlocked: UnlockedKeys, app: { id: string; sign_key: string; box_key: string }): void {
  try { localStorage.setItem(slot(unlocked.publicKey, app.id), pair(app)); } catch { /* remembered nowhere: the server's pin alone */ }
}

export interface AppKeyState {
  /** The signing key pinned with the approval, opened under the account key; null when there is none, or one that does not open. */
  pinned: string | null;
  /** Whether this account pinned the app's keys before, by the server's pin or this browser's memory: no unbound page key is taken then. */
  known: boolean;
  /** A key shown for the app now (signing or box) is not the one the person approved: the pin's, or this browser's memory of it where the pin went missing or does not open. */
  changed: boolean;
}

/** What the device knows of the app's keys, against the ones the server shows for it now. */
export async function appKeyState(unlocked: UnlockedKeys, app: { id: string; sign_key: string; box_key: string }, pin: string | null): Promise<AppKeyState> {
  const opened = pin ? await openAppPin(unlocked, app.id, pin) : null;
  let remembered: string | null = null;
  try { remembered = localStorage.getItem(slot(unlocked.publicKey, app.id)); } catch { remembered = null; }
  const known = opened ?? remembered;
  // A pin that does not open under this account's key was not made by it, and a pin this browser remembers otherwise was put back (older keys): as good as changed keys.
  const changed = (pin !== null && opened === null) || (opened !== null && remembered !== null && opened !== remembered) || (known !== null && known !== pair(app));
  return { pinned: opened ? opened.split('.')[0]! : null, known: pin !== null || remembered !== null, changed };
}

/**
 * The app's signing key as pinned, when the keys shown for the app are the ones the person approved, pinned and unchanged: what anything sealed to the app
 * without the window (a link for an appointment) needs, and what checks the app's certificate of a clinic's drop-box key. Null otherwise.
 */
export async function pinnedSignKey(unlocked: UnlockedKeys, app: { id: string; sign_key: string; box_key: string }, pin: string | null): Promise<string | null> {
  const known = await appKeyState(unlocked, app, pin);
  return known.pinned !== null && !known.changed ? known.pinned : null;
}
