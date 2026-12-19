import path from 'node:path';
import { remindDue } from './routes/reminders.js';
import { remindCardReviews, sweepShares } from './routes/shared.js';
import { sweepSessions } from './identity/index.js';
import { sweepUnverified } from './identity/index.js';
import { refreshCountryFile } from './geoip-update.js';
import { noticeStaff } from './staff/notices.js';
import { dropStaleHolders } from './staff/jobs.js';
import { endAccessWithoutJob } from './staff/records-access.js';
import { getAccountsStore } from 'spine-core/store/index.js';
import { IDEMPOTENCY_MS } from './idempotency.js';
import { watchBudget } from './plans/budget.js';
import { sendLifecycleMail } from './lifecycle.js';
import { sendPlanEndMail } from './plans/plan-mail.js';
import { billingJobs } from './billing/client.js';
import { watchPricesDaily } from './plans/price-watch.js';
import { rewardDue } from './plans/invitations.js';
import { mailWaitingAlerts } from './plans/watch.js';
import { reasonOf } from './failure.js';
import { sweepDeposits, sweepUploads } from './backbone/erase.js';
import { sweepStudies } from './inbox-studies.js';
import { monthOf } from './apps/usage.js';

/**
 * The work that is done on a clock and not on a request: ended shares are deleted, a card nobody has looked at for a year is reminded, due follow-up
 * reminders are mailed, ended sign-ins and accounts that never confirmed their address are removed. Every pass is safe to run more than once at the
 * same time (a claim in the database says who mails or deletes what, `markReminded` and `claimDueReminders`), so any number of instances may run it.
 *
 * Where it runs is the deployment's choice (`SPINE_JOBS`): `internal` (the default) is the server's own hourly timers, right for a machine that is
 * always on; `external` starts none, and something outside runs `node dist/jobs.js` hourly, a Cloud Run job that a scheduler starts (docs/deploy-cloud-run.md),
 * because an instance that scales to nothing, or is not given the processor between requests, does not keep time.
 */
export interface Job {
  name: string;
  run: () => Promise<unknown>;
}

