/**
 * The support key this browser has written to for an account (SECURITY.md S-80). A request's key is sealed to the support key the server hands out, and the
 * server could hand out its own (M-58); so the first one written to is kept here, and a different one is not written to until the person has compared its code
 * with the one support gives them and said they match. Kept like the sign-in settings of `kdf-trust.ts`: in this browser, by the account's public key, best
 * effort (a store that cannot be read remembers nothing, and the next request trusts the key it is given, as the first one did).
 */
const slot = (accountPublic: Uint8Array) => `spine.support-key:${Array.from(accountPublic.slice(0, 12), b => b.toString(16).padStart(2, '0')).join('')}`;

export function pinnedSupportKey(accountPublic: Uint8Array): string | null {
  try { return localStorage.getItem(slot(accountPublic)); } catch { return null; }
}

export function pinSupportKey(accountPublic: Uint8Array, supportPublic: string): void {
  try { localStorage.setItem(slot(accountPublic), supportPublic); } catch { /* remembered nowhere: the next request is held to nothing */ }
}

/** Whether the key handed out is not the one this browser wrote to before (false where none was kept). */
export function supportKeyChanged(accountPublic: Uint8Array, supportPublic: string): boolean {
  const pinned = pinnedSupportKey(accountPublic);
  return pinned !== null && pinned !== supportPublic;
}
