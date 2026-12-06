import { createHmac, timingSafeEqual } from 'node:crypto';
import { AnafError, reasonOf } from './error.js';
import type { InvoiceDraft, Issuer, IssuedInvoice, RefundPart } from './invoice.js';
import type { DocumentStore, StoredDocument } from './store.js';
import { AnafLink, pdfOf, type UploadResult } from './anaf.js';
import { renderInvoicePdf, type DocumentBrand } from './document.js';
import type { VatTreatment } from './vat.js';
import { buildUbl, routeOf, UblError, type UblBuyer, type UblDocument, type UblLine, type UblSeller, type ZeroVat } from './ubl.js';
import { netOfGross, romanianDate, vatOfNet } from './format.js';

/**
 * The operator's own invoicing, with no service between it and ANAF: Spine numbers the invoice in the operator's series, writes it as the e-Factura XML, keeps it, and
 * sends it to ANAF with the operator's authorisation (`anaf.ts`). The queue calls it as it calls any issuer: `issue` makes the numbered document, which is only the
 * store's and the XML's, so it is repeat-safe (a payment is numbered once); `sendToAnaf` is the part that talks to ANAF, and is asked again until ANAF has decided.
 * The PDF is made here (`document.ts`) from the stored document, the same one the XML is written from; the Ministry's converter is kept as `pdfByAnaf`, to compare. What this has not got, that a service has: a ledger for the accountant (the documents are kept here, and in the buyer's and the seller's SPV).
 */
export interface EfacturaSettings {
  /** Who the invoices are made out by, read when one is made (it is copied into the document, so a later change leaves an issued invoice as it was); null where none is set. */
  seller: () => Promise<UblSeller | null>;
  /** The VAT for a buyer's country on a day (`vat.ts`), read when an invoice is made; absent, every line keeps the percent the draft gave and the class is `zeroVat`. */
  vat?: (country: string, onDate: string) => Promise<VatTreatment>;
  /** The series' name ("SPN"); the invoice is printed as "SPN-00001". */
  series: string;
  zeroVat: ZeroVat;
  /** RON for one unit of a currency (the National Bank's), for an invoice that states VAT in another currency. */
  exchangeRate?: (currency: string, date: string) => Promise<number>;
  /** Where the PDF of a document can be fetched from, by id: a link that does not last (the server signs it). */
  pdfLink: (id: string) => string;
  /** The brand the PDF's header shows (its name, site and mark); none, and the header is left out. */
  brand?: DocumentBrand;
  now?: () => Date;
  fetcher?: typeof fetch;
}

type Store = DocumentStore;

/** What a document says while it is being uploaded: one that still says it on the next pass was left by a process that ended before ANAF's answer was kept. */
const UPLOADING = 'being uploaded';
const UNANSWERED = { sent: false, code: 3, text: 'the upload to ANAF had no answer, and ANAF may have the invoice: look for it in SPV; try again only if it is not there, else settle it' };

export interface EfacturaIssuer extends Issuer {
  /** The PDF of a document, made from the stored document: no request to ANAF. */
  pdf(id: string): Promise<Buffer>;
  /** The PDF as the Ministry's converter makes it from the XML, for the operator to compare. */
  pdfByAnaf(id: string): Promise<Buffer>;
}

const printed = (d: Pick<StoredDocument, 'series' | 'number'>): string => `${d.series}-${String(d.number).padStart(5, '0')}`;
/** The same of a time as text; null for one that is no time. */
const romanianDay = (iso: string): string | null => { const at = Date.parse(iso); return Number.isFinite(at) ? romanianDate(new Date(at)) : null; };

/** What a line comes to with its VAT, as the document states it (the VAT of the line's net, rounded). */
const grossOf = (l: UblLine): number => l.netMinor + vatOfNet(l.netMinor, l.vatPercent);

/**
 * The lines of a credit note for part of an invoice (a withdrawal paid back less the days used, art. 330 alin. (2)): each line's share of what was paid back, in proportion to what
 * it came to, the last taking the cent rounding leaves, and each share's net taken out at the line's own rate. A discount is not carried (the share is of what was charged), and a
 * refund of the whole or more is the invoice's own lines.
 */
export function partLines(lines: UblLine[], grossMinor: number): UblLine[] {
  const total = lines.reduce((sum, l) => sum + grossOf(l), 0);
  if (grossMinor >= total || total <= 0) return lines;
  let left = grossMinor;
  return lines.map((l, i) => {
    const share = i === lines.length - 1 ? left : Math.round((grossMinor * grossOf(l)) / total);
    left -= share;
    const { discount: _discount, ...rest } = l;
    return { ...rest, netMinor: netOfGross(share, l.vatPercent) };
  });
}

