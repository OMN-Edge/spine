import { randomUUID } from 'node:crypto';
import {
  BillingError, type BillingDetails, type ChangeOutcome, type ChangePreview, type CheckoutInput, type CheckoutPreview, type Customer, type Invoice, type InvoicePdf, type Page,
  type PortalAction, type PriceList, type RetryOutcome, type Company, type WithdrawalStanding,
} from 'billing-client/index.js';
import { day, eventOf, type BillingContext, type Enabled } from '../context.js';
import { paymentProvider } from '../plugins/payments/index.js';
import type { BillingProvider, Buyer } from '../plugins/payments/provider.js';
import { reasonOf } from '../reason.js';
import { CODE_PROBLEMS, checkCode, orderOf, type CodeCheck } from '../domain/codes.js';
import { awaitingWord, confirmSubscription } from '../domain/confirm.js';
import { applyProviderEvent, subscriptionView, tellSubscription } from '../domain/events.js';
import { loadPrices, onSaleOnly } from '../domain/prices.js';
import { onSalePrices } from '../domain/products.js';
import { renewalOf } from '../domain/renewal.js';
import { endWithdrawnPlan, withdrawalOf } from '../domain/withdrawal.js';
import { pluginsOf } from '../domain/invoicing.js';
import { ownPdf } from '../domain/invoices/copy.js';
import { invoiceSummary } from '../domain/invoices/summary.js';
import { sellerOf } from '../domain/invoices/seller.js';
import { bnrRate } from '../domain/bnr.js';
import { makerOf } from '../domain/queue.js';

/**
 * The app API (docs/billing-service.md, "The app API"): one function for each call, for one app's customers, by the app's own reference for each. The HTTP routes of step 2 call
 * these; today the app's in-process client does (`api/local.ts`). A refusal is a `BillingError` with the status and the words the app passes on.
 */
const UNREACHABLE = 'the payment provider could not be reached; try again in a moment';

/** The settings, where billing is on; refused otherwise. */
function on(ctx: BillingContext): Enabled {
  if (!ctx.settings.enabled) throw new BillingError(404, { error: 'this instance has no plans' });
  return ctx.settings;
}
const providerOf = (ctx: BillingContext, settings: Enabled): BillingProvider => paymentProvider(settings.payment, ctx.app.presentation);
/** A call to the payment provider, whose failure is the app's 502. */
async function atProvider<T>(ctx: BillingContext, what: string, call: () => Promise<T>, error = UNREACHABLE): Promise<T> {
  try { return await call(); } catch (err) {
    if (err instanceof BillingError) throw err;
    ctx.log.warn(what, { reason: reasonOf(err) });
    throw new BillingError(502, { error });
  }
}

export function prices(ctx: BillingContext, options: { amounts?: boolean } = {}): Promise<PriceList | null> {
  if (!ctx.settings.enabled) return Promise.resolve(null);
  return options.amounts === false ? onSaleOnly(ctx) : loadPrices(ctx);
}

/** Lei for one unit of a currency, at the National Bank's rate of today. */
export const rate = (currency: string): Promise<number> => bnrRate(currency, fetch, Date.now());

/** The company that sells the app, as its invoices name it. */
export async function seller(ctx: BillingContext): Promise<Company | null> {
  return sellerOf(ctx.store);
}

export async function customer(ctx: BillingContext, ref: string, options: { refresh?: boolean } = {}): Promise<Customer> {
  const settings = on(ctx);
  const { billing } = ctx.store;
  const now = new Date();
  let sub = await billing.get(ref);
  const atProviderNow = !!sub?.subscription_id && sub.provider === settings.payment.provider;
  if (sub && options.refresh && atProviderNow) {
    // Asked before a change: the subscription as the provider holds it now, applied as its message would be.
    const provider = providerOf(ctx, settings);
    const held = await atProvider(ctx, 'a subscription could not be read', () => provider.readSubscription(sub!.subscription_id!));
    if (held) await applyProviderEvent(ctx, provider.id, held);
    sub = await billing.get(ref);
  } else if (sub && awaitingWord(settings, sub, now.getTime()) === 'purchase') {
    // A purchase whose subscription message has not come half a minute on: the provider is asked for it, so the renewal's day is the provider's (`domain/confirm.ts`).
    await confirmSubscription(ctx, settings, sub, now.getTime());
    sub = await billing.get(ref);
  }
  const [withdrawal, first, held] = await Promise.all([withdrawalOf(ctx, ref, now), billing.firstPaymentAt(ref), billing.customerOf(ref)]);
  const next = sub && ctx.app.plans.entitles(sub, now) ? await renewalOf(ctx, settings, sub) : null;
  const ours = !!sub && sub.provider === settings.payment.provider;
  return {
    ref, subscription: sub ? subscriptionView(sub) : null, withdrawal, first_payment: first, has_details: held !== null, next_payment: next,
    manageable: ours && !!sub?.customer_id, payable: ours && !!sub?.subscription_id,
  };
}

