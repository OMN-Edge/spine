import { createPrivateKey, createPublicKey, generateKeyPairSync, sign } from 'node:crypto';
import { keyId } from 'spine-core/relay/receipt.js';

/**
 * The relay's key for the receipts of translations (SECURITY.md M-56): Ed25519, its private half only in the relay's settings
 * (`SPINE_RELAY_RECEIPT_KEY`, the 32-byte seed as base64url), its public half in the server's (`SPINE_RECEIPT_KEYS`). The server never signs.
 */
const PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
const SPKI_PREFIX_LENGTH = 12;

export interface ReceiptSigner { keyId: string; publicKey: string; sign(message: string): string }

/** The signer for a seed; throws for one that is not 32 bytes of base64url, so a relay with a broken key does not start. */
export async function receiptSigner(seed: string): Promise<ReceiptSigner> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(seed)) throw new Error('SPINE_RELAY_RECEIPT_KEY must be 32 bytes as base64url (43 characters): generate one with `npm run cli -w spine-server -- receipt-key`');
  const privateKey = createPrivateKey({ key: Buffer.concat([PKCS8_PREFIX, Buffer.from(seed, 'base64url')]), format: 'der', type: 'pkcs8' });
  const publicKey = createPublicKey(privateKey).export({ format: 'der', type: 'spki' }).subarray(SPKI_PREFIX_LENGTH).toString('base64url');
  return { keyId: await keyId(publicKey), publicKey, sign: message => sign(null, Buffer.from(message), privateKey).toString('base64url') };
}

/** A new key: the seed for the relay, the public half for the server. */
export function newReceiptKey(): { seed: string; publicKey: string } {
  const pair = generateKeyPairSync('ed25519');
  return {
    seed: pair.privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(PKCS8_PREFIX.length).toString('base64url'),
    publicKey: pair.publicKey.export({ format: 'der', type: 'spki' }).subarray(SPKI_PREFIX_LENGTH).toString('base64url'),
  };
}
