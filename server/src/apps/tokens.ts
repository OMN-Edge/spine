import { createHash, createHmac, createPrivateKey, createPublicKey, hkdfSync, sign, timingSafeEqual, verify, type KeyObject } from 'node:crypto';

/**
 * The tokens of "Sign in with Spine" (docs/integrations.md, SECURITY.md **M-61**): an ID token and an access token, both JWTs signed with Ed25519
 * (`EdDSA`, RFC 8037), and what a clinic's app checks them with (the JWKS). The signing key is derived from a secret the server already keeps
 * (`SPINE_OIDC_SECRET`, else `SESSION_SECRET`) with HKDF, so nothing new is stored and every instance signs with the same key; changing that
 * secret changes the key, and apps fetch the new one from the JWKS. Node's own crypto: the format is small enough to write here and test whole.
 */
/** `JWT` for an ID token; `at+jwt` for an access token (RFC 9068), so neither is taken for the other. */
export type TokenType = 'JWT' | 'at+jwt';
export interface Signer { kid: string; jwk: Record<string, string>; sign(claims: Record<string, unknown>, typ?: TokenType): string; verify(token: string, typ?: TokenType): Record<string, unknown> | null }

const b64url = (b: Buffer | string) => Buffer.from(b).toString('base64url');
/** The DER that wraps a 32-byte Ed25519 seed as a PKCS #8 private key. */
const PKCS8_ED25519 = Buffer.from('302e020100300506032b657004220420', 'hex');

export function signerFrom(secret: string): Signer {
  if (secret.length < 32) throw new Error('the secret for signing sign-in tokens is too short');
  const seed = Buffer.from(hkdfSync('sha256', secret, 'spine-sign-in', 'spine sign-in token signing key v1', 32));
  const privateKey: KeyObject = createPrivateKey({ key: Buffer.concat([PKCS8_ED25519, seed]), format: 'der', type: 'pkcs8' });
  const publicKey = createPublicKey(privateKey);
  const x = (publicKey.export({ format: 'jwk' }) as { x: string }).x;
  const kid = createHash('sha256').update(x).digest('base64url').slice(0, 16);
  const jwk = { kty: 'OKP', crv: 'Ed25519', x, kid, alg: 'EdDSA', use: 'sig' };
  const header = (typ: TokenType) => b64url(JSON.stringify({ alg: 'EdDSA', typ, kid }));
  return {
    kid,
    jwk,
    sign(claims, typ = 'JWT') {
      const body = `${header(typ)}.${b64url(JSON.stringify(claims))}`;
      return `${body}.${sign(null, Buffer.from(body), privateKey).toString('base64url')}`;
    },
    /** The claims of a token this signer made and that has not passed its `exp`; null for anything else. */
    verify(token, typ = 'JWT') {
      const parts = token.split('.');
      // The header is fixed, the algorithm and the type with it: one this signer did not write is not read.
      if (parts.length !== 3 || parts[0] !== header(typ)) return null;
      let ok = false;
      try { ok = verify(null, Buffer.from(`${parts[0]}.${parts[1]}`), publicKey, Buffer.from(parts[2], 'base64url')); } catch { return null; }
      if (!ok) return null;
      try {
        const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as Record<string, unknown>;
        return typeof claims.exp === 'number' && claims.exp * 1000 > Date.now() ? claims : null;
      } catch { return null; }
    },
  };
}

/** The person's identifier for one app: the same each time for that app, and different for every other, so two apps cannot join what they hold. */
export const subjectFor = (secret: string, appId: string, userId: string): string =>
  createHmac('sha256', Buffer.from(hkdfSync('sha256', secret, 'spine-sign-in', 'spine sign-in subject v1', 32))).update(`${appId}\n${userId}`).digest('base64url').slice(0, 32);

/** PKCE (RFC 7636), S256 only: the verifier's SHA-256, base64url, is the challenge the code was given for. */
export function pkceMatches(verifier: string, challenge: string): boolean {
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return false;
  const made = Buffer.from(createHash('sha256').update(verifier).digest('base64url'));
  const given = Buffer.from(challenge);
  return made.length === given.length && timingSafeEqual(made, given);
}

/** A secret or a code as kept: its SHA-256, so the database holds nothing that works. */
export const hashOf = (value: string): string => createHash('sha256').update(value).digest('base64url');

/** Two hashes compared in constant time. */
export function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** How far ahead an app's assertion may end: a few minutes, so one that leaks is soon worth nothing (and each is good once besides). */
export const ASSERTION_MAX_S = 5 * 60;

/**
 * An app's proof that a request is its own (RFC 7523's client assertion, with the app's Ed25519 signing key): a JWT with `alg` EdDSA, signed with the
 * private half of the `sign_key` it registered, whose `iss` and `sub` are its `client_id`, `aud` the route's address, `exp` at most five minutes
 * ahead and a `jti` of its own. Returns the claims when every part holds, null otherwise; the caller checks the `jti` is new.
 */
export function verifyAssertion(token: string, appId: string, signKey: string, audience: string, now = Date.now()): { jti: string; exp: number } | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  let header: Record<string, unknown>, claims: Record<string, unknown>;
  try {
    header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')) as Record<string, unknown>;
    claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as Record<string, unknown>;
  } catch { return null; }
  // The algorithm is the verifier's: EdDSA, whatever else a header says.
  if (header.alg !== 'EdDSA' || (header.typ !== undefined && header.typ !== 'JWT')) return null;
  let ok = false;
  try {
    const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: signKey }, format: 'jwk' });
    ok = verify(null, Buffer.from(`${parts[0]}.${parts[1]}`), key, Buffer.from(parts[2], 'base64url'));
  } catch { return null; }
  if (!ok) return null;
  const { iss, sub, aud, exp, jti } = claims;
  if (iss !== appId || sub !== appId || aud !== audience) return null;
  if (typeof exp !== 'number' || exp * 1000 <= now || exp * 1000 > now + (ASSERTION_MAX_S + 30) * 1000) return null;
  if (typeof jti !== 'string' || !/^[A-Za-z0-9_-]{16,128}$/.test(jti)) return null;
  return { jti, exp };
}

/** The `iss` of a token before it is verified, only to find which app's key verifies it; nothing else is read from it. */
export function issuerOf(token: string): string | null {
  const body = token.split('.')[1];
  if (!body) return null;
  try {
    const iss = (JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Record<string, unknown>).iss;
    return typeof iss === 'string' ? iss : null;
  } catch { return null; }
}
