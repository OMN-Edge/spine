import type { Core } from '../context.js';
import type { Sale, SaleReason } from '../plugins/payments/provider.js';
import type { BillingStore, InvoiceState, QueuedInvoice } from '../store/port.js';
import { euMinorOf } from './threshold.js';
import { InvoiceError, type InvoiceDraft, type InvoiceIssuer, type IssuedInvoice } from '../plugins/invoicing/issuer.js';
import { reasonOf } from '../reason.js';

/**
 * The invoices the operator owes for payments the provider is not the seller of (`SPINE_INVOICING_PROVIDER`, docs/billing.md, "Invoices"). A payment event puts the provider's
 * reference for it on a queue (`invoice_queue`: the reference, where its invoice has got to, the service's number; never the buyer), and an invoice is made from it by
 * reading the sale from the provider again whenever it is tried: at once after the event, and every hour by the job until it is done. So a failure of the service, or
 * of this server between the payment and the invoice, delays an invoice and loses none, and nothing of the buyer is kept here.
 */
/** What the queue needs of the invoicing settings: the VAT the operator charges in an invoice's lines, and whether the invoice is then sent to e-Factura. */
export interface InvoicingSettings { vatPercent: number; efactura: boolean }

/** The VAT an invoice to a buyer in a country, dated a day, carries: percent and the class of a line with none (`spine-anaf`, `vat.ts`). */
export type VatFor = (country: string, onDate: string) => Promise<{ percent: number }>;

/** After this many tries an invoice is left for the operator. With the waits below that is about a day. */
export const MAX_ATTEMPTS = 10;
/** What a storno says it is for: a refund of the whole payment, or of part of it. */
const STORNO_REASON = 'Rambursare';
const PART_REASON = 'Rambursare parțială';
const isStorno = (ref: string): boolean => ref.startsWith('storno:');
/** The payment a storno's key reverses: `storno:<payment>` for the whole, `storno:<payment>:<refund>` for a part (the payment's reference holds no colon). */
const reversedRef = (ref: string): string => ref.slice('storno:'.length).split(':')[0]!;
/** The refund a storno of part of a payment is for (its key's last part). */
const refundOf = (ref: string): string => ref.slice('storno:'.length).split(':').slice(1).join(':');

/** What the provider says of a refund beyond the payment it names: what was paid, and each refund made of it so far. */
export interface RefundParts { paidMinor: number; refunds: Array<{ id: string; minor: number }> }
/** How often ANAF is asked whether it has decided, and how many times (a day): the queue is passed by the hourly work, so once an hour, twenty-four times. */
const POLL_MS = 60 * 60_000;
const POLLS = 24;
const waitMs = (attempts: number): number => Math.min(2 ** attempts * 60_000, 6 * 3_600_000);

export interface InvoicingContext extends Core {
  /** The company's invoicing plugin: what numbers a new invoice, and reverses or sends one it numbered. */
  issuer: InvoiceIssuer;
  config: InvoicingSettings;
  /** The sale as the payment provider says it. */
  readSale: (ref: string) => Promise<Sale>;
  /** Where the invoice's VAT is the buyer's own (the buyer's country and the company's registration), the percent to put on each line, by the day the invoice is dated (the day of the payment, never after today); absent, `config.vatPercent` stands. Spine's own e-Factura link decides it itself, when it makes the invoice. */
  vat?: VatFor;
  /** Told once when a document is made (an invoice, or a credit note for a refund), to tell the app (`invoice.made`); a failure is logged, never the invoice's. */
  made?: (document: { ref: string; issuerRef: string; userId: string | null; number: string; credit: boolean; reason: SaleReason | null; subscriptionId: string | null }) => Promise<void>;
  /** Told once when a document is made, with what it was made from (`draft`, for an invoice) or whose it reverses (`reverses`, the payment's reference, for a credit note) and the number the issuer gave it, so the host can keep the document as a person reads it. A failure is the host's to log, never the invoice's. */
  keep?: (document: { ref: string; credit: boolean; draft: InvoiceDraft | null; reverses: string | null; issued: IssuedInvoice }) => Promise<void>;
  now?: () => Date;
}