/** The customer's standing to withdraw, from billing's records alone: what an app asks before it refuses a purchase on a request it thinks is open. */
export async function withdrawal(ctx: BillingContext, ref: string): Promise<WithdrawalStanding> {
  on(ctx);
  return withdrawalOf(ctx, ref);
}

export async function details(ctx: BillingContext, ref: string): Promise<BillingDetails | null> {
  const settings = on(ctx);
  const held = await ctx.store.billing.customerOf(ref);
  return held ? atProvider(ctx, 'billing details could not be read', () => providerOf(ctx, settings).readBuyer(held)) : null;
}

export async function saveDetails(ctx: BillingContext, ref: string, input: { details: BillingDetails; email: string; language?: string }): Promise<void> {
  const settings = on(ctx);
  const { billing } = ctx.store;
  const customerId = await atProvider(ctx, 'billing details could not be saved', async () => providerOf(ctx, settings).saveBuyer({ userId: ref, email: input.email, customerId: await billing.customerOf(ref), details: input.details, ...(input.language ? { language: input.language } : {}) }));
  await billing.setCustomer(ref, customerId, new Date().toISOString());
}

/** A price the catalog has on sale now: what a checkout or a change may be for, whatever the app sends. */
async function onSale(ctx: BillingContext, settings: Enabled, price: string): Promise<void> {
  const sale = await onSalePrices(ctx.store, settings.payment.provider);
  if (![...sale.values()].includes(price)) throw new BillingError(400, { error: 'this is not sold here', code: 'plan_not_offered' });
}

/** The code typed for a purchase, checked (`domain/codes.ts`); null where none was typed. */
async function codeFor(ctx: BillingContext, ref: string, typed: string | undefined, provider: BillingProvider, price: string): Promise<CodeCheck | null> {
  if (typed === undefined || typed === null || typed === '') return null;
  if (typeof typed !== 'string' || !provider.codes) return { ok: false, problem: 'code_unknown' };
  const [reading, paid] = await Promise.all([provider.readPrice(price), ctx.store.billing.firstPaymentAt(ref)]);
  return checkCode(provider.codes, typed.trim(), { productId: reading.productId ?? null, paidBefore: !!paid });
}
const problemBody = (check: Extract<CodeCheck, { ok: false }>) => ({ error: CODE_PROBLEMS[check.problem], code: check.problem });

export async function checkoutPreview(ctx: BillingContext, ref: string, input: { price: string; code?: string; interval: 'month' | 'year' | null }): Promise<CheckoutPreview> {
  const settings = on(ctx);
  await onSale(ctx, settings, input.price);
  const provider = providerOf(ctx, settings);
  return atProvider(ctx, 'a checkout could not be priced', async () => {
    const [reading, checked, held] = await Promise.all([provider.readPrice(input.price), codeFor(ctx, ref, input.code, provider, input.price), ctx.store.billing.customerOf(ref)]);
    const details = held ? await provider.readBuyer(held) : null;
    const code = checked?.ok ? checked.code : null;
    const order = orderOf(reading.amountMinor, input.interval, code);
    return {
      currency: reading.currency.toUpperCase(), price_minor: order.priceMinor, discount_minor: order.discountMinor, today_minor: order.todayMinor, renews_minor: order.renewsMinor,
      code: code ? { code: code.code, percent_off: code.percentOff, duration: code.duration, months: code.months } : null,
      code_problem: checked && !checked.ok ? problemBody(checked) : null,
      details,
    };
  });
}

