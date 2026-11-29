import { publicUrl } from 'spine-core/config.js';
import { composeMail } from '../mail/layout.js';
import { mailAmount, mailDay } from '../mail/when.js';
import type { MailMessage } from '../mail/index.js';
import { recipientLanguage, recipientTimeZone, tm, type Recipient } from '../mail/i18n.js';

/**
 * What a buyer is told of a withdrawal from a purchase (the EU's fourteen days): that it was received, which is the confirmation of the request on a durable medium and says
 * what follows (a withdrawal within the fourteen days is carried out, not decided on: `docs/legal/refunds.md`), then that it was paid back. No medical content and no record:
 * dates and an amount.
 */

export function withdrawalReceivedMail(to: Recipient, requestedAt: string): MailMessage {
  const lang = recipientLanguage(to);
  return composeMail({
    to,
    subject: tm(lang, 'Your withdrawal request'),
    heading: tm(lang, 'Your withdrawal request'),
    intro: [tm(lang, 'We received your request of {date} to withdraw from your purchase.', { date: mailDay(lang, requestedAt, recipientTimeZone(to)) }), tm(lang, 'Your plan ends, and within 14 days we pay back what you paid less the days that have passed, to the card or account you paid with.')],
    action: { label: tm(lang, 'Open your account'), url: publicUrl('/account') },
    outro: [tm(lang, 'This message is the confirmation of your request; keep it.')],
    kind: 'purchase',
  });
}

export function withdrawalAcceptedMail(to: Recipient, refundedMinor: number, currency: string): MailMessage {
  const lang = recipientLanguage(to);
  return composeMail({
    to,
    subject: tm(lang, 'You have withdrawn from your purchase'),
    heading: tm(lang, 'You have withdrawn from your purchase'),
    intro: [tm(lang, 'Your plan has ended, and we refunded {amount} to the card or account you paid with; it can take a few days to show. The credit note will be with your invoices.', { amount: mailAmount(lang, refundedMinor, currency) })],
    action: { label: tm(lang, 'Open your invoices'), url: publicUrl('/account/invoices') },
    outro: [tm(lang, 'Your records stay, and you can export them.')],
    kind: 'purchase',
  });
}