/**
 * The plugin an invoice is reversed and sent to e-Factura with: the company's current one. Billing holds every invoice's content (its copy of it), so a credit note is made from that
 * copy by whichever plugin the company uses now. A row that records another plugin (the company has since changed how it numbers) is not handed to one that never knew it: it stops
 * for the operator with the reason, who makes the credit note or sends it there and settles it here. A row from before the plugin was recorded is the current one's.
 */
export function makerOf(row: Pick<QueuedInvoice, 'issuer'>, ctx: Pick<InvoicingContext, 'issuer'>): { name: string; same: boolean } {
  const name = row.issuer ?? ctx.issuer.id;
  return { name, same: name === ctx.issuer.id };
}

export function draftOf(ref: string, sale: Sale, config: InvoicingSettings): InvoiceDraft {
  return {
    id: ref, paidAt: sale.paidAt, currency: sale.currency, buyer: sale.buyer, sendEmail: false,
    lines: sale.lines.map(l => ({ ...l, vatPercent: config.vatPercent })),
  };
}

/**
 * Takes an invoice one step on: issues it, then sends it to e-Factura if the operator asked. Never throws; the row says how far it got. A failure that may pass is
 * tried again later (a minute, then twice as long, up to six hours, ten times); one that will not is left for the operator. An attempt that ended with no answer at
 * a service that cannot tell a repeated request from a new one is not repeated at all (`check`): the invoice may exist, and a second would be a second.
 */
