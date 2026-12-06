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
import { watchBudget } from './plans/budget.js';
import { sendLifecycleMail } from './lifecycle.js';
import { sendPlanEndMail } from './billing/plan-mail.js';
import { confirmWaiting } from './billing/confirm.js';
import { loadBillingConfig } from './billing/config.js';
import { endWithdrawnPlans } from './billing/withdrawal.js';
import { processDueInvoices } from './billing/invoicing/queue.js';
import { watchEuThreshold } from 'spine-billing/invoicing/threshold.js';
import { watchVatCeiling } from './billing/invoicing/ceiling.js';
import { watchPricesDaily } from './plans/price-watch.js';
import { rewardDue } from './plans/invitations.js';
import { mailWaitingAlerts } from './plans/watch.js';
import { reasonOf } from './failure.js';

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
  // The ids that let a question, a translation or a page be counted once are kept two days (the privacy notice); an account that asks again forgets its own, this forgets the rest.
  // An invitation to a person's records is good for a week and used once: what it carried is in the grant made from it, so neither a used nor a lapsed one is kept.
  { name: 'removing used and lapsed invitations', run: () => getAccountsStore().maintenance.pruneInvites(new Date().toISOString()) },
  { name: 'forgetting the ids counted once', run: () => getAccountsStore().maintenance.pruneSeen(new Date(Date.now() - 2 * 24 * 3600e3).toISOString()) },
  // The reminder to add an appointment's documents (SPINE_NUDGE_DAYS) and the mail two weeks before a trial ends; no medical content in either.
  { name: 'mailing the reminders and the trial summaries', run: () => sendLifecycleMail(getAccountsStore()) },
  { name: 'mailing a plan’s last day and a trial’s end', run: () => sendPlanEndMail(getAccountsStore()) },
  // A purchase or a renewal the payment provider's message has not told of: asked of the provider (billing/confirm.ts); the operator is told of a purchase unconfirmed after a day.
  { name: 'asking the payment provider what it did not tell', run: async () => { const config = loadBillingConfig(); return config.enabled ? confirmWaiting(getAccountsStore(), config) : 0; } },
  { name: 'ending the plans withdrawn from', run: () => endWithdrawnPlans() },
  // The invoices the operator owes for payments the provider is not the seller of, whose first try did not finish (SPINE_INVOICING_PROVIDER); nothing without it.
  { name: 'issuing the invoices that are owed', run: () => processDueInvoices() },
  // Sales to consumers in other EU countries against the yearly threshold (docs/billing.md): the operator is told at 70% and 90%.
  { name: 'watching the EU sales threshold', run: () => watchEuThreshold(getAccountsStore()) },
  // The turnover of the year against the ceiling of art. 310 (395,000 lei) that makes the company a VAT payer: the operator is told at 70%, 90% and when it is reached; nothing once registered.
  { name: 'watching the ceiling for VAT registration', run: () => watchVatCeiling(getAccountsStore()) },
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
  const failed = await runJobs((message, detail) => console.error(`jobs: ${message} ${JSON.stringify(detail)}`));
  console.log(`jobs: ${JOBS.length - failed} of ${JOBS.length} done`);
  process.exit(failed === 0 ? 0 : 1);
}

// Only when executed directly, so importing this in a test or in the server does not run it.
if (process.argv[1] && path.resolve(process.argv[1]).endsWith(path.join('dist', 'jobs.js'))) {
  await main();
}
