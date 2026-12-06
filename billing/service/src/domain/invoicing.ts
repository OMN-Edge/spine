import { vatTreatment } from '../plugins/tax/anaf/index.js';
import { invoicingPlugins, InvoiceError, type InvoicingPlugins } from '../plugins/invoicing/index.js';
import { paymentProvider } from '../plugins/payments/index.js';
import type { SaleReason } from '../plugins/payments/provider.js';
import { eventOf, type BillingContext, type Enabled } from '../context.js';
import { reasonOf } from '../reason.js';
import { processInvoice, reverseRefunded as reverse, type InvoicingContext, type RefundParts } from './queue.js';
import { keepDocument } from './invoices/copy.js';
import { sellerOf } from './invoices/seller.js';
import { invoiceSummary } from './invoices/summary.js';
import { vatOf } from './invoices/vat.js';

/**
 * The invoice queue (`queue.ts`) wired to the settings: the company's invoicing plugin, the context a pass runs in, and the entry points the provider's messages and the hourly work
 * call. What the queue does with an invoice is `queue.ts`'s.
 */
type Invoicing = Enabled & { invoicing: Extract<Enabled['invoicing'], { enabled: true }> };
/** The settings where billing is on and the invoices are issued (invoicing whose settings cannot be read is off: the checklist says why). */
const enabled = (ctx: BillingContext): Invoicing | null => (ctx.settings.enabled && ctx.settings.invoicing.enabled ? ctx.settings as Invoicing : null);

/** The company's invoicing plugin, made once for the store and the settings; null where billing is off. */
export function pluginsOf(ctx: BillingContext): InvoicingPlugins | null {
  const settings = enabled(ctx);
  if (!settings) return null;
  const { invoicing } = settings;
  const { exemptNote, exemptNoteEn } = invoicing;
  return invoicingPlugins(ctx.store, invoicing, {
    seller: () => sellerOf(ctx.store),
    // The VAT of each invoice: the buyer's country and the company's registration (`invoices/vat.ts`), read when it is made.
    vat: async (country, date) => vatTreatment(country, date, await vatOf(ctx.store), { exemptNote, exemptNoteEn }),
    brand: ctx.app.brand,
  });
}

/** The company's own link to ANAF, where it numbers its own invoices and sends them to e-Factura; null otherwise. */
export function taxLinkOf(ctx: BillingContext) {
  const settings = enabled(ctx);
  return settings && settings.invoicing.efactura ? pluginsOf(ctx)?.own ?? null : null;
}

/** The context a pass of the queue runs in, or null where invoices are not issued. */
export function invoicingContext(ctx: BillingContext): InvoicingContext | null {
  const settings = enabled(ctx);
  const plugins = pluginsOf(ctx);
  if (!settings || !plugins) return null;
  const config = settings.invoicing;
  const provider = paymentProvider(settings.payment, ctx.app.presentation);
  // A plugin that does not put the VAT on the lines itself is given it here, from the buyer's country and the company's registration, as the own link does when it makes the
  // invoice; a service takes only Romania's rates, so the One Stop Shop is not used with it. The buyer's document is billing's own PDF whoever numbers it, and it carries the seller:
  // with none saved the invoice waits rather than be numbered at the service first.
  const vat = plugins.issuer.decidesVat ? undefined : async (country: string, date: string) => {
    if (!(await sellerOf(ctx.store))) throw new InvoiceError('no seller is set: an administrator saves it on the invoices page', true);
    return vatTreatment(country, date, { ...(await vatOf(ctx.store)), oss: false }, { exemptNote: config.exemptNote, exemptNoteEn: config.exemptNoteEn });
  };
  return {
    store: ctx.store, log: ctx.log, alert: ctx.alert, issuer: plugins.issuer, config, readSale: ref => provider.readSale(ref),
    made: document => tellOfInvoice(ctx, document), keep: keepDocument(ctx, config, plugins.issuer), ...(vat ? { vat } : {}),
  };
}

/** Puts a payment on the queue and tries it once. Never throws: a payment is acknowledged whatever happens to its invoice (the hourly work tries again). */
export async function invoiceNewPayment(ctx: BillingContext, ref: string, userId: string | null): Promise<void> {
  try {
    const queue = invoicingContext(ctx);
    if (!queue) return;
    await ctx.store.billing.queueInvoice(ref, userId, new Date().toISOString());
    await processInvoice(ref, queue);
  } catch (err) {
    ctx.log.error('an invoice could not be queued or tried', { ref, reason: reasonOf(err) });
  }
}

/** Every invoice whose time has come, a few at a time (the hourly work). */
export async function processDueInvoices(ctx: BillingContext, limit = 20): Promise<number> {
  const queue = invoicingContext(ctx);
  if (!queue) return 0;
  const due = await ctx.store.billing.invoicesDue(new Date().toISOString(), limit);
  for (const row of due) await processInvoice(row.ref, queue);
  return due.length;
}

/** A payment was refunded at the provider: the invoice made for it is reversed (`queue.ts`). */
export function reverseRefunded(ctx: BillingContext, refs: string[], full: boolean, refundId: string, parts?: RefundParts): Promise<void> {
  return reverse(refs, full, refundId, invoicingContext(ctx), parts);
}

/** Whether the customer was paid back on a withdrawal in the last two days (the refund's message, and so its credit note, comes after the operator's decision). */
async function withdrawnLately(ctx: BillingContext, userId: string): Promise<boolean> {
  const since = Date.now() - 2 * 86_400_000;
  return (await ctx.store.billing.withdrawals('refunded', 50)).some(w => w.user_id === userId && !!w.decided_at && Date.parse(w.decided_at) > since);
}

/**
 * Tells the app that an invoice or a credit note was made (`invoice.made`): what was bought and the sum, from the document just kept, and a plan's next payment as the provider
 * counts it now. Whatever cannot be read is left out, and the event is sent all the same; the app writes its own mail.
 */
async function tellOfInvoice(ctx: BillingContext, document: { ref: string; issuerRef: string; userId: string | null; number: string; credit: boolean; reason: SaleReason | null; subscriptionId: string | null }): Promise<void> {
  if (!document.userId) return;
  const settings = enabled(ctx);
  const said = await invoiceSummary(ctx.store, { ref: document.ref, issuer_ref: document.issuerRef });
  const next = !document.credit && document.subscriptionId && settings
    ? await paymentProvider(settings.payment, ctx.app.presentation).nextPayment(document.subscriptionId).catch(err => { ctx.log.warn('a plan’s next payment could not be read for the invoice', { reason: reasonOf(err) }); return null; })
    : null;
  await ctx.emit(eventOf('invoice.made', {
    customer: document.userId, number: document.number, credit: document.credit, reason: document.reason,
    what: said?.what ?? null, total_minor: said?.totalMinor ?? null, currency: said?.currency ?? null,
    next_payment: next ? { minor: next.amountMinor, currency: next.currency, at: next.at } : null,
    after_withdrawal: document.credit ? await withdrawnLately(ctx, document.userId) : false,
  }));
}