export async function processInvoice(ref: string, ctx: InvoicingContext): Promise<InvoiceState | null> {
  const { store, log: logger, alert: alertOperator } = ctx;
  const now = () => (ctx.now ?? (() => new Date()))();
  const row = await store.billing.invoice(ref);
  if (!row || (row.state !== 'pending' && row.state !== 'issued')) return row?.state ?? null;
  // Not yet its time, or another pass has taken it (a claim holds it for five minutes, and what the pass learns replaces the claim). Of two passes at once one gets the claim (S-139).
  if (row.next_attempt_at > now().toISOString()) return row.state;
  if (!(await store.billing.claimInvoice(ref, row.next_attempt_at, new Date(now().getTime() + 5 * 60_000).toISOString(), now().toISOString()))) return row.state;

  const stop = async (r: QueuedInvoice, state: InvoiceState, reason: string): Promise<InvoiceState> => {
    await store.billing.updateInvoice(ref, { state, last_error: reason.slice(0, 200), attempts: r.attempts + 1, resume: r.state === 'issued' ? 'issued' : 'pending' }, now().toISOString());
    await store.metrics.bump(`invoice_${state}`, now().toISOString().slice(0, 10));
    logger.error('an invoice needs the operator', { ref, state, reason: reason.slice(0, 200) });
    await alertOperator('an invoice needs a look', [`Payment ${ref}: ${state === 'check' ? 'an attempt ended with no answer, and the service cannot tell a repeat from a new invoice, so nothing was sent again. Look in the service for an invoice for it.' : 'it could not be made or sent.'}`, `Why: ${reason.slice(0, 200)}`]);
    return state;
  };
  const later = async (r: QueuedInvoice, reason: string): Promise<InvoiceState> => {
    if (r.attempts + 1 >= MAX_ATTEMPTS) return stop(r, 'failed', `tried ${MAX_ATTEMPTS} times: ${reason}`);
    await store.billing.updateInvoice(ref, { attempts: r.attempts + 1, last_error: reason.slice(0, 200), next_attempt_at: new Date(now().getTime() + waitMs(r.attempts + 1)).toISOString() }, now().toISOString());
    return r.state;
  };

  // A storno, or an invoice to send to e-Factura, is done by the plugin the company numbers with now, from billing's own copy of the invoice. One numbered by another stops here.
  const maker = makerOf(row, ctx);
  if (!maker.same && (isStorno(ref) || row.state === 'issued')) {
    return stop(row, 'failed', `the invoice was numbered by ${maker.name}, and the company numbers with ${ctx.issuer.id} now: ${isStorno(ref) ? 'make its credit note' : 'send it to e-Factura'} there, then settle it here`);
  }
  const madeBy = ctx.issuer;

  let current = row;
  if (current.state === 'pending') {
    let issued: IssuedInvoice | null;
    let sale: Sale | null = null;
    let draft: InvoiceDraft | null = null;
    try {
      if (isStorno(ref)) {
        // A storno of an invoice that is made: its own refs are the original's until it is made, and the service's word that it was reversed already is the end of it.
        if (!current.issuer_ref) throw new InvoiceError('there is no invoice to reverse', false);
        const part = current.refund_minor === null || current.refund_minor === undefined ? undefined : { key: refundOf(ref), grossMinor: current.refund_minor };
        // Billing's own copy of the invoice it reverses, which a plugin that did not number it makes the credit note from.
        const record = await store.billing.invoiceDocument(reversedRef(ref));
        issued = await madeBy.reverse({ id: current.issuer_ref, series: current.series ?? '', number: current.number ?? '' }, part ? PART_REASON : STORNO_REASON, current.created_at, part, record);
        if (!issued) {
          await store.billing.updateInvoice(ref, { state: 'done', last_error: 'the service had reversed it already' }, now().toISOString());
          return 'done';
        }
      } else {
        sale = await ctx.readSale(ref);
        draft = draftOf(ref, sale, ctx.config);
        if (ctx.vat) {
          const day = new Date(Math.min(Date.parse(sale.paidAt), now().getTime())).toISOString().slice(0, 10);
          const { percent } = await ctx.vat(sale.buyer.country, day);
          draft = { ...draft, lines: draft.lines.map(l => ({ ...l, vatPercent: percent })) };
        }
        issued = await madeBy.issue(draft);
      }
    } catch (err) {
      const reason = reasonOf(err);
      if (!(err instanceof InvoiceError)) return later(current, reason);
      if (!err.retry) return stop(current, 'failed', reason);
      // No answer, or the service's own fault, and no way to ask whether it made the invoice anyway.
      if (!madeBy.repeatSafe && (err.status === null || err.status >= 500)) return stop(current, 'check', reason);
      return later(current, reason);
    }
    const next: QueuedInvoice['state'] = ctx.config.efactura ? 'issued' : 'done';
    // What it counts for in the EU consumer threshold; a storno takes the original's, taken off (set where it is queued).
    const eu = sale ? await euMinorOf(sale) : undefined;
    // The claim stays: this pass goes on to send it.
    const by = madeBy.id;
    await store.billing.updateInvoice(ref, { state: next, attempts: 0, last_error: null, issuer_ref: issued.id, series: issued.series, number: issued.number, issuer: by, ...(eu === undefined ? {} : { eu_minor: eu }) }, now().toISOString());
    await store.metrics.bump('invoice_issued', now().toISOString().slice(0, 10));
    if (ctx.keep) await ctx.keep({ ref, credit: isStorno(ref), draft, reverses: isStorno(ref) ? reversedRef(ref) : null, issued }).catch(err => logger.warn('an invoice document could not be kept', { ref, reason: reasonOf(err) }));
    if (ctx.made) await ctx.made({ ref, issuerRef: issued.id, userId: current.user_id, number: `${issued.series}-${issued.number}`, credit: isStorno(ref), reason: sale?.reason ?? null, subscriptionId: sale?.subscriptionId ?? null }).catch(err => logger.warn('nobody was told of an invoice', { ref, reason: reasonOf(err) }));
    if (next === 'done') return 'done';
    current = { ...current, state: 'issued', attempts: 0, issuer_ref: issued.id, series: issued.series, number: issued.number, issuer: by };
  }

  // Issued, and to be sent to e-Factura.
  try {
    const sent = await madeBy.sendToAnaf({ id: current.issuer_ref ?? '', series: current.series ?? '', number: current.number ?? '' });
    // Code 2 is the service's word that ANAF refused it; the operator mends the invoice or the company's data there, and sends it again from the service.
    if (sent.code === 2) return stop(current, 'failed', `e-Factura refused it: ${sent.text}`);
    // Code 3: it was sent and no answer came, so ANAF may have it: never sent again before someone has looked.
    if (sent.code === 3) return stop(current, 'check', sent.text);
    // Code 0: ANAF has it and has not decided (it can take hours). It stays queued and is asked again once an hour (the hourly work passes the queue), for a day, and then left for the operator.
    if (sent.code === 0) {
      if (current.attempts + 1 >= POLLS) return stop(current, 'check', 'ANAF was still deciding after a day: look at the invoice in the service');
      await store.billing.updateInvoice(ref, { attempts: current.attempts + 1, last_error: null, next_attempt_at: new Date(now().getTime() + POLL_MS).toISOString() }, now().toISOString());
      return 'issued';
    }
    await store.billing.updateInvoice(ref, { state: 'done', last_error: sent.code === -1 ? sent.text : null }, now().toISOString());
    return 'done';
  } catch (err) {
    const reason = reasonOf(err);
    return err instanceof InvoiceError && !err.retry ? stop(current, 'failed', reason) : later(current, reason);
  }
}

