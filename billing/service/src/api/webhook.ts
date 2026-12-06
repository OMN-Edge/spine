import type { IncomingHttpHeaders } from 'node:http';
import { eventOf, day, type BillingContext } from '../context.js';
import { paymentProvider } from '../plugins/payments/index.js';
import { reasonOf } from '../reason.js';
import { applyProviderEvent, productsOf, type Outcome } from '../domain/events.js';
import { invoiceNewPayment, reverseRefunded } from '../domain/invoicing.js';

/**
 * The payment provider's signed messages (SECURITY.md M-45): read and checked by the provider's plugin over the body exactly as it came, then applied, and the app told what came of it.
 * The answer is what the provider is to be told: 2xx once applied (or seen before), 409 for one that cannot be applied yet, so the provider sends it again.
 */
export interface WebhookAnswer { status: number; body: unknown }
const OK: WebhookAnswer = { status: 200, body: { ok: true } };
const NOT_YET: WebhookAnswer = { status: 409, body: { error: 'not applied yet' } };

export async function providerWebhook(ctx: BillingContext, headers: IncomingHttpHeaders, raw: string): Promise<WebhookAnswer> {
  if (!ctx.settings.enabled) return { status: 404, body: { error: 'not found' } };
  const provider = paymentProvider(ctx.settings.payment, ctx.app.presentation);
  const read = await provider.readWebhook(headers, raw);
  if (!read.ok) return { status: read.status, body: { error: read.error } };
  const event = read.event;
  const { store } = ctx;

  // A payment the company invoices (the provider is not the seller): queued by the provider's reference for it, however the message goes on, and tried at once.
  if (event.kind === 'payment' && event.saleRef) {
    const payer = event.userId ?? (event.subscriptionId ? (await store.billing.findBySubscription(event.subscriptionId))?.user_id ?? null : null);
    await invoiceNewPayment(ctx, event.saleRef, payer);
  }
  // A payment disputed with the buyer's bank is the operator's to answer, at the provider; told once.
  if (event.kind === 'dispute') {
    if (await store.billing.recordEvent(event.id, new Date().toISOString())) {
      await ctx.alert('a payment is disputed', [`A buyer disputes the payment ${event.chargeId ?? ''} with their bank (${event.disputeId}).`, 'Answer it at the payment provider before its deadline. What was bought goes on until you end it there.']);
    }
    return OK;
  }
  // A refund reverses the invoice made for the payment, and the app is told (it takes back what a thing bought once gave); it changes no plan.
  if (event.kind === 'refund') {
    await reverseRefunded(ctx, event.saleRefs, event.full, event.id, event.paidMinor !== undefined ? { paidMinor: event.paidMinor, refunds: event.refunds ?? [] } : undefined);
    if (event.userId && event.paidMinor) {
      try {
        await ctx.emit(eventOf('payment.refunded', { customer: event.userId, payments: event.saleRefs, amount_minor: event.refundedMinor, paid_minor: event.paidMinor, currency: event.currency }));
      } catch (err) {
        ctx.log.error('a refund could not be told to the app', { reason: reasonOf(err) });
        return NOT_YET;
      }
    }
    await store.billing.recordEvent(event.id, new Date().toISOString());
    return OK;
  }
  // What is bought once is not a subscription's message: the app is told once per transaction, and nothing else about the customer changes here.
  const addon = event.kind === 'payment' ? ctx.app.plans.addonOf(await productsOf(ctx, provider.id, event.priceIds)) : null;
  if (addon && event.kind === 'payment') {
    const buyer = event.userId;
    if (!buyer || !event.transactionId || !(await store.customers.exists(buyer))) return OK;
    try {
      await ctx.emit(eventOf('payment.succeeded', { customer: buyer, payment: event.transactionId, bought: { kind: 'addon', addon, quantity: 1 } }, event.at ?? undefined));
    } catch (err) {
      ctx.log.error('a purchase could not be applied', { reason: reasonOf(err) });
      return NOT_YET;
    }
    return OK;
  }
  const outcome = await applyProviderEvent(ctx, provider.id, event).catch(err => {
    ctx.log.error('a payment event could not be applied', { type: event.kind, reason: reasonOf(err) });
    return 'unresolved' as Outcome;
  });
  // Not yet understood (a subscription message ahead of the purchase's): not acknowledged, so the provider sends it again.
  if (outcome === 'unresolved') return NOT_YET;
  // Applied twice is harmless (the state is written whole, newest message wins); what must happen once, like a count, happens on the first.
  const first = await store.billing.recordEvent(event.id, new Date().toISOString());
  if (first && outcome === 'applied') await store.metrics.bump('paid_event', day());
  if (first) await store.billing.pruneEvents(new Date(Date.now() - 45 * 24 * 3600e3).toISOString());
  return OK;
}
