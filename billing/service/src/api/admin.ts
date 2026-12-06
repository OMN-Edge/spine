import type { AdminCounts, AdminReply, ChecklistPart, Page, SubscriptionRow, WithdrawalRequest } from 'billing-client/index.js';
import { day, eventOf, type BillingContext, type Enabled } from '../context.js';
import { paymentProvider } from '../plugins/payments/index.js';
import type { DiscountCode } from '../plugins/payments/provider.js';
import { EU_VAT_RATES, journalCsv, renderJournalPdf } from '../plugins/tax/anaf/index.js';
import { reasonOf } from '../reason.js';
import { checklistOf, forgetChecks } from '../domain/checklist.js';
import { readNewCode } from '../domain/codes.js';
import { pluginsOf, taxLinkOf } from '../domain/invoicing.js';
import { CatalogError, drift, loadCatalog, onSalePrices, publish, setPrice, setProduct, type Period } from '../domain/products.js';
import { retryInvoice, settleInvoice } from '../domain/queue.js';
import { euSalesTotals } from '../domain/threshold.js';
import { suggestedRefund } from '../domain/withdrawal-share.js';
import { subscriptionView } from '../domain/events.js';
import { ANAF_STATES, archivedPdf, archivedSigned, invoiceArchive } from '../domain/invoices/archive.js';
import { buildJournal, periodBounds } from '../domain/invoices/journal.js';
import { changeSeller, sellerOf } from '../domain/invoices/seller.js';
import { changeVat, vatChosen, vatOf } from '../domain/invoices/vat.js';

/**
 * The admin API (`/v1/admin/...`, docs/billing-service.md): what the operator's pages read and change, one function for each. Most answers go to the page as they are (`AdminReply`);
 * who may look or change is the app's to say (its own people and jobs) until billing has members of its own (step 4).
 */
const json = (body: unknown, status = 200): AdminReply => ({ status, body });
const refuse = (status: number, error: string, more: Record<string, unknown> = {}): AdminReply => json({ error, ...more }, status);
const NO_PLANS = refuse(404, 'this instance has no plans');
const settingsOf = (ctx: BillingContext): Enabled | null => (ctx.settings.enabled ? ctx.settings : null);
/** The invoicing's settings where invoices are issued. */
const invoicingOf = (ctx: BillingContext) => (ctx.settings.enabled && ctx.settings.invoicing.enabled ? ctx.settings.invoicing : null);
const fileName = (number: string) => number.replace(/[^A-Za-z0-9_.-]/g, '_');

// --- invoices

export async function invoices(ctx: BillingContext, page: Page): Promise<AdminReply> {
  const { billing } = ctx.store;
  const [counts, stopped, eu] = await Promise.all([billing.invoiceCounts(), billing.invoicesStopped(page.limit, page.offset), euSalesTotals(ctx.store)]);
  return json({
    counts, total: counts.failed + counts.check,
    stopped: stopped.map(r => ({ ref: r.ref, state: r.state, attempts: r.attempts, reason: r.last_error, invoice: r.series ? `${r.series}-${r.number}` : null, at: r.updated_at, can_retry: r.state !== 'issued' && !(r.ref.startsWith('storno:') && !r.issuer_ref) })),
    eu: { year: eu.year, this_year: eu.thisYear / 100, last_year: eu.lastYear / 100, limit: eu.limit / 100 },
  });
}

export async function invoiceAction(ctx: BillingContext, ref: string, action: 'retry' | 'settle'): Promise<AdminReply> {
  const done = await (action === 'retry' ? retryInvoice(ctx.store, ref) : settleInvoice(ctx.store, ref));
  return done.ok ? json({ ok: true }) : refuse(409, done.error);
}

export async function findInvoices(ctx: BillingContext, filter: unknown, page: Page): Promise<AdminReply> {
  const { search, month, anaf } = (filter && typeof filter === 'object' ? filter : {}) as Record<string, unknown>;
  const { total, months, rows } = await invoiceArchive(ctx.store, {
    search: typeof search === 'string' ? search.slice(0, 100) : undefined, month: typeof month === 'string' && /^\d{4}-\d{2}$/.test(month) ? month : undefined,
    anaf: (ANAF_STATES as readonly unknown[]).includes(anaf) ? (anaf as string) : undefined,
  }, page.limit, page.offset);
  return json({ total, months, invoices: rows });
}