/**
 * A payment was refunded at the provider: the invoice made for it is reversed. The refund names the references the payment may be queued under; the first that holds an
 * invoice that is made is reversed with a storno, queued and tried like an invoice (`storno:` and the payment's reference), which also takes the refs of the invoice to
 * reverse. A refund of part of a payment (a withdrawal paid back less the days used) is reversed by itself, once for each refund the provider lists (`parts`), for that much
 * of the invoice (`storno:` the payment's reference and the refund's), where the issuer can (`reversesPart`), and never for more in all than was paid back (a refund that failed may
 * have its storno already: S-139); where it cannot, or the provider did not list them, it is left to
 * the operator (`check`) with the reason, as is a refund of a payment whose invoice is not made. A refund of the whole payment at once reverses the whole invoice. A payment
 * that was never queued (invoices were not issued then) is left alone. Never throws.
 */
export async function reverseRefunded(refs: string[], full: boolean, refundId: string, ctx: InvoicingContext | null, parts?: RefundParts): Promise<void> {
  if (!ctx) return;
  const { store, log: logger, alert: alertOperator } = ctx;
  try {
    const at = (ctx.now ?? (() => new Date()))().toISOString();
    for (const ref of refs) {
      const original = await store.billing.invoice(ref);
      if (!original) continue;
      // Made once it has a number, wherever it has got to with ANAF: one that stopped there is reversed like any other.
      const made = !!original.issuer_ref;
      // Reversed whole already: nothing of it is left to reverse.
      if (await store.billing.invoice(`storno:${ref}`)) { await processInvoice(`storno:${ref}`, ctx); return; }
      let reversed = await store.billing.partsReversed(ref);
      // Refunded in parts (or in one part, of less than was paid, or with a part reversed before): a storno for each part, of that part.
      const refunds = !parts ? [] : parts.refunds.length > 0 ? parts.refunds : full && reversed > 0 ? [{ id: refundId, minor: parts.paidMinor }] : [];
      // The company's plugin reverses it (`processInvoice`), and whether it can reverse part of one is its own.
      if (made && parts && refunds.length > 0 && (!full || refunds.length > 1 || reversed > 0) && ctx.issuer.reversesPart) {
        const paidBack = full ? parts.paidMinor : refunds.reduce((sum, r) => sum + r.minor, 0);
        for (const r of refunds) {
          const key = `storno:${ref}:${r.id}`;
          const minor = Math.min(r.minor, paidBack - reversed);
          if (minor > 0 && await store.billing.queueInvoice(key, original.user_id, at)) {
            // What it takes off the EU consumer threshold: the original's share, by what was paid back.
            const eu = original.eu_minor === null || parts.paidMinor <= 0 ? null : -Math.round((original.eu_minor * Math.min(minor, parts.paidMinor)) / parts.paidMinor);
            await store.billing.updateInvoice(key, { issuer_ref: original.issuer_ref, series: original.series, number: original.number, issuer: original.issuer, refund_minor: minor, ...(eu === null ? {} : { eu_minor: eu }) }, at);
            reversed += minor;
          }
          await processInvoice(key, ctx);
        }
        if (reversed > paidBack) await alertOperator('a refund needs a look', [`Payment ${ref}: more of its invoice is reversed than was paid back (a refund failed after its credit note was made).`]);
        return;
      }
      if (!full || !made) {
        const key = `storno:${ref}:${refundId}`;
        if (await store.billing.queueInvoice(key, original.user_id, at)) {
          const reason = !made ? 'the payment was refunded before its invoice was made: cancel it, or reverse it once made' : 'part of the payment was refunded and this invoicing service reverses only whole invoices: make a credit note by hand';
          await store.billing.updateInvoice(key, { state: 'check', last_error: reason }, at);
          await store.metrics.bump('invoice_check', at.slice(0, 10));
          logger.error('a refund needs the operator', { ref, state: 'check', reason });
          await alertOperator('a refund needs a look', [`Refund of payment ${ref}: ${reason}.`]);
        }
        return;
      }
      const key = `storno:${ref}`;
      if (await store.billing.queueInvoice(key, original.user_id, at)) {
        await store.billing.updateInvoice(key, { issuer_ref: original.issuer_ref, series: original.series, number: original.number, issuer: original.issuer, ...(original.eu_minor === null ? {} : { eu_minor: -original.eu_minor }) }, at);
      }
      await processInvoice(key, ctx);
      return;
    }
  } catch (err) {
    logger.error('a refund could not be queued or tried', { reason: reasonOf(err) });
  }
}

