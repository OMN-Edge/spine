/**
 * What an app's signing key signs to vouch for a version of one of its clinics' drop-box keys (docs/clinic-backbone.md, "The drop box's keys"; SECURITY.md
 * **M-62**): the app, the clinic, the version and its public key, one to a line after a domain line, as the page key's message is (`web/src/crypto/app-pin.ts`).
 * The app's server signs it when a reviewer's device makes a version; Spine takes no version without it, and a patient's device seals a link's address to
 * the key only when the app's key it pinned signed this message: a Spine server that handed out a key of its own would need the app's signature too.
 */
export const dropboxKeyMessage = (o: { app: string; clinic: string; version: number; public_key: string }): string =>
  `spine-dropbox-key:v1\n${o.app}\n${o.clinic}\n${o.version}\n${o.public_key}`;

/** A certificate is the detached Ed25519 signature over that message: 64 bytes in base64url without padding. */
export const DROPBOX_CERTIFICATE = /^[A-Za-z0-9_-]{86}$/;
