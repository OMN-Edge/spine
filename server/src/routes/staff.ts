import type { FastifyInstance } from 'fastify';
import { getAccountsStore } from 'spine-core/store/index.js';
import { requireAuth, requireRecentAuth } from 'spine-core/routes/middleware.js';
import type { JobLevel, NoticeMode } from 'spine-core/store/types.js';
import { meterKey } from 'spine-core/billing/plans.js';
import { billerOf, subscriptionOf, withdrawalOpen } from '../billing/subscription.js';
import { logger } from 'spine-core/logger.js';
import { mailAfter, secondFactorMethod } from '../identity/index.js';
import { jobsMail } from '../staff/mail.js';
import { endAccessWithoutJob } from '../staff/records-access.js';
import { holdsAJob, needs, needsOneOf, requestJobs, type Doors } from '../staff/jobs.js';
import { standingOf } from '../plans/seat.js';
import { pageInfo, pagingOf } from './paging.js';

/**
 * People and their jobs (SECURITY.md M-57): the administrator gives and takes them, each change asks for the password again, is logged with who and when,
 * and mails the person. A job is given only to an account with two-step sign-in on (D17). Also each person's own notice hours (My notices), what waits on
 * Today, and the page of one account: what the server already holds about it, never a record.
 */
const LEVELS: readonly JobLevel[] = ['off', 'look', 'change'];
const MODES: readonly NoticeMode[] = ['each', 'hourly', 'morning'];
const isJobs = (b: unknown): b is { support: boolean; billing: JobLevel; marketing: JobLevel } => {
  const x = b as Record<string, unknown> | null;
  return !!x && typeof x.support === 'boolean' && LEVELS.includes(x.billing as JobLevel) && LEVELS.includes(x.marketing as JobLevel);
};
const none = (j: { support: boolean; billing: JobLevel; marketing: JobLevel }) => !j.support && j.billing === 'off' && j.marketing === 'off';