export async function invoiceFile(ctx: BillingContext, id: string, which: 'pdf' | 'signed'): Promise<AdminReply> {
  if (which === 'pdf') {
    const made = await archivedPdf(ctx.store, ctx.app.brand, id);
    if (!made) return refuse(404, 'no copy of this invoice was kept');
    return { status: 200, body: null, file: { bytes: made.pdf, type: 'application/pdf', name: `${fileName(made.number)}.pdf`, disposition: 'inline' } };
  }
  const kept = await archivedSigned(ctx.store, id);
  if (!kept) return refuse(404, 'ANAF has not given a signed copy of this document');
  return { status: 200, body: null, file: { bytes: kept.zip, type: 'application/zip', name: `${fileName(kept.number)}-ANAF.zip`, disposition: 'attachment' } };
}

export async function journal(ctx: BillingContext, period: string, format: string): Promise<AdminReply> {
  if (!invoicingOf(ctx)) return refuse(404, 'the operator does not issue invoices here');
  if (format !== 'csv' && format !== 'pdf') return refuse(400, 'the format is csv or pdf');
  const made = await buildJournal(ctx, period);
  if (!made.ok) return refuse(made.error.startsWith('the period') ? 400 : 409, made.error);
  if (periodBounds(period).from > day()) return refuse(400, 'that period has not begun');
  ctx.log.info('the period\'s invoices were exported', { event: 'invoice_export', period, format, rows: made.journal.rows.length });
  const name = `centralizator-facturi-${period}.${format}`;
  const bytes = format === 'csv' ? Buffer.from(journalCsv(made.journal), 'utf8') : await renderJournalPdf(made.journal, { brand: ctx.app.brand });
  return { status: 200, body: null, file: { bytes, type: format === 'csv' ? 'text/csv; charset=utf-8' : 'application/pdf', name, disposition: 'attachment' } };
}

// --- the link to the tax authority

export async function taxLink(ctx: BillingContext, action: 'status' | 'authorise' | 'test'): Promise<AdminReply> {
  const link = taxLinkOf(ctx);
  if (action === 'status') {
    if (!link) return json({ enabled: false });
    const status = await link.link.status();
    const { series, mode, redirectUri } = link.config;
    const seller = await sellerOf(ctx.store);
    return json({ enabled: true, mode, series, redirect_uri: redirectUri, seller: seller ? { name: seller.name, cif: seller.cif } : null, ...status });
  }
  if (!link) return refuse(404, 'e-Factura is not on here');
  return action === 'authorise' ? json({ url: await link.link.authorisationUrl() }) : json(await link.link.hello());
}

export async function taxLinkView(ctx: BillingContext, id: string): Promise<AdminReply> {
  const link = taxLinkOf(ctx);
  if (!link) return refuse(404, 'e-Factura is not on here');
  try {
    return { status: 200, body: null, file: { bytes: await link.issuer.pdfByAnaf(id), type: 'application/pdf', name: 'anaf-view.pdf', disposition: 'inline' } };
  } catch (err) {
    return refuse(502, err instanceof Error ? err.message : 'the Ministry’s converter did not answer');
  }
}

export async function taxLinkComplete(ctx: BillingContext, code: string, state: string): Promise<boolean> {
  const link = taxLinkOf(ctx);
  if (!link) return false;
  try {
    await link.link.complete(code, state);
    return true;
  } catch (err) {
    ctx.log.warn('the ANAF authorisation was not completed', { reason: reasonOf(err) });
    return false;
  }
}

// --- the catalog

const catalogFailure = (err: unknown): AdminReply => {
  if (err instanceof CatalogError) return refuse(err.status, err.message);
  throw err;
};

export async function catalog(ctx: BillingContext): Promise<AdminReply> {
  const settings = settingsOf(ctx);
  if (!settings) return json({ enabled: false });
  const provider = paymentProvider(settings.payment, ctx.app.presentation);
  const products = await loadCatalog(ctx.store, ctx.app.products, provider);
  return json({
    enabled: true, provider: provider.id, environment: settings.payment.environment, canPublish: !!provider.catalog, currency: ctx.app.currency,
    products: products.map(p => ({
      id: p.id, name: p.name, description: p.description, on_sale: p.on_sale === 1, in_step: p.inStep, periods: p.template.periods,
      prices: p.prices.map(v => ({ period: v.period, currency: v.currency, amount_minor: v.current.amount_minor, version: v.current.version, sent: v.providerPriceId !== null, earlier: v.earlier.map(e => ({ version: e.version, amount_minor: e.amount_minor })) })),
    })),
  });
}

