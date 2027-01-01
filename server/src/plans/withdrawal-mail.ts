import { publicUrl } from 'spine-core/config.js';
import { composeMail } from '../mail/layout.js';
import { mailAmount } from '../mail/when.js';
import type { MailMessage } from '../mail/index.js';
import { recipientLanguage, tm, type Recipient } from '../mail/i18n.js';

/** A withdrawal as it ended: what was bought, whether that was the plan, what was paid back (null where the billing service does not know the sum), or that nothing was to be. */
export interface Decided { name: string; plan: boolean; refundedMinor: number | null; currency: string | null; nothing: boolean }

/**
 * What a buyer is told when a withdrawal from a purchase (the EU's fourteen days) is settled. The confirmation of the withdrawal itself is the billing service's mail, sent as it was made
 * (docs/billing.md, "Withdrawing"). No medical content and no record: what was bought and an amount.
 */
export function withdrawalDecidedMail(to: Recipient, { name, plan, refundedMinor, currency, nothing }: Decided): MailMessage {
  const lang = recipientLanguage(to);
  const paidBack = nothing || refundedMinor === 0
    ? tm(lang, 'Nothing was left to pay back for it. If you think this is wrong, write to us.')
    : refundedMinor !== null && currency
      ? tm(lang, 'We refunded {amount} to the card or account you paid with; it can take a few days to show. The credit note will be with your invoices.', { amount: mailAmount(lang, refundedMinor, currency) })
      : tm(lang, 'We refunded you to the card or account you paid with; it can take a few days to show. The credit note will be with your invoices.');
  return composeMail({
    to,
    subject: tm(lang, 'You have withdrawn from your purchase'),
    heading: tm(lang, 'You have withdrawn from your purchase'),
    intro: [tm(lang, 'You withdrew from “{name}”.', { name }), plan ? `${tm(lang, 'Your plan has ended.')} ${paidBack}` : paidBack],
    action: { label: tm(lang, 'Open your invoices'), url: publicUrl('/account/invoices') },
    outro: [tm(lang, 'Your records stay, and you can export them.')],
    kind: 'purchase',
  });
}