export const JOBS: Job[] = [
  { name: 'removing ended shares', run: () => sweepShares() },
  { name: 'reminding about cards', run: () => remindCardReviews() },
  { name: 'mailing due reminders', run: () => remindDue() },
  { name: 'removing ended sign-ins', run: () => sweepSessions() },
  { name: 'removing unconfirmed accounts', run: () => sweepUnverified() },
  { name: 'removing ended limit windows', run: () => getAccountsStore().maintenance.pruneWindows(Date.now()) },
  // The first answer to a request an app may send again (its Idempotency-Key) is kept a day.
  { name: 'forgetting the answers kept for retries', run: () => getAccountsStore().maintenance.pruneRequests(new Date(Date.now() - IDEMPOTENCY_MS).toISOString()) },
  // The ids that let a question, a translation or a page be counted once are kept two days (the privacy notice); an account that asks again forgets its own, this forgets the rest.
  // An invitation to a person's records is good for a week and used once: what it carried is in the grant made from it, so neither a used nor a lapsed one is kept.
  { name: 'removing ended sign-up allowances', run: () => getAccountsStore().allowances.prune(new Date().toISOString()) },
  { name: 'removing used and lapsed invitations', run: () => getAccountsStore().maintenance.pruneInvites(new Date().toISOString()) },
  { name: 'forgetting the ids counted once', run: () => getAccountsStore().maintenance.pruneSeen(new Date(Date.now() - 2 * 24 * 3600e3).toISOString()) },
  // The reminder to add an appointment's documents (SPINE_NUDGE_DAYS) and the mail two weeks before a trial ends; no medical content in either.
  { name: 'mailing the reminders and the trial summaries', run: () => sendLifecycleMail(getAccountsStore()) },
  { name: 'mailing a plan’s last day and a trial’s end', run: () => sendPlanEndMail(getAccountsStore()) },
  // Billing's own work while it runs in this process (`billing-service/jobs/index.ts`): what the payment provider did not tell, the plans withdrawn from, the invoices owed, the
  // EU threshold and the ceiling for VAT registration; nothing where plans are off.
  ...billingJobs(),
  // What the models in use cost on the providers' price pages, against what the estimate uses: proposals for the admin page, and the operator told once of a difference; nothing is applied.
  { name: 'reading the model prices', run: () => watchPricesDaily(getAccountsStore()) },
  // An invitation's reward, once the purchase it waits for is past its fourteen days and still stands (S-79).
  { name: 'rewarding invitations whose purchase stands', run: () => rewardDue(getAccountsStore()) },
  // An account near a ceiling, noticed by the relay, which has no mailer (plans/watch.ts).
  { name: 'mailing what the relay noticed', run: () => mailWaitingAlerts(getAccountsStore()) },
  // The estimated AI cost of the month against SPINE_AI_BUDGET_EUR; nothing without it.
  { name: 'watching the AI budget', run: () => watchBudget(getAccountsStore()) },
  // A holding of the support key of someone who no longer has the support job (S-76).
  { name: 'ending support-key holdings without the job', run: () => dropStaleHolders() },
  // Records a person opened to someone who answered and no longer has the support job (S-120).
  { name: 'ending access to records without the job', run: () => endAccessWithoutJob() },
  // What waits for the people who answer, at the start of their own day, and each hour for those who chose it (staff/notices.ts).
  { name: 'telling the people who answer what waits', run: () => noticeStaff() },
  // Requests closed a year ago, and the operator's log's lines older than a year (D11, D21).
  { name: 'removing old requests and log lines', run: async () => { const s = getAccountsStore(); const yearAgo = new Date(Date.now() - 365 * 86_400_000).toISOString(); return (await s.support.prune(yearAgo)) + (await s.staff.pruneLog(yearAgo)); } },
  // What clinic apps did, after a year; an account's "ended" kept for its apps after thirty days (docs/integrations.md, "What happened").
  { name: 'removing old app events', run: () => getAccountsStore().apps.pruneEvents(new Date(Date.now() - 365 * 86_400_000).toISOString(), new Date(Date.now() - 30 * 86_400_000).toISOString()) },
  // Who signed in to an app in a month that has ended: the random ids that count each person once are kept for their month only (the privacy notice).
  { name: 'forgetting who counted in past months', run: () => getAccountsStore().apps.prunePeople(monthOf()) },
  // A clinic's large records not finished within their day (docs/clinic-backbone.md, "Large records").
  { name: 'removing unfinished clinic uploads', run: () => sweepUploads() },
  // Large files in a visit that were not finished, or that the patient's device did not take in by their time (docs/integrations.md, "A large file in a visit").
  { name: 'removing large files nobody took in', run: () => sweepStudies() },
  { name: 'removing files patients sent that nobody reviewed', run: () => sweepDeposits() },
  // Where the country file is kept in the bucket, once a day; nothing anywhere else.
  { name: 'refreshing the country file', run: () => refreshCountryFile() },
];

export const jobsAreExternal = (env: NodeJS.ProcessEnv = process.env): boolean => (env.SPINE_JOBS ?? 'internal') === 'external';

/** Runs every job once. A failing one is said and does not stop the rest; the result says how many failed, so a job runner can fail the run. */
export async function runJobs(log: (message: string, detail: Record<string, unknown>) => void, jobs: Job[] = JOBS): Promise<number> {
  let failed = 0;
  for (const job of jobs) {
    try {
      await job.run();
    } catch (err) {
      failed++;
      log(`${job.name} failed`, { err: reasonOf(err) });
    }
  }
  return failed;
}

async function main(): Promise<void> {
  const { useAccountsStore } = await import('./store.js');
  useAccountsStore();
  // As the server does when it starts (index.ts): Spine's copy of the plans, filled once from billing for the accounts that have none, before the jobs read it.
  const { fillPlanCopies } = await import('./billing/fill.js');
  await fillPlanCopies().catch(err => console.error(`jobs: the copy of the plans could not be filled from billing ${JSON.stringify({ err: reasonOf(err) })}`));
  const failed = await runJobs((message, detail) => console.error(`jobs: ${message} ${JSON.stringify(detail)}`));
  console.log(`jobs: ${JOBS.length - failed} of ${JOBS.length} done`);
  process.exit(failed === 0 ? 0 : 1);
}

// Only when executed directly, so importing this in a test or in the server does not run it.
if (process.argv[1] && path.resolve(process.argv[1]).endsWith(path.join('dist', 'jobs.js'))) {
  await main();
}
