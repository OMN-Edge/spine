import { createHash, randomBytes } from 'node:crypto';
import { logger } from 'spine-core/logger.js';
import { getAccountsStore } from 'spine-core/store/index.js';
import type { AppEventDetail, AppEventKind, AppEventRecord } from 'spine-core/store/types.js';
import { subjectFor } from './tokens.js';

/**
 * What happened between a person and a clinic's app (docs/integrations.md, "What happened"; SECURITY.md **M-61**): the kind and the time, never what
 * was sent. One row for each, read twice: by the person under Account, and by the app in its feed (`GET /api/apps/events`) for the kinds it cannot
 * learn otherwise. Each row carries the person's identifier for that app, the same `sub` its ID token gave, so the app knows whose it is and no other
 * app can join it to anything.
 */

/**
 * What tokens are signed with and people's identifiers made from: `SPINE_OIDC_SECRET`, else `SESSION_SECRET`. One home, read by every route that needs it.
 * `loadConfig` checks both at start; the hourly job and the CLI never run it, so this refuses too, rather than make identifiers with an empty key.
 */
export const appSecret = (env: NodeJS.ProcessEnv = process.env): string => {
  const secret = env.SPINE_OIDC_SECRET || env.SESSION_SECRET;
  if (!secret) throw new Error('neither SPINE_OIDC_SECRET nor SESSION_SECRET is set');
  return secret;
};

/**
 * An event's id, shaped as a UUID (version 7): the time first, then a count within the same millisecond, then random. Two events written in one
 * millisecond (a person stopping the visits, then ending it all) sort in the order they happened, and the feed gives them in that order.
 */
let lastMs = 0;
let inMs = 0;
export function eventId(now = Date.now()): string {
  if (now <= lastMs) inMs += 1; else { lastMs = now; inMs = 0; }
  const ms = Math.max(now, lastMs).toString(16).padStart(12, '0');
  const seq = (0x7000 | (inMs & 0xfff)).toString(16);
  const rand = randomBytes(8);
  rand[0] = (rand[0] & 0x3f) | 0x80;
  const r = rand.toString('hex');
  return `${ms.slice(0, 8)}-${ms.slice(8, 12)}-${seq}-${r.slice(0, 4)}-${r.slice(4, 16)}`;
}

const eventOf = (userId: string, appId: string, grantId: string, inboxId: string | null, kind: AppEventKind, ref: string | null, at: string, id: string = eventId(Date.parse(at)), detail: AppEventDetail | null = null): AppEventRecord =>
  ({ id, app_id: appId, grant_id: grantId, sub: subjectFor(appSecret(), appId, userId), inbox_id: inboxId, kind, ref, detail, at });

/** The same id each time for one grant's "account gone": a deletion run again after a failure writes it once, not twice. Shaped as a UUID, as the feed's cursor expects. */
const goneId = (grantId: string): string => {
  const h = createHash('sha256').update(`app-event gone\n${grantId}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
};

/**
 * Keeps one event. Best effort: what the person or the app did has happened whatever this does, so a failure here is said in the log and the request
 * goes on.
 */
export async function noteApp(log: { warn: (obj: { err: string; kind: string }, msg: string) => void }, userId: string, appId: string, kind: AppEventKind, ref: string | null = null, inboxId?: string, detail: AppEventDetail | null = null): Promise<void> {
  try {
    const grant = await getAccountsStore().apps.grantOf(userId, appId);
    if (!grant) return;
    // An event about one inbox names that inbox: after the person allowed the app again, an old one can still be taken from or ended.
    await getAccountsStore().apps.record(userId, eventOf(userId, appId, grant.id, inboxId ?? grant.inbox_id, kind, ref, new Date().toISOString(), undefined, detail));
  } catch (err) {
    log.warn({ err: (err as Error).message, kind }, 'an app event was not kept');
  }
}

/** The same for work with no request to log to (the hourly sweep): the failure goes to the structured log. */
export const noteAppQuietly = (userId: string, appId: string, kind: AppEventKind, ref: string | null, inboxId: string, detail: AppEventDetail | null): Promise<void> =>
  noteApp({ warn: (obj, msg) => logger.warn(msg, obj) }, userId, appId, kind, ref, inboxId, detail);

/**
 * Before an account is deleted: an "ended" row, without the account, for each app it allowed and had not ended, so the app learns of it from its
 * feed (kept thirty days). The rest of the account's rows go with it (`PRACTICE_ERASE`). Each row's id is fixed by its grant, so a deletion that failed
 * after this and is run again does not tell the app twice.
 */
export async function noteAccountGone(userId: string): Promise<void> {
  const at = new Date().toISOString();
  const open = (await getAccountsStore().apps.grants(userId)).filter(g => g.state === 'open');
  await getAccountsStore().apps.recordGone(userId, open.map(g => eventOf(userId, g.app_id, g.id, g.inbox_id, 'ended', null, at, goneId(g.id))));
}

/**
 * Before starting over: every inbox ends (`PRACTICE_WIPE`), so each app with one learns its inbox ended, as when the person disconnects it; what they
 * allowed otherwise stays.
 */
export async function noteInboxesWiped(userId: string): Promise<void> {
  const at = new Date().toISOString();
  try {
    const open = (await getAccountsStore().inboxes.list(userId)).filter(i => i.state === 'open' && i.app_id);
    for (const i of open) {
      const grant = await getAccountsStore().apps.grantOf(userId, i.app_id!);
      if (grant?.state === 'open') await getAccountsStore().apps.record(userId, eventOf(userId, i.app_id!, grant.id, i.id, 'inbox_ended', null, at));
    }
  } catch (err) {
    logger.warn('the apps were not told their inboxes ended', { err: (err as Error).message });
  }
}
