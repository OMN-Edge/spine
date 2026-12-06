/**
 * What an invoice is made from, and what the issuer answers, in this folder's own words. They are the same shape as the billing code's (`billing/invoicing/issuer.ts`), which
 * is how that code uses this one with no conversion (checked by the compiler where `queue.ts` hands the issuer over), and they are written here so this folder names nothing
 * of Spine's. The amounts are in minor units, as the payment provider charged them.
 */
export interface InvoiceDraft {
  /** The key an invoice is issued under, so a payment delivered twice is invoiced once. */
  id: string;
  /** When it was paid (ISO). */
  paidAt: string;
  currency: string;
  buyer: {
    name: string;
    email: string;
    /** Two-letter country, as the checkout collected it. */
    country: string;
    city?: string;
    /** The county or state, as the buyer gave it (the code of a Romanian county). */
    region?: string;
    /** Bucharest's sector (1 to 6), which an invoice to an address there needs. */
    sector?: string;
    address?: string;
    postalCode?: string;
    /** The tax id a company gave at checkout, if any: its presence makes the buyer a company (B2B). */
    taxId?: string;
  };
  lines: Array<{
    name: string;
    /** What was charged for the whole line, tax included as the provider charged it. */
    amountMinor: number;
    quantity: number;
    /** The rate of VAT in the amount, in percent: 0 where the seller does not charge it. */
    vatPercent: number;
    /** A discount taken off the line, already out of `amountMinor`: its amount, tax included, and the code and percent that name it. The invoice shows the list price and the discount apart. */
    discount?: { amountMinor: number; code?: string; percent?: number };
    /** The time the line pays for (ISO), for a subscription's period. */
    period?: { from: string; to: string };
    /** For a move to this plan charged now: the name of the plan it was moved from. */
    replaces?: string;
  }>;
  /** Whether the issuer mails the buyer; this one does not, and ignores it. */
  sendEmail: boolean;
}

export interface IssuedInvoice {
  id: string;
  series: string;
  number: string;
  link: string | null;
}

/** A refund of part of a payment: its own key, and what it paid back in minor units, tax included. */
export interface RefundPart { key: string; grossMinor: number }

export interface Issuer {
  readonly id: string;
  readonly repeatSafe: boolean;
  /** Whether `reverse` takes a `part` (a credit note for part of an invoice). */
  readonly reversesPart?: boolean;
  issue(draft: InvoiceDraft): Promise<IssuedInvoice>;
  pdfUrl(invoice: Pick<IssuedInvoice, 'id'>): Promise<string>;
  /**
   * `on` is the day the refund was made (an ISO time): a credit note is dated by it, not by the day it happens to be made. `part`, for a refund of part of the payment (a withdrawal's):
   * the refund's own key (one credit note each) and what it paid back, tax included; the credit note then reverses that much of the invoice's lines and no more.
   */
  /** `record`: the seller's own copy of an invoice this issuer did not number (the document as the buyer reads it, JSON): the credit note is made from it. */
  reverse(invoice: Pick<IssuedInvoice, 'id' | 'series' | 'number'>, reason: string, on?: string, part?: RefundPart, record?: string | null): Promise<IssuedInvoice | null>;
  /** `code` 0 is ANAF still deciding (asked again later), 1 accepted, 2 refused, 3 sent with no answer (ANAF may have it: never sent again by itself), -1 nothing to send. */
  sendToAnaf(invoice: Pick<IssuedInvoice, 'id' | 'series' | 'number'>): Promise<{ sent: boolean; code: number; text: string }>;
}
