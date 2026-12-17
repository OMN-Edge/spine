import type { AppScope } from './api/apps';
import type { Request } from './app-requests';
import type { UnlockedKeys } from './crypto/keys';
import { copyKeyFor, sealForApp, sealToPage, type AppPayload } from './crypto/apps';

/**
 * The key for a clinic app's copies of a person's chart (docs/clinic-backbone.md, step 10; SECURITY.md **M-62**): made on the device, never on the app's server.
 * The device seals its seed to the key the app's page made for the sign-in (`page_key`), and tells the app its public half, so the app's clinics seal copies to
 * it and only the page opens them, for that visit. Nothing of it is kept on the device: a returning person whose records are not open in this tab unlocks them once.
 */

/** What goes to the app and to its page: the public half and its version in what is sealed to the app, the seed sealed to the page. The seed is wiped here. */
export async function copyKeyParts(unlocked: UnlockedKeys, appId: string, pageKey: string, version: number): Promise<{ copy_key: NonNullable<AppPayload['copy_key']>; page_sealed: string }> {
  // What the label is made of is checked here, not taken on the server's word: an app's id as Spine makes them, and a whole version from one.
  if (!/^[A-Za-z0-9_-]{22}$/.test(appId) || !Number.isSafeInteger(version) || version < 1) throw new Error('not an app id and a version');
  const { seed, publicKey } = await copyKeyFor(unlocked, appId, version);
  try {
    return { copy_key: { public_key: publicKey, version, page_key: pageKey }, page_sealed: await sealToPage(seed, pageKey) };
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

export interface UnlockDeps {
  version: (appId: string) => Promise<{ version: number }>;
  unlock: (body: { client_id: string; redirect_uri: string; scope: AppScope[]; state?: string; nonce?: string; code_challenge: string; code_challenge_method: 'S256'; sealed: string; page_sealed: string; copy_key_version: number }) => Promise<{ redirect: string }>;
}

/** Where to go back to with the key alone: the app's address with a code, or with the server's error (no approval that covers it). */
export async function unlockRedirect(r: Request, app: { id: string; box_key: string }, unlocked: UnlockedKeys, deps: UnlockDeps): Promise<string> {
  if (app.id !== r.client_id) throw new Error('not the app the request names');
  const { version } = await deps.version(app.id);
  const parts = await copyKeyParts(unlocked, app.id, r.page_key!, version);
  const payload: AppPayload = { v: 1, at: new Date().toISOString(), client_id: app.id, nonce: r.nonce ?? null, copy_key: parts.copy_key };
  const sealed = await sealForApp(unlocked, app, payload);
  const { redirect } = await deps.unlock({
    client_id: r.client_id, redirect_uri: r.redirect_uri, scope: r.scope, ...(r.state !== undefined ? { state: r.state } : {}), ...(r.nonce !== undefined ? { nonce: r.nonce } : {}),
    code_challenge: r.code_challenge, code_challenge_method: 'S256', sealed, page_sealed: parts.page_sealed, copy_key_version: version,
  });
  return redirect;
}
