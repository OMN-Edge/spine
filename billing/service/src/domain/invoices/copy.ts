import { documentOfDraft, renderInvoicePdf, vatTreatment, type DocumentBrand, type UblDocument } from '../../plugins/tax/anaf/index.js';
import type { InvoiceIssuer } from '../../plugins/invoicing/issuer.js';
import type { Core } from '../../context.js';
import type { InvoicingSettings } from '../../settings.js';
import type { BillingStore } from '../../store/port.js';
import { bnrRate } from '../bnr.js';
import type { InvoicingContext } from '../queue.js';
import { sellerOf } from './seller.js';
import { vatOf } from './vat.js';
import { reasonOf } from '../../reason.js';

/**
 * Billing's own copy of an invoice a service numbered: the service numbers the invoice and sends it to e-Factura, and the document the buyer reads is billing's, made by the
 * same code as the PDF of the company's own e-Factura link (`plugins/tax/anaf/document.ts`). It is made from a copy of the invoice kept when the invoice is made (`invoice_documents`:
 * the buyer, the lines, the date, the number the service gave and the seller as it was then), so the PDF says the same tomorrow whatever the buyer or the seller changes.
 * Where there is no seller saved (`seller.ts`) or the copy could not be kept, there is no copy and the service's own PDF is the one served.
 */
type Active = Extract<InvoicingSettings, { enabled: true }>;

/** The date an invoice is dated by: the day of the payment, never after today (as the service does). */
const dateOf = (paidAt: string, now: number): string => new Date(Math.min(Date.parse(paidAt), now)).toISOString().slice(0, 10);

/** What the queue calls when a document is made: keeps the copy the PDF is made from. */
export function keepDocument({ store, log: logger }: Pick<Core, 'store' | 'log'>, config: Active, issuer: Pick<InvoiceIssuer, 'keepsDocuments'>, now: () => Date = () => new Date()): NonNullable<InvoicingContext['keep']> {
  return async ({ ref, credit, draft, reverses, issued }) => {
    // A plugin that keeps each document itself (the company's own numbering) needs no copy of billing's.
    if (issuer.keepsDocuments) return;
    const printed = `${issued.series}-${issued.number}`;
    if (!credit) {
      if (!draft) return;
      const seller = await sellerOf(store);
      if (!seller) return;
      const date = dateOf(draft.paidAt, now().getTime());
      // VAT in another currency is also stated in lei (BR-RO-030); none charged, nothing to state.
      const taxed = draft.lines.some(l => l.vatPercent > 0);
      const rate = taxed && draft.currency.toUpperCase() !== 'RON' ? await bnrRate(draft.currency, fetch, Date.now(), date).catch(err => { logger.warn('the rate for an invoice could not be read', { reason: reasonOf(err) }); return undefined; }) : undefined;
      // The mention for a line with no VAT is the buyer's own (exempt in Romania, not taxable outside the EU), as for Spine's own link.
      const { zeroVat } = vatTreatment(draft.buyer.country, date, { ...(await vatOf(store)), oss: false }, { exemptNote: config.exemptNote, exemptNoteEn: config.exemptNoteEn });
      // No reference to the payment is printed: it is the payment provider's own id (a checkout session), of no use to the buyer; the journal reads it from the queue.
      const document = documentOfDraft({ draft, id: printed, issueDate: date, seller, zeroVat, rate });
      await store.billing.keepInvoiceDocument(ref, JSON.stringify(document), now().toISOString());
      return;
    }
    // A credit note is the invoice it reverses, with its own number and the day it was made, naming that invoice.
    const original = reverses ? await store.billing.invoiceDocument(reverses) : null;
    if (!original) return;
    const before = JSON.parse(original) as UblDocument;
    const credited: UblDocument = { ...before, kind: 'credit', id: printed, issueDate: now().toISOString().slice(0, 10), reverses: before.id, note: 'Rambursare' };
    delete credited.rate;
    await store.billing.keepInvoiceDocument(ref, JSON.stringify(credited), now().toISOString());
  };
}

/** The PDF of a kept document, or null where there is none (the service's PDF is served then). */
export async function ownPdf(store: Pick<BillingStore, 'billing'>, brand: DocumentBrand, ref: string): Promise<Buffer | null> {
  const kept = await store.billing.invoiceDocument(ref);
  if (!kept) return null;
  return renderInvoicePdf(JSON.parse(kept) as UblDocument, { brand });
}

