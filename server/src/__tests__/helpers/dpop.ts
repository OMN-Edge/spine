import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import { issuer } from '../../apps/assertion.js';

/**
 * A person's page as the tests play it (SECURITY.md M-62): a P-256 key made for one sign-in, and the DPoP proofs (RFC 9449) it signs, for Spine's own
 * address and the path (`?` and after dropped), with the token's or the session's hash when there is one.
 */
export interface PageKey { jwk: { kty: string; crv: string; x: string; y: string }; proof(method: string, url: string, token?: string, claims?: Record<string, unknown>): string }

export function pageKey(): PageKey {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const { kty, crv, x, y } = publicKey.export({ format: 'jwk' }) as { kty: string; crv: string; x: string; y: string };
  const jwk = { kty, crv, x, y };
  return { jwk, proof: (method, url, token, claims = {}) => proofWith(privateKey, jwk, method, url, token, claims) };
}

export function proofWith(privateKey: KeyObject, jwk: PageKey['jwk'], method: string, url: string, token?: string, claims: Record<string, unknown> = {}): string {
  const head = Buffer.from(JSON.stringify({ typ: 'dpop+jwt', alg: 'ES256', jwk })).toString('base64url');
  const body = Buffer.from(JSON.stringify({
    jti: randomBytes(16).toString('base64url'), htm: method, htu: `${issuer()}${url.split('?')[0]}`, iat: Math.floor(Date.now() / 1000),
    ...(token !== undefined ? { ath: createHash('sha256').update(token).digest('base64url') } : {}), ...claims,
  })).toString('base64url');
  return `${head}.${body}.${sign('sha256', Buffer.from(`${head}.${body}`), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
}

/** The headers of a backbone call with a session made with this key. */
export const proved = (key: PageKey, session: string, method: string, url: string): Record<string, string> => ({ authorization: `DPoP ${session}`, dpop: key.proof(method, url, session) });

/** The code a consent's answer carries: in the fragment for a clinic sign-in, in the query otherwise. */
export const codeOf = (redirect: string): string => {
  const u = new URL(redirect);
  return new URLSearchParams(u.hash.slice(1)).get('code') ?? u.searchParams.get('code') ?? '';
};

const keys = new Map<string, PageKey>();
const tokenKeys = new Map<string, PageKey>();
/** The headers of a backbone call with this session, proved by the key it was made with (a session the tests never made is sent as it was given). */
export const auth = (session: string, method: string, url: string): Record<string, string> => {
  const key = keys.get(session);
  return key ? proved(key, session, method, url) : { authorization: `DPoP ${session}` };
};

interface Injector { inject(o: Record<string, unknown>): Promise<{ statusCode: number; json(): any }> } // eslint-disable-line @typescript-eslint/no-explicit-any

/** A clinic sign-in's code redeemed as the person's page redeems it: with a proof by a key made for it, and without the app's secret. */
export async function redeemClinic(app: Injector, form: { code: string; client_id: string; redirect_uri: string; code_verifier: string }, key: PageKey = pageKey()) {
  const res = await app.inject({ method: 'POST', url: '/api/oauth/token', headers: { 'content-type': 'application/x-www-form-urlencoded', dpop: key.proof('POST', '/api/oauth/token') }, payload: new URLSearchParams({ grant_type: 'authorization_code', ...form }).toString() });
  const tokens = res.json() as { access_token?: string; token_type?: string; [k: string]: unknown };
  if (tokens.access_token) tokenKeys.set(tokens.access_token, key);
  return { res, tokens, key };
}

/** A backbone session made from that token by the same page; its calls are then proved by `auth`. */
export async function openSession(app: Injector, accessToken: string | undefined, key: PageKey = (accessToken && tokenKeys.get(accessToken)) || pageKey()) {
  const res = await app.inject({ method: 'POST', url: '/api/backbone/sessions', headers: { dpop: key.proof('POST', '/api/backbone/sessions', accessToken ?? '') }, payload: { access_token: accessToken } });
  const session = res.json().session as string | undefined;
  if (session) keys.set(session, key);
  return res;
}
