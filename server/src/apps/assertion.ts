import type { FastifyRequest } from 'fastify';
import { isIP } from 'node:net';
import { publicUrl } from 'spine-core/config.js';
import { getAccountsStore } from 'spine-core/store/index.js';
import type { ClinicAppRecord } from 'spine-core/store/types.js';
import { ASSERTION_MAX_S, issuerOf, verifyAssertion } from './tokens.js';

const APP_ID = /^[A-Za-z0-9_-]{22}$/;

/**
 * An IP address written one way, so the address an app's owner typed and the one a request came from compare equal: IPv6 compressed and in lower
 * case, an IPv4 address mapped into IPv6 as plain IPv4. Null for anything that is not one address (a range, a name, a zone).
 */
export function oneAddress(v: unknown): string | null {
  if (typeof v !== 'string' || v.length > 64) return null;
  let a = v.trim().toLowerCase();
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(a);
  if (mapped) a = mapped[1];
  try {
    if (isIP(a) === 4) return new URL(`http://${a}`).hostname === a ? a : null;
    if (isIP(a) === 6) {
      const v6 = new URL(`http://[${a}]`).hostname.slice(1, -1);
      // An IPv4 address mapped into IPv6 in any spelling (`::ffff:c000:204`, `0:0:0:0:0:ffff:192.0.2.4`) is the IPv4 address, as a request's is.
      const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(v6);
      return hex ? [parseInt(hex[1], 16) >> 8, parseInt(hex[1], 16) & 255, parseInt(hex[2], 16) >> 8, parseInt(hex[2], 16) & 255].join('.') : v6;
    }
  } catch { /* a zone, or what a URL does not take: not one address */ }
  return null;
}

/** Whether a request is from an address the app named for its server; an app that named none is asked from anywhere. */
export const fromItsServer = (req: FastifyRequest, app: ClinicAppRecord) => app.share_from.length === 0 || app.share_from.includes(oneAddress(req.ip) ?? '');

/** The server's own address, as an app's assertion names it in `aud`. */
export const issuer = () => publicUrl('').replace(/\/$/, '');

/**
 * The open app a request is from, proved by an assertion signed with its own key (`verifyAssertion`) in `Authorization: Bearer`, whose `aud` is the
 * route's address (`path`), each assertion good once: one copied from a log or a proxy proves nothing. Null when any part does not hold. A page or a phone
 * proves itself the same way as a server, and no secret travels.
 */
export async function appOfAssertion(req: FastifyRequest, path: string): Promise<ClinicAppRecord | null> {
  const m = typeof req.headers.authorization === 'string' ? /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/.exec(req.headers.authorization) : null;
  if (!m || m[1].length > 4_000) return null;
  const iss = issuerOf(m[1]);
  const a = iss && APP_ID.test(iss) ? await getAccountsStore().apps.byId(iss) : null;
  if (!a || a.state !== 'open') return null;
  const now = Date.now();
  const claims = verifyAssertion(m[1], a.id, a.sign_key, `${issuer()}${path}`, now);
  if (!claims) return null;
  if (await getAccountsStore().maintenance.hitWindow('app-assertion', `${a.id}:${claims.jti}`, (ASSERTION_MAX_S + 60) * 1000, now) > 1) return null;
  return a;
}
