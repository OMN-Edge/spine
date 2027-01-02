import { publicUrl } from 'spine-core/config.js';
import { composeMail } from '../mail/layout.js';
import type { MailMessage } from '../mail/index.js';
import { recipientLanguage, recipientTimeZone, tm, type Recipient } from '../mail/i18n.js';
import { mailAmount, mailDay } from '../mail/when.js';

/**
 * The mails to a clinic app's developer about paying for its clinics (docs/billing.md, "Clinics"): what is to be done and by when. Sums and days; no clinic is named. That a card was refused
 * is the billing service's own reminder.
 */
export type ClinicMail =
  | { kind: 'free_ending'; on: string; total: string | null }
  | { kind: 'unpaid'; why: 'set_up' | 'payment'; until: string }
  | { kind: 'stopping'; until: string }
  | { kind: 'stopped' }
  | { kind: 'near'; total: string; most: string }
  | { kind: 'over'; total: string; most: string; until: string }
  | { kind: 'invoice'; number: string; credit: boolean; total: string | null };

export function clinicMail(to: Recipient, app: string, told: ClinicMail): MailMessage {
  const lang = recipientLanguage(to);
  const day = (iso: string) => mailDay(lang, iso, recipientTimeZone(to));
  const readOnly = (until: string) => tm(lang, 'Its clinics work as before until {date}. After that they can read and export their records, and add none until this is done.', { date: day(until) });
  const say = (): { subject: string; intro: string[]; action: string } => {
    switch (told.kind) {
      case 'free_ending': return {
        subject: tm(lang, 'The free months of {app} end on {date}', { app, date: day(told.on) }),
        intro: [
          told.total ? tm(lang, 'What its clinics use now comes to {amount} a month.', { amount: told.total }) : tm(lang, 'After that, its clinics are paid for each month.'),
          tm(lang, 'To go on, set up billing: you say the most a month may cost, and pay after each month for what the clinics used. Nothing is charged on the day you do it.'),
        ],
        action: tm(lang, 'Set up billing'),
      };
      case 'unpaid': return {
        subject: told.why === 'set_up' ? tm(lang, 'Set up billing for {app}', { app }) : tm(lang, 'A payment for {app} did not go through', { app }),
        intro: [
          told.why === 'set_up' ? tm(lang, 'Its clinics keep records on Spine, and nobody pays for them yet.') : tm(lang, 'Change the card or try the payment again from your Clinic apps page.'),
          readOnly(told.until),
        ],
        action: told.why === 'set_up' ? tm(lang, 'Set up billing') : tm(lang, 'Open Clinic apps'),
      };
      case 'stopping': return {
        subject: tm(lang, 'From {date}, the clinics of {app} can add no records', { app, date: day(told.until) }),
        intro: [tm(lang, 'What they used is still not paid for.'), readOnly(told.until)],
        action: tm(lang, 'Open Clinic apps'),
      };
      case 'stopped': return {
        subject: tm(lang, 'The clinics of {app} can no longer add records', { app }),
        intro: [tm(lang, 'They can read and export everything they have. Your Clinic apps page says what to do so that they can add records again.')],
        action: tm(lang, 'Open Clinic apps'),
      };
      case 'near': return {
        subject: tm(lang, '{app} is close to your monthly maximum', { app }),
        intro: [tm(lang, 'This month comes to {amount} so far, and your maximum is {most}. A month above it is not charged until you agree to it, so raise it now if the clinics go on growing.', { amount: told.total, most: told.most })],
        action: tm(lang, 'Change the maximum'),
      };
      case 'over': return {
        subject: tm(lang, 'Agree to the last month of {app}', { app }),
        intro: [tm(lang, 'It came to {amount}, more than your maximum of {most}, so nothing was charged. Agree to the sum from your Clinic apps page.', { amount: told.total, most: told.most }), readOnly(told.until)],
        action: tm(lang, 'Open Clinic apps'),
      };
      case 'invoice': return {
        subject: told.credit ? tm(lang, 'A refund for {app}', { app }) : tm(lang, 'The invoice for {app}', { app }),
        intro: [
          ...(told.total === null ? [] : [told.credit ? tm(lang, '{amount} has been refunded to you.', { amount: told.total }) : tm(lang, 'You paid {amount} for what its clinics used.', { amount: told.total })]),
          told.credit ? tm(lang, 'The credit note {number} is on your Clinic apps page.', { number: told.number }) : tm(lang, 'The invoice {number} is on your Clinic apps page.', { number: told.number }),
        ],
        action: tm(lang, 'Open Clinic apps'),
      };
    }
  };
  const { subject, intro, action } = say();
  return composeMail({ to, subject, heading: subject, intro, action: { label: action, url: publicUrl('/clinic-apps') }, kind: 'purchase' });
}

/** A sum as a mail to this person writes it. */
export const clinicSum = (to: Recipient, minor: number, currency: string): string => mailAmount(recipientLanguage(to), minor, currency);
