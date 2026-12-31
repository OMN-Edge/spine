import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { getAccountsStore } from 'spine-core/store/index.js';
import { requireAuth, requireRecentAuth } from 'spine-core/routes/middleware.js';
import { logger } from 'spine-core/logger.js';
import { adminEmails } from '../config.js';
import { may, needs, needsOneOf, requestJobs, holdsAJob } from '../staff/jobs.js';
import { staffRoutes } from './staff.js';
import { supportRoutes } from './support.js';
import { SETTING_JOB } from '../operator-settings.js';
import { approvedMail, deleteAccount, signInLink } from '../identity/index.js';
import { getMailer, sendQuietly } from '../mail/index.js';
import { claimWelcome } from '../lifecycle.js';
import { dashboardOf, type Dashboard } from '../dashboard.js';
import { checklistOf, forgetChecks } from '../admin-checklist.js';
import { changeSetting, operatorSettings } from '../operator-settings.js';
import { changeFairUse, fairUseSections } from '../plans/fair-use-admin.js';
import { syncFairUse } from '../plans/fair-use.js';
import { pageInfo, pagingOf } from './paging.js';
import { adminAiRoutes } from './admin-ai.js';
import { billerOf } from '../billing/subscription.js';
import { billingOn, settingsNow } from '../billing/settings.js';

/**
 * The operator's side, by job (SECURITY.md M-57; `staff/jobs.ts`): every route names the job it belongs to and whether it looks or changes, and the
 * server checks it on every request against the signed-in account (never a value the request carries). The administrator is `SPINE_ADMIN_EMAILS`;
 * the other jobs are given on the People page (`routes/staff.ts`). The CLI (`approve-user`) needs none of this. A waiting account holds no records, so
 * refusing one deletes the account and nothing else.
 */
export interface AdminRouteOptions {
  /** The administrators; defaults to `SPINE_ADMIN_EMAILS`, read at each request. Tests give their own. */
  admins?: () => Set<string>;
  /** Whether a job needs two-step sign-in (D17): always in a deployment; a test of something else may leave it out. */
  secondStep?: boolean;
}