export async function catalogProduct(ctx: BillingContext, id: string, patch: unknown): Promise<AdminReply> {
  if (!settingsOf(ctx)) return NO_PLANS;
  const { name, description, on_sale } = (patch && typeof patch === 'object' ? patch : {}) as Record<string, unknown>;
  if ((name !== undefined && typeof name !== 'string') || (description !== undefined && description !== null && typeof description !== 'string') || (on_sale !== undefined && typeof on_sale !== 'boolean')) return refuse(400, 'name, description and on_sale are a text, a text or null, and true or false');
  try {
    await setProduct(ctx.store, ctx.app.products, id, { ...(name !== undefined ? { name: name as string } : {}), ...(description !== undefined ? { description: description as string | null } : {}), ...(on_sale !== undefined ? { onSale: on_sale as boolean } : {}) });
  } catch (err) { return catalogFailure(err); }
  ctx.log.info('a product was changed', { event: 'catalog_product', product: id });
  return json({ ok: true });
}

export async function catalogPrice(ctx: BillingContext, id: string, input: unknown): Promise<AdminReply> {
  if (!settingsOf(ctx)) return NO_PLANS;
  const { period, amount_minor } = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  if (typeof period !== 'string' || typeof amount_minor !== 'number') return refuse(400, 'a period and an amount in cents are needed');
  try {
    const price = await setPrice(ctx.store, ctx.app.products, id, period as Period, ctx.app.currency, amount_minor);
    ctx.log.info('a price was set', { event: 'catalog_price', product: id, period, version: price.version });
    return json({ ok: true, version: price.version });
  } catch (err) { return catalogFailure(err); }
}

export async function catalogPublish(ctx: BillingContext): Promise<AdminReply> {
  const settings = settingsOf(ctx);
  if (!settings) return NO_PLANS;
  try {
    const reports = await publish(ctx.store, ctx.app.products, paymentProvider(settings.payment, ctx.app.presentation), { prefix: ctx.app.keyPrefix });
    forgetChecks('prices');
    ctx.log.info('the catalog was sent to the payment provider', { event: 'catalog_publish', failed: reports.filter(r => r.state === 'failed').length });
    return json({ reports });
  } catch (err) { return catalogFailure(err); }
}

export async function catalogCheck(ctx: BillingContext): Promise<AdminReply> {
  const settings = settingsOf(ctx);
  if (!settings) return NO_PLANS;
  return json({ differences: await drift(ctx.store, ctx.app.products, paymentProvider(settings.payment, ctx.app.presentation)) });
}

// --- discount codes

const NO_CODES = refuse(404, 'this instance has no payment provider that holds codes', { code: 'no_codes' });

/** The provider's product of each product a code may be for that is on sale, read from one of its prices. */
async function productIds(ctx: BillingContext, settings: Enabled): Promise<Record<string, string>> {
  const provider = paymentProvider(settings.payment, ctx.app.presentation);
  const sale = await onSalePrices(ctx.store, provider.id);
  const out: Record<string, string> = {};
  for (const product of ctx.app.discountable) {
    const price = ['year', 'month', 'once'].map(p => sale.get(`${product}:${p}:${ctx.app.currency}`)).find(Boolean);
    if (!price) continue;
    const id = (await provider.readPrice(price)).productId;
    if (id) out[product] = id;
  }
  return out;
}

function codesOf(ctx: BillingContext) {
  const settings = settingsOf(ctx);
  const codes = settings ? paymentProvider(settings.payment, ctx.app.presentation).codes : undefined;
  return settings && codes ? { settings, codes } : null;
}

export async function codes(ctx: BillingContext): Promise<AdminReply> {
  const on = codesOf(ctx);
  if (!on) return NO_CODES;
  try {
    const [list, ids] = await Promise.all([on.codes.list(), productIds(ctx, on.settings)]);
    // A code is shown with the app's names for what it is for, where the provider's products are ones the app sells.
    const named = (c: DiscountCode) => ({ ...c, products: c.productIds ? ctx.app.discountable.filter(p => ids[p] && c.productIds!.includes(ids[p]!)) : null });
    return json({ codes: list.map(named), products: ctx.app.discountable.filter(p => ids[p]) });
  } catch (err) {
    ctx.log.warn('the codes could not be read', { reason: reasonOf(err) });
    return refuse(502, 'the payment provider could not be reached; try again in a moment');
  }
}