/**
 * The operator's actions on an invoice that stopped (`failed`, `check`), from the admin page and the CLI. `retry` puts it back where it had got to, to be tried at once
 * (for a `check`, the operator has looked and found no invoice); `settle` marks it done, because the operator made or mended it by hand. Both say what they did, or why not.
 */
export async function retryInvoice(store: Pick<BillingStore, 'billing'>, ref: string, at = new Date().toISOString()): Promise<{ ok: true } | { ok: false; error: string }> {
  const row = await store.billing.invoice(ref);
  if (!row) return { ok: false, error: 'there is no such invoice' };
  if (row.state !== 'failed' && row.state !== 'check') return { ok: false, error: `it is ${row.state}, not stopped` };
  // A refund the queue cannot reverse by itself has no invoice to try again with.
  if (isStorno(ref) && !row.issuer_ref) return { ok: false, error: 'this one is for the operator to settle by hand' };
  await store.billing.updateInvoice(ref, { state: row.resume ?? 'pending', attempts: 0, next_attempt_at: at, last_error: null }, at);
  return { ok: true };
}

export async function settleInvoice(store: Pick<BillingStore, 'billing'>, ref: string, at = new Date().toISOString()): Promise<{ ok: true } | { ok: false; error: string }> {
  const row = await store.billing.invoice(ref);
  if (!row) return { ok: false, error: 'there is no such invoice' };
  if (row.state !== 'failed' && row.state !== 'check') return { ok: false, error: `it is ${row.state}, not stopped` };
  await store.billing.updateInvoice(ref, { state: 'done', last_error: 'settled by the operator' }, at);
  return { ok: true };
}
