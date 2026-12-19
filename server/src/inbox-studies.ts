import { getAccountsStore } from 'spine-core/store/index.js';
import type { InboxStudyRecord } from 'spine-core/store/types.js';
import { logger } from 'spine-core/logger.js';
import { objects } from './objects/index.js';
import { logFailure, reasonOf } from './failure.js';
import { noteAppQuietly } from './apps/events.js';

/**
 * Large files in a visit (docs/integrations.md, "A large file in a visit"): a clinic's app sends a file sealed in chunks the server cannot open to a
 * patient's inbox, a piece at a time, and the patient's device takes it in and has it removed. Where the sealed bytes are kept, and what ends one.
 */
/** Where a study's sealed bytes are kept: under its inbox, by ids the server made. */
export const studyKey = (inboxId: string, studyId: string) => `inbox-studies/${inboxId}/${studyId}`;

/**
 * A study that will not go on (cancelled by its sender, past its time, declined or taken by the patient, or its inbox ended): its row goes first, in one
 * statement, with its room; then the bucket's session or the disk's pieces, and the bytes. False when it had gone already.
 */
export async function discardStudy(s: InboxStudyRecord): Promise<boolean> {
  if (!(await getAccountsStore().inboxes.endStudy(s.id))) return false;
  await removeWhatCame(s);
  return true;
}

async function removeWhatCame(s: InboxStudyRecord): Promise<void> {
  const r = objects().resumable;
  const key = studyKey(s.inbox_id, s.id);
  // A session that could not be ended now ends by itself within Google's week, and its bytes are removed below whenever they came.
  if (r.kind === 'direct' && s.session) await r.cancel(s.session).catch(err => logger.warn('could not end a bucket upload session; it ends by itself', { study: s.id, reason: reasonOf(err) }));
  if (r.kind === 'pieces') await r.cancel(key);
  await objects().remove(key);
}

/** Every study of an inbox, an account or an app, discarded before its rows go with the inbox, the account or the app (their statements remove the rows too). */
export async function discardStudiesOfInbox(userId: string, inboxId: string): Promise<void> {
  for (const s of await getAccountsStore().inboxes.studiesOfInbox(userId, inboxId)) await discardStudy(s);
}
export async function discardStudiesOfUser(userId: string): Promise<void> {
  for (const s of await getAccountsStore().inboxes.studiesOfUser(userId)) await discardStudy(s);
}
export async function discardStudiesOfApp(appId: string): Promise<void> {
  for (const s of await getAccountsStore().inboxes.studiesOfApp(appId)) await discardStudy(s);
}
export async function discardStudiesOfAppsOf(ownerId: string): Promise<void> {
  for (const s of await getAccountsStore().inboxes.studiesOfAppsOf(ownerId)) await discardStudy(s);
}

/**
 * Ends an inbox: the patient ended it, replaced it by allowing the app again, ended what they allowed it, or a consent did not finish. The one place an inbox
 * is ended, so what the clinic was sending, and what waits to be taken, goes first, bytes and rows: ending it with the store alone leaves staged pieces
 * on a disk that nothing else lists.
 */
export async function endInbox(userId: string, inboxId: string, now: string): Promise<boolean> {
  // Only the person's own: an inbox id is in every call a clinic makes, so it is not a secret, and naming someone else's ends nothing of theirs (S-157).
  await discardStudiesOfInbox(userId, inboxId);
  return getAccountsStore().inboxes.end(userId, inboxId, now);
}

/**
 * The hourly sweep: studies whose time has passed go and count no more against their inbox, and sealed bytes no row names are removed, committed or still
 * staged (what a statement that removed its rows left, a start that failed after its bytes began, or a crash between a row and its bytes): a row is made
 * before any byte can come, so none of them is a study on its way. A bucket's session without a row cannot be cancelled (its address was in the row) and ends
 * by itself within Google's week.
 */
export async function sweepStudies(now = new Date()): Promise<number> {
  const s = getAccountsStore();
  let n = 0;
  // A study whose time passed (offered and not taken in, or not finished): its app learns it is gone, with its id, so the cabinet can send it again.
  const inboxesOf = new Map<string, Awaited<ReturnType<typeof s.inboxes.list>>>();
  for (const study of await s.inboxes.expiredStudies(now.toISOString(), 500)) {
    if (!(await discardStudy(study))) continue;
    n++;
    if (!inboxesOf.has(study.user_id)) inboxesOf.set(study.user_id, await s.inboxes.list(study.user_id));
    const inbox = inboxesOf.get(study.user_id)!.find(i => i.id === study.inbox_id);
    if (inbox?.app_id) await noteAppQuietly(study.user_id, inbox.app_id, 'study_expired', null, inbox.id, { study: study.id });
  }
  const named = new Set(await s.inboxes.studyIds());
  const r = objects().resumable;
  const orphan = async (key: string) => {
    const [, inbox, id] = key.split('/');
    return !!inbox && !!id && !named.has(id) && !(await s.inboxes.study(id));
  };
  for (const key of await objects().list('inbox-studies/')) {
    if (!(await orphan(key))) continue;
    if (r.kind === 'pieces') await r.cancel(key).catch(logFailure('removing the staged pieces of bytes no study names', { key }));
    await objects().remove(key);
    n++;
  }
  if (r.kind === 'pieces') {
    for (const key of await r.staged('inbox-studies/')) {
      if (!(await orphan(key))) continue;
      await r.cancel(key);
      n++;
    }
  }
  return n;
}
