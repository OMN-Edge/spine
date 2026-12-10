import { sodium, toB64, fromB64 } from './sodium.js';
import type { UnlockedKeys } from './keys.js';
import type { InboxCode } from './inbox.js';

/**
 * What a person's device gives a clinic's app when they sign in to it with Spine (docs/integrations.md, SECURITY.md **M-61**): only what they ticked,
 * sealed to the app's box key so Spine's server carries it and cannot read it. A box from the account's key pair (`crypto_box_easy`), never an
 * anonymous sealed box: the app learns the account's public key with it and keeps it for that person (`sub`), so a box made later by anyone else
 * does not open as theirs.
 */
export interface AppPayload {
  v: 1;
  at: string;
  profile?: { name: string; born: string };
  health?: { medications: string[]; allergies: string[]; conditions: string[]; blood_type: string; notes: string; written_on: string };
  /** Where the app sends visits: the inbox made for it on this device. */
  inbox?: InboxCode;
}

/** The sealed part, as the token response carries it (`spine_sealed`): base64url of `{"v":1,"from":<public key>,"box":<nonce || box>}`. */
export async function sealForApp(unlocked: UnlockedKeys, appBoxKey: string, payload: AppPayload): Promise<string> {
  const s = await sodium();
  const nonce = s.randombytes_buf(s.crypto_box_NONCEBYTES);
  const boxed = s.crypto_box_easy(s.from_string(JSON.stringify(payload)), nonce, fromB64(s, appBoxKey), unlocked.privateKey);
  const box = new Uint8Array(nonce.length + boxed.length);
  box.set(nonce, 0);
  box.set(boxed, nonce.length);
  return toB64(s, s.from_string(JSON.stringify({ v: 1, from: toB64(s, unlocked.publicKey), box: toB64(s, box) })));
}

/** A PKCE challenge as the app sent it: 43 characters of base64url (S256). */
export const isChallenge = (v: string | null): v is string => !!v && /^[A-Za-z0-9_-]{43}$/.test(v);
