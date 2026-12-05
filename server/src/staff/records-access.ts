import { getAccountsStore } from 'spine-core/store/index.js';
import type { SupportRequestRecord } from 'spine-core/store/types.js';
import { removeShare, SHARE_ID } from '../shared-files.js';
import { adminEmails } from '../config.js';
import { jobsOf, may } from './jobs.js';
import { logFailure } from '../failure.js';

/**
 * The records a person opened to the one who answers (SECURITY.md M-59): `access` on the request says which share it is, until when, the name shown and `to`, the
 * account that asked. Ended here, on the server, whichever device or records the person has open (S-119).
 */
export interface RecordsAccess { link: string; until: string; by: string | null; to: string | null }

/** Ends the share a request records: the link stops at once and its sealed copy is removed. The request forgets it only when that is done. */
export async function endRecordsAccess(r: Pick<SupportRequestRecord, 'id' | 'user_id' | 'access'>): Promise<void> {
  if (!r.access) return;
  const store = getAccountsStore();
  const { link } = JSON.parse(r.access) as RecordsAccess;
  if (SHARE_ID.test(link) && (await store.shared.revoke(r.user_id, link, new Date().toISOString()))) await removeShare(link).catch(logFailure('removing the sealed copy opened to support', { request: r.id }));
  await store.support.clearAccess(r.user_id, r.id, r.access);
}

/**
 * Ends the access of anyone who no longer has the support job (S-120): called when a job changes, and hourly for the roads no route sees (an administrator taken
 * out of `SPINE_ADMIN_EMAILS`, an account deleted). Someone whose job only waits for their two-step sign-in keeps it, as they keep the support key. Answers how many.
 */
export async function endAccessWithoutJob(admins: Set<string> = adminEmails()): Promise<number> {
  let ended = 0;
  for (const r of await getAccountsStore().support.withAccess()) {
    const { to } = JSON.parse(r.access!) as RecordsAccess;
    if (!to) continue;
    const jobs = await jobsOf(to, admins);
    if (may(jobs, 'support') || jobs.waitsForSecondFactor) continue;
    await endRecordsAccess(r);
    ended++;
  }
  return ended;
}