/**
 * What each line of a payment is without its VAT, the lines adding up to the whole's net exactly (the last takes the cent that rounding leaves). A discount is carried beside its
 * line without VAT too (the list amount's net less the line's, so the three agree to the cent), and a period as the days it runs between, in Romania.
 */
export function netLines(lines: InvoiceDraft['lines']): UblDocument['lines'] {
  const out: UblDocument['lines'] = [];
  const byRate = new Map<number, number[]>();
  lines.forEach((l, i) => byRate.set(l.vatPercent, [...(byRate.get(l.vatPercent) ?? []), i]));
  const nets = new Array<number>(lines.length).fill(0);
  for (const [percent, indexes] of byRate) {
    const gross = indexes.reduce((sum, i) => sum + lines[i]!.amountMinor, 0);
    const net = netOfGross(gross, percent);
    let left = net;
    indexes.forEach((i, n) => {
      const share = n === indexes.length - 1 ? left : Math.round((net * lines[i]!.amountMinor) / (gross || 1));
      nets[i] = share;
      left -= share;
    });
  }
  lines.forEach((l, i) => {
    const line: UblLine = { name: l.name, quantity: l.quantity, netMinor: nets[i]!, vatPercent: l.vatPercent };
    const off = l.discount && l.discount.amountMinor > 0 ? netOfGross(l.amountMinor + l.discount.amountMinor, l.vatPercent) - nets[i]! : 0;
    if (l.discount && off > 0) line.discount = { netMinor: off, ...(l.discount.code ? { code: l.discount.code } : {}), ...(l.discount.percent ? { percent: l.discount.percent } : {}) };
    const from = l.period ? romanianDay(l.period.from) : null;
    const to = l.period ? romanianDay(l.period.to) : null;
    if (from && to && to >= from) line.period = { from, to };
    if (l.replaces) line.replaces = l.replaces;
    out.push(line);
  });
  return out;
}

function buyerOf(draft: InvoiceDraft['buyer']): UblBuyer {
  const ro = draft.country.toUpperCase() === 'RO';
  return {
    name: draft.name, country: draft.country,
    ...(draft.address ? { street: draft.address } : {}), ...(draft.city ? { city: draft.city } : {}),
    ...(ro && draft.region ? { county: draft.region } : {}), ...(draft.sector ? { sector: draft.sector } : {}), ...(draft.postalCode ? { postalCode: draft.postalCode } : {}),
    ...(draft.taxId ? { taxId: draft.taxId } : {}), ...(draft.email ? { email: draft.email } : {}),
  };
}

/** The document an invoice is, from a draft, the number a service gave it and the seller: what Spine's own PDF is made from where the service issued the invoice (`kind` is a credit note's, with `reverses` naming the invoice). */
export function documentOfDraft(input: { draft: InvoiceDraft; id: string; issueDate: string; seller: UblSeller; zeroVat: ZeroVat; rate?: number | undefined; note?: string | undefined }): UblDocument {
  const { draft } = input;
  return {
    kind: 'invoice', id: input.id, issueDate: input.issueDate, currency: draft.currency.toUpperCase(), ...(input.rate ? { rate: input.rate } : {}),
    seller: input.seller, buyer: buyerOf(draft.buyer), lines: netLines(draft.lines), zeroVat: input.zeroVat, paid: true, ...(input.note ? { note: input.note } : {}),
  };
}

