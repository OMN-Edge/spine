import { generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';

/** An app's own signing key pair, as its builder's browser makes it: `x` is the public half it registers as `sign_key`. */
export const appKeys = (): { privateKey: KeyObject; x: string } => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return { privateKey, x: (publicKey.export({ format: 'jwk' }) as { x: string }).x };
};

/** An assertion as the app's server makes it (docs/integrations.md, "What happened"): its own key, its id, the route's address, a few minutes, an id of its own. */
export function assertionOf(key: KeyObject, appId: string, issuer: string, path: string, over: Record<string, unknown> = {}): string {
  const now = Math.floor(Date.now() / 1000);
  const body = `${Buffer.from(JSON.stringify({ alg: 'EdDSA', typ: 'JWT' })).toString('base64url')}.${Buffer.from(JSON.stringify({ iss: appId, sub: appId, aud: `${issuer}${path}`, iat: now, exp: now + 120, jti: randomBytes(18).toString('base64url'), ...over })).toString('base64url')}`;
  return `${body}.${sign(null, Buffer.from(body), key).toString('base64url')}`;
}