export async function staffRoutes(app: FastifyInstance, doors: Doors) {
  const { admins } = doors;
  const onlyAdmins = needs(doors, 'service');
  const anyJob = async (req: Parameters<ReturnType<typeof needs>>[0], reply: Parameters<ReturnType<typeof needs>>[1]) => {
    if (!holdsAJob(await requestJobs(req, doors))) return reply.status(403).send({ error: 'this is for the people who hold a job at Spine' });
  };
  const store = () => getAccountsStore();

  /** One person's row on the People page. */
  const personOf = async (userId: string) => {
    const s = store();
    const [user, row, held] = await Promise.all([s.users.findById(userId), s.staff.get(userId), s.staff.heldBy(userId)]);
    if (!user) return null;
    const key = await s.staff.supportKey();
    return {
      id: user.id, email: user.email, name: user.display_name ?? null, time_zone: user.time_zone ?? null,
      admin: admins().has(user.email.toLowerCase()),
      support: row?.support ?? false, billing: row?.billing ?? 'off', marketing: row?.marketing ?? 'off',
      two_step: !!(await secondFactorMethod(user)),
      holds_key: !!key && held.some(h => h.key_id === key.id && (h.sealed || h.boxed)),
      key_opened: !!key && held.some(h => h.key_id === key.id && h.sealed),
      notices: row ? { days: row.notice_days, from: row.notice_from, to: row.notice_to, mode: row.notice_mode } : null,
    };
  };

  app.get('/api/admin/people', { preHandler: [requireAuth, onlyAdmins] }, async (_req, reply) => {
    const s = store();
    const rows = await s.staff.list();
    const named = await Promise.all([...admins()].map(email => s.users.findByEmail(email)));
    const ids = [...new Set([...named.flatMap(u => (u ? [u.id] : [])), ...rows.map(r => r.user_id)])];
    const people = (await Promise.all(ids.map(personOf))).filter(p => p && (p.admin || p.support || p.billing !== 'off' || p.marketing !== 'off'));
    return reply.header('Cache-Control', 'no-store').send({ people });
  });

  const change = async (req: { userId: string }, userId: string, jobs: { support: boolean; billing: JobLevel; marketing: JobLevel }, kind: 'job_given' | 'job_changed') => {
    const s = store();
    const at = new Date().toISOString();
    const before = await s.staff.get(userId);
    await s.staff.put(userId, jobs, req.userId, at);
    // Support taken away: the server stops giving them the key at once (a browser that opened it has held it: section 3 of the design).
    if (before?.support && !jobs.support) await s.staff.removeHolder(userId);
    await endAccessWithoutJob(admins());
    await s.staff.log({ at, actor_id: req.userId, subject_id: userId, kind, detail: JSON.stringify(jobs) });
  };

  app.post<{ Body: { email?: unknown; support?: unknown; billing?: unknown; marketing?: unknown } }>('/api/admin/people', { preHandler: [requireAuth, onlyAdmins, requireRecentAuth], config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { email, ...jobs } = req.body ?? {};
    if (typeof email !== 'string' || !email.includes('@') || email.length > 320 || !isJobs(jobs) || none(jobs)) return reply.status(400).send({ error: 'the address of a Spine account and at least one job are needed' });
    const user = await store().users.findByEmail(email.trim().toLowerCase());
    if (!user || user.approved !== 1) return reply.status(404).send({ error: 'there is no Spine account at this address', code: 'no_account' });
    if (admins().has(user.email.toLowerCase())) return reply.status(409).send({ error: 'this person is an administrator, named in the settings', code: 'administrator' });
    if ((doors.secondStep ?? true) && !(await secondFactorMethod(user))) return reply.status(409).send({ error: 'a job is given only to an account with two-step sign-in on', code: 'needs_second_factor' });
    const before = await store().staff.get(user.id);
    await change(req, user.id, jobs, before && !none(before) ? 'job_changed' : 'job_given');
    mailAfter(user.id, jobsMail(user, jobs), 'jobs');
    return reply.send({ person: await personOf(user.id) });
  });

  app.put<{ Params: { id: string }; Body: { support?: unknown; billing?: unknown; marketing?: unknown } }>('/api/admin/people/:id', { preHandler: [requireAuth, onlyAdmins, requireRecentAuth] }, async (req, reply) => {
    const jobs = req.body ?? {};
    if (!isJobs(jobs)) return reply.status(400).send({ error: 'support, billing and marketing are needed' });
    const user = await store().users.findById(req.params.id);
    if (!user || !(await store().staff.get(user.id))) return reply.status(404).send({ error: 'no such person' });
    if (none(jobs)) {
      await store().staff.remove(user.id);
      await store().staff.removeHolder(user.id);
      await endAccessWithoutJob(admins());
      await store().staff.log({ at: new Date().toISOString(), actor_id: req.userId, subject_id: user.id, kind: 'job_taken', detail: null });
    } else {
      if ((doors.secondStep ?? true) && !(await secondFactorMethod(user))) return reply.status(409).send({ error: 'a job is given only to an account with two-step sign-in on', code: 'needs_second_factor' });
      await change(req, user.id, jobs, 'job_changed');
    }
    mailAfter(user.id, jobsMail(user, jobs), 'jobs');
    return reply.send({ person: none(jobs) ? null : await personOf(user.id) });
  });

  // The operator's log: who gave or took a job, who received the support key, that a person deleted a conversation with support. Names are read now, so an erased account reads as one.
  app.get<{ Querystring: { page?: string; limit?: string } }>('/api/admin/log', { preHandler: [requireAuth, onlyAdmins] }, async (req, reply) => {
    const s = store();
    const paging = pagingOf(req.query);
    const [rows, total] = await Promise.all([s.staff.logPage(paging.limit, paging.offset), s.staff.logCount()]);
    const name = async (id: string | null) => {
      if (!id) return null;
      const u = await s.users.findById(id);
      return u ? (u.display_name || u.email) : null;
    };
    const lines = await Promise.all(rows.map(async r => ({ at: r.at, kind: r.kind, actor: await name(r.actor_id), subject: await name(r.subject_id), detail: r.detail ? JSON.parse(r.detail) as unknown : null })));
    return reply.header('Cache-Control', 'no-store').send({ lines, ...pageInfo(paging, total) });
  });

  // My notices: the days and hours a person answers, in their own zone, and how they want to be told by day (section 5 of the design).
  app.get('/api/admin/notices', { preHandler: [requireAuth, anyJob] }, async (req, reply) => {
    const [row, user] = await Promise.all([store().staff.get(req.userId), store().users.findById(req.userId)]);
    return reply.header('Cache-Control', 'no-store').send({
      notices: row ? { days: row.notice_days, from: row.notice_from, to: row.notice_to, mode: row.notice_mode, languages: row.read_languages ? row.read_languages.split(',') : [] } : { days: '1111111', from: 480, to: 1080, mode: 'each', languages: [] },
      time_zone: user?.time_zone ?? null,
    });
  });
  app.put<{ Body: { days?: unknown; from?: unknown; to?: unknown; mode?: unknown; languages?: unknown } }>('/api/admin/notices', { preHandler: [requireAuth, anyJob] }, async (req, reply) => {
    const { days, from, to, mode, languages } = req.body ?? {};
    const langs = Array.isArray(languages) ? languages.filter((l): l is string => typeof l === 'string' && /^[a-z]{2}$/.test(l)).slice(0, 20) : [];
    const minute = (v: unknown) => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 1440;
    if (typeof days !== 'string' || !/^[01]{7}$/.test(days) || !minute(from) || !minute(to) || (from as number) >= (to as number) || !MODES.includes(mode as NoticeMode)) {
      return reply.status(400).send({ error: 'seven days, a start before the end, and a way to be told are needed' });
    }
    await store().staff.setNotices(req.userId, { days, from: from as number, to: to as number, mode: mode as NoticeMode, languages: langs.join(',') }, new Date().toISOString());
    return reply.send({ ok: true });
  });

  // What waits for support, for Today: counts and the oldest time, never a name.
  app.get('/api/admin/today', { preHandler: [requireAuth, anyJob] }, async (req, reply) => {
    const jobs = await requestJobs(req, doors);
    return reply.header('Cache-Control', 'no-store').send({ jobs, support: jobs.support ? await store().support.counts() : null });
  });

  // One account, found by its address or name: support's and billing's. A search names at most twenty, and is limited by the minute.
  const accountDoor = needsOneOf(doors, [['support', 'look'], ['billing', 'look']]);
  // A POST, so the name or the address looked for is in no request log (S-140).
  app.post<{ Body: { q?: unknown } }>('/api/admin/accounts/find', { preHandler: [requireAuth, accountDoor], config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
    const q = typeof req.body?.q === 'string' ? req.body.q.trim().toLowerCase() : '';
    if (q.length < 3 || q.length > 200) return reply.status(400).send({ error: 'three letters of an address or a name, at least' });
    const s = store();
    const found: Array<{ id: string; email: string; name: string | null }> = [];
    for (const u of await s.users.list()) {
      if (found.length >= 20) break;
      if (u.email.toLowerCase().includes(q)) { const full = await s.users.findById(u.id); found.push({ id: u.id, email: u.email, name: full?.display_name ?? null }); continue; }
      const full = await s.users.findById(u.id);
      if (full?.display_name?.toLowerCase().includes(q)) found.push({ id: u.id, email: u.email, name: full.display_name });
    }
    return reply.header('Cache-Control', 'no-store').send({ accounts: found });
  });

  app.get<{ Params: { id: string } }>('/api/admin/accounts/:id/view', { preHandler: [requireAuth, accountDoor] }, async (req, reply) => {
    const s = store();
    const user = await s.users.findById(req.params.id);
    if (!user) return reply.status(404).send({ error: 'no such account' });
    const jobs = await requestJobs(req, doors);
    const now = new Date();
    const standing = await standingOf(s, user.id, now);
    const e = standing?.entitlements ?? null;
    const [sub, sessions, withdrawal, requests] = await Promise.all([subscriptionOf(s, user.id), s.sessions.list(user.id), withdrawalOpen(s, user.id), s.support.ofUser(user.id)]);
    const used = e ? await Promise.all([s.usage.aiUsed(user.id, meterKey('pages', e, now)), s.usage.aiUsed(user.id, meterKey('messages', e, now))]) : [0, 0];
    logger.info('an account was looked at', { event: 'account_viewed', by: req.userId, account: user.id });
    return reply.header('Cache-Control', 'no-store').send({
      account: {
        id: user.id, email: user.email, name: user.display_name ?? null, language: user.language ?? null, time_zone: user.time_zone ?? null,
        created_at: user.created_at, approved: user.approved === 1, email_confirmed: !!user.email_verified_at, two_step: !!(await secondFactorMethod(user)),
        plan: e ? { plan: e.plan, trial: e.aiPeriod === 'trial', seat: standing?.seat ?? 'none', pages: Number.isFinite(e.allowance.pages) ? e.allowance.pages : null } : null,
        // Payments are billing's and the administrator's; support sees the plan and its state.
        subscription: sub ? { plan: sub.plan, interval: sub.interval, status: sub.status, until: sub.current_period_end, ends: sub.cancel_scheduled, provider: jobs.billing !== 'off' || jobs.admin ? billerOf(sub) : null } : null,
        this_month: { pages: used[0]!, questions: used[1]! },
        sessions: sessions.length, last_seen: sessions.reduce<string | null>((a, x) => (!a || x.last_seen_at > a ? x.last_seen_at : a), null),
        withdrawal: withdrawal ? { requested_at: withdrawal.requested_at } : null,
        requests: requests.length,
      },
    });
  });
}
