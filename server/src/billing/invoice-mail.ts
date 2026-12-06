import { publicUrl } from 'spine-core/config.js';
import type { SaleReason } from 'billing-service/plugins/payments/provider.js';
import { composeMail } from '../mail/layout.js';
import type { MailMessage } from '../mail/index.js';
import { recipientLanguage, recipientTimeZone, tm, type Recipient } from '../mail/i18n.js';
import { mailAmount, mailDay } from '../mail/when.js';
import type { InterfaceLanguage } from 'spine-core/languages.js';
import { SPINE_PRODUCTS } from '../plans/products.js';

/** What the mail after a payment or a refund says of it: the document's number, and, where they are known, what was bought, the sum and the plan's next payment. */
export interface InvoiceTold {
  number: string;
  credit: boolean;
  /** What the payment was (a plan bought, a thing bought once, a renewal, a change of plan); null for a refund or where the provider did not say. */
  reason?: SaleReason | null;
  /** The invoice's first line and its total, tax included, as on the invoice (a credit note's is below nought); absent where no document is kept. */
  what?: string | null;
  totalMinor?: number | null;
  currency?: string | null;
  /** A plan's next payment, as the provider counts it: the day and the sum. */
  renewal?: { at: string | null; minor: number; currency: string } | null;
}

/**
 * What a buyer is sent after a payment, or a refund: what was bought and for how much (a receipt's words: a plan and a price are not records), when the plan renews and at what sum, and where
 * the invoice (or the credit note) is, the invoices page of the account, which makes the PDF when it is asked for. A renewal and a change of plan have their own subject, so that a charge
 * nobody pressed a button for today does not arrive as "your purchase". It is not a report on the invoicing: how the invoice was made or sent to the tax authority is not the buyer's
 * concern. No attachment and nothing of the records, as with all of Spine's mail.
 */
/**
 * What the mail calls what was bought: the plan or the top-up by the name the app gives it in the reader's language ("Esențial", "Familie", "100 de pagini în plus"),
 * where the invoice's first line is in the catalog's English ("Spine Essential", "100 more pages"). A line that names none of Spine's products is said as it is.
 */
const PRODUCT_WORDS: Record<string, string> = { premium: 'Premium', essential: 'Essential', family: 'Family', founding: 'Premium', page_topup: '100 more pages' };
export function productInMail(lang: InterfaceLanguage, line: string): string {
  const product = [...SPINE_PRODUCTS].sort((a, b) => b.name.length - a.name.length).find(p => line.includes(p.name));
  return product && PRODUCT_WORDS[product.id] ? tm(lang, PRODUCT_WORDS[product.id]) : line;
}

export function invoiceReadyMail(to: Recipient, told: InvoiceTold): MailMessage {
  const lang = recipientLanguage(to);
  const { number, credit } = told;
  const what = told.what ? productInMail(lang, told.what) : null;
  const amount = what && typeof told.totalMinor === 'number' && told.currency ? mailAmount(lang, Math.abs(told.totalMinor), told.currency) : null;
  const reason = credit ? null : told.reason ?? 'purchase';
  const subject = credit ? tm(lang, 'Your refund')
    : reason === 'renewal' ? tm(lang, 'Your plan was renewed')
    : reason === 'change' ? tm(lang, 'Your plan has changed')
    : tm(lang, 'Thank you for your purchase');
  const first: string[] = [];
  if (credit) first.push(amount ? tm(lang, '{amount} has been refunded to you.', { amount }) : tm(lang, 'Your payment has been refunded.'));
  else {
    if (what && amount) {
      first.push(reason === 'renewal' ? tm(lang, '{what} was renewed for {amount}.', { what, amount })
        : reason === 'change' ? tm(lang, 'Your plan is now {what}. You paid {amount} for the change.', { what, amount })
        : tm(lang, 'You bought {what} for {amount}.', { what, amount }));
    }
    if (told.renewal?.at && reason !== 'once') {
      first.push(tm(lang, 'It renews on {date} at {amount}.', { date: mailDay(lang, told.renewal.at, recipientTimeZone(to)), amount: mailAmount(lang, told.renewal.minor, told.renewal.currency) }));
      // Where people look for it: a mail that says a plan renews says how it is stopped (the account page's button).
      first.push(tm(lang, 'You can stop it from your account, with “Cancel plan”.'));
    }
  }
  const where = credit
    ? tm(lang, 'The credit note {number} is in your account, ready to download as a PDF.', { number })
    : tm(lang, 'Your invoice {number} is in your account, ready to download as a PDF.', { number });
  return composeMail({
    to,
    subject,
    heading: subject,
    // What was bought is a paragraph of its own above where the invoice is; a refund, or a mail that can name no sum, is short enough to be one.
    intro: !credit && what && amount ? [first.join(' '), where] : [[...first, where].join(' ')],
    action: { label: tm(lang, 'Open your invoices'), url: publicUrl('/account/invoices') },
    kind: 'purchase',
  });
}
