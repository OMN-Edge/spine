import { publicUrl } from 'spine-core/config.js';
import type { AccountsStore, SubscriptionRecord } from 'spine-core/store/types.js';
import { PLANS, trialEnd } from 'spine-core/billing/plans.js';
import { getAccountsStore } from 'spine-core/store/index.js';
import { logger } from 'spine-core/logger.js';
import { composeMail } from '../mail/layout.js';
import { getMailer, type MailMessage } from '../mail/index.js';
import { recipientLanguage, recipientTimeZone, tm, type Recipient } from '../mail/i18n.js';
import { mailDay } from '../mail/when.js';
import { standingOf } from '../plans/seat.js';
import { billingOn } from './config.js';

/**
 * What an account is told of its plan's payment, in the account page's own words (the plan card's): that a payment did not go through and is tried again, that the
 * plan is paused after the last try, and that it is back once paid. Sent when the provider's message moves the row there, so a message told twice mails once. No
 * amount and nothing of the records; the account page has the rest.
 */
export function paymentFailedMail(to: Recipient): MailMessage {
  const lang = recipientLanguage(to);
  return composeMail({
    to,
    subject: tm(lang, 'Your payment did not go through'),
    heading: tm(lang, 'Your payment did not go through'),
    intro: [tm(lang, 'Your last payment did not go through. It is tried again over the next days, and your plan continues meanwhile; update your payment method to keep it.')],
    action: { label: tm(lang, 'Update payment method'), url: publicUrl('/account') },
    kind: 'purchase',
  });
}

export function planPausedMail(to: Recipient): MailMessage {
  const lang = recipientLanguage(to);
  return composeMail({
    to,
    subject: tm(lang, 'Your plan is paused'),
    heading: tm(lang, 'Your plan is paused'),
    intro: [tm(lang, 'Your paid plan is paused: its payment did not go through. Your records are all here; the free plan’s limits apply until the payment is made, and then your plan resumes as it was.')],
    action: { label: tm(lang, 'Try the payment again'), url: publicUrl('/account') },
    kind: 'purchase',
  });
}

export function planResumedMail(to: Recipient): MailMessage {
  const lang = recipientLanguage(to);
  return composeMail({
    to,
    subject: tm(lang, 'Your plan is back'),
    heading: tm(lang, 'Your plan is back'),
    intro: [tm(lang, 'The payment went through and your plan resumed as it was.')],
    action: { label: tm(lang, 'Open your account'), url: publicUrl('/account') },
    kind: 'purchase',
  });
}

/** Which mail a change of the row calls for, if any: into past due (from a plan that was paid), into paused, and out of paused into a running plan. */
export function planMailFor(previous: SubscriptionRecord | null, next: SubscriptionRecord): 'failed' | 'paused' | 'resumed' | null {
  const was = previous?.status ?? null;
  if (was === next.status) return null;
  if (next.status === 'past_due' && (was === 'active' || was === 'trialing')) return 'failed';
  if (next.status === 'paused') return 'paused';
  if (was === 'paused' && (next.status === 'active' || next.status === 'trialing')) return 'resumed';
  return null;
}

const MAILS = { failed: paymentFailedMail, paused: planPausedMail, resumed: planResumedMail } as const;

/** The `changed` of Spine's plan mapping: mails the account when its row moved into one of the states above. A failure to send is logged, never the message's. */
export async function tellOfPlanChange(userId: string, previous: SubscriptionRecord | null, next: SubscriptionRecord): Promise<void> {
  const which = planMailFor(previous, next);
  const mailer = getMailer();
  if (!which || !mailer.enabled) return;
  const user = await getAccountsStore().users.findById(userId);
  if (!user) return;
  await mailer.send(MAILS[which](user)).catch(err => logger.warn('a mail about a plan’s payment could not be sent', { which, reason: err instanceof Error ? err.message : String(err) }));
}

const DAY_MS = 24 * 3600e3;
/** How long after its day a trial's end is still told: a job that did not run for a day or two still tells it, and an account whose trial ended long before this mail existed is not told now. */
const TRIAL_ENDED_WINDOW_MS = 3 * DAY_MS;
const PLAN_WORDS: Record<string, string> = { premium: 'Premium', essential: 'Essential', family: 'Family' };

