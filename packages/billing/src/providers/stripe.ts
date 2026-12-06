import { createHmac, timingSafeEqual } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import type { BillingDetails, BillingProvider, Buyer, ChangeOutcome, CheckoutCode, ChangePreview, RetryOutcome, DiscountCode, NewDiscountCode, Enabled, ManageAction, Presentation, PriceReading, ProviderEvent, ProviderPriceInput, Sale, SaleLine, SaleReason, WebhookRead } from '../provider.js';

/** The API version every request asks for, so a change Stripe makes later cannot change what this code reads. A webhook endpoint pins its own (set it to this one). */
export const STRIPE_VERSION = '2026-10-28.endive';

/** The longest a delivery's timestamp may differ from our clock; Stripe's own libraries use five minutes. A retry is signed again, and an event is applied once whatever its age. */
const TOLERANCE_MS = 5 * 60 * 1000;

/**
 * Checks the `Stripe-Signature` header (`t=<unix>,v1=<hex>,...`; more than one `v1` while a secret is rolled, and entries it does not know, which are
 * ignored): HMAC-SHA256 of `<t>.<raw body>` under the endpoint's secret. The raw body, byte for byte.
 */
export function verifySignature(secret: string, header: string | undefined, rawBody: string, now = Date.now()): boolean {
  if (!header) return false;
  const parts = header.split(',').map(p => { const i = p.indexOf('='); return i < 0 ? [p.trim(), ''] : [p.slice(0, i).trim(), p.slice(i + 1).trim()]; });
  const t = parts.find(([k]) => k === 't')?.[1];
  const signatures = parts.filter(([k]) => k === 'v1').map(([, v]) => v).filter((v): v is string => !!v);
  if (!t || !/^\d+$/.test(t) || signatures.length === 0) return false;
  if (Math.abs(now - Number(t) * 1000) > TOLERANCE_MS) return false;
  const expected = createHmac('sha256', secret).update(`${t}.${rawBody}`).digest();
  return signatures.some(sig => {
    const given = Buffer.from(sig, 'hex');
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}

/** What a delivery says, as far as Spine uses it. Anything else in it is ignored. */
interface StripeEvent {
  id: string;
  type: string;
  /** When Stripe made it happen (unix seconds). */
  created?: number;
  data: { object: Record<string, unknown> };
}

function parseEvent(rawBody: string): StripeEvent | null {
  try {
    const e = JSON.parse(rawBody) as Partial<StripeEvent>;
    if (typeof e.id !== 'string' || typeof e.type !== 'string' || !e.data || typeof e.data !== 'object' || !e.data.object || typeof e.data.object !== 'object') return null;
    return e as StripeEvent;
  } catch {
    return null;
  }
}

/** What an invoice's line says Stripe wrote for a subscription ("1 × Spine Premium (at €4.99 / month)", or a change of plan's "Remaining time on Spine Family after …"), as the plain product name a checkout's line gives. */
function invoiceLineName(description: unknown): unknown {
  if (typeof description !== 'string') return description;
  // A change of plan's lines are "Remaining time on Spine Family after 22 Nov 2026" and "Unused time on Spine Premium (with 20.0% off) after …": the plan is the name.
  const prorated = /^(?:Remaining|Unused) time on (.+?)(?: \(with [^)]*\))? after .+$/.exec(description.trim());
  if (prorated) return prorated[1];
  return description.replace(/^\d+\s*[×x]\s*/, '').replace(/\s*\(at [^)]*\)\s*$/, '').trim() || description;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);
/** A promotion code as Stripe gives it (its coupon expanded), as Spine names a discount code; null for one that is not a percentage off (a code made by hand in Stripe for an amount). */
function codeOf(promo: Record<string, unknown>): DiscountCode | null {
  const coupon = ((promo.promotion as { coupon?: unknown } | undefined)?.coupon ?? promo.coupon) as Record<string, unknown> | string | undefined;
  if (!coupon || typeof coupon !== 'object') return null;
  const id = typeof promo.id === 'string' ? promo.id : null;
  const code = typeof promo.code === 'string' ? promo.code : null;
  const pct = coupon.percent_off;
  const duration = coupon.duration;
  if (!id || !code || typeof pct !== 'number' || (duration !== 'once' && duration !== 'repeating' && duration !== 'forever')) return null;
  const products = (coupon.applies_to as { products?: unknown } | null | undefined)?.products;
  const restrictions = (promo.restrictions ?? {}) as { first_time_transaction?: unknown };
  return {
    id, code, percentOff: pct, duration,
    months: typeof coupon.duration_in_months === 'number' ? coupon.duration_in_months : null,
    productIds: Array.isArray(products) && products.length > 0 ? products.filter((p): p is string => typeof p === 'string') : null,
    firstTimeOnly: restrictions.first_time_transaction === true,
    maxRedemptions: typeof promo.max_redemptions === 'number' ? promo.max_redemptions : null,
    timesRedeemed: typeof promo.times_redeemed === 'number' ? promo.times_redeemed : 0,
    expiresAt: typeof promo.expires_at === 'number' ? new Date(promo.expires_at * 1000).toISOString() : null,
    active: promo.active === true && coupon.valid !== false,
  };
}

/** The address a paid checkout returns to, with the session's id as `ref` (Stripe's template, which must reach it unencoded). */
const withSessionRef = (url: string): string => `${url}${url.includes('?') ? '&' : '?'}ref={CHECKOUT_SESSION_ID}`;
/** An id that may come bare or expanded into the object it names. */
const idOf = (v: unknown): string | null => str(v) ?? (v && typeof v === 'object' ? str((v as { id?: unknown }).id) : null);
/** How many digits a currency's smallest unit is of its major one (2 for the euro, 0 for the yen, 3 for the dinar), as `Intl` knows it. */
const minorDigits = (currency: string): number => new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;
const isoOfUnix =(v: unknown): string | null => (typeof v === 'number' && Number.isFinite(v) ? new Date(v * 1000).toISOString() : null);
/** The time a line pays for, from the two instants Stripe gives; null where either is missing or they are the same (a thing bought once has no period). */
function periodOf(start: unknown, end: unknown): { from: string; to: string } | null {
  const from = isoOfUnix(start);
  const to = isoOfUnix(end);
  return from && to && to > from ? { from, to } : null;
}
/**
 * What names the discount of a payment: the code the buyer typed and its percent, from the session's or the invoice's `discounts` with the promotion code and its coupon expanded.
 * Nothing where there is not exactly one discount (two cannot be told apart on a line), and no percent for a coupon that is gone or takes an amount off.
 */
