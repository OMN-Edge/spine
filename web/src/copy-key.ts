import type { AppScope } from './api/apps';
import type { Request } from './app-requests';
import type { UnlockedKeys } from './crypto/keys';
import { copyKeyFor, copyKeyProof, sealForApp, sealToPage, type AppPayload } from './crypto/apps';
import { appKeyState, pageKeySigned } from './crypto/app-pin';

/**
 * The key for a clinic app's copies of a person's chart (docs/clinic-backbone.md, step 10; SECURITY.md **M-62**): made on the device, never on the app's server.
 * The device seals its seed to the key the app's page made for the sign-in (`page_key`), and tells the app its public half, so the app's clinics seal copies to
 * it and only the page opens them, for that visit. Nothing of it is kept on the device: a returning person whose records are not open in this tab unlocks them once.
 */

/** What goes to the app and to its page: the public half and its version in what is sealed to the app, the seed sealed to the page. The seed is wiped here. */
const appAndVersion = (appId: string, version: number) => {
  // What the label is made of is checked here, not taken on the server's word: an app's id as Spine makes them, and a whole version from one.
  if (!/^[A-Za-z0-9_-]{22}$/.test(appId) || !Number.isSafeInteger(version) || version < 1) throw new Error('not an app id and a version');
};

/**
 * The public half and version of the key for the app's copies, with the proof that this device holds it: told to the app at every approval, so it can keep it for this
 * patient and sign page keys for them (`crypto/app-pin.ts`).
 */
export async function copyKeyPublic(unlocked: UnlockedKeys, app: { id: string; box_key: string }, version: number, signInNonce: string | null): Promise<{ public_key: string; version: number; proof: string }> {
  appAndVersion(app.id, version);
  const { seed, publicKey } = await copyKeyFor(unlocked, app.id, version);
  try {
    return { public_key: publicKey, version, proof: await copyKeyProof(seed, app.id, version, app.box_key, signInNonce) };
  } finally {
    seed.fill(0);
  }
}

/** What goes to the app and to its page: the public half, its version and its proof in what is sealed to the app, the seed sealed to the page. The seed is wiped here. */
export async function copyKeyParts(unlocked: UnlockedKeys, app: { id: string; box_key: string }, pageKey: string, version: number, signInNonce: string | null): Promise<{ copy_key: { public_key: string; version: number; proof: string; page_key: string }; page_sealed: string }> {
  appAndVersion(app.id, version);
  const { seed, publicKey } = await copyKeyFor(unlocked, app.id, version);
  try {
    return { copy_key: { public_key: publicKey, version, proof: await copyKeyProof(seed, app.id, version, app.box_key, signInNonce), page_key: pageKey }, page_sealed: await sealToPage(seed, pageKey) };
  } finally {
    seed.fill(0);
  }
}

/**
 * A request the device answers with the key alone and no window: the app's page sent its key and asks for nothing the window must show (openid, email), with
 * no prompt or with `prompt=unlock`. Anything else asked with `prompt=unlock` is refused, never shown as a window.
 */
export const unlockable = (r: Request): boolean =>
  !!r.page_key && r.doctor === null && r.scope.every(s => s === 'openid' || s === 'email') && (r.prompt === undefined || r.prompt === 'unlock');

/** The key alone is not given: no pin of the app's key with the approval, a key that changed since, or a page key the pinned key did not sign. The window decides. */
export class NotPinned extends Error {}

export interface UnlockDeps {
  copyKey: (appId: string) => Promise<{ version: number; pin: string | null }>;
  unlock: (body: { client_id: string; redirect_uri: string; scope: AppScope[]; state?: string; nonce?: string; code_challenge: string; code_challenge_method: 'S256'; sealed: string; page_sealed: string; copy_key_version: number }) => Promise<{ redirect: string }>;
}

/** Where to go back to with the key alone: the app's address with a code, or with the server's error (no approval that covers it). */
export async function unlockRedirect(r: Request, app: { id: string; box_key: string; sign_key: string }, unlocked: UnlockedKeys, deps: UnlockDeps): Promise<string> {
  if (app.id !== r.client_id) throw new Error('not the app the request names');
  const { version, pin } = await deps.copyKey(app.id);
  // Without the window, only for the key the person approved, and only for a page key it signed for this sign-in.
  const known = await appKeyState(unlocked, app, pin);
  const mine = await copyKeyPublic(unlocked, app, version, r.nonce ?? null);
  // Signed by the pinned key, for this patient's own key: a signature the app gave anyone else is for their key, not this one.
  if (!known.pinned || known.changed || !r.page_key_sig || !(await pageKeySigned({ ...r, page_key: r.page_key!, page_key_sig: r.page_key_sig }, known.pinned, mine))) throw new NotPinned();
  const parts = await copyKeyParts(unlocked, app, r.page_key!, version, r.nonce ?? null);
  const payload: AppPayload = { v: 1, at: new Date().toISOString(), client_id: app.id, nonce: r.nonce ?? null, copy_key: parts.copy_key };
  const sealed = await sealForApp(unlocked, app, payload);
  const { redirect } = await deps.unlock({
    client_id: r.client_id, redirect_uri: r.redirect_uri, scope: r.scope, ...(r.state !== undefined ? { state: r.state } : {}), ...(r.nonce !== undefined ? { nonce: r.nonce } : {}),
    code_challenge: r.code_challenge, code_challenge_method: 'S256', sealed, page_sealed: parts.page_sealed, copy_key_version: version,
  });
  return redirect;
}