export async function checkout(ctx: BillingContext, ref: string, input: CheckoutInput): Promise<{ url: string }> {
  const settings = on(ctx);
  await onSale(ctx, settings, input.price);
  const { billing, metrics } = ctx.store;
  const [sub, held] = await Promise.all([billing.get(ref), billing.customerOf(ref)]);
  // The customer gave its billing details as the provider's customer, or a subscription already has one (which holds none). An invoice needs them first.
  const buyer: Buyer = { customerId: held ?? sub?.customer_id ?? null, email: input.email, language: input.language ?? null, hasDetails: held !== null };
  if (!buyer.hasDetails) throw new BillingError(409, { error: 'the billing details are needed first', code: 'billing_details_required' });
  const provider = providerOf(ctx, settings);
  return atProvider(ctx, 'a checkout could not be started', async () => {
    const checked = await codeFor(ctx, ref, input.code, provider, input.price);
    if (checked && !checked.ok) throw new BillingError(409, problemBody(checked));
    // A code that takes the whole price for as long as the plan runs is free for good where it covers every product, or the purchase is of the highest plan: no later move can need a card.
    const url = await provider.createCheckout(input.price, ref, input.addon, buyer, checked ? { id: checked.code.id, alwaysFree: checked.code.percentOff === 100 && checked.code.duration === 'forever' && (!checked.code.productIds || !!input.top) } : undefined);
    await metrics.bump(input.addon ? `checkout_started_${input.addon}` : 'checkout_started', day());
    if (checked) await metrics.bump('checkout_with_code', day());
    return { url };
  });
}

/** The subscription a change, a retry or the provider's page is about: one this provider bills. */
async function running(ctx: BillingContext, settings: Enabled, ref: string) {
  const sub = await ctx.store.billing.get(ref);
  return sub?.subscription_id && sub.provider === settings.payment.provider ? { ...sub, subscription_id: sub.subscription_id } : null;
}

export async function changePreview(ctx: BillingContext, ref: string, input: { price: string; at: number }): Promise<ChangePreview> {
  const settings = on(ctx);
  await onSale(ctx, settings, input.price);
  const sub = await running(ctx, settings, ref);
  if (!sub) throw new BillingError(409, { error: 'this account has no running subscription to change', code: 'no_subscription' });
  const preview = await atProvider(ctx, 'a change of plan could not be priced', () => providerOf(ctx, settings).previewChange(sub.subscription_id, input.price, input.at));
  return { due_now: { minor: preview.dueNowMinor, currency: preview.currency }, renews: { minor: preview.renewsMinor, currency: preview.currency, at: preview.renewsAt } };
}

export async function change(ctx: BillingContext, ref: string, input: { price: string; at: number }): Promise<ChangeOutcome> {
  const settings = on(ctx);
  await onSale(ctx, settings, input.price);
  const sub = await running(ctx, settings, ref);
  if (!sub) throw new BillingError(409, { error: 'this account has no running subscription to change', code: 'no_subscription' });
  const provider = providerOf(ctx, settings);
  return atProvider(ctx, 'a change of plan could not be made', async () => {
    // One change for one preview: pressing twice, or a retry, is not charged twice.
    const outcome = await provider.changePlan(sub.subscription_id, input.price, input.at, `change:${ref}:${input.price}:${input.at}`);
    if (outcome.status === 'confirm') return { changed: false, confirm_url: outcome.url };
    // Applied here as its message would be, so the plan is the new one when the app asks; the message, when it comes, says the same.
    await applyProviderEvent(ctx, provider.id, outcome.event);
    return { changed: true };
  }, 'the payment provider could not be reached; nothing was changed. Try again in a moment');
}

export async function retry(ctx: BillingContext, ref: string): Promise<RetryOutcome> {
  const settings = on(ctx);
  const sub = await running(ctx, settings, ref);
  if (!sub || (sub.status !== 'past_due' && sub.status !== 'paused')) throw new BillingError(409, { error: 'no payment is owed', code: 'nothing_owed' });
  const outcome = await atProvider(ctx, 'a failed payment could not be tried again', () => providerOf(ctx, settings).retryPayment(sub.subscription_id, `retry:${sub.subscription_id}:${randomUUID()}`));
  ctx.log.info('a failed payment was tried again', { event: 'payment_retry', outcome: outcome.status });
  return outcome;
}

export async function portal(ctx: BillingContext, ref: string, action: PortalAction): Promise<{ url: string }> {
  const settings = on(ctx);
  const sub = await ctx.store.billing.get(ref);
  if (!sub?.customer_id || sub.provider !== settings.payment.provider) throw new BillingError(404, { error: 'there is nothing to manage' });
  return { url: await atProvider(ctx, 'a billing portal could not be opened', () => providerOf(ctx, settings).manageUrl(sub.customer_id!, sub.subscription_id, action)) };
}

