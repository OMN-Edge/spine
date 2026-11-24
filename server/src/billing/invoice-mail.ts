import { publicUrl } from 'spine-core/config.js';
import { composeMail } from '../mail/layout.js';
import type { MailMessage } from '../mail/index.js';
import { recipientLanguage, tm, type Recipient } from '../mail/i18n.js';

/**
 * What a buyer is sent after a payment, or a refund: a thank-you that says where the invoice (or the credit note) is, the invoices page of the account, which makes the PDF when it is asked for. It is not a report on
 * the invoicing: how the invoice was made or sent to the tax authority is not the buyer's concern. No attachment, no amount and nothing of the records, as with all of Spine's mail.
 */
export function invoiceReadyMail(to: Recipient, number: string, credit: boolean): MailMessage {
  const lang = recipientLanguage(to);
  const subject = credit ? tm(lang, 'Your refund') : tm(lang, 'Thank you for your purchase');
  return composeMail({
    to,
    subject,
    heading: subject,
    intro: [credit
      ? tm(lang, 'Your payment has been refunded. The credit note {number} is in your account, ready to download as a PDF.', { number })
      : tm(lang, 'Thank you for choosing Spine. Your invoice {number} is in your account, ready to download as a PDF.', { number })],
    action: { label: tm(lang, 'Open your invoices'), url: publicUrl('/account/invoices') },
    kind: 'purchase',
  });
}