export function efacturaIssuer(settings: EfacturaSettings, store: Store, link: AnafLink): EfacturaIssuer {
  const now = () => (settings.now ?? (() => new Date()))();
  const fetcher: typeof fetch = (input, init) => (settings.fetcher ?? fetch)(input, init);

  const issued = (d: StoredDocument): IssuedInvoice => ({ id: d.draft_id, series: d.series, number: String(d.number).padStart(5, '0'), link: null });
  const need = async (id: string): Promise<StoredDocument> => {
    const d = await store.efacturaDocument(id);
    if (!d) throw new AnafError(`there is no invoice ${id}`, false);
    return d;
  };
  const written = (input: UblDocument): string => {
    try { return buildUbl(input); } catch (err) {
      // A draft that cannot be written as an invoice (a county missing, a sector, a number with no digit) will not pass by waiting.
      if (err instanceof UblError) throw new AnafError(err.message, false);
      throw err;
    }
  };

  return {
    id: 'efactura',
    repeatSafe: true,
    reversesPart: true,

    async issue(draft) {
      const today = romanianDate(now());
      // Dated the day it was paid, never after today.
      const paidDay = romanianDate(new Date(draft.paidAt));
      const issueDate = paidDay > today ? today : paidDay;
      const doc = await store.efacturaReserve(draft.id, 'invoice', settings.series, issueDate, now().toISOString(), null);
      if (doc.xml) return issued(doc);
      const treatment = settings.vat ? await settings.vat(draft.buyer.country, doc.issue_date) : null;
      const lines = treatment ? draft.lines.map(l => ({ ...l, vatPercent: treatment.percent })) : draft.lines;
      const taxed = lines.some(l => l.vatPercent > 0);
      let rate: number | undefined;
      if (taxed && draft.currency.toUpperCase() !== 'RON') {
        if (!settings.exchangeRate) throw new AnafError('an invoice with VAT in another currency needs the National Bank\'s rate', false);
        try { rate = await settings.exchangeRate(draft.currency, doc.issue_date); } catch (err) { throw new AnafError(`the exchange rate could not be read: ${reasonOf(err)}`, true); }
      }
      // No seller yet: the invoice is numbered and waits, and is made once an administrator has saved one.
      const seller = await settings.seller();
      if (!seller) throw new AnafError('no seller is set: an administrator saves it on the invoices page', true);
      // A seller that charges VAT is identified by its VAT id on the invoice: without one the invoice waits, and is made once it is saved.
      if (taxed && !seller.vatId) throw new AnafError('the company is registered for VAT and the seller has no VAT id: an administrator saves it on the invoices page', true);
      const input: UblDocument = {
        kind: 'invoice', id: printed(doc), issueDate: doc.issue_date, currency: draft.currency.toUpperCase(), ...(rate ? { rate } : {}),
        seller, buyer: buyerOf(draft.buyer), lines: netLines(lines), zeroVat: treatment?.zeroVat ?? settings.zeroVat, paid: true,
      };
      const xml = written(input);
      await store.efacturaUpdateDocument(draft.id, { xml, input: JSON.stringify(input) }, now().toISOString());
      return issued(doc);
    },

    async pdfUrl(invoice) { return settings.pdfLink(invoice.id); },

    async pdf(id) {
      const d = await need(id);
      if (!d.xml || !d.input) throw new AnafError(`invoice ${id} has no document yet`, true);
      return renderInvoicePdf(JSON.parse(d.input) as UblDocument, { ...(settings.brand ? { brand: settings.brand } : {}), efacturaIndex: d.anaf_index });
    },

    async pdfByAnaf(id) {
      const d = await need(id);
      if (!d.xml) throw new AnafError(`invoice ${id} has no document yet`, true);
      return pdfOf(d.xml, d.kind, fetcher);
    },

    async reverse(invoice, reason, on, part?: RefundPart, record?: string | null) {
      // An invoice of this series is reversed from what it was made from; one numbered elsewhere (another series of the same seller), from the seller's own copy of it.
      const own = await store.efacturaDocument(invoice.id);
      if (!own && !record) throw new AnafError(`there is no invoice ${invoice.id}, and no copy of it is kept to make its credit note from`, false);
      if (own && (own.kind !== 'invoice' || !own.input)) throw new AnafError(`${invoice.id} is not an invoice that can be reversed`, false);
      const source = own ? own.input! : record!;
      // One credit note for the whole invoice, or one for each refund of part of it.
      const key = part ? `credit:${invoice.id}:${part.key}` : `credit:${invoice.id}`;
      const doc = await store.efacturaReserve(key, 'credit', settings.series, romanianDate(on ? new Date(on) : now()), now().toISOString(), invoice.id);
      if (doc.xml) return issued(doc);
      let before: UblDocument;
      try { before = JSON.parse(source) as UblDocument; } catch { throw new AnafError(`the copy kept of ${invoice.id} cannot be read`, false); }
      if (before.kind === 'credit') throw new AnafError(`${invoice.id} is not an invoice that can be reversed`, false);
      const lines = part ? partLines(before.lines, part.grossMinor) : before.lines;
      const input: UblDocument = { ...before, kind: 'credit', id: printed(doc), issueDate: doc.issue_date, reverses: before.id, note: reason.slice(0, 300), lines };
      const xml = written(input);
      await store.efacturaUpdateDocument(doc.draft_id, { xml, input: JSON.stringify(input) }, now().toISOString());
      return issued(doc);
    },

    async sendToAnaf(invoice) {
      const d = await need(invoice.id);
      if (!d.xml || !d.input) throw new AnafError(`${invoice.id} has no document to send`, false);
      const input = JSON.parse(d.input) as UblDocument;
      const route = routeOf(input.buyer);
      // E-Factura is for a buyer in Romania; a buyer abroad has the invoice from the account's history and is nothing to send.
      if (route === 'abroad') {
        if (d.anaf_state !== 'abroad') await store.efacturaUpdateDocument(d.draft_id, { anaf_state: 'abroad' }, now().toISOString());
        return { sent: false, code: -1, text: 'the buyer is outside Romania: e-Factura does not take it' };
      }
      if (d.anaf_state === 'ok') return { sent: true, code: 1, text: '' };

      const stamp = () => now().toISOString();
      let current = d;
      // ANAF refused the file (or never took it) and the operator asks again: the XML is made again from what it was made from, in case the writer has been mended since, and sent as new.
      if (d.anaf_state === 'nok') {
        current = { ...d, xml: written(input), anaf_index: null, anaf_state: null };
        await store.efacturaUpdateDocument(d.draft_id, { xml: current.xml, anaf_index: null, anaf_state: null, anaf_message: null }, stamp());
      }

      if (!current.anaf_index) {
        const unmark = () => store.efacturaUpdateDocument(d.draft_id, { anaf_message: null }, stamp());
        if (d.anaf_message === UPLOADING) { await unmark(); return UNANSWERED; }
        // ANAF's own check first: a file it says it would refuse is not sent, and says why here and not as a refusal after the upload.
        const checked = await link.validate(current.xml!, current.kind === 'credit' ? 'FCN' : 'FACT1');
        if (checked.result === 'refused') {
          const text = `ANAF's check refused the file: ${checked.message}`;
          await store.efacturaUpdateDocument(d.draft_id, { anaf_state: 'nok', anaf_message: text.slice(0, 1000) }, stamp());
          return { sent: false, code: 2, text };
        }
        // Sent once: where no answer comes it is a person who looks, since a second upload of one ANAF has is a second, or is refused and hides the first (S-139).
        await store.efacturaUpdateDocument(d.draft_id, { anaf_message: UPLOADING }, stamp());
        let sent: UploadResult;
        try {
          sent = await link.upload(current.xml!, input.seller.cif, current.kind === 'credit' ? 'CN' : 'UBL', route);
        } catch (err) {
          await unmark();
          if (err instanceof AnafError && !err.unanswered) throw err;
          return UNANSWERED;
        }
        if (!sent.ok) {
          await store.efacturaUpdateDocument(d.draft_id, { anaf_state: 'nok', anaf_message: sent.message.slice(0, 1000) }, stamp());
          return { sent: false, code: 2, text: sent.message };
        }
        await store.efacturaUpdateDocument(d.draft_id, { anaf_index: sent.index, anaf_state: 'sent', anaf_message: null }, stamp());
        return { sent: true, code: 0, text: `uploaded as ${sent.index}` };
      }

      const answer = await link.state(current.anaf_index);
      if (answer.state === 'sent') return { sent: true, code: 0, text: 'ANAF has it and has not decided' };
      if (answer.state === 'rejected') {
        await store.efacturaUpdateDocument(d.draft_id, { anaf_state: 'nok', anaf_message: 'ANAF did not take the file' }, stamp());
        return { sent: false, code: 2, text: 'ANAF did not take the file' };
      }
      if (answer.state === 'ok') {
        // The signed answer is kept: ANAF has it for 60 days. Taken before the document is marked, so a download that fails is asked for again.
        const got = answer.downloadId ? await link.download(answer.downloadId) : null;
        await store.efacturaUpdateDocument(d.draft_id, { anaf_state: 'ok', anaf_message: null, ...(got ? { signed: got.zip.toString('base64') } : {}) }, stamp());
        return { sent: true, code: 1, text: '' };
      }
      const got = answer.downloadId ? await link.download(answer.downloadId) : null;
      const why = (got && AnafLink.errorsFrom(got.files)) || 'ANAF refused the file';
      await store.efacturaUpdateDocument(d.draft_id, { anaf_state: 'nok', anaf_message: why.slice(0, 1000) }, stamp());
      return { sent: false, code: 2, text: why };
    },
  };
}

/** A link to a document's PDF that lasts a while: the id, when it ends, and a signature over both under the server's key. */
export function signedLink(key: Buffer, id: string, now: Date, ttlMs = 10 * 60_000): string {
  const expires = now.getTime() + ttlMs;
  return `${expires}.${createHmac('sha256', key).update(`pdf:${id}:${expires}`).digest('base64url')}`;
}

export function linkIsValid(key: Buffer, id: string, token: string, now: Date): boolean {
  const [expires, signature] = token.split('.');
  if (!expires || !signature || !/^\d+$/.test(expires) || Number(expires) < now.getTime()) return false;
  const want = createHmac('sha256', key).update(`pdf:${id}:${expires}`).digest();
  const got = Buffer.from(signature, 'base64url');
  return got.length === want.length && timingSafeEqual(got, want);
}
