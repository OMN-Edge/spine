import { getAccountsStore } from 'spine-core/store/index.js';
import type { AccountsStore, UserRecord } from 'spine-core/store/types.js';
import { publicUrl } from 'spine-core/config.js';
import { logger } from 'spine-core/logger.js';
import { sendQuietly, type MailMessage } from '../mail/index.js';
import { composeMail } from '../mail/layout.js';
import { recipientLanguage, tm, tmn } from '../mail/i18n.js';
import { mailMoment } from '../mail/when.js';
import { adminEmails, alertEmail } from '../config.js';
import { DEFAULT_HOURS, localParts, within, type Hours } from './hours.js';
import { jobsOf, may, type Job } from './jobs.js';
import { supportEvents } from './events.js';
import { reasonOf } from '../failure.js';
import { billing } from '../billing/client.js';

/**
 * The people who hold a job are told what waits (DESIGN-10 section 5, D14, D15): at the start of their own day, one mail if anything of their jobs waits;
 * during their day, a mail for each new request (at most one in fifteen minutes), one an hour while something waits, or nothing more, as each chose; outside
 * their hours, nothing. The older mails (an account near a ceiling, the AI budget's steps, an invoice that stopped) go to `SPINE_ALERT_EMAIL` and the people
 * of their job by the same rule: outside a person's hours they wait, since the morning mail says what is still true then. Counts and times, never a name,
 * an address or a word of a request (SECURITY.md P8).
 */
interface Person { user: UserRecord; hours: Hours; mode: 'each' | 'hourly' | 'morning' }

async function people(store: AccountsStore, admins: Set<string>): Promise<Person[]> {
  const out: Person[] = [];
  const seen = new Set<string>();
  for (const row of await store.staff.list()) {
    const user = await store.users.findById(row.user_id);
    if (!user) continue;
    seen.add(user.id);
    if (!row.support && row.billing === 'off' && row.marketing === 'off' && !admins.has(user.email.toLowerCase())) continue;
    out.push({ user, hours: { days: row.notice_days, from: row.notice_from, to: row.notice_to, zone: user.time_zone || 'UTC' }, mode: row.notice_mode });
  }
  for (const email of admins) {
    const user = await store.users.findByEmail(email);
    if (user && !seen.has(user.id)) out.push({ user, hours: { ...DEFAULT_HOURS, zone: user.time_zone || 'UTC' }, mode: 'each' });
  }
  return out;
}

/** What waits under the jobs a person holds, in sentences of their language. */
async function waitsFor(store: AccountsStore, p: Person, admins: Set<string>): Promise<string[]> {
  const jobs = await jobsOf(p.user.id, admins);
  const lang = recipientLanguage(p.user);
  const lines: string[] = [];
  if (may(jobs, 'support')) {
    const c = await store.support.counts();
    if (c.waiting > 0) lines.push(tmn(lang, c.waiting, '{n} person waits for an answer, since {when}.', '{n} people wait for an answer, the oldest since {when}.', { when: mailMoment(lang, c.oldest_waiting_at!, p.user.time_zone) }));
    const approvals = await store.users.countWaiting();
    if (approvals > 0) lines.push(tmn(lang, approvals, '{n} account waits for approval.', '{n} accounts wait for approval.'));
    const apps = (await store.apps.waiting()).length;
    if (apps > 0) lines.push(tmn(lang, apps, '{n} clinic app waits for review.', '{n} clinic apps wait for review.'));
    const practices = (await store.practices.waiting()).length;
    if (practices > 0) lines.push(tmn(lang, practices, '{n} practice waits for review.', '{n} practices wait for review.'));
  }
  if (may(jobs, 'billing')) {
    const { withdrawals_open: withdrawals, invoices } = await billing().admin.counts();
    if (withdrawals > 0) lines.push(tmn(lang, withdrawals, '{n} request to withdraw waits for a decision.', '{n} requests to withdraw wait for a decision.'));
    if (invoices.failed + invoices.check > 0) lines.push(tmn(lang, invoices.failed + invoices.check, '{n} invoice stopped and waits.', '{n} invoices stopped and wait.'));
  }
  return lines;
}

const waitsMail = (p: Person, lines: string[], first: boolean): MailMessage => {
  const lang = recipientLanguage(p.user);
  return composeMail({
    to: p.user,
    subject: tm(lang, 'What waits for you at Spine'),
    heading: first ? tm(lang, 'Good morning. This waits for you at Spine') : tm(lang, 'What waits for you at Spine'),
    intro: lines,
    action: { label: tm(lang, 'Open Today'), url: publicUrl('/admin') },
    outro: [tm(lang, 'Nothing of what anyone wrote is in this mail.')],
  });
};

const send = async (message: MailMessage, what: string) => { await sendQuietly(message, 'a notice to the people who answer', { what }); };

/**
 * The hourly pass (`jobs.ts`): for each person whose day starts within this hour, the morning mail; for each who chose one an hour, the hourly one while
 * support waits. Claimed in the database, so two instances send one mail.
 */