function discountName(discounts: unknown): { code?: string; percent?: number } {
  if (!Array.isArray(discounts) || discounts.length !== 1 || !discounts[0] || typeof discounts[0] !== 'object') return {};
  const d = discounts[0] as Record<string, unknown>;
  const promo = d.promotion_code && typeof d.promotion_code === 'object' ? (d.promotion_code as Record<string, unknown>) : null;
  const coupon = [(promo?.promotion as { coupon?: unknown } | undefined)?.coupon, promo?.coupon, d.coupon].find(c => !!c && typeof c === 'object') as Record<string, unknown> | undefined;
  const code = str(promo?.code);
  const percent = typeof coupon?.percent_off === 'number' && coupon.percent_off > 0 ? coupon.percent_off : null;
  return { ...(code ? { code } : {}), ...(percent ? { percent } : {}) };
}
/** The user Spine put in the purchase: a bounded string, as for any provider. */
const userId = (v: unknown): string | null => { const id = str(v); return id && id.length <= 64 ? id : null; };

/** Stripe's statuses in Spine's: what keeps a plan, what is late, what is over, and what is not yet a subscription at all (null). */
function statusOf(status: unknown): string | null {
  switch (status) {
    case 'active': case 'trialing': case 'past_due': case 'paused': case 'canceled': return status;
    case 'unpaid': case 'incomplete_expired': return 'canceled';
    default: return null; // incomplete: the first payment has not been made
  }
}

interface StripeItem { price?: { id?: unknown; recurring?: { interval?: unknown } | null }; current_period_start?: unknown; current_period_end?: unknown }

/**
 * The subscription messages mean a subscription changed; the end of what is paid for is on its items since the 2025-03-31 version, and on the subscription before. Stripe moves
 * the period on when it makes the renewal's invoice, before anyone has paid it: while that payment is owed (`past_due`, `paused`) what is paid for ended where the period begins.
 */
function subscriptionEvent(event: StripeEvent): ProviderEvent {
  const s = event.data.object;
  const status = statusOf(s.status);
  if (status === null) return { kind: 'ignored', id: event.id };
  const items = ((s.items as { data?: StripeItem[] } | undefined)?.data ?? []).filter(i => i && typeof i === 'object');
  const priceIds = items.map(i => str(i.price?.id)).filter((id): id is string => id !== null);
  const interval = items.map(i => i.price?.recurring?.interval).find(v => v === 'month' || v === 'year') as 'month' | 'year' | undefined;
  const edge = status === 'past_due' || status === 'paused' ? 'current_period_start' : 'current_period_end';
  const ends = items.map(i => isoOfUnix(i[edge])).filter((v): v is string => v !== null).sort();
  const metadata = (s.metadata ?? {}) as Record<string, unknown>;
  return {
    kind: 'subscription', id: event.id, at: isoOfUnix(event.created), userId: userId(metadata.user_id),
    subscriptionId: str(s.id), customerId: idOf(s.customer), status, priceIds, interval: interval ?? null,
    periodEnd: ends[0] ?? isoOfUnix(s[edge]),
    cancelScheduled: s.cancel_at_period_end === true || typeof s.cancel_at === 'number' || status === 'canceled',
  };
}

/**
 * A payment Stripe took for a subscription after the first (a renewal, or a change that was charged): its invoice. The first payment is the checkout session's
 * own, so the invoice that goes with it (`subscription_create`) is not a second sale, and a payment of nothing is none. The subscription is named on the invoice
 * itself before API version 2025-03-31 and under `parent` since.
 */
function renewalEvent(event: StripeEvent): ProviderEvent {
  const inv = event.data.object;
  const id = str(inv.id);
  if (!id || inv.billing_reason === 'subscription_create' || typeof inv.amount_paid !== 'number' || inv.amount_paid <= 0) return { kind: 'ignored', id: event.id };
  const parent = (inv.parent as { subscription_details?: { subscription?: unknown; metadata?: Record<string, unknown> } } | null | undefined)?.subscription_details;
  const lines = ((inv.lines as { data?: Array<{ price?: { id?: unknown }; pricing?: { price_details?: { price?: unknown } } }> } | undefined)?.data ?? []);
  const priceIds = lines.map(l => str(l.price?.id) ?? str(l.pricing?.price_details?.price)).filter((p): p is string => p !== null);
  return {
    kind: 'payment', id: event.id, at: isoOfUnix(event.created), userId: userId(parent?.metadata?.user_id), subscriptionId: idOf(inv.subscription) ?? idOf(parent?.subscription),
    customerId: idOf(inv.customer), transactionId: id, priceIds, saleRef: id,
  };
}

