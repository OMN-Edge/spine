import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getAccountsStore } from 'spine-core/store/index.js';
import { buildTestApp, loginAs } from './helpers/app.js';
import { createTestUser } from './helpers/seed.js';
import { issueUserToken, newSignInMail } from '../identity/index.js';
import { resetMailer, type Mailer, type MailMessage } from '../mail/index.js';
import { nudgeMail, planThatFits, sendLifecycleMail, sendWelcome, trialEndsMail, unsubscribeToken, userOfUnsubscribeToken } from '../lifecycle.js';
import { JOBS } from '../jobs.js';
import { settingOf } from '../operator-settings.js';
import { mailDay } from '../mail/when.js';
import { PLANS } from 'spine-core/billing/plans.js';

const BILLING = { SPINE_BILLING: 'on', STRIPE_SECRET_KEY: ['sk', 'test', 'x'].join('_'), STRIPE_WEBHOOK_SECRET: 'whsec_test' };
const DAY = 24 * 3600e3;

/** The mail about using Spine: a welcome, a reminder now and then, and two weeks before a trial ends what was done and the plan that fits. No medical content, ever. */
describe('the mail about using Spine', () => {
  const saved = { ...process.env };
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  let sent: MailMessage[];
  const fakeMailer: Mailer = { get enabled() { return true; }, async send(m) { sent.push(m); } };
  beforeAll(async () => { app = await buildTestApp(); });
  beforeEach(() => { sent = []; resetMailer(fakeMailer); });
  afterEach(() => { process.env = { ...saved }; resetMailer(null); });
  const store = () => getAccountsStore();
  const to = (email: string) => sent.filter(m => m.to === email);

  it('welcomes an account once, when its address is confirmed, with the first step and nothing of its records', async () => {
    const user = await createTestUser('life-welcome@spine.test', { verified: false, language: 'fr' });
    const token = await issueUserToken(user.id, 'verify', 60_000);
    expect((await app.inject({ method: 'POST', url: '/api/auth/verify', payload: { token } })).statusCode).toBe(200);
    expect(to(user.email)).toHaveLength(1);
    const mail = to(user.email)[0]!;
    expect(mail.subject).toBe('Bienvenue dans Spine');
    expect(mail.text).toContain('/upload');
    expect(await sendWelcome(store(), user.id)).toBe(false);
    expect(to(user.email)).toHaveLength(1);
  });

  it('sends no reminder unless the operator set an interval, and then one an interval, counted from the account’s day or the last one', async () => {
    const user = await createTestUser('life-nudge@spine.test', { createdAt: new Date(Date.now() - 100 * DAY).toISOString() });
    expect(await settingOf(store(), 'mail.nudge_days', {})).toBeNull();
    expect(await settingOf(store(), 'mail.nudge_days', { SPINE_NUDGE_DAYS: '3' })).toBeNull();
    expect(await settingOf(store(), 'mail.nudge_days', { SPINE_NUDGE_DAYS: '60' })).toBe(60);
    await sendLifecycleMail(store());
    expect(to(user.email)).toHaveLength(0);
    process.env.SPINE_NUDGE_DAYS = '60';
    await sendLifecycleMail(store());
    expect(to(user.email)).toHaveLength(1);
    expect(to(user.email)[0]!.subject).toBe('Had an appointment lately?');
    // The same day, and thirty days on, nothing; sixty days on, another.
    await sendLifecycleMail(store());
    await sendLifecycleMail(store(), new Date(Date.now() + 30 * DAY));
    expect(to(user.email)).toHaveLength(1);
    await sendLifecycleMail(store(), new Date(Date.now() + 61 * DAY));
    expect(to(user.email)).toHaveLength(2);
  });

  it('is not sent to an address that is not confirmed or an account not approved, nor with no mailer', async () => {
    process.env.SPINE_NUDGE_DAYS = '30';
    const old = new Date(Date.now() - 100 * DAY).toISOString();
    const unverified = await createTestUser('life-unverified@spine.test', { verified: false, createdAt: old });
    const unapproved = await createTestUser('life-unapproved@spine.test', { approved: false, createdAt: old });
    await sendLifecycleMail(store());
    expect([to(unverified.email), to(unapproved.email)]).toEqual([[], []]);
    resetMailer({ get enabled() { return false; }, async send() { throw new Error('no mailer'); } });
    expect(await sendLifecycleMail(store())).toBe(0);
  });

  it('stops the reminder and the trial mail for an account that used the link, and for no other', async () => {
    process.env.SPINE_NUDGE_DAYS = '30';
    const old = new Date(Date.now() - 100 * DAY).toISOString();
    const stops = await createTestUser('life-stops@spine.test', { createdAt: old });
    const stays = await createTestUser('life-stays@spine.test', { createdAt: old });
    const res = await app.inject({ method: 'POST', url: '/api/mail/unsubscribe', payload: { token: unsubscribeToken(stops.id) } });
    expect(res.statusCode).toBe(200);
    await sendLifecycleMail(store());
    expect(to(stops.email)).toHaveLength(0);
    expect(to(stays.email)).toHaveLength(1);
    // A token that is not ours, or is another account’s with a changed id, is refused and changes nothing: the page says the link is incomplete, never that the mails stopped.
    for (const token of [`${stays.id}.${'0'.repeat(32)}`, stays.id, '', undefined]) {
      const refused = await app.inject({ method: 'POST', url: '/api/mail/unsubscribe', payload: { token } });
      expect(refused.statusCode).toBe(400);
      expect(refused.json()).toMatchObject({ code: 'invalid_link' });
    }
    expect((await app.inject({ method: 'POST', url: `/api/mail/unsubscribe/${stays.id}.cut`, headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: 'List-Unsubscribe=One-Click' })).statusCode).toBe(400);
    expect(userOfUnsubscribeToken(`${stays.id}.${unsubscribeToken(stops.id).split('.')[1]}`)).toBeNull();
    expect(userOfUnsubscribeToken(unsubscribeToken(stays.id))).toBe(stays.id);
    expect(userOfUnsubscribeToken(42)).toBeNull();
    await sendLifecycleMail(store(), new Date(Date.now() + 40 * DAY));
    expect(to(stops.email)).toHaveLength(0);
    expect(to(stays.email)).toHaveLength(2);
  });

  it('lets the mail program stop them in one click, and the account turn them on again from its page', async () => {
    process.env.SPINE_NUDGE_DAYS = '30';
    process.env.SPINE_OPERATOR_CONTACT = 'support@example.org';
    const old = new Date(Date.now() - 100 * DAY).toISOString();
    const user = await createTestUser('life-oneclick@spine.test', { createdAt: old });
    await sendLifecycleMail(store());
    const nudge = to(user.email)[0]!;
    // The two headers a mail program looks for, on the mails that can be stopped and no other; a reply goes to the operator's address.
    expect(nudge.unsubscribe?.url).toMatch(/\/api\/mail\/unsubscribe\/[^/]+$/);
    expect(nudge.replyTo).toBe('support@example.org');
    expect(newSignInMail({ email: user.email }, old).unsubscribe).toBeUndefined();
    // A mail program posts the form RFC 8058 names, from no page of ours.
    const url = new URL(nudge.unsubscribe!.url);
    const click = await app.inject({ method: 'POST', url: url.pathname, headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: 'List-Unsubscribe=One-Click' });
    expect(click.statusCode).toBe(200);
    await sendLifecycleMail(store(), new Date(Date.now() + 40 * DAY));
    expect(to(user.email)).toHaveLength(1);
    // Turned on again from the account page, the next one is sent; off again, it is not.
    const cookie = await loginAs(app, user.email, user.password);
    expect((await app.inject({ method: 'GET', url: '/api/account/notes', headers: { cookie } })).json()).toEqual({ on: false });
    expect((await app.inject({ method: 'PUT', url: '/api/account/notes', headers: { cookie }, payload: { on: true } })).json()).toEqual({ on: true });
    await sendLifecycleMail(store(), new Date(Date.now() + 80 * DAY));
    expect(to(user.email)).toHaveLength(2);
    expect((await app.inject({ method: 'PUT', url: '/api/account/notes', headers: { cookie }, payload: { on: false } })).statusCode).toBe(200);
    await sendLifecycleMail(store(), new Date(Date.now() + 120 * DAY));
    expect(to(user.email)).toHaveLength(2);
  });

  it('tells a trial account two weeks before it ends what it did and the plan that fits, once, and an account past that nothing', async () => {
    Object.assign(process.env, BILLING);
    const day = (n: number) => new Date(Date.now() - n * DAY).toISOString();
    // A trial lasts three months (90 days or so): 80 days in is under two weeks from the end; 30 days in is not.
    const near = await createTestUser('life-trial-near@spine.test', { createdAt: day(80) });
    const far = await createTestUser('life-trial-far@spine.test', { createdAt: day(30) });
    await store().usage.aiAdd(near.id, 'total:pages', 37);
    await store().usage.aiAdd(near.id, 'total:messages', 5);
    await sendLifecycleMail(store());
    expect(to(far.email)).toHaveLength(0);
    expect(to(near.email)).toHaveLength(1);
    const mail = to(near.email)[0]!;
    expect(mail.subject).toMatch(/^Your Spine trial ends on \d+ \w+ \d{4}$/);
    expect(mail.text).toMatch(/37/);
    expect(mail.text).toContain('You asked 5 questions: that is what Essential is for.');
    // The free plan goes on reading: the mail does not say that adding needs a plan, and its button opens the plans.
    expect(mail.text).toContain('Spine goes on reading 3 new pages a month while you keep fewer than 50.');
    expect(mail.text).not.toMatch(/need a plan/);
    expect(mail.text).toContain('/plans');
    expect(mail.text).toContain('/unsubscribe#');
    await sendLifecycleMail(store());
    expect(to(near.email)).toHaveLength(1);
  });

  it('counts the two weeks from the trial of an account that waited, which starts on the day it was approved', async () => {
    Object.assign(process.env, BILLING);
    const day = (n: number) => new Date(Date.now() - n * DAY).toISOString();
    // Asked for 80 days ago and approved 30 days ago: its trial has two months left, so nothing is due. Approved 80 days ago, it is.
    const late = await createTestUser('life-waited-late@spine.test', { createdAt: day(85), approved: false });
    const early = await createTestUser('life-waited-early@spine.test', { createdAt: day(85), approved: false });
    await store().users.approve(late.id, day(30));
    await store().users.approve(early.id, day(80));
    await sendLifecycleMail(store());
    expect(to(late.email).filter(m => m.subject.startsWith('Your Spine trial ends'))).toHaveLength(0);
    const end = new Date(day(80));
    end.setUTCMonth(end.getUTCMonth() + 3);
    expect(to(early.email).map(m => m.subject)).toContain(`Your Spine trial ends on ${mailDay('en', end.toISOString().slice(0, 10))}`);
  });

  it('runs in a job that has plans on and none of the payment provider’s settings, as the hourly job and the relay are deployed', async () => {
    Object.assign(process.env, { SPINE_BILLING: 'on', SPINE_NUDGE_DAYS: '30' });
    for (const k of ['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET']) delete process.env[k];
    const old = await createTestUser('life-job@spine.test', { createdAt: new Date(Date.now() - 100 * DAY).toISOString() });
    await expect(sendLifecycleMail(store())).resolves.toBeGreaterThanOrEqual(1);
    expect(to(old.email)).toHaveLength(1);
  });

  it('takes the free plan’s numbers from the plan, and gives an account that did nothing the first step, not a table of noughts', () => {
    const to = { email: 'a@example.org' };
    const pages = PLANS.free.allowance.pages;
    try {
      (PLANS.free.allowance as { pages: number }).pages = 7;
      expect(trialEndsMail(to, 'u-1', { endsOn: '2027-01-15', pages: 4, questions: 0, translated: 0, fits: 'free' }).text).toContain('reading 7 new pages a month');
    } finally { (PLANS.free.allowance as { pages: number }).pages = pages; }
    const none = trialEndsMail(to, 'u-1', { endsOn: '2027-01-15', pages: 0, questions: 0, translated: 0, fits: 'free' });
    expect(none.text).toContain('You have not added anything yet.');
    expect(none.text).not.toContain('Pages read');
    expect(none.text).toContain('/upload');
    expect(trialEndsMail(to, 'u-1', { endsOn: '2027-01-15', pages: 9, questions: 2, translated: 12, fits: 'premium' }).text).toContain('You translated 12 pages: that is what Premium is for.');
  });

  it('chooses the plan from what was done: translation is Premium’s, questions are Essential’s, the rest the free plan’s', () => {
    expect([planThatFits({ questions: 0, translated: 0 }), planThatFits({ questions: 4, translated: 0 }), planThatFits({ questions: 0, translated: 2 }), planThatFits({ questions: 9, translated: 1 })]).toEqual(['free', 'essential', 'premium', 'premium']);
  });

  it('says nothing of what an account holds, whatever the account', () => {
    const everything = [
      nudgeMail({ email: 'a@example.org', language: 'de' }, 'u-1'),
      trialEndsMail({ email: 'a@example.org', language: 'ro' }, 'u-1', { endsOn: '2027-01-15', pages: 3, questions: 2, translated: 1, fits: 'premium' }),
    ].map(m => m.text).join('\n');
    expect(everything).not.toMatch(/diagnos|analiz|blood|sânge|Blut|result|rezultat|medic/i);
  });

  it('is one of the jobs that run on a clock', () => {
    expect(JOBS.map(j => j.name)).toContain('mailing the reminders and the trial summaries');
  });
});