export async function createCode(ctx: BillingContext, body: unknown): Promise<AdminReply> {
  const on = codesOf(ctx);
  if (!on) return NO_CODES;
  const read = readNewCode(body, ctx.app.discountable);
  if (!read.ok) return refuse(400, read.error);
  try {
    if ((await on.codes.find(read.code.code))?.active) return refuse(409, 'a code with these words is on already', { code: 'code_exists' });
    const ids = await productIds(ctx, on.settings);
    if (read.code.products.some(p => !ids[p])) return refuse(400, 'one of these is not on sale here');
    const { products, ...rest } = read.code;
    const made = await on.codes.create({ ...rest, productIds: products.length > 0 ? products.map(p => ids[p]!) : null });
    ctx.log.info('a discount code was made', { event: 'code_made', code: made.code });
    return json({ code: { ...made, products: products.length > 0 ? products : null } }, 201);
  } catch (err) {
    ctx.log.warn('a code could not be made', { reason: reasonOf(err) });
    return refuse(502, 'the payment provider could not make it; try again in a moment');
  }
}

/** A code that makes a plan free for as long as it runs is ended for the people using it: their plan stops now. It is turned off first, so nobody joins meanwhile. */
export async function codeEnd(ctx: BillingContext, id: string): Promise<AdminReply> {
  const on = codesOf(ctx);
  if (!on) return NO_CODES;
  try {
    const code = (await on.codes.list()).find(c => c.id === id);
    if (!code) return refuse(404, 'there is no such code');
    if (code.percentOff !== 100 || code.duration !== 'forever') return refuse(409, 'only a code that makes a plan free for as long as it runs can be ended for the people using it');
    if (code.active) await on.codes.deactivate(code.id);
    const ended = await on.codes.endFor(code.id);
    ctx.log.info('a free code was ended for the people using it', { event: 'code_end', id: code.id, ended });
    return json({ ended });
  } catch (err) {
    ctx.log.warn('a code could not be ended for the people using it', { reason: reasonOf(err) });
    return refuse(502, 'the payment provider could not be reached; some plans may have ended: try again in a moment');
  }
}

export async function codeOff(ctx: BillingContext, id: string): Promise<AdminReply> {
  const on = codesOf(ctx);
  if (!on) return NO_CODES;
  if (!/^[A-Za-z0-9_]{3,80}$/.test(id)) return refuse(400, 'not a code’s id');
  try {
    await on.codes.deactivate(id);
    ctx.log.info('a discount code was turned off', { event: 'code_off', id });
    return json({ ok: true });
  } catch (err) {
    ctx.log.warn('a code could not be turned off', { reason: reasonOf(err) });
    return refuse(502, 'the payment provider could not be reached; try again in a moment');
  }
}

// --- withdrawals

export async function withdrawals(ctx: BillingContext, page: Page): Promise<{ total: number; requests: WithdrawalRequest[] }> {
  const { billing } = ctx.store;
  const settings = settingsOf(ctx);
  const [open, total] = await Promise.all([billing.withdrawals('requested', page.limit, page.offset), billing.withdrawalCount('requested')]);
  const requests = await Promise.all(open.map(async (w): Promise<WithdrawalRequest> => {
    const [sub, earliest] = await Promise.all([billing.get(w.user_id), billing.firstPaymentAt(w.user_id)]);
    // The purchase is this subscription's (a later plan is its own purchase); one from before its day was kept is counted from the customer's first payment.
    const first = sub?.started_at ?? earliest;
    // What to pay back, as a suggestion (`domain/withdrawal-share.ts`): needs what was paid since the purchase, which only the provider knows; one that cannot say gives none.
    let suggested: WithdrawalRequest['suggested'] = null;
    if (first && sub?.subscription_id && sub.interval && settings && sub.provider === settings.payment.provider) {
      const paid = await paymentProvider(settings.payment, ctx.app.presentation).paidSince(sub.subscription_id, first).catch(err => { ctx.log.warn('what was paid could not be read', { reason: reasonOf(err) }); return null; });
      if (paid) suggested = { ...suggestedRefund({ paidMinor: paid.amountMinor, currency: paid.currency, interval: sub.interval, paidAt: new Date(first), asked: new Date(w.requested_at) }), payments: paid.payments };
    }
    return { id: w.id, customer: w.user_id, plan: sub?.plan ?? null, interval: sub?.interval ?? null, requested_at: w.requested_at, first_payment: first, suggested, earlier_refunds: await billing.refundedWithdrawalsOf(w.user_id) };
  }));
  return { total, requests };
}