export function stripeProvider(config: Enabled, presentation: Presentation): BillingProvider {
  const base = 'https://api.stripe.com';
  const headers = { authorization: `Bearer ${config.apiKey}`, 'stripe-version': STRIPE_VERSION };

  /**
   * The subscription's paid invoices, newest first: those paid since `since` (a day's grace for clocks), or the last one alone when there is no `since`. One without a time or an
   * amount is kept (the provider decides what it can pay back of it).
   */
  async function paidInvoices(subscriptionId: string, since: string | null): Promise<Array<{ id: string | null; paid: number | null; currency: string | null }>> {
    const list = await call('GET', '/v1/invoices', { subscription: subscriptionId, status: 'paid', limit: since ? '10' : '1' });
    const from = since ? Date.parse(since) - 86_400_000 : null;
    return ((list.data as Array<{ id?: unknown; amount_paid?: unknown; currency?: unknown; created?: unknown; status_transitions?: { paid_at?: unknown } }> | undefined) ?? [])
      .filter(r => {
        const at = typeof r.status_transitions?.paid_at === 'number' ? r.status_transitions.paid_at : typeof r.created === 'number' ? r.created : null;
        return from === null || at === null || at * 1000 >= from;
      })
      .filter(r => r.amount_paid === undefined || (typeof r.amount_paid === 'number' && r.amount_paid > 0))
      .map(r => ({ id: str(r.id) ?? null, paid: typeof r.amount_paid === 'number' ? r.amount_paid : null, currency: str(r.currency)?.toUpperCase() ?? null }));
  }

  /** A form-encoded request: Stripe's API takes `a[b][c]=d`, not JSON. */
  async function call(method: 'GET' | 'POST' | 'DELETE', path: string, params?: Record<string, string>, idempotencyKey?: string): Promise<Record<string, unknown>> {
    const query = method === 'GET' && params ? `?${new URLSearchParams(params)}` : '';
    const res = await fetch(`${base}${path}${query}`, {
      method,
      headers: method === 'GET' ? headers : { ...headers, 'content-type': 'application/x-www-form-urlencoded', ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}) },
      body: method !== 'GET' && params ? new URLSearchParams(params).toString() : undefined,
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      // Stripe names what went wrong with a fixed code (`resource_missing`, `parameter_invalid_empty`, …): kept for the log. Its message is not, as it can quote what was sent.
      const code = await res.json().then(b => (b as { error?: { code?: unknown } } | null)?.error?.code, () => undefined);
      throw new Error(`the payment provider answered ${res.status}${typeof code === 'string' && /^[a-z0-9_]{1,80}$/.test(code) ? ` (${code})` : ''}`);
    }
    return (await res.json()) as Record<string, unknown>;
  }

  /**
   * A refund, traced to what was queued for the payment: the charge names its payment intent, and what Spine queued is the checkout session (a thing bought once, or the
   * first payment of a subscription) or the invoice (a renewal), which the payment intent reaches through the invoice payments. All are candidates; the queue says which
   * it holds. Each refund made of the charge is listed with its amount, so a refund of part of the payment (a withdrawal's) is reversed by itself, once.
   */
  async function refundEvent(event: StripeEvent): Promise<ProviderEvent> {
    const charge = event.data.object;
    const intent = idOf(charge.payment_intent);
    const amount = typeof charge.amount === 'number' ? charge.amount : 0;
    const refunded = typeof charge.amount_refunded === 'number' ? charge.amount_refunded : 0;
    const currency = str(charge.currency)?.toUpperCase() ?? '';
    if (!intent || refunded <= 0) return { kind: 'ignored', id: event.id };
    const refs: string[] = [];
    let buyer: string | null = null;
    const sessions = await call('GET', '/v1/checkout/sessions', { payment_intent: intent, limit: '1' });
    for (const s of (sessions.data as Array<{ id?: unknown; client_reference_id?: unknown }> | undefined) ?? []) if (str(s.id)) { refs.push(str(s.id)!); buyer ??= userId(s.client_reference_id); }
    const payments = await call('GET', '/v1/invoice_payments', { 'payment[type]': 'payment_intent', 'payment[payment_intent]': intent, limit: '1' });
    const invoiceId = str(((payments.data as Array<{ invoice?: unknown }> | undefined) ?? [])[0]?.invoice);
    if (invoiceId) {
      const invoice = await call('GET', `/v1/invoices/${encodeURIComponent(invoiceId)}`);
      const parent = (invoice.parent as { subscription_details?: { subscription?: unknown } } | null | undefined)?.subscription_details;
      const subscription = idOf(invoice.subscription) ?? idOf(parent?.subscription);
      // A subscription's first invoice is queued under the checkout session that made it.
      if (invoice.billing_reason === 'subscription_create' && subscription) {
        const bySubscription = await call('GET', '/v1/checkout/sessions', { subscription, limit: '5' });
        for (const s of (bySubscription.data as Array<{ id?: unknown }> | undefined) ?? []) if (str(s.id) && !refs.includes(str(s.id)!)) refs.push(str(s.id)!);
      }
      refs.push(invoiceId);
    }
    const charged = str(charge.id);
    // Unread (an outage, a key without the permission), the refunds are not listed and a refund of part of the payment is left to the operator, as it was: never the message lost.
    const listed = charged ? await call('GET', '/v1/refunds', { charge: charged, limit: '100' }).catch(() => null) : null;
    // Only refunds that went through, or are on their way; one that failed or was cancelled paid nothing back.
    const refunds = ((listed?.data as Array<{ id?: unknown; amount?: unknown; status?: unknown }> | undefined) ?? [])
      .filter(r => str(r.id) && typeof r.amount === 'number' && r.amount > 0 && r.status !== 'failed' && r.status !== 'canceled')
      .map(r => ({ id: str(r.id)!, minor: r.amount as number }));
    return { kind: 'refund', id: event.id, at: isoOfUnix(event.created), userId: buyer, saleRefs: refs, full: charge.refunded === true || (amount > 0 && refunded >= amount), refundedMinor: refunded, currency, paidMinor: amount, ...(listed ? { refunds } : {}) };
  }

  /** What a completed Checkout Session bought: its payload does not carry the line items, so they are asked for, the prices on them being what counts (never what a message claims). */
  async function priceIdsOf(sessionId: string): Promise<string[]> {
    const out = await call('GET', `/v1/checkout/sessions/${encodeURIComponent(sessionId)}/line_items`, { limit: '10' });
    return ((out.data as Array<{ price?: { id?: unknown } }> | undefined) ?? []).map(l => str(l.price?.id)).filter((id): id is string => id !== null);
  }

  return {
    id: 'stripe',

    async readWebhook(requestHeaders: IncomingHttpHeaders, rawBody: string, now?: number): Promise<WebhookRead> {
      if (!verifySignature(config.webhookSecret, requestHeaders['stripe-signature'] as string | undefined, rawBody, now)) return { ok: false, status: 401, error: 'bad signature' };
      const event = parseEvent(rawBody);
      if (!event) return { ok: false, status: 400, error: 'not an event' };
      if (event.type.startsWith('customer.subscription.')) {
        return ['customer.subscription.created', 'customer.subscription.updated', 'customer.subscription.deleted'].includes(event.type)
          ? { ok: true, event: subscriptionEvent(event) }
          : { ok: true, event: { kind: 'ignored', id: event.id } };
      }
      if (event.type === 'invoice.paid') return { ok: true, event: renewalEvent(event) };
      if (event.type === 'charge.refunded') return { ok: true, event: await refundEvent(event) };
      if (event.type === 'charge.dispute.created') {
        const disputeId = str(event.data.object.id);
        return { ok: true, event: disputeId ? { kind: 'dispute', id: event.id, at: isoOfUnix(event.created), disputeId, chargeId: idOf(event.data.object.charge) } : { kind: 'ignored', id: event.id } };
      }
      // A session paid by a delayed method (a bank debit) completes without the money, and `async_payment_succeeded` brings it later: the same
      // session, applied by its id once, whichever of the two arrives paid.
      if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
        const s = event.data.object;
        if (s.payment_status !== 'paid' && s.payment_status !== 'no_payment_required') return { ok: true, event: { kind: 'ignored', id: event.id } };
        const sessionId = str(s.id);
        if (!sessionId) return { ok: false, status: 400, error: 'not an event' };
        return {
          ok: true,
          event: {
            kind: 'payment', id: event.id, at: isoOfUnix(event.created), userId: userId(s.client_reference_id), subscriptionId: idOf(s.subscription),
            customerId: idOf(s.customer),
            // A purchase is the session, whatever the payments inside it: its id is what a thing bought once is applied by, once.
            transactionId: sessionId, priceIds: await priceIdsOf(sessionId),
            // Something was paid (a session of nothing, a free one, has no invoice to make): the operator's to invoice.
            saleRef: typeof s.amount_total === 'number' && s.amount_total > 0 ? sessionId : null,
          },
        };
      }
      return { ok: true, event: { kind: 'ignored', id: event.id } };
    },

    /** A Checkout Session on Stripe's own page, naming the account (as the session's reference and on the subscription it makes); the answer is its address. */
    async createCheckout(priceId: string, user: string, addon?: string, buyer?: Buyer, code?: CheckoutCode): Promise<string> {
      const params: Record<string, string> = {
        mode: addon ? 'payment' : 'subscription',
        'line_items[0][price]': priceId,
        'line_items[0][quantity]': '1',
        client_reference_id: user,
        // Paid: Spine's page that waits for this payment to be confirmed and says what it gave; left without paying: back where the plans are chosen.
        // Stripe writes the session's id in place of the braces, so that page can find this payment's invoice among the account's.
        success_url: withSessionRef(presentation.returnUrl('done', addon ?? 'plan')),
        cancel_url: presentation.returnUrl('back'),
        // The price the application named is the one charged: Stripe's page does not offer the buyer's local currency at its own rate, whatever the dashboard says.
        'adaptive_pricing[enabled]': 'false',
      };
      // Without the billing details (a Stripe account that does not issue invoices through Spine) the page asks for the address; with them the customer holds it.
      if (!buyer?.hasDetails) params.billing_address_collection = 'required';
      if (addon) { params['metadata[user_id]'] = user; params['metadata[addon]'] = addon; } else {
        params['subscription_data[metadata][user_id]'] = user;
        // Stripe's flexible billing mode (its default at the pinned API version, said here so it never depends on a default): it can pause a subscription whose payment
        // failed at every retry and resume it once paid, which the operator's failed-payment setting asks for (docs/billing.md).
        params['subscription_data[billing_mode][type]'] = 'flexible';
      }
      // Where the operator is the seller, the buyer asks for the service to start at once and is told that this ends the right of withdrawal once it is fully provided (EU
      // consumer law for digital services): a box that has to be ticked, with these words in the buyer's language. Stripe keeps the answer with the session.
      const words = presentation.checkoutWords(buyer?.language);
      params['consent_collection[terms_of_service]'] = 'required';
      params['custom_text[terms_of_service_acceptance][message]'] = words.consent;
      if (words.locale) params.locale = words.locale;
      // An account that has a customer at Stripe buys as that customer; a new one is made by the session, and is given the account's address so the form is filled in.
      if (buyer?.customerId) params.customer = buyer.customerId;
      else if (buyer?.email) params.customer_email = buyer.email;
      // A code the person typed on Spine's checkout, already checked there: Stripe applies it, and its page shows it. Its own box for codes is not offered, so one field holds them.
      if (code) params['discounts[0][promotion_code]'] = code.id;
      // A plan that a code makes free for as long as it runs has nothing to charge a card for, ever: none is asked for. Any other free first payment renews, and needs one.
      if (code?.alwaysFree && !addon) params.payment_method_collection = 'if_required';
      const out = await call('POST', '/v1/checkout/sessions', params);
      const url = str(out.url) ?? '';
      if (!url.startsWith('https://')) throw new Error('the payment provider gave no checkout address');
      return url;
    },

    /** The customer portal, opened where `action` says (cancelling the subscription, or the card); where Stripe refuses that (the portal's settings do not allow it) the overview, so a person is never sent nowhere. */
    async manageUrl(customerId: string, subscriptionId: string | null, action: ManageAction): Promise<string> {
      const base = { customer: customerId, return_url: presentation.returnUrl() };
      const flow: Record<string, string> | null = action === 'cancel' && subscriptionId
        ? { 'flow_data[type]': 'subscription_cancel', 'flow_data[subscription_cancel][subscription]': subscriptionId }
        : action === 'payment_method' ? { 'flow_data[type]': 'payment_method_update' } : null;
      let out: Record<string, unknown>;
      try {
        out = await call('POST', '/v1/billing_portal/sessions', flow ? { ...base, ...flow } : base);
      } catch (err) {
        if (!flow) throw err;
        out = await call('POST', '/v1/billing_portal/sessions', base);
      }
      const url = str(out.url) ?? '';
      if (!url.startsWith('https://')) throw new Error('the payment provider gave no portal address');
      return url;
    },

    /** The billing details as the Stripe customer: made for the account, or changed if it has one. The county goes in the address's state, the rest of what Stripe has no place for in the metadata. */
    async saveBuyer({ userId: user, email, customerId, details, language }: { userId: string; email: string; customerId: string | null; details: BillingDetails; language?: string }): Promise<string> {
      const params: Record<string, string> = {
        name: details.name, email,
        'address[line1]': details.address, 'address[city]': details.city, 'address[country]': details.country,
        'address[postal_code]': details.postalCode ?? '', 'address[state]': details.county ?? '',
        'metadata[user_id]': user, 'metadata[tax_id]': details.taxId ?? '', 'metadata[sector]': details.sector ?? '',
        // Stripe's own mails (the renewal reminder, a card that expires, a payment the bank asks to confirm) in the buyer's language, not the account's default.
        ...(language ? { 'preferred_locales[0]': language } : {}),
      };
      const out = await call('POST', customerId ? `/v1/customers/${encodeURIComponent(customerId)}` : '/v1/customers', params);
      const id = str(out.id);
      if (!id) throw new Error('the payment provider made no customer');
      return id;
    },

    /** What the customer holds, as billing details; null when it is not complete (a customer made by a checkout that asked for no county). */
    async readBuyer(customerId: string): Promise<BillingDetails | null> {
      const c = await call('GET', `/v1/customers/${encodeURIComponent(customerId)}`);
      const a = (c.address ?? {}) as Record<string, unknown>;
      const meta = (c.metadata ?? {}) as Record<string, unknown>;
      return presentation.parseDetails({
        name: str(c.name) ?? '', country: str(a.country) ?? '', city: str(a.city) ?? '', address: str(a.line1) ?? '',
        ...(str(a.state) ? { county: str(a.state)! } : {}), ...(str(meta.sector) ? { sector: str(meta.sector)! } : {}),
        ...(str(a.postal_code) ? { postalCode: str(a.postal_code)! } : {}), ...(str(meta.tax_id) ? { taxId: str(meta.tax_id)! } : {}),
      });
    },

    /** A payment as an invoice needs it, read from the checkout session (`cs_…`) or the invoice (`in_…`) the event named; nothing of the buyer is kept between the event and here. */
    async readSale(ref: string): Promise<Sale> {
      const session = ref.startsWith('cs_');
      if (!session && !ref.startsWith('in_')) throw new Error('not a payment the provider knows');
      const out = session
        // Beside the lines: the subscription, for the period the payment is for, and the discount's code and coupon, which name a discount on the invoice.
        ? await call('GET', `/v1/checkout/sessions/${encodeURIComponent(ref)}`, { 'expand[0]': 'line_items', 'expand[1]': 'subscription', 'expand[2]': 'discounts.promotion_code.promotion.coupon' })
        : await call('GET', `/v1/invoices/${encodeURIComponent(ref)}`, { 'expand[0]': 'discounts.promotion_code.promotion.coupon' });
      const checkoutDetails = (session ? out.customer_details : { name: out.customer_name, email: out.customer_email, address: out.customer_address, tax_ids: out.customer_tax_ids }) as
        { name?: unknown; email?: unknown; address?: Record<string, unknown> | null; tax_ids?: Array<{ value?: unknown }> | null } | null | undefined;
      // The buyer is the customer record when the account gave its billing details (what the invoice needs, county included, as the app collected it); the page's own
      // address is the fallback, for a payment made before the details were asked for.
      const customerId = idOf(out.customer);
      // A customer that is gone is the only thing the page's address stands in for: any other failure (a key that may not read customers, Stripe down) is the invoice's to try again, not hidden.
      const held = customerId ? await call('GET', `/v1/customers/${encodeURIComponent(customerId)}`).catch(err => { if (/\(resource_missing\)/.test(String(err))) return null; throw err; }) : null;
      const heldAddress = (held?.address ?? null) as Record<string, unknown> | null;
      const useHeld = !!held && !!str(held.name) && !!str(heldAddress?.country) && !!str(heldAddress?.line1);
      const details = useHeld ? { name: held!.name, email: str(held!.email) ?? checkoutDetails?.email, address: heldAddress, tax_ids: null } : checkoutDetails;
      const heldMeta = useHeld ? ((held!.metadata ?? {}) as Record<string, unknown>) : {};
      const name = str(details?.name);
      const email = str(details?.email);
      const country = str(details?.address?.country);
      const currency = str(out.currency);
      if (!name || !email || !country || !currency) throw new Error('a payment the provider returned has no buyer or currency to invoice');
      // A line is what was charged for it, and beside it what was taken off (a session's line has `amount_discount`, an invoice's lists `discount_amounts` and its `amount` is
      // before them) and the time it pays for (the subscription's current period for a session, the line's own on an invoice).
      const sub = (session && out.subscription && typeof out.subscription === 'object' ? out.subscription : null) as { items?: { data?: Array<{ current_period_start?: unknown; current_period_end?: unknown }> }; current_period_start?: unknown; current_period_end?: unknown } | null;
      const subPeriod = sub ? periodOf(sub.items?.data?.[0]?.current_period_start ?? sub.current_period_start, sub.items?.data?.[0]?.current_period_end ?? sub.current_period_end) : null;
      type RawLine = { name: unknown; described: unknown; amount: unknown; quantity: unknown; off: number; period: { from: string; to: string } | null };
      const raw: RawLine[] = session
        ? ((out.line_items as { data?: Array<{ description?: unknown; amount_total?: unknown; amount_discount?: unknown; quantity?: unknown }> } | undefined)?.data ?? []).map(l => ({
          name: l.description, described: l.description, amount: l.amount_total, quantity: l.quantity, off: typeof l.amount_discount === 'number' && l.amount_discount > 0 ? l.amount_discount : 0, period: subPeriod,
        }))
        : ((out.lines as { data?: Array<{ description?: unknown; amount?: unknown; quantity?: unknown; discount_amounts?: Array<{ amount?: unknown }> | null; period?: { start?: unknown; end?: unknown } | null }> } | undefined)?.data ?? []).map(l => {
          const off = (l.discount_amounts ?? []).reduce((sum, d) => sum + (typeof d.amount === 'number' ? d.amount : 0), 0);
          return { name: invoiceLineName(l.description), described: l.description, quantity: l.quantity, amount: typeof l.amount === 'number' ? l.amount - off : l.amount, off: off > 0 ? off : 0, period: periodOf(l.period?.start, l.period?.end) };
        });
      const named = discountName(out.discounts);
      const listed: SaleLine[] = raw.flatMap(l => (str(l.name) && typeof l.amount === 'number' && l.amount > 0 ? [{
        name: str(l.name)!, amountMinor: l.amount, quantity: typeof l.quantity === 'number' && l.quantity >= 1 ? l.quantity : 1,
        ...(l.off > 0 ? { discount: { amountMinor: l.off, ...named } } : {}), ...(l.period ? { period: l.period } : {}),
      }] : []));
      // A change of plan charged now (a proration) is a line for the rest of the period on the new price and a credit for what was left of the old: the
      // invoice is for what was paid, so it is one line, named for the new plan, of the amount the buyer paid, never the new price in full. It says which
      // plan was left (the credit's, read from "Unused time on …") and the time the payment is for.
      const credits = raw.filter(l => typeof l.amount === 'number' && l.amount < 0);
      const credited = credits.length > 0;
      const left = credits.map(l => (typeof l.described === 'string' && /^Unused time on /.test(l.described.trim()) ? str(l.name) : null)).find(Boolean) ?? null;
      const paid = typeof out.amount_paid === 'number' ? out.amount_paid : typeof out.total === 'number' ? out.total : 0;
      // A discount on the whole invoice rather than on its lines, or anything else that makes the lines add up to another amount than was paid, is treated as a change
      // of plan is: one line, of what was paid. An invoice never says another amount than the payment.
      const adds = listed.reduce((sum, l) => sum + l.amountMinor, 0) === paid;
      const largest = [...listed].sort((x, y) => y.amountMinor - x.amountMinor)[0];
      const lines: SaleLine[] = !session && (credited || (paid > 0 && !adds))
        ? (paid > 0 && largest ? [{ name: largest.name, amountMinor: paid, quantity: 1, ...(largest.period ? { period: largest.period } : {}), ...(credited && left && left !== largest.name ? { replaces: left } : {}) }] : [])
        : listed;
      if (lines.length === 0) throw new Error('a payment the provider returned has nothing to invoice');
      const paidAt = isoOfUnix(session ? out.created : (out.status_transitions as { paid_at?: unknown } | undefined)?.paid_at) ?? isoOfUnix(out.created) ?? new Date().toISOString();
      const taxId = str(heldMeta.tax_id) ?? str(details?.tax_ids?.[0]?.value);
      const sector = str(heldMeta.sector);
      const address = [str(details?.address?.line1), str(details?.address?.line2)].filter(Boolean).join(', ');
      // A session is the first payment of a plan or a thing bought once; an invoice of Stripe's own is a later period, or a change of plan charged at once.
      const reason: SaleReason = session ? (out.mode === 'payment' ? 'once' : 'purchase') : out.billing_reason === 'subscription_update' ? 'change' : out.billing_reason === 'subscription_cycle' ? 'renewal' : 'purchase';
      return {
        paidAt, currency: currency.toUpperCase(), lines, reason,
        subscriptionId: idOf(out.subscription) ?? idOf((out.parent as { subscription_details?: { subscription?: unknown } } | null | undefined)?.subscription_details?.subscription) ?? null,
        buyer: { name, email, country: country.toUpperCase(), ...(str(details?.address?.city) ? { city: str(details?.address?.city)! } : {}), ...(str(details?.address?.state) ? { region: str(details?.address?.state)! } : {}), ...(sector ? { sector } : {}), ...(address ? { address } : {}), ...(str(details?.address?.postal_code) ? { postalCode: str(details?.address?.postal_code)! } : {}), ...(taxId ? { taxId } : {}) },
      };
    },

    /**
     * A buyer's withdrawal, as the operator decided it: the subscription is ended at once (nothing is billed for the rest of the period), and its last payment is paid back in full
     * or the part named, to the way it was paid. The subscription first, so that a refund that fails leaves a plan that has ended and no money paid back, which the operator
     * sees and repeats (each step is made once for the key, and a subscription already ended is not an error), and never the other way round. The refund's own event
     * then has the invoice reversed.
     */
    async withdraw({ subscriptionId, amountMinor, key, since }: { subscriptionId: string; amountMinor: number | null; key: string; since?: string | null }): Promise<{ refundedMinor: number; currency: string }> {
      const invoices = await paidInvoices(subscriptionId, since ?? null);
      if (invoices.length === 0) throw new Error('there is no payment of the subscription to pay back');
      // Each payment's intent first, so a payment that cannot be found stops it before the plan is ended or anything is paid back.
      const intents: Array<{ intent: string; paid: number | null }> = [];
      for (const inv of invoices) {
        if (!inv.id) throw new Error('the payment of the subscription cannot be found to pay back');
        const payments = await call('GET', '/v1/invoice_payments', { invoice: inv.id, limit: '1' });
        const intent = str((((payments.data as Array<{ payment?: { payment_intent?: unknown } }> | undefined) ?? [])[0]?.payment ?? {}).payment_intent);
        if (!intent) throw new Error('the payment of the subscription cannot be found to pay back');
        intents.push({ intent, paid: inv.paid });
      }
      await end(subscriptionId, `${key}:end`);
      // The part named is taken from the newest payment first; each refund is made once for the key and its place in the list.
      let left = amountMinor;
      let refundedMinor = 0;
      let currency = '';
      for (const [i, { intent, paid }] of intents.entries()) {
        if (left !== null && left <= 0) break;
        const part = left === null || paid === null ? left : Math.min(left, paid);
        const refund = await call('POST', '/v1/refunds', { payment_intent: intent, ...(part ? { amount: String(part) } : {}) }, i === 0 ? `${key}:refund` : `${key}:refund:${i + 1}`);
        if (typeof refund.amount !== 'number') throw new Error('the payment provider gave no refund');
        refundedMinor += refund.amount;
        currency ||= str(refund.currency)?.toUpperCase() ?? '';
        if (left !== null) left -= refund.amount;
      }
      return { refundedMinor, currency };
    },

    async endSubscription(subscriptionId: string, key: string): Promise<ProviderEvent | null> {
      await end(subscriptionId, key);
      return this.readSubscription(subscriptionId);
    },

    async paidSince(subscriptionId: string, since: string): Promise<{ amountMinor: number; currency: string; payments: number } | null> {
      const invoices = await paidInvoices(subscriptionId, since);
      const currency = invoices.find(i => i.currency)?.currency;
      const amountMinor = invoices.reduce((sum, i) => sum + (i.paid ?? 0), 0);
      return amountMinor > 0 && currency ? { amountMinor, currency, payments: invoices.length } : null;
    },

    /** The invoice Stripe would make for the subscription's next period, asked for and never made: what it will charge, whatever price and discount the subscription holds. */
    async nextPayment(subscriptionId: string): Promise<{ amountMinor: number; currency: string; at: string | null } | null> {
      // A subscription that is ending has no invoice to come, which Stripe says as an error of its own.
      const preview = await call('POST', '/v1/invoices/create_preview', { subscription: subscriptionId }).catch(err => { if (/\(invoice_upcoming_none\)/.test(String(err))) return null; throw err; });
      const currency = str(preview?.currency)?.toUpperCase();
      // The preview's `period_end` is the end of the period that is running: the day the next one is paid for.
      return preview && typeof preview.amount_due === 'number' && preview.amount_due >= 0 && currency ? { amountMinor: preview.amount_due, currency, at: isoOfUnix(preview.period_end) ?? null } : null;
    },

    /** The subscription as Stripe holds it, read the way its `customer.subscription.updated` message is, and dated now: what a message that did not come would have said. */
    async readSubscription(subscriptionId: string): Promise<ProviderEvent | null> {
      const sub = await call('GET', `/v1/subscriptions/${encodeURIComponent(subscriptionId)}`).catch(err => { if (/\(resource_missing\)/.test(String(err))) return null; throw err; });
      if (!sub) return null;
      const now = Math.floor(Date.now() / 1000);
      return subscriptionEvent({ id: `read_${subscriptionId}_${now}`, type: 'customer.subscription.updated', created: now, data: { object: sub } });
    },

    /** The subscription's latest invoice, if it is still owed (`open`), paid now with the payment method the customer has; Stripe's own retries go on as before if it is refused. */
    async retryPayment(subscriptionId: string, key: string): Promise<RetryOutcome> {
      const sub = await call('GET', `/v1/subscriptions/${encodeURIComponent(subscriptionId)}`, { 'expand[0]': 'latest_invoice' });
      const invoice = sub.latest_invoice as { id?: unknown; status?: unknown; hosted_invoice_url?: unknown } | null | undefined;
      const id = str(invoice?.id);
      if (!id || invoice?.status !== 'open') return { status: 'nothing' };
      try {
        const paid = await call('POST', `/v1/invoices/${encodeURIComponent(id)}/pay`, {}, key);
        return paid.status === 'paid' ? { status: 'paid' } : { status: 'declined', reason: null };
      } catch (err) {
        const code = /\(([a-z0-9_]+)\)/.exec(String(err))?.[1] ?? null;
        const url = str(invoice?.hosted_invoice_url);
        if (code === 'invoice_payment_intent_requires_action' && url?.startsWith('https://')) return { status: 'confirm', url };
        if (String(err).includes('answered 402')) return { status: 'declined', reason: code };
        throw err;
      }
    },

    /**
     * The catalog's products and prices (`../products.ts`). A product is made with an id of its own (`key`), so asking again finds it; a price cannot be given one, so it is found by
     * its lookup key (the key of the catalog's version, which is never reused for another amount). Amounts are what the buyer pays, tax included (`tax_behavior: inclusive`), as the
     * invoice is made from.
     */
    codes: {
      async create(input: NewDiscountCode): Promise<DiscountCode> {
        const coupon = await call('POST', '/v1/coupons', {
          percent_off: String(input.percentOff), duration: input.duration, name: input.code,
          ...(input.duration === 'repeating' && input.months ? { duration_in_months: String(input.months) } : {}),
          ...Object.fromEntries((input.productIds ?? []).map((id, i) => [`applies_to[products][${i}]`, id])),
        }, `code:${input.code}:coupon`);
        const couponId = str(coupon.id);
        if (!couponId) throw new Error('the payment provider made no coupon');
        const made = await call('POST', '/v1/promotion_codes', {
          code: input.code, 'promotion[type]': 'coupon', 'promotion[coupon]': couponId,
          ...(input.maxRedemptions ? { max_redemptions: String(input.maxRedemptions) } : {}),
          ...(input.expiresAt ? { expires_at: String(Math.floor(Date.parse(input.expiresAt) / 1000)) } : {}),
          ...(input.firstTimeOnly ? { 'restrictions[first_time_transaction]': 'true' } : {}),
          'expand[0]': 'promotion.coupon.applies_to',
        }, `code:${input.code}:promotion`);
        const code = codeOf(made);
        if (!code) throw new Error('the payment provider made no promotion code');
        return code;
      },
      async find(typed: string): Promise<DiscountCode | null> {
        const out = await call('GET', '/v1/promotion_codes', { code: typed, limit: '10', 'expand[0]': 'data.promotion.coupon.applies_to' });
        const found = ((out.data as Array<Record<string, unknown>> | undefined) ?? []).map(codeOf).filter((c): c is DiscountCode => !!c);
        // Several codes may have been made with the same words over time: the one on, else the newest.
        return found.find(c => c.active) ?? found[0] ?? null;
      },
      async list(): Promise<DiscountCode[]> {
        const out = await call('GET', '/v1/promotion_codes', { limit: '100', 'expand[0]': 'data.promotion.coupon.applies_to' });
        return ((out.data as Array<Record<string, unknown>> | undefined) ?? []).map(codeOf).filter((c): c is DiscountCode => !!c);
      },
      async deactivate(id: string): Promise<void> {
        await call('POST', `/v1/promotion_codes/${encodeURIComponent(id)}`, { active: 'false' });
      },
      async endFor(id: string): Promise<number> {
        // Stripe lists subscriptions by customer or price, not by code: all that run are read (a cancelled one is not listed), and then the ones with this code are ended.
        const held: string[] = [];
        for (let after: string | null = null; ;) {
          const out: Record<string, unknown> = await call('GET', '/v1/subscriptions', { limit: '100', 'expand[0]': 'data.discounts', 'expand[1]': 'data.latest_invoice', ...(after ? { starting_after: after } : {}) });
          const page = (out.data as Array<{ id?: unknown; discounts?: unknown; latest_invoice?: { amount_paid?: unknown } | string | null }> | undefined) ?? [];
          for (const sub of page) {
            // Someone who moved to a plan the code does not cover still carries it, and pays: theirs is not ended.
            const paid = typeof sub.latest_invoice === 'object' ? sub.latest_invoice?.amount_paid : undefined;
            if (typeof paid === 'number' && paid > 0) continue;
            const discounts = Array.isArray(sub.discounts) ? (sub.discounts as Array<{ promotion_code?: unknown } | string>) : [];
            if (typeof sub.id === 'string' && discounts.some(d => typeof d === 'object' && idOf(d.promotion_code) === id)) held.push(sub.id);
          }
          after = str(page.at(-1)?.id);
          if (out.has_more !== true || !after) break;
        }
        for (const sub of held) await end(sub, `code-end:${sub}`);
        return held.length;
      },
    },

    catalog: {
      async ensureProduct(input: { key: string; name: string; description: string | null }): Promise<string> {
        const found = await call('GET', `/v1/products/${encodeURIComponent(input.key)}`).catch(err => {
          if (/\(resource_missing\)/.test(String(err instanceof Error ? err.message : err))) return null;
          throw err;
        });
        if (!found) {
          const made = await call('POST', '/v1/products', { id: input.key, name: input.name, ...(input.description ? { description: input.description } : {}) }, `catalog:product:${input.key}`);
          return str(made.id) ?? input.key;
        }
        if (found.name !== input.name || (str(found.description) ?? null) !== input.description) {
          await call('POST', `/v1/products/${encodeURIComponent(input.key)}`, { name: input.name, description: input.description ?? '' });
        }
        return str(found.id) ?? input.key;
      },
      async ensurePrice(input: ProviderPriceInput): Promise<string> {
        const existing = await call('GET', '/v1/prices', { 'lookup_keys[]': input.key, limit: '1' });
        const price = ((existing.data as Array<Record<string, unknown>> | undefined) ?? [])[0];
        if (price) {
          const same = price.unit_amount === input.amountMinor && str(price.currency)?.toUpperCase() === input.currency.toUpperCase() && idOf(price.product) === input.productId;
          if (!same || !str(price.id)) throw new Error(`the payment provider holds a price under the key ${input.key} that is not this one`);
          // Stripe finds a price by its key whether or not it is on sale, and a version that was taken off sale is not sold again.
          if (price.active === false) throw new Error(`the payment provider holds a price under the key ${input.key} that was taken off sale`);
          return str(price.id)!;
        }
        const made = await call('POST', '/v1/prices', {
          product: input.productId, currency: input.currency.toLowerCase(), unit_amount: String(input.amountMinor), lookup_key: input.key, tax_behavior: 'inclusive',
          ...(input.period === 'once' ? {} : { 'recurring[interval]': input.period }),
        }, `catalog:price:${input.key}`);
        const id = str(made.id);
        if (!id) throw new Error('the payment provider made no price');
        return id;
      },
      async archivePrice(providerPriceId: string): Promise<void> {
        await call('POST', `/v1/prices/${encodeURIComponent(providerPriceId)}`, { active: 'false' });
      },
    },

    /** What Stripe says about a price: its amount as Stripe counts it and in the major unit, its currency and how often it repeats (null for a thing bought once). */
    async readPrice(id: string): Promise<PriceReading> {
      const price = await call('GET', `/v1/prices/${encodeURIComponent(id)}`);
      const minor = price.unit_amount;
      const currency = str(price.currency)?.toUpperCase();
      if (price.active === false || typeof minor !== 'number' || !Number.isInteger(minor) || minor < 0 || !currency) throw new Error('a price the payment provider returned cannot be shown');
      const interval = (price.recurring as { interval?: unknown } | null | undefined)?.interval;
      return { amount: minor / 10 ** minorDigits(currency), amountMinor: minor, currency, interval: typeof interval === 'string' ? interval : null, productId: idOf(price.product) };
    },

    async previewChange(subscriptionId: string, priceId: string, at: number): Promise<ChangePreview> {
      const { item, customer, sameInterval, periodEnd } = await itemOf(subscriptionId, priceId);
      const preview = await call('POST', '/v1/invoices/create_preview', {
        customer, subscription: subscriptionId,
        'subscription_details[items][0][id]': item, 'subscription_details[items][0][price]': priceId,
        'subscription_details[proration_behavior]': 'always_invoice', 'subscription_details[proration_date]': String(at),
      });
      const price = await call('GET', `/v1/prices/${encodeURIComponent(priceId)}`);
      const currency = str(preview.currency)?.toUpperCase();
      const due = typeof preview.amount_due === 'number' ? preview.amount_due : preview.total;
      if (!currency || typeof due !== 'number' || typeof price.unit_amount !== 'number') throw new Error('the payment provider gave no price for the change');
      // The same interval keeps the date it renews on; another starts a new period now.
      const interval = (price.recurring as { interval?: unknown } | null | undefined)?.interval;
      const next = new Date(at * 1000);
      if (!sameInterval) { if (interval === 'year') next.setUTCFullYear(next.getUTCFullYear() + 1); else next.setUTCMonth(next.getUTCMonth() + 1); }
      return { dueNowMinor: Math.max(0, due), currency, renewsMinor: price.unit_amount, renewsAt: sameInterval ? periodEnd : next.toISOString() };
    },

    async changePlan(subscriptionId: string, priceId: string, at: number, key: string): Promise<ChangeOutcome> {
      const { item } = await itemOf(subscriptionId, priceId);
      // Charged now for what is left of the period, and only applied once that payment goes through (`pending_if_incomplete`): a card that is
      // declined or a bank that asks leaves the plan as it was, and the invoice open on Stripe's page for the buyer to pay.
      const sub = await call('POST', `/v1/subscriptions/${encodeURIComponent(subscriptionId)}`, {
        'items[0][id]': item, 'items[0][price]': priceId,
        proration_behavior: 'always_invoice', proration_date: String(at), payment_behavior: 'pending_if_incomplete', 'expand[0]': 'latest_invoice',
      }, key);
      if (sub.pending_update) {
        const url = str((sub.latest_invoice as { hosted_invoice_url?: unknown } | null | undefined)?.hosted_invoice_url);
        if (!url?.startsWith('https://')) throw new Error('the payment provider asked for a confirmation and gave no page for it');
        return { status: 'confirm', url };
      }
      return { status: 'done', event: subscriptionEvent({ id: `change_${subscriptionId}_${at}`, type: 'customer.subscription.updated', created: Math.floor(Date.now() / 1000), data: { object: sub } }) };
    },
  };

  /** The subscription cancelled now, with nothing billed or credited for the rest of the period; one already ended is not an error. */
  async function end(subscriptionId: string, key: string): Promise<void> {
    await call('DELETE', `/v1/subscriptions/${encodeURIComponent(subscriptionId)}`, { invoice_now: 'false', prorate: 'false' }, key).catch(err => { if (!/\(resource_missing\)/.test(String(err))) throw err; });
  }

  /** The subscription's one item (Spine's subscriptions have one price), its customer, and whether the new price repeats as often as the one it has. */
  async function itemOf(subscriptionId: string, priceId: string): Promise<{ item: string; customer: string; sameInterval: boolean; periodEnd: string | null }> {
    const sub = await call('GET', `/v1/subscriptions/${encodeURIComponent(subscriptionId)}`);
    const items = ((sub.items as { data?: StripeItem[] & Array<{ id?: unknown }> } | undefined)?.data ?? []) as Array<StripeItem & { id?: unknown }>;
    const item = items.length === 1 ? str(items[0]!.id) : null;
    const customer = idOf(sub.customer);
    if (!item || !customer) throw new Error('the subscription is not one this change can be made to');
    const price = await call('GET', `/v1/prices/${encodeURIComponent(priceId)}`);
    const now = items[0]!.price?.recurring?.interval;
    const next = (price.recurring as { interval?: unknown } | null | undefined)?.interval;
    return { item, customer, sameInterval: now === next, periodEnd: isoOfUnix(items[0]!.current_period_end) ?? isoOfUnix(sub.current_period_end) };
  }
}