/** What the free plan goes on doing, with its numbers from the plan (the trial's mail says the same). */
const freePlanSays = (lang: ReturnType<typeof recipientLanguage>) =>
  tm(lang, 'Everything you added stays, and you can see and export it. On the free plan, Spine goes on reading {pages} new pages a month while you keep fewer than {kept}. Questions to the assistant need Essential; translation needs Premium.', { pages: PLANS.free.allowance.pages, kept: PLANS.free.keptPages ?? 0 });

/** A plan the account cancelled, on its last day: that it ends as asked, what stays, and what it has after (its trial, if that still runs, or the free plan). */
export function planEndsMail(to: Recipient, plan: string, endsOn: string, trialUntil: string | null): MailMessage {
  const lang = recipientLanguage(to);
  const date = mailDay(lang, endsOn, recipientTimeZone(to));
  const name = tm(lang, PLAN_WORDS[plan] ?? 'Premium');
  return composeMail({
    to,
    subject: tm(lang, 'Your {plan} plan ends on {date}', { plan: name, date }),
    heading: tm(lang, 'Your {plan} plan ends on {date}', { plan: name, date }),
    intro: [
      tm(lang, 'You cancelled it, and it ends at the end of what you paid for. Nothing more is charged.'),
      trialUntil ? tm(lang, 'Your trial goes on after it, until {date}.', { date: mailDay(lang, trialUntil, recipientTimeZone(to)) }) : freePlanSays(lang),
    ],
    action: { label: tm(lang, 'See the plans'), url: publicUrl('/plans') },
    kind: 'purchase',
  });
}

/** The day after a trial ends: it has, what stays, and what the free plan goes on doing. Account mail, not a note: it says what changed. */
export function trialEndedMail(to: Recipient): MailMessage {
  const lang = recipientLanguage(to);
  return composeMail({
    to,
    subject: tm(lang, 'Your Spine trial has ended'),
    heading: tm(lang, 'Your Spine trial has ended'),
    intro: [freePlanSays(lang)],
    action: { label: tm(lang, 'See the plans'), url: publicUrl('/plans') },
  });
}

const claim = async (store: AccountsStore, userId: string, key: string): Promise<boolean> => (await store.usage.aiAdd(userId, key, 1)) === 1;

/**
 * The hourly pass for the two mails a day brings: a cancelled plan in its last day, and a trial that ended in the last three days with no plan bought. Each is claimed
 * under the account (by the plan's end for the first), so any number of runs at once mail it once. Answers how many were sent.
 */
export async function sendPlanEndMail(store: AccountsStore, now: Date = new Date()): Promise<number> {
  const mailer = getMailer();
  if (!mailer.enabled || !billingOn()) return 0;
  let sent = 0;
  const total = await store.billing.subscriptionCount();
  for (let offset = 0; offset < total; offset += 500) {
    for (const sub of await store.billing.subscriptions(500, offset)) {
      const end = sub.current_period_end ? Date.parse(sub.current_period_end) : NaN;
      if (!sub.cancel_scheduled || sub.status !== 'active' || !(end > now.getTime() && end - now.getTime() <= DAY_MS)) continue;
      const user = await store.users.findById(sub.user_id);
      if (!user || !(await claim(store, user.id, `mail:planend:${sub.current_period_end!.slice(0, 10)}`))) continue;
      const trial = Date.parse(trialEnd(user));
      await mailer.send(planEndsMail(user, sub.plan, sub.current_period_end!, trial > end ? new Date(trial).toISOString() : null))
        .then(() => { sent++; }, err => logger.warn('a mail about a plan’s end could not be sent', { reason: err instanceof Error ? err.message : String(err) }));
    }
  }
  for (const row of await store.users.list()) {
    if (!row.email_verified_at || row.approved === 0) continue;
    const user = await store.users.findById(row.id);
    if (!user) continue;
    const ended = Date.parse(trialEnd(user));
    if (!(ended <= now.getTime() && now.getTime() - ended <= TRIAL_ENDED_WINDOW_MS)) continue;
    if ((await standingOf(store, user.id, now))?.entitlements.plan !== 'free' || !(await claim(store, user.id, 'mail:trialended'))) continue;
    await mailer.send(trialEndedMail(user))
      .then(() => { sent++; }, err => logger.warn('a mail about a trial’s end could not be sent', { reason: err instanceof Error ? err.message : String(err) }));
  }
  return sent;
}