/** Pays back an open request (the amount in the major unit, or what the provider works out with none), ends its subscription, and tells the app. */
export async function refundWithdrawal(ctx: BillingContext, id: string, amount: number | null): Promise<AdminReply> {
  const { billing, metrics } = ctx.store;
  const request = await billing.withdrawal(id);
  if (!request || request.state !== 'requested') return refuse(409, 'there is no open request with this id');
  const settings = settingsOf(ctx);
  const sub = await billing.get(request.user_id);
  // The one the request is for: the customer may be gone, or have another since (SECURITY.md S-137).
  const subscriptionId = request.subscription_id ?? (settings && sub?.provider === settings.payment.provider ? sub.subscription_id : null);
  if (!settings || !subscriptionId) return refuse(409, 'there is no subscription to end and pay back here: refund it at the payment provider');
  const at = new Date().toISOString();
  try {
    const since = (sub?.subscription_id === subscriptionId ? sub.started_at : null) ?? await billing.firstPaymentAt(request.user_id);
    const paid = await paymentProvider(settings.payment, ctx.app.presentation).withdraw({ subscriptionId, amountMinor: amount === null ? null : Math.round(amount * 100), key: `withdrawal:${id}`, since });
    await billing.decideWithdrawal(id, { state: 'refunded', refundedMinor: paid.refundedMinor, note: null }, at);
    await metrics.bump('withdrawal_refunded', at.slice(0, 10));
    await ctx.emit(eventOf('withdrawal.decided', { customer: request.user_id, refunded_minor: paid.refundedMinor, currency: paid.currency }, at)).catch(err => ctx.log.warn('the app could not be told of a withdrawal', { reason: reasonOf(err) }));
    return json({ ok: true, refunded: paid.refundedMinor / 100, currency: paid.currency });
  } catch (err) {
    ctx.log.warn('a withdrawal could not be paid back', { reason: reasonOf(err) });
    return refuse(502, 'the payment provider could not do it; nothing is marked as decided, so it can be tried again');
  }
}

// --- the seller and the VAT

export async function seller(ctx: BillingContext): Promise<AdminReply> {
  const invoicing = invoicingOf(ctx);
  return json({ seller: await sellerOf(ctx.store), issuer: invoicing?.issuer ?? null, series: invoicing && 'direct' in invoicing ? invoicing.direct.series : null });
}

export async function saveSeller(ctx: BillingContext, body: unknown): Promise<AdminReply> {
  const problem = await changeSeller(ctx.store, body, new Date().toISOString());
  if (problem) return refuse(400, problem);
  ctx.log.info('the seller on invoices was changed', { event: 'invoice_seller' });
  return json({ seller: await sellerOf(ctx.store) });
}

export async function vat(ctx: BillingContext): Promise<AdminReply> {
  const own = !!pluginsOf(ctx)?.own;
  const company = await sellerOf(ctx.store);
  return json({ vat: await vatOf(ctx.store), chosen: await vatChosen(ctx.store), issuer: invoicingOf(ctx)?.issuer ?? null, seller_has_vat_id: !!company?.vatId, romania_rate: EU_VAT_RATES.RO, oss_available: own });
}

export async function saveVat(ctx: BillingContext, body: unknown): Promise<AdminReply> {
  // The One Stop Shop is for the company's own link: a service takes only Romania's rates.
  const problem = await changeVat(ctx.store, body, new Date().toISOString(), { oss: !!pluginsOf(ctx)?.own });
  if (problem) return refuse(400, problem);
  forgetChecks('turnover');
  ctx.log.info('the VAT settings were changed', { event: 'invoice_vat' });
  return json({ vat: await vatOf(ctx.store) });
}

// --- the rest

export async function subscriptions(ctx: BillingContext, page: Page): Promise<{ total: number; subscriptions: SubscriptionRow[] }> {
  const { billing } = ctx.store;
  const [rows, total] = await Promise.all([billing.subscriptions(page.limit, page.offset), billing.subscriptionCount()]);
  return { total, subscriptions: rows.map(r => ({ customer: r.user_id, plan: r.plan, interval: r.interval, provider: r.provider, status: r.status, founding: r.founding, until: r.current_period_end, ends: r.cancel_scheduled, subscription: subscriptionView(r) })) };
}

export const checklist = (ctx: BillingContext, now?: Date): Promise<ChecklistPart> => checklistOf(ctx, now);

export async function counts(ctx: BillingContext): Promise<AdminCounts> {
  const [invoices, open] = await Promise.all([ctx.store.billing.invoiceCounts(), ctx.store.billing.withdrawalCount('requested')]);
  return { invoices, withdrawals_open: open };
}

export async function euSales(ctx: BillingContext): Promise<{ year: number; this_year_minor: number; last_year_minor: number; limit_minor: number }> {
  const eu = await euSalesTotals(ctx.store);
  return { year: eu.year, this_year_minor: eu.thisYear, last_year_minor: eu.lastYear, limit_minor: eu.limit };
}
