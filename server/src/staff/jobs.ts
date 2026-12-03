import type { FastifyReply, FastifyRequest } from 'fastify';
import { getAccountsStore } from 'spine-core/store/index.js';
import type { JobLevel, StaffRecord } from 'spine-core/store/types.js';
import { secondFactorMethod } from '../identity/index.js';
import { adminEmails } from '../config.js';

/**
 * Who may do what on the operator's side (SECURITY.md M-57, DESIGN of stage 10): the administrator, named in `SPINE_ADMIN_EMAILS` and holding every job,
 * and the people an administrator gave a job to on the People page, each with their own set: support on or off, billing and marketing each off, may look
 * or may change. The server reads the table on every request, so a job taken away holds from the person's next request. A job holds only while the
 * account has two-step sign-in on (D17): these accounts read addresses and payments. The administrator is not held to it here, so a deployment cannot
 * lock its own administrator out; the settings name them.
 */
export type Job = 'support' | 'billing' | 'marketing' | 'service';
export type Level = 'look' | 'change';

export interface Jobs {
  admin: boolean;
  support: boolean;
  billing: JobLevel;
  marketing: JobLevel;
  /** A job was given and does not hold, because two-step sign-in is off. */
  waitsForSecondFactor: boolean;
}

export const NO_JOBS: Jobs = { admin: false, support: false, billing: 'off', marketing: 'off', waitsForSecondFactor: false };
const ALL: Jobs = { admin: true, support: true, billing: 'change', marketing: 'change', waitsForSecondFactor: false };

const holdsAny = (r: Pick<StaffRecord, 'support' | 'billing' | 'marketing'>) => r.support || r.billing !== 'off' || r.marketing !== 'off';

/**
 * Who the administrators are and whether a job needs two-step sign-in: the settings and true in a deployment; a test gives its own administrators and,
 * for the tests that sign in again and again as someone with a job, may leave the second step out (the tests of D17 keep it).
 */
export interface Doors { admins: () => Set<string>; secondStep?: boolean }

export async function jobsOf(userId: string, admins: Set<string> = adminEmails(), secondStep = true): Promise<Jobs> {
  const store = getAccountsStore();
  const user = await store.users.findById(userId);
  if (!user) return NO_JOBS;
  if (admins.has(user.email.toLowerCase())) return ALL;
  const row = await store.staff.get(userId);
  if (!row || !holdsAny(row)) return NO_JOBS;
  if (secondStep && !(await secondFactorMethod(user))) return { ...NO_JOBS, waitsForSecondFactor: true };
  return { admin: false, support: row.support, billing: row.billing, marketing: row.marketing, waitsForSecondFactor: false };
}

/** Whether a set of jobs reaches a job at a level. Service (the AI, the hidden ceilings, People, the setup) is the administrator's alone. */
export function may(jobs: Jobs, job: Job, level: Level = 'look'): boolean {
  if (jobs.admin) return true;
  if (job === 'service') return false;
  if (job === 'support') return jobs.support;
  const held = jobs[job];
  return level === 'look' ? held !== 'off' : held === 'change';
}

/** Whether any page of the operator's side is open to them. */
export const holdsAJob = (jobs: Jobs) => jobs.admin || jobs.support || jobs.billing !== 'off' || jobs.marketing !== 'off';

declare module 'fastify' {
  interface FastifyRequest { jobs?: Jobs }
}

/** The jobs of the request's account, worked out once for the request. */
export async function requestJobs(req: FastifyRequest, doors: Doors): Promise<Jobs> {
  req.jobs ??= await jobsOf(req.userId, doors.admins(), doors.secondStep ?? true);
  return req.jobs;
}

/**
 * A pre-handler that lets through only someone who holds `job` at `level`: one of the routes' doors. What the others get is 403, as before.
 */
export function needs(doors: Doors, job: Job, level: Level = 'look') {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    if (!may(await requestJobs(req, doors), job, level)) return reply.status(403).send({ error: job === 'service' ? 'only an administrator can do this' : `this needs the ${job} job` });
  };
}

/** Any one of several doors: a page two jobs share (an account's page is support's and billing's). */
export function needsOneOf(doors: Doors, which: Array<[Job, Level]>) {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    const jobs = await requestJobs(req, doors);
    if (!which.some(([job, level]) => may(jobs, job, level))) return reply.status(403).send({ error: 'this needs another job' });
  };
}

/**
 * The hourly work (S-76): a holding of the support key is removed from anyone who no longer has the support job by any road the People page does not see, an
 * administrator taken out of `SPINE_ADMIN_EMAILS` above all, so the relay's desk calls (which read only the holding, the relay knowing no administrators) stop
 * with the job. Someone whose job only waits for their two-step sign-in keeps theirs. Each removal is in the operator's log. Answers how many.
 */
export async function dropStaleHolders(admins: Set<string> = adminEmails()): Promise<number> {
  const store = getAccountsStore();
  const ids = new Set<string>();
  for (const key of await store.staff.supportKeys()) for (const h of await store.staff.holders(key.id)) ids.add(h.user_id);
  let dropped = 0;
  for (const id of ids) {
    const jobs = await jobsOf(id, admins);
    if (may(jobs, 'support') || jobs.waitsForSecondFactor) continue;
    await store.staff.removeHolder(id);
    await store.staff.log({ at: new Date().toISOString(), actor_id: null, subject_id: id, kind: 'key_holding_ended', detail: null });
    dropped++;
  }
  return dropped;
}