export async function noticeStaff(now: Date = new Date(), admins: Set<string> = adminEmails()): Promise<number> {
  const store = getAccountsStore();
  let sent = 0;
  for (const p of await people(store, admins)) {
    const local = localParts(now, p.hours.zone);
    if (!within(p.hours, now)) continue;
    if (local.minute < p.hours.from + 60) {
      if (!(await store.staff.claimMorning(p.user.id, local.day))) continue;
      const lines = await waitsFor(store, p, admins);
      if (lines.length > 0) { await send(waitsMail(p, lines, true), 'morning'); sent++; }
      continue;
    }
    if (p.mode !== 'hourly') continue;
    const jobs = await jobsOf(p.user.id, admins);
    if (!may(jobs, 'support') || (await store.support.counts()).waiting === 0) continue;
    if (!(await store.staff.claimNotice(p.user.id, now.toISOString(), new Date(now.getTime() - 55 * 60_000).toISOString()))) continue;
    await send(waitsMail(p, await waitsFor(store, p, admins), false), 'hourly');
    sent++;
  }
  return sent;
}

/** A new request: the people who answer and chose a mail for each, within their hours, at most one in fifteen minutes. */
export async function noticeNewRequest(at: string, now: Date = new Date(), admins: Set<string> = adminEmails()): Promise<number> {
  const store = getAccountsStore();
  let sent = 0;
  const waiting = (await store.support.counts()).waiting;
  for (const p of await people(store, admins)) {
    if (p.mode !== 'each' || !within(p.hours, now)) continue;
    if (!may(await jobsOf(p.user.id, admins), 'support')) continue;
    if (!(await store.staff.claimNotice(p.user.id, now.toISOString(), new Date(now.getTime() - 15 * 60_000).toISOString()))) continue;
    const lang = recipientLanguage(p.user);
    await send(composeMail({
      to: p.user,
      subject: tm(lang, 'Someone wrote to support'),
      heading: tm(lang, 'Someone wrote to support'),
      intro: [tm(lang, 'A person wrote at {time}.', { time: mailMoment(lang, at, p.user.time_zone) }), tmn(lang, waiting, '{n} waits for an answer.', '{n} wait for an answer.')],
      action: { label: tm(lang, 'Open the desk'), url: publicUrl('/admin/support/requests') },
      outro: [tm(lang, 'Nothing of what anyone wrote is in this mail.')],
    }), 'new request');
    sent++;
  }
  return sent;
}

let listening = false;
/** Listens for new requests once per process (`routes/support.ts` emits them); the mail goes after the route has answered. */
export function listenForRequests(admins: () => Set<string> = adminEmails): void {
  if (listening) return;
  listening = true;
  supportEvents.on('new', ({ at }) => { void noticeNewRequest(at, new Date(), admins()).catch(err => logger.warn('the new-request notice failed', { reason: reasonOf(err) })); });
}

/**
 * The older mails to the operator (D15): in Spine's own layout with a button to the page of their job, to `SPINE_ALERT_EMAIL` and the people who hold the job,
 * each only within their own hours (an address that is no account's, a shared mailbox, has no hours and is told at once, as before). What is left unsent is still on Today and in the next
 * morning mail, so nothing is lost by waiting.
 */
export async function alertJob(job: Job, subject: string, lines: string[], path: string, now: Date = new Date(), admins: Set<string> = adminEmails()): Promise<number> {
  const store = getAccountsStore();
  const to = new Map<string, { email: string; language?: string | null; time_zone?: string | null; display_name?: string | null; hours: Hours }>();
  const alert = alertEmail();
  if (alert) {
    const user = await store.users.findByEmail(alert);
    const row = user ? await store.staff.get(user.id) : null;
    to.set(alert, { email: alert, language: user?.language, time_zone: user?.time_zone, display_name: user?.display_name, hours: row ? { days: row.notice_days, from: row.notice_from, to: row.notice_to, zone: user?.time_zone || 'UTC' } : user ? { ...DEFAULT_HOURS, zone: user.time_zone || 'UTC' } : { days: '1111111', from: 0, to: 1440, zone: 'UTC' } });
  }
  for (const p of await people(store, admins)) {
    if (!may(await jobsOf(p.user.id, admins), job)) continue;
    to.set(p.user.email.toLowerCase(), { ...p.user, hours: p.hours });
  }
  let sent = 0;
  for (const r of to.values()) {
    if (!within(r.hours, now)) { logger.info('an alert waits for the morning', { event: 'alert_held', job }); continue; }
    const lang = recipientLanguage(r);
    await send(composeMail({ to: r, subject: `Spine: ${subject}`, heading: subject, intro: lines, action: { label: tm(lang, 'Open the operator’s side'), url: publicUrl(path) }, outro: [tm(lang, 'Nothing of what anyone holds is in this mail.')] }), 'alert');
    sent++;
  }
  return sent;
}

/**
 * Tells billing's people (and `SPINE_ALERT_EMAIL`) of something about payments or invoices that only a person can mend, within their hours: references and the service's words,
 * never a buyer. What billing gives the operator's alerts (`billing/client.ts`), and the model prices' watch. Never throws: an alert that cannot be sent is a log line.
 */
export async function alertBilling(subject: string, lines: string[]): Promise<void> {
  try {
    await alertJob('billing', subject, lines, '/admin/billing/invoices');
  } catch (err) {
    logger.warn('an alert to the operator could not be sent', { reason: reasonOf(err) });
  }
}
