import { journalRowOf, type UblDocument } from '../../plugins/tax/anaf/index.js';
import type { BillingStore } from '../../store/port.js';

/**
 * What an invoice or a credit note says in one line: what it is for (its first line's name) and its total, tax included, with the sign of its kind (a credit note's is below
 * nought). Read from the document kept for it, whichever way it was issued: the copy of a service's invoice (`invoice_documents`, by the payment's reference) or Spine's own
 * e-Factura document (`efactura_documents`, by the id the issuer gave). Null where neither is kept (an invoice a service made before a seller was saved): the list then shows
 * the number and the day alone.
 */
export interface InvoiceSummary { what: string; totalMinor: number; currency: string }

export async function invoiceSummary(store: Pick<BillingStore, 'billing'>, row: { ref: string; issuer_ref: string | null }): Promise<InvoiceSummary | null> {
  const kept = (await store.billing.invoiceDocument(row.ref)) ?? (row.issuer_ref ? (await store.billing.efacturaDocument(row.issuer_ref))?.input ?? null : null);
  return kept ? summaryOf(kept) : null;
}

/** The same, of a document at hand. */
export function summaryOf(kept: string): InvoiceSummary | null {
  try {
    const doc = JSON.parse(kept) as UblDocument;
    const what = doc.lines[0]?.name;
    if (!what) return null;
    const { grossMinor, currency } = journalRowOf(doc, { rate: null });
    return { what, totalMinor: grossMinor, currency };
  } catch { return null; }
}