export async function adminRoutes(app: FastifyInstance, opts: AdminRouteOptions = {}) {
  const admins = opts.admins ?? (() => adminEmails());
  const doors = { admins, secondStep: opts.secondStep ?? true };
  const onlyAdmins = needs(doors, 'service');
  const door = (job: Parameters<typeof needs>[1], level: Parameters<typeof needs>[2] = 'look') => needs(doors, job, level);

  // What the signed-in account may do on the operator's side, so the account page offers a way there to those who hold a job, and the side shows each person their own jobs.
  app.get('/api/admin/role', { preHandler: [requireAuth] }, async (req, reply) => {
    const jobs = await requestJobs(req, doors);
    return reply.header('Cache-Control', 'no-store').send({ role: jobs.admin ? 'admin' : holdsAJob(jobs) ? 'staff' : null, jobs });
  });

  await staffRoutes(app, doors);
  await supportRoutes(app, doors);

  // The numbers the operator and the marketing role look at: counts and the plans accounts are on, never a person (`dashboard.ts`). Worked out at most once a minute.
  let memo: { at: number; value: Dashboard } | null = null;
  // The numbers walk every account, so a second request while they are being worked out waits for the same answer instead of starting another walk.
  let working: Promise<Dashboard> | null = null;
  const numbers = async (): Promise<Dashboard> => {
    if (!memo || Date.now() - memo.at > 60_000) {
      working ??= dashboardOf(getAccountsStore()).finally(() => { working = null; });
      memo = { at: Date.now(), value: await working };
    }
    return memo.value;
  };
  app.get('/api/admin/dashboard', { preHandler: [requireAuth, door('marketing')] }, async (_req, reply) => reply.header('Cache-Control', 'no-store').send(await numbers()));

  // The checklist (`admin-checklist.ts`): the setup steps left and what needs someone now, as ids and numbers, which Today shows each person under their jobs. Anyone with a job sees it; the pages it leads to say who may act.
  const anyJob = needsOneOf(doors, [['support', 'look'], ['billing', 'look'], ['marketing', 'look']]);
  app.get('/api/admin/checklist', { preHandler: [requireAuth, anyJob] }, async (req, reply) => {
    return reply.header('Cache-Control', 'no-store').send({ ...(await checklistOf(getAccountsStore(), numbers)), can_act: (await requestJobs(req, doors)).admin });
  });

  // What each account pays for, from Spine's own copy of the plans, and where the rest is: the invoices, the codes, the prices and the withdrawals are on the billing service's dashboard.
  // The account's id is what that dashboard names a customer by.
  app.get<{ Querystring: { page?: string; limit?: string } }>('/api/admin/subscriptions', { preHandler: [requireAuth, door('billing')] }, async (req, reply) => {
    const store = getAccountsStore();
    const paging = pagingOf(req.query);
    const [total, rows] = await Promise.all([store.plans.count(), store.plans.list(paging.limit, paging.offset)]);
    const subscriptions = await Promise.all(rows.map(async r => ({
      account: r.user_id, email: (await store.users.findById(r.user_id))?.email ?? null, plan: r.plan, interval: r.interval, provider: billerOf(r), status: r.status, founding: r.founding,
      until: r.current_period_end, ends: r.cancel_scheduled,
    })));
    return reply.header('Cache-Control', 'no-store').send({ subscriptions, dashboard: billingOn() ? settingsNow().url : null, ...pageInfo(paging, total) });
  });
  await adminAiRoutes(app, onlyAdmins);

  // The settings the operator's pages change (`operator-settings.ts`), each of a job (`SETTING_JOB`): the targets and the reminders are marketing's, the AI's
  // are the service's. Each person reads those of their jobs and changes those they may change. A change is checked against the setting's bounds and
  // takes effect within half a minute everywhere, the numbers at once.
  const settingsDoor = needsOneOf(doors, [['marketing', 'look'], ['service', 'look']]);
  app.get('/api/admin/settings', { preHandler: [requireAuth, settingsDoor] }, async (req, reply) => {
    const jobs = await requestJobs(req, doors);
    const settings = (await operatorSettings(getAccountsStore())).filter(s => may(jobs, SETTING_JOB(s.key), 'look'));
    return reply.header('Cache-Control', 'no-store').send({ settings: settings.map(({ fallbackOf: _f, ...s }) => ({ ...s, can_edit: may(jobs, SETTING_JOB(s.key), 'change') })), can_edit: settings.some(s => may(jobs, SETTING_JOB(s.key), 'change')) });
  });
  app.put<{ Body: { key?: unknown; value?: unknown } }>('/api/admin/settings', { preHandler: [requireAuth, settingsDoor, requireRecentAuth] }, async (req, reply) => {
    if (typeof req.body?.key === 'string' && !may(await requestJobs(req, doors), SETTING_JOB(req.body.key), 'change')) return reply.status(403).send({ error: 'this setting is another job’s' });
    const problem = await changeSetting(getAccountsStore(), req.body?.key, req.body?.value ?? null, new Date().toISOString());
    if (problem) return reply.status(400).send({ error: problem });
    memo = null;
    logger.info('an operator setting was changed', { event: 'operator_setting', key: req.body?.key, account: req.userId });
    const jobs = await requestJobs(req, doors);
    const settings = (await operatorSettings(getAccountsStore())).filter(s => may(jobs, SETTING_JOB(s.key), 'look'));
    return reply.send({ settings: settings.map(({ fallbackOf: _f, ...s }) => ({ ...s, can_edit: may(jobs, SETTING_JOB(s.key), 'change') })) });
  });

  // The hidden fair-use ceilings (`plans/fair-use-admin.ts`): an administrator only, for both reading and changing, because they are never shown to anyone
  // else, the marketing role included.
  app.get('/api/admin/fair-use', { preHandler: [requireAuth, onlyAdmins] }, async (_req, reply) => {
    await syncFairUse(getAccountsStore());
    return reply.header('Cache-Control', 'no-store').send({ sections: fairUseSections() });
  });
  app.put<{ Body: { path?: unknown; value?: unknown } }>('/api/admin/fair-use', { preHandler: [requireAuth, onlyAdmins, requireRecentAuth] }, async (req, reply) => {
    const problem = await changeFairUse(getAccountsStore(), req.body?.path, req.body?.value ?? null, new Date().toISOString());
    if (problem) return reply.status(400).send({ error: problem });
    logger.info('a fair-use ceiling was changed', { event: 'fair_use_change', path: req.body?.path, account: req.userId });
    return reply.send({ sections: fairUseSections() });
  });

  app.get<{ Querystring: { page?: string; limit?: string } }>('/api/admin/accounts', { preHandler: [requireAuth, door('support')] }, async (req, reply) => {
    const paging = pagingOf(req.query);
    const store = getAccountsStore();
    const [waiting, total] = await Promise.all([store.users.listWaiting(paging.limit, paging.offset), store.users.countWaiting()]);
    return reply.send({ ...pageInfo(paging, total), pending: waiting.map(u => ({ id: u.id, email: u.email, created_at: u.created_at, email_confirmed: !!u.email_verified_at })) });
  });

  app.post<{ Params: { id: string } }>('/api/admin/accounts/:id/approve', { preHandler: [requireAuth, door('support', 'change'), requireRecentAuth] }, async (req, reply) => {
    const store = getAccountsStore();
    const user = await store.users.findById(req.params.id);
    // Approving stands for confirming the address only where no mail can confirm it: with a mailer the person opens their link first. And an address the settings name as an
    // administrator's is approved by an administrator, or whoever holds the support job could ask for an account at one nobody uses and let themselves in (S-138).
    if (user?.approved === 0 && admins().has(user.email.toLowerCase()) && !(await requestJobs(req, doors)).admin) return reply.status(403).send({ error: 'only an administrator can approve this address' });
    if (user?.approved === 0 && !user.email_verified_at && getMailer().enabled) return reply.status(409).send({ error: 'the address is not confirmed yet: the person opens the link in their mail first', code: 'email_not_verified' });
    if (!user || !(await store.users.approve(user.id, new Date().toISOString()))) return reply.status(404).send({ error: 'no such account waiting for approval' });
    logger.info('an account was approved', { by: req.userId, userId: user.id });
    if (getMailer().enabled) void sendQuietly(approvedMail(user, signInLink(), await claimWelcome(store, user.id)), 'the approval mail', { userId: user.id });
    return reply.send({ ok: true });
  });

  app.post<{ Params: { id: string } }>('/api/admin/accounts/:id/refuse', { preHandler: [requireAuth, door('support', 'change'), requireRecentAuth] }, async (req, reply) => {
    const user = await getAccountsStore().users.findById(req.params.id);
    // Only one that is still waiting: an approved account's records are its owner's, and are not the administrator's to remove.
    if (!user || user.approved !== 0) return reply.status(404).send({ error: 'no such account waiting for approval' });
    await deleteAccount(user.id);
    logger.info('an account request was refused', { by: req.userId, userId: user.id });
    return reply.send({ ok: true });
  });
}
