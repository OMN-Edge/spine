import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getAccountsStore } from 'spine-core/store/index.js';
import { buildTestApp } from './helpers/app.js';
import { createTestUser } from './helpers/seed.js';
import { resetMailer, type MailMessage } from '../mail/index.js';
import { sendPlanEndMail } from '../plans/plan-mail.js';
import { JOBS } from '../jobs.js';
import { TRIAL_MONTHS } from 'spine-core/billing/plans.js';
import { putSubscription } from './helpers/plans.js';

const DAY = 24 * 3600e3;

/** The two mails a day brings: a cancelled plan's last day, and a trial that has ended with no plan bought. Each once, and to no one else. */
describe('the mail about a plan’s end', () => {
  const saved = { ...process.env };
  let sent: MailMessage[];
  beforeAll(async () => { await buildTestApp(); });
  beforeEach(() => { sent = []; resetMailer({ enabled: true, async send(m) { sent.push(m); } }); process.env.SPINE_BILLING = 'on'; });
  afterEach(() => { process.env = { ...saved }; resetMailer(null); });
  const store = () => getAccountsStore();
  const to = (email: string) => sent.filter(m => m.to === email);
  const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();
  const subscription = (userId: string, endsIn: number, cancel: boolean) => putSubscription(store(), {
    user_id: userId, provider: 'stripe', customer_id: `cus_${userId}`, subscription_id: `sub_${userId}`, interval: 'month', plan: 'essential', status: 'active',
    founding: false, current_period_end: new Date(Date.now() + endsIn).toISOString(), cancel_scheduled: cancel, updated_at: new Date().toISOString(),
  });

  it('tells a cancelled plan on its last day that it ends, and what follows, once; a plan that renews, or ends later, nothing', async () => {
    const ending = await createTestUser('plan-ending@spine.test', { createdAt: ago(200), language: 'ro' });
    const renews = await createTestUser('plan-renews@spine.test', { createdAt: ago(200) });
    const later = await createTestUser('plan-later@spine.test', { createdAt: ago(200) });
    await subscription(ending.id, 6 * 3600e3, true);
    await subscription(renews.id, 6 * 3600e3, false);
    await subscription(later.id, 5 * DAY, true);
    await sendPlanEndMail(store());
    await sendPlanEndMail(store());
    expect(to(ending.email)).toHaveLength(1);
    expect(to(ending.email)[0]!.subject).toMatch(/^Planul tău Esențial se încheie pe /);
    expect(to(ending.email)[0]!.text).toContain('3 pagini noi pe lună');
    expect([to(renews.email), to(later.email)]).toEqual([[], []]);
  });

  it('tells an account whose trial ended in the last days, with no plan, once; one that ended long ago, or still runs, nothing', async () => {
    // A trial lasts three months: one made three months and a day ago has just ended; 200 days in it ended long ago; 30 days in it runs.
    const made = new Date(Date.now() - DAY);
    made.setUTCMonth(made.getUTCMonth() - TRIAL_MONTHS);
    const ended = await createTestUser('trial-ended@spine.test', { createdAt: made.toISOString() });
    const old = await createTestUser('trial-old@spine.test', { createdAt: ago(200) });
    const runs = await createTestUser('trial-runs@spine.test', { createdAt: ago(30) });
    await sendPlanEndMail(store());
    await sendPlanEndMail(store());
    expect(to(ended.email).map(m => m.subject)).toEqual(['Your Spine trial has ended']);
    expect(to(ended.email)[0]!.text).toContain('/plans');
    expect([to(old.email), to(runs.email)]).toEqual([[], []]);
  });

  it('is one of the jobs that run on a clock', () => {
    expect(JOBS.map(j => j.name)).toContain('mailing a plan’s last day and a trial’s end');
  });
});
