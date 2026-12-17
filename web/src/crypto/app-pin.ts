import { sodium, toB64, fromB64 } from './sodium.js';
import { openPin, sealPin } from './delegation.js';
import type { UnlockedKeys } from './keys.js';

/**
 * The app's signing key, pinned (SECURITY.md M-62, as M-60 pins it for an inbox and S-146 remembers a connection's): the device takes the key the server shows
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

const context = (appId: string) => `app-sign:${appId}`;

/** The app's signing key sealed under the account key, for the server to keep with the approval. */
export async function sealAppPin(unlocked: UnlockedKeys, appId: string, signKey: string): Promise<string> {
  const s = await sodium();
  return sealPin(unlocked.accountKey, context(appId), fromB64(s, signKey));
}

const slot = (accountPublic: Uint8Array, appId: string) => `spine.app-key:${Array.from(accountPublic.slice(0, 12), b => b.toString(16).padStart(2, '0')).join('')}:${appId}`;

/** Remembers in this browser the key the person approved for an app, best effort (a store that cannot be written remembers nothing, as `support-pin.ts`). */
export function rememberAppKey(unlocked: UnlockedKeys, appId: string, signKey: string): void {
  try { localStorage.setItem(slot(unlocked.publicKey, appId), signKey); } catch { /* remembered nowhere: the server's pin alone */ }
}

export interface AppKeyState {
  /** The key pinned with the approval, opened under the account key; null when there is none, or one that does not open. */
  pinned: string | null;
  /** Whether this account pinned a key for the app before, by the server's pin or this browser's memory: no unbound page key is taken then. */
  known: boolean;
  /** The key shown for the app now is not the one the person approved: the pin's, or this browser's memory of it where the pin went missing or does not open. */
  changed: boolean;
}

/** What the device knows of the app's signing key, against the one the server shows for it now. */
export async function appKeyState(unlocked: UnlockedKeys, app: { id: string; sign_key: string }, pin: string | null): Promise<AppKeyState> {
  const s = await sodium();
  const opened = pin ? await openPin(unlocked.accountKey, context(app.id), pin) : null;
  const pinned = opened ? toB64(s, opened) : null;
  let remembered: string | null = null;
  try { remembered = localStorage.getItem(slot(unlocked.publicKey, app.id)); } catch { remembered = null; }
  const known = pinned ?? remembered;
  // A pin that does not open under this account's key was not made by it, and a pin this browser remembers otherwise was put back (an older key): as good as a changed key.
  const changed = (pin !== null && pinned === null) || (pinned !== null && remembered !== null && pinned !== remembered) || (known !== null && known !== app.sign_key);
  return { pinned, known: pin !== null || remembered !== null, changed };
}
