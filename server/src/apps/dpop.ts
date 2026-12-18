import { createHash, createPublicKey, verify } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { getAccountsStore } from 'spine-core/store/index.js';
import { issuer } from './assertion.js';

/**
 * Proofs of possession (DPoP, RFC 9449) for what a clinic's person holds (SECURITY.md **M-62**): a `clinic` sign-in is redeemed by the person's page with a
 * key it made for this sign-in and cannot export, and the access token, the backbone session made from it and every backbone call carry a proof signed by
 * that key. A token or a session copied to anyone else (the app's server, a log, a proxy) is worth nothing without the key.
 *
 * A proof is a JWT of type `dpop+jwt`, ES256 only, whose header carries the public key (`jwk`, P-256) and whose claims name the method (`htm`), the address
 * without its query (`htu`, Spine's own address and the path), the time (`iat`, within five minutes either way, for clocks that are off) and a value used once
 * (`jti`); for a call with a token or a session, `ath` is that value's SHA-256. The key is named by its thumbprint (RFC 7638), `jkt`.
 */
export const SKEW_S = 300;
const JTI = /^[A-Za-z0-9_-]{16,128}$/;
const COORD = /^[A-Za-z0-9_-]{43}$/;

/** The SHA-256 of a token or a session, as `ath` names it. */
export const athOf = (value: string) => createHash('sha256').update(value).digest('base64url');

/** A P-256 public key's thumbprint (RFC 7638): the SHA-256 of its required members in order. */
export const thumbprint = (jwk: { crv: string; kty: string; x: string; y: string }) =>
  createHash('sha256').update(JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y })).digest('base64url');

const part = (s: string): Record<string, unknown> | null => {
  try { const v = JSON.parse(Buffer.from(s, 'base64url').toString('utf8')); return v && typeof v === 'object' && !Array.isArray(v) ? v : null; } catch { return null; }
};

/**
 * The thumbprint of the key a proof was signed with, when the proof holds for this method, this path, now and (when given) this token or session; null
 * otherwise. Each proof is good once. `path` is the route's path; the address is Spine's own, so a proof made for another server proves nothing here.
 */
export async function proofKey(proof: unknown, method: string, path: string, token?: string, now = Date.now()): Promise<string | null> {
  if (typeof proof !== 'string' || proof.length > 2_000) return null;
  const parts = proof.split('.');
  if (parts.length !== 3) return null;
  const header = part(parts[0]);
  const claims = part(parts[1]);
  const jwk = header?.jwk as Record<string, unknown> | undefined;
  if (!header || !claims || header.typ !== 'dpop+jwt' || header.alg !== 'ES256' || !jwk || jwk.kty !== 'EC' || jwk.crv !== 'P-256' || typeof jwk.x !== 'string' || typeof jwk.y !== 'string' || !COORD.test(jwk.x) || !COORD.test(jwk.y) || 'd' in jwk) return null;
  let ok = false;
  try {
    const key = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y }, format: 'jwk' });
    ok = verify('sha256', Buffer.from(`${parts[0]}.${parts[1]}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(parts[2], 'base64url'));
  } catch { return null; }
  if (!ok) return null;
  const iat = claims.iat;
  if (claims.htm !== method || claims.htu !== `${issuer()}${path}` || typeof iat !== 'number' || Math.abs(now / 1000 - iat) > SKEW_S || typeof claims.jti !== 'string' || !JTI.test(claims.jti)) return null;
  if (token === undefined ? claims.ath !== undefined : claims.ath !== athOf(token)) return null;
  const jkt = thumbprint({ crv: 'P-256', kty: 'EC', x: jwk.x, y: jwk.y });
  // Once each, for as long as its time could still pass: one taken from a log or a proxy proves nothing.
  if (await getAccountsStore().maintenance.hitWindow('dpop', `${jkt}:${claims.jti}`, (2 * SKEW_S + 60) * 1000, now) > 1) return null;
  return jkt;
}

/** The request's own path, without its query, as a proof names it. */
export const pathOf = (req: FastifyRequest) => req.url.split('?')[0];
