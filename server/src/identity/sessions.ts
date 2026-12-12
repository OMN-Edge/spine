import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
// What `req.session` and `reply.setCookie` are: the packages' own type additions, named here so a program that includes this file by itself (the device's type-check reaches it through the test helpers) has them.
import type {} from '@fastify/session';
import type {} from '@fastify/cookie';
import { sessionLimits } from '../config.js';
import { getAccountsStore } from 'spine-core/store/index.js';
import type { SessionData } from './session-auth.js';

/** Deletes the sign-in rows of every account that have ended, whether or not anyone signs in again (the privacy notice says at most 14 days). */
export async function sweepSessions(now = new Date()): Promise<number> {
  const limits = sessionLimits();
  return getAccountsStore().maintenance.pruneSessions(new Date(now.getTime() - limits.absoluteMs).toISOString(), new Date(now.getTime() - limits.idleMs).toISOString(), new Date(now.getTime() - 365 * 24 * 60 * 60 * 1000).toISOString(), now.toISOString());
}

/**
 * Sign-ins the owner can see and end (SECURITY.md S-33). The cookie session's state is kept by `session-store.ts`; the row in
 * `user_sessions` is what makes it valid, so a sign-in can be listed, ended from another browser, expired by
 * inactivity and by age, and a stolen cookie is good for hours rather than weeks.
 */

export const DEVICE_COOKIE = 'spine_device';
const ONE_YEAR_S = 365 * 24 * 60 * 60;
/** Last-seen is written at most this often, so reading a page is not a write each time. */
const TOUCH_EVERY_MS = 60 * 1000;
/** After this long since the password (or password and code) was last typed, a sensitive action asks again. */
export const REAUTH_WINDOW_MS = 10 * 60 * 1000;

const clean = (value: unknown, max: number) =>
  typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, max) : '';

export const cleanHeader = clean;

export const deviceHash = (cookie: string) => createHash('sha256').update(cookie).digest('hex');

export type DeviceState = 'first' | 'known' | 'new';

/**
 * Records a sign-in for a user whose password (and second factor) has just been accepted, or whom a device that is signed in has let in
 * (`passwordTyped: false`). The caller has already
 * regenerated the cookie session. Returns whether this browser is new to the account, so it can be mailed about.
 */
export async function startSession(req: FastifyRequest, reply: FastifyReply, userId: string, authVersion: number, options: { passwordTyped?: boolean } = {}): Promise<DeviceState> {
  const now = new Date();
  const session = req.session;
  session.userId = userId;
  session.authVersion = authVersion;
  session.sid = randomUUID();
  // The password was just typed, unless this device was let in by one that is signed in (routes/enrolment.ts): its sensitive actions ask for it.
  session.reauthAt = options.passwordTyped === false ? 0 : now.getTime();

  const store = getAccountsStore();
  const limits = sessionLimits();
  await store.sessions.prune(userId, new Date(now.getTime() - limits.absoluteMs).toISOString(), new Date(now.getTime() - limits.idleMs).toISOString());
  await store.sessions.open(userId, {
    id: session.sid,
    at: now.toISOString(),
    userAgent: clean(req.headers['user-agent'], 200),
    address: clean(req.ip, 64),
  });

  const cookies = (req as FastifyRequest & { cookies?: Record<string, string | undefined> }).cookies ?? {};
  let device = cookies[DEVICE_COOKIE];
  if (!device || !/^[A-Za-z0-9_-]{43}$/.test(device)) {
    device = randomBytes(32).toString('base64url');
    reply.setCookie(DEVICE_COOKIE, device, {
      path: '/', httpOnly: true, sameSite: 'strict', secure: process.env.NODE_ENV === 'production', maxAge: ONE_YEAR_S,
    });
  }
  return store.sessions.rememberDevice(userId, deviceHash(device), now.toISOString());
}

/**
 * Whether the cookie session is still a live sign-in; refreshes last-seen, unless the caller only looks (`touch: false`: a request that answers "who is
 * signed in" to a page an app sent the person to must not keep an idle session alive). False (and the row removed) once it is past its idle or
 * absolute limit, or was ended from the list.
 */
export async function sessionIsLive(userId: string, session: SessionData, { touch = true }: { touch?: boolean } = {}): Promise<boolean> {
  if (!session.sid) return false;
  const store = getAccountsStore();
  const row = await store.sessions.get(userId, session.sid);
  if (!row) return false;
  const now = Date.now();
  const limits = sessionLimits();
  if (now - Date.parse(row.created_at) > limits.absoluteMs || now - Date.parse(row.last_seen_at) > limits.idleMs) {
    await store.sessions.revoke(userId, session.sid);
    return false;
  }
  if (touch && now - Date.parse(row.last_seen_at) > TOUCH_EVERY_MS) await store.sessions.touch(userId, session.sid, new Date(now).toISOString());
  return true;
}

/** Ends every sign-in of this user except the one making the request (a password or second-factor change). */
export function endOtherSessions(userId: string, session: SessionData): Promise<number> {
  return getAccountsStore().sessions.revokeExcept(userId, session.sid ?? null);
}
