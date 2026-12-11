import { sodium, toB64, fromB64 } from './sodium.js';
import type { UnlockedKeys } from './keys.js';
import { open, seal } from './seal.js';
import type { InboxCode } from './inbox.js';

/**
 * What a person's device gives a clinic's app when they sign in to it with Spine (docs/integrations.md, SECURITY.md **M-61**): only what they ticked,
 * sealed to the app's box key so Spine's server carries it and cannot read it. A box (`crypto_box_easy`) from a key pair of this person's for this app
 * alone, never an anonymous sealed box: the app keeps its public half with the person's `sub` the first time and refuses another later, so a box made
 * by anyone else does not open as theirs; and since every app is given a different key, as it is given a different `sub`, two apps cannot join a
 * person by it. The key pair is made from the account's private key and the app's id, so every device of the account makes the same one.
 */
export interface AppPayload {
  v: 1;
  at: string;
  /** Which app and which sign-in this was sealed for: the app checks them against the ID token (`aud`, `nonce`), so it cannot be passed off as another's. */
  client_id: string;
  nonce: string | null;
  profile?: { name: string; born: string };
  health?: { medications: string[]; allergies: string[]; conditions: string[]; blood_type: string; notes: string; written_on: string };
  /** Where the app sends visits: the inbox made for it on this device. */
  inbox?: InboxCode;
}

/** This person's key pair for one app. */
async function keysForApp(unlocked: UnlockedKeys, appId: string) {
  const s = await sodium();
  const label = s.from_string(`spine/v1/app/${appId}`);
  const input = new Uint8Array(unlocked.privateKey.length + label.length);
  input.set(unlocked.privateKey, 0);
  input.set(label, unlocked.privateKey.length);
  return s.crypto_box_seed_keypair(s.crypto_generichash(32, input, null));
}

/** The sealed part, as the token response carries it (`spine_sealed`): base64url of `{"v":1,"from":<this person's public key for the app>,"box":<nonce || box>}`. */
export async function sealForApp(unlocked: UnlockedKeys, app: { id: string; box_key: string }, payload: AppPayload): Promise<string> {
  const s = await sodium();
  const pair = await keysForApp(unlocked, app.id);
  const nonce = s.randombytes_buf(s.crypto_box_NONCEBYTES);
  const boxed = s.crypto_box_easy(s.from_string(JSON.stringify(payload)), nonce, fromB64(s, app.box_key), pair.privateKey);
  const box = new Uint8Array(nonce.length + boxed.length);
  box.set(nonce, 0);
  box.set(boxed, nonce.length);
  return toB64(s, s.from_string(JSON.stringify({ v: 1, from: toB64(s, pair.publicKey), box: toB64(s, box) })));
}

/** A PKCE challenge as the app sent it: 43 characters of base64url (S256). */
export const isChallenge = (v: string | null): v is string => !!v && /^[A-Za-z0-9_-]{43}$/.test(v);

/**
 * An app's own two key pairs, made on its owner's device when they register it (docs/integrations.md, step 1): Ed25519 to sign what it sends, X25519
 * for what people's devices seal to it. Spine is sent only the public halves; the whole goes to a file the owner keeps with the app's other secrets,
 * and, if they choose, a copy sealed under their account key, which Spine cannot open.
 */
export interface AppKeyFile {
  v: 1;
  kind: 'spine-app-keys';
  /** The Spine server the app was registered with, and its name there, so the file says what it is for. */
  server: string;
  app: string;
  made_at: string;
  /** base64url: `public` is what Spine keeps; `private` is the app's alone (the signing one is libsodium's 64-byte secret key). */
  sign: { public: string; private: string };
  box: { public: string; private: string };
}

export async function newAppKeys(server: string, app: string): Promise<AppKeyFile> {
  const s = await sodium();
  const sign = s.crypto_sign_keypair();
  const box = s.crypto_box_keypair();
  return {
    v: 1, kind: 'spine-app-keys', server, app, made_at: new Date().toISOString(),
    sign: { public: toB64(s, sign.publicKey), private: toB64(s, sign.privateKey) },
    box: { public: toB64(s, box.publicKey), private: toB64(s, box.privateKey) },
  };
}

/** The file as it is saved: JSON, with a line saying what it is. */
export const keyFileText = (file: AppKeyFile) => `${JSON.stringify({ ...file, note: 'The private keys of a clinic app registered with Spine. Keep this file as you keep the app’s other secrets: anyone who has it can sign as the app.' }, null, 2)}\n`;

const keyFileContext = (appId: string) => `spine/v1/app-keys/${appId}`;

/** The key file sealed under the account key for one app: only this account opens it, and only as that app's. */
export async function sealKeyFile(unlocked: UnlockedKeys, appId: string, file: AppKeyFile): Promise<string> {
  const s = await sodium();
  return toB64(s, await seal(unlocked.accountKey, s.from_string(JSON.stringify(file)), keyFileContext(appId)));
}

export async function openKeyFile(unlocked: UnlockedKeys, appId: string, sealed: string): Promise<AppKeyFile | null> {
  const s = await sodium();
  try {
    const file = JSON.parse(s.to_string(await open(unlocked.accountKey, fromB64(s, sealed), keyFileContext(appId)))) as AppKeyFile;
    return file?.kind === 'spine-app-keys' ? file : null;
  } catch { return null; }
}
