import { renderInvoicePdf, type DocumentBrand, type UblDocument } from '../../plugins/tax/anaf/index.js';
import type { StoredDocument as EfacturaDocument } from '../../plugins/tax/anaf/store.js';
import type { BillingStore } from '../../store/port.js';
import { summaryOf } from './summary.js';

type Store = Pick<BillingStore, 'billing'>;

/**
 * Every invoice and credit note that has a number, newest first, for the operator (Billing › Invoices): Spine's own (`efactura_documents`) and those a service numbered
 * (the queue, with the copy kept of each in `invoice_documents`; one made before copies were kept has its number and its day alone). What is searched is read as an index of a few
 * words each, the same on both databases, and only the page shown is read in full. It names buyers, as the accountant's summary does, so it is for the billing job.
 */
export interface ArchiveRow {
  id: string;
  number: string;
  kind: 'invoice' | 'credit';
  /** YYYY-MM-DD, the invoice's own. */
  date: string;
  buyer: string | null;
  /** The number of the invoice a credit note reverses, and of the credit notes that reverse this one. */
  reverses: string | null;
  reversed_by: string[];
  /** ANAF's word where Spine sends to e-Factura itself; `waiting` where it has not been sent; null where a service sends it. */
  anaf: 'ok' | 'sent' | 'nok' | 'abroad' | 'waiting' | null;
  message: string | null;
  what: string | null;
  total_minor: number | null;
  currency: string | null;
  /** There is a document to open. */
  pdf: boolean;
  /** ANAF's signed answer is kept (its ZIP: the XML and ANAF's signature on it), for Spine's own documents ANAF has accepted. */
  signed: boolean;
}
export const ANAF_STATES = ['ok', 'sent', 'nok', 'abroad', 'waiting'] as const;
export interface ArchiveFilter { search?: string; /** YYYY-MM */ month?: string; anaf?: string }

interface Entry { id: string; own: boolean; number: string; order: number; kind: 'invoice' | 'credit'; date: string; buyer: string | null; reverses: string | null; anaf: ArchiveRow['anaf']; message: string | null }

/** As it is typed: without accents or case, so "Stefan" finds "Ștefan". */
const fold = (text: string): string => text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
/** The number as it is printed on the document. */
const printed = (d: Pick<EfacturaDocument, 'series' | 'number'>): string => `${d.series}-${String(d.number).padStart(5, '0')}`;

async function entries(store: Store): Promise<Entry[]> {
  const { documents, queued } = await store.billing.invoiceIndex();
  const own = new Set(documents.map(d => d.draft_id));
  const firstOf = new Set(queued.filter(q => !q.ref.startsWith('storno:')).map(q => q.issuer_ref));
  return [
    ...documents.map((d): Entry => ({
      id: d.draft_id, own: true, number: printed(d), order: d.number, kind: d.kind, date: d.issue_date, buyer: d.buyer, reverses: d.reverses_number,
      anaf: d.anaf_state ?? 'waiting', message: d.anaf_message,
    })),
    // The queue names Spine's own documents too, and a refund settled by hand carries the number of the invoice it was for: neither is a document of its own.
    ...queued.filter(q => !own.has(q.issuer_ref ?? '') && !(q.ref.startsWith('storno:') && firstOf.has(q.issuer_ref))).map((q): Entry => ({
      id: q.ref, own: false, number: q.series ? `${q.series}-${q.number}` : q.number, order: Number(q.number) || 0, kind: q.ref.startsWith('storno:') ? 'credit' : 'invoice',
      date: q.issue_date ?? q.created_at.slice(0, 10), buyer: q.buyer, reverses: q.reverses_number, anaf: null, message: null,
    })),
  ].sort((a, b) => b.date.localeCompare(a.date) || b.order - a.order || b.id.localeCompare(a.id));
}

const documentOf = async ({ billing }: Store, id: string, own: boolean): Promise<{ input: string | null; signed: boolean }> => {
  if (!own) return { input: await billing.invoiceDocument(id), signed: false };
  const d = await billing.efacturaDocument(id);
  return { input: d?.input ?? null, signed: !!d?.signed };
};

export async function invoiceArchive(store: Store, filter: ArchiveFilter, limit: number, offset: number): Promise<{ total: number; months: string[]; rows: ArchiveRow[] }> {
  const all = await entries(store);
  const search = fold(filter.search?.trim() ?? '');
  const found = all.filter(e =>
    (!filter.month || e.date.startsWith(`${filter.month}-`)) && (!filter.anaf || e.anaf === filter.anaf)
    && (!search || fold(e.number).includes(search) || fold(e.buyer ?? '').includes(search) || fold(e.reverses ?? '').includes(search)));
  const rows = await Promise.all(found.slice(offset, offset + limit).map(async (e): Promise<ArchiveRow> => {
    const { input: kept, signed } = await documentOf(store, e.id, e.own);
    const said = kept ? summaryOf(kept) : null;
    return {
      id: e.id, number: e.number, kind: e.kind, date: e.date, buyer: e.buyer, reverses: e.reverses, reversed_by: all.filter(c => c.kind === 'credit' && c.reverses === e.number).map(c => c.number),
      anaf: e.anaf, message: e.message, what: said?.what ?? null, total_minor: said?.totalMinor ?? null, currency: said?.currency ?? null, pdf: kept !== null, signed,
    };
  }));
  return { total: found.length, months: [...new Set(all.map(e => e.date.slice(0, 7)))], rows };
}

/** The document as the buyer has it, drawn from what was kept of it, and its number for the file's name; null where none was kept. */
export async function archivedPdf(store: Store, brand: DocumentBrand, id: string): Promise<{ pdf: Buffer; number: string } | null> {
  const own = await store.billing.efacturaDocument(id);
  const kept = own ? own.input : (await documentOf(store, id, false)).input;
  if (!kept) return null;
  const doc = JSON.parse(kept) as UblDocument;
  return { pdf: await renderInvoicePdf(doc, { brand, ...(own ? { efacturaIndex: own.anaf_index } : {}) }), number: doc.id };
}

/** ANAF's signed answer for one of Spine's own documents, as ANAF gave it (a ZIP of the XML and ANAF's signature), and its number for the file's name; null where none is kept. */
export async function archivedSigned(store: Store, id: string): Promise<{ zip: Buffer; number: string } | null> {
  const own = await store.billing.efacturaDocument(id);
  if (!own?.signed) return null;
  return { zip: Buffer.from(own.signed, 'base64'), number: printed(own) };
}