export async function requestWithdrawal(ctx: BillingContext, ref: string): Promise<{ id: string; requested_at: string }> {
  on(ctx);
  const state = await withdrawalOf(ctx, ref);
  if (state.requested) throw new BillingError(409, { error: 'a request is open already', code: 'withdrawal_open' });
  if (!state.allowed) throw new BillingError(409, { error: 'this purchase cannot be withdrawn from here', code: 'withdrawal_not_allowed' });
  const at = new Date().toISOString();
  const id = randomUUID();
  const subscriptionId = (await ctx.store.billing.get(ref))?.subscription_id ?? null;
  if (!(await ctx.store.billing.requestWithdrawal(id, ref, at, subscriptionId))) throw new BillingError(409, { error: 'a request is open already', code: 'withdrawal_open' });
  await ctx.store.metrics.bump('withdrawal_requested', day());
  return { id, requested_at: at };
}

export async function endSubscription(ctx: BillingContext, ref: string): Promise<boolean> {
  on(ctx);
  const open = await ctx.store.billing.openWithdrawalOf(ref);
  return open ? endWithdrawnPlan(ctx, open) : false;
}

export async function invoices(ctx: BillingContext, ref: string, page: Page): Promise<{ total: number; invoices: Invoice[] }> {
  if (!ctx.settings.enabled) return { total: 0, invoices: [] };
  const { billing } = ctx.store;
  const [rows, total] = await Promise.all([billing.invoicesMadeOf(ref, page.limit, page.offset), billing.invoicesMadeCountOf(ref)]);
  // What each is for and its total, from the document kept for it; neither where none is kept.
  const said = await Promise.all(rows.map(r => invoiceSummary(ctx.store, r)));
  return {
    total,
    invoices: rows.map((r, i) => ({
      ref: r.ref, number: r.series ? `${r.series}-${r.number}` : r.number ?? '', at: r.created_at, credit_note: r.ref.startsWith('storno:'),
      what: said[i]?.what ?? null, total_minor: said[i]?.totalMinor ?? null, currency: said[i]?.currency ?? null,
    })),
  };
}

/**
 * One of the customer's own invoices as a file: drawn from billing's copy of it where one is kept, from the company's own document where it numbered it, and otherwise a link at the
 * service that numbered it, if that is the company's plugin still. Null for another's, or one there is nothing to show of.
 */
export async function invoicePdf(ctx: BillingContext, ref: string, id: string): Promise<InvoicePdf | null> {
  const plugins = pluginsOf(ctx);
  if (!plugins) return null;
  const row = await ctx.store.billing.invoice(id);
  if (!row || row.user_id !== ref || !row.issuer_ref) return null;
  const kept = await ownPdf(ctx.store, ctx.app.brand, row.ref);
  if (kept) return { pdf: kept };
  if (plugins.own && await ctx.store.billing.efacturaDocument(row.issuer_ref)) return { pdf: await plugins.own.issuer.pdf(row.issuer_ref) };
  if (!makerOf(row, plugins).same) return null;
  return { url: await plugins.issuer.pdfUrl({ id: row.issuer_ref }) };
}

export async function grant(ctx: BillingContext, ref: string, input: { plan: string; until: string }): Promise<void> {
  const existing = await ctx.store.billing.get(ref);
  if (existing && existing.provider !== 'operator' && existing.status !== 'canceled') throw new BillingError(409, { error: 'this customer pays for a plan; change it at the payment provider' });
  const now = new Date().toISOString();
  const next = { user_id: ref, provider: 'operator', customer_id: null, subscription_id: null, interval: null, plan: input.plan, status: 'active', founding: false, current_period_end: input.until, cancel_scheduled: true, updated_at: now };
  await ctx.store.billing.put(next);
  await tellSubscription(ctx, ref, existing?.provider === 'operator' && existing.status !== 'canceled' ? [] : ['started'], next);
}

export async function revokeGrant(ctx: BillingContext, ref: string): Promise<void> {
  const existing = await ctx.store.billing.get(ref);
  if (existing?.provider !== 'operator' || existing.status === 'canceled') throw new BillingError(409, { error: 'this customer has no granted plan' });
  const now = new Date().toISOString();
  const next = { ...existing, status: 'canceled', current_period_end: now, updated_at: now };
  await ctx.store.billing.put(next);
  await tellSubscription(ctx, ref, ['ended'], next);
}
