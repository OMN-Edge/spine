import type { FastifyRequest } from 'fastify';
import { publicUrl } from 'spine-core/config.js';
import { getAccountsStore } from 'spine-core/store/index.js';
import type { ClinicAppRecord } from 'spine-core/store/types.js';
import { ASSERTION_MAX_S, issuerOf, verifyAssertion } from './tokens.js';

const APP_ID = /^[A-Za-z0-9_-]{22}$/;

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
