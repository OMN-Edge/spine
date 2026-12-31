import { createHash, randomUUID } from 'node:crypto';
import { signEvent, SIGNATURE_HEADER, type BillingEvent, type Company, type Customer, type Invoice, type OnoratApi, type Price, type PriceList, type Subscription, type SubscriptionChange } from '@omn-edge/onorat-client';

/**
 * A billing service for the tests and the browser checks, kept in memory: the calls Spine makes, answered as the service's reference says (docs/billing.md), and its events, signed with
 * the app's secret. It is in no build. The amounts are the tests' own. Nothing of it talks to a payment provider: `pay` is the buyer paying on the service's page.
 */
export const STAND_IN = { url: 'https://billing.test', key: ['qk', 'test', 'standin'].join('_'), eventsSecret: ['standin', 'events', 'secret'].join('-') };
export const STAND_IN_ENV = { SPINE_BILLING: 'on', SPINE_BILLING_URL: STAND_IN.url, SPINE_BILLING_KEY: STAND_IN.key, SPINE_BILLING_EVENTS_SECRET: STAND_IN.eventsSecret };

const AMOUNTS: Array<[product: string, period: Price['period'], minor: number]> = [
  ['essential', 'year', 2400], ['essential', 'month', 249], ['premium', 'year', 4900], ['premium', 'month', 499], ['family', 'year', 8900], ['family', 'month', 899],
  ['founding', 'year', 3900], ['page_topup', 'once', 1999],
];
const DAY = 86_400_000;

interface Held { subscription: Subscription | null; withdrawal: boolean; paidAt: string | null; invoices: Array<Invoice & { pdf: Uint8Array }>; deleted: boolean; email: string | null; details: boolean }
export interface Call { method: string; path: string; query: URLSearchParams; body: Record<string, unknown> }
type Answer = { status: number; json?: unknown; bytes?: Uint8Array };
/** What the client says a call answers: each answer below is held to it when the tests are type-checked, so the stand-in cannot drift from the client's types. */
type Says<K extends keyof OnoratApi> = Awaited<ReturnType<OnoratApi[K]>>;
const says = <K extends keyof OnoratApi>(json: Says<K>): Answer => ({ status: 200, json });
/** The answer of a call the client reads nothing from. */
const DONE: Answer = { status: 200, json: { ok: true } };

export class StandInBilling {
  readonly customers = new Map<string, Held>();
  readonly calls: Call[] = [];
  /** The payment pages opened, newest last. */
  readonly checkouts: Array<{ id: string; ref: string; price: string; addon: string | null; email: string; language: string | null; top: boolean }> = [];
  /** The products on sale; one taken out is not in the prices. */
  onSale = new Set(AMOUNTS.map(([product]) => product));
  founding: { total: number; left: number; shown: boolean } | null = { total: 500, left: 500, shown: true };
  seller: Company | null = null;
  /** Answers a call first, by its method and path (`POST /v1/customers/u1/checkout`); `down` is no answer at all, `hang` one that never comes (the caller gives up). */
  first: ((call: Call) => Answer | 'down' | 'hang' | undefined) | null = null;
  constructor(readonly origin = STAND_IN.url, readonly now: () => number = Date.now) {}

  of(ref: string): Held {
    let held = this.customers.get(ref);
    if (!held) { held = { subscription: null, withdrawal: false, paidAt: null, invoices: [], deleted: false, email: null, details: false }; this.customers.set(ref, held); }
    return held;
  }
  priceId = (product: string, period: string): string => `price_${product}_${period}`;
  private iso = (ms = this.now()): string => new Date(ms).toISOString();

  prices(): PriceList {
    return {
      currency: 'EUR', currencies: ['EUR'],
      prices: AMOUNTS.filter(([product]) => this.onSale.has(product)).map(([product, period, minor]) => ({
        id: this.priceId(product, period), product, period, amount_minor: minor, amount: minor / 100,
        places: product === 'founding' && this.founding ? { ...this.founding, sold_out: this.founding.left === 0 } : null,
      })),
    };
  }
  private priceOf(id: unknown): { product: string; period: Price['period']; minor: number } | null {
    const hit = AMOUNTS.find(([product, period]) => this.priceId(product, period) === id && this.onSale.has(product));
    return hit ? { product: hit[0], period: hit[1], minor: hit[2] } : null;
  }
  private amountOf = (sub: Subscription): number => AMOUNTS.find(([p, period]) => p === sub.plan && period === sub.interval)?.[2] ?? 0;

  /** Sets how a customer's subscription stands, as the service would hold it. */
  hold(ref: string, over: Partial<Subscription> = {}): Subscription {
    const held = this.of(ref);
    const interval = over.interval === undefined ? 'year' : over.interval;
    held.subscription = {
      plan: 'premium', status: 'active', interval, current_period_end: this.iso(this.now() + (interval === 'month' ? 30 : 365) * DAY), cancel_scheduled: false, started_at: this.iso(), granted: false,
      biller: 'standin', awaiting: false, updated_at: this.iso(), ...over,
    };
    held.paidAt = held.subscription.granted ? null : held.subscription.started_at;
    return held.subscription;
  }

  customer(ref: string): Customer {
    const held = this.of(ref);
    const sub = held.subscription;
    const running = !!sub && !sub.granted && sub.status !== 'canceled';
    const until = held.paidAt ? Date.parse(held.paidAt) + 14 * DAY : 0;
    return {
      ref, subscription: sub, withdrawal: { allowed: !held.withdrawal && running && until > this.now(), until: held.paidAt ? this.iso(until) : null, requested: held.withdrawal },
      first_payment: held.paidAt, has_details: held.details, next_payment: running && !sub.cancel_scheduled ? { minor: this.amountOf(sub), currency: 'EUR', at: sub.current_period_end } : null,
      currency: running ? 'EUR' : null, manageable: running, payable: running,
    };
  }

  event<T extends BillingEvent['type']>(type: T, data: Extract<BillingEvent, { type: T }>['data'], over: { id?: string; at?: string } = {}): BillingEvent {
    return { id: over.id ?? `evt_${randomUUID()}`, type, at: over.at ?? this.iso(), data } as BillingEvent;
  }
  changed(ref: string, changes: SubscriptionChange[]): BillingEvent {
    return this.event('subscription.changed', { customer: ref, subscription: { ...this.of(ref).subscription! }, changes });
  }
  /** An event as it is posted: its body, and the headers with its signature. */
  posted(event: BillingEvent, { secret = STAND_IN.eventsSecret, at }: { secret?: string; at?: number } = {}): { body: string; headers: Record<string, string> } {
    const body = JSON.stringify(event);
    return { body, headers: { 'content-type': 'application/json', [SIGNATURE_HEADER]: signEvent(secret, body, at) } };
  }

  /** The buyer pays on the page of the newest checkout of `ref`: what the service then holds, and the events it sends. */
  pay(ref: string): BillingEvent[] {
    const open = this.checkouts.filter(c => c.ref === ref).at(-1);
    const price = open ? this.priceOf(open.price) : null;
    if (!open || !price) throw new Error('no payment page is open');
    const held = this.of(ref);
    held.details = true;
    const payment = `pay_${open.id}`;
    const events: BillingEvent[] = [];
    if (price.period === 'once') {
      events.push(this.event('payment.succeeded', { customer: ref, payment, bought: { kind: 'addon', addon: open.addon ?? price.product, quantity: 1 } }));
    } else {
      this.hold(ref, { plan: price.product, interval: price.period });
      if (price.product === 'founding' && this.founding) this.founding.left -= 1;
      events.push(this.changed(ref, ['started']), this.event('payment.succeeded', { customer: ref, payment, bought: { kind: 'plan', plan: price.product } }));
    }
    const number = `TST-${String(held.invoices.length + 1).padStart(4, '0')}`;
    const what = { essential: 'Spine Essential', premium: 'Spine Premium', family: 'Spine Family', founding: 'Spine Premium, founding price', page_topup: '100 more pages' }[price.product]!;
    held.invoices.unshift({ ref: `inv_${open.id}`, number, at: this.iso(), credit_note: false, what, total_minor: price.minor, currency: 'EUR', pdf: Buffer.from('%PDF-1.4\n% an invented invoice\n%%EOF\n') });
    events.push(this.event('invoice.made', { customer: ref, number, credit: false, reason: price.period === 'once' ? 'once' : 'purchase', what, total_minor: price.minor, currency: 'EUR', next_payment: this.customer(ref).next_payment, after_withdrawal: false }));
    return events;
  }

  private refuse = (status: number, code: string, error = code): Answer => ({ status, json: { error, code } });

  handle(call: Call, key: string | null): Answer | 'down' | 'hang' {
    this.calls.push(call);
    const given = this.first?.(call);
    if (given) return given;
    if (key !== STAND_IN.key) return { status: 401, json: { error: 'no such key' } };
    const { method, path, body } = call;
    if (method === 'GET' && path === '/v1/prices') return says<'prices'>(this.prices());
    if (method === 'GET' && path === '/v1/seller') return says<'seller'>(this.seller);
    const at = /^\/v1\/customers\/([^/]+)(\/.*)?$/.exec(path);
    if (!at) return { status: 404, json: { error: 'not found' } };
    const ref = decodeURIComponent(at[1]!);
    const held = this.of(ref);
    const sub = held.subscription;
    const what = `${method} ${at[2] ?? ''}`;
    if (what === 'DELETE ') {
      if (held.withdrawal) return this.refuse(409, 'withdrawal_open');
      const kept = held.invoices.length;
      this.customers.set(ref, { ...held, subscription: null, email: null, details: false, deleted: true });
      return says<'deleteCustomer'>({ deleted: true, invoices_kept: kept });
    }
    if (held.deleted) return this.refuse(410, 'customer_deleted');
    const running = !!sub && !sub.granted && sub.status !== 'canceled';
    const touch = (over: Partial<Subscription>) => { held.subscription = { ...sub!, ...over, updated_at: this.iso() }; return held.subscription; };
    switch (what) {
      case 'GET ': return says<'customer'>(this.customer(ref));
      case 'POST /checkout': {
        const price = this.priceOf(body.price);
        if (!price) return this.refuse(400, 'plan_not_offered');
        if (price.period !== 'once' && running) return this.refuse(409, 'plan_just_paid');
        if (price.product === 'founding' && this.founding && this.founding.left < 1) return this.refuse(409, 'sold_out');
        held.email = String(body.email);
        const id = createHash('sha256').update(`${ref}:${this.checkouts.length}`).digest('hex').slice(0, 16);
        this.checkouts.push({ id, ref, price: String(body.price), addon: (body.addon as string | undefined) ?? null, email: String(body.email), language: (body.language as string | null | undefined) ?? null, top: body.top === true });
        return says<'checkout'>({ url: `${this.origin}/pay/${id}` });
      }
      case 'POST /change/preview':
      case 'POST /change': {
        const price = this.priceOf(body.price);
        if (!running) return this.refuse(409, 'no_subscription');
        if (!price || price.period === 'once') return this.refuse(400, 'plan_not_offered');
        if (what === 'POST /change/preview') return says<'changePreview'>({ due_now: { minor: Math.max(0, price.minor - this.amountOf(sub)), currency: 'EUR' }, renews: { minor: price.minor, currency: 'EUR', at: sub.current_period_end } });
        touch({ plan: price.product, interval: price.period });
        return says<'change'>({ changed: true });
      }
      case 'POST /retry': {
        if (!running) return this.refuse(409, 'nothing_owed');
        if (sub.status === 'active') return says<'retry'>({ status: 'nothing' });
        touch({ status: 'active', current_period_end: this.iso(this.now() + 30 * DAY) });
        return says<'retry'>({ status: 'paid' });
      }
      case 'POST /portal': return running ? says<'portal'>({ url: `${this.origin}/card/${encodeURIComponent(ref)}` }) : { status: 404, json: { error: 'nothing to manage' } };
      case 'PUT /subscription/renewal': {
        if (!running) return this.refuse(409, 'no_subscription');
        if (held.withdrawal) return this.refuse(409, 'withdrawal_open');
        return says<'setRenewal'>(touch({ cancel_scheduled: body.renews !== true }));
      }
      case 'GET /withdrawal': return says<'withdrawal'>(this.customer(ref).withdrawal);
      case 'POST /withdrawal': {
        if (held.withdrawal) return this.refuse(409, 'withdrawal_open');
        if (!this.customer(ref).withdrawal.allowed) return this.refuse(409, 'withdrawal_not_allowed');
        held.withdrawal = true;
        return DONE;
      }
      case 'POST /subscription/end': {
        if (!sub || !held.withdrawal) return { status: 200, json: { ended: false } };
        touch({ status: 'canceled', current_period_end: this.iso() });
        return { status: 200, json: { ended: true } };
      }
      case 'GET /invoices': {
        const limit = Number(call.query.get('limit') ?? 20), offset = Number(call.query.get('offset') ?? 0);
        return says<'invoices'>({ total: held.invoices.length, invoices: held.invoices.slice(offset, offset + limit).map(({ pdf: _pdf, ...row }) => row) });
      }
      case 'PUT /grant': {
        if (running) return this.refuse(409, 'pays_for_a_plan');
        this.hold(ref, { plan: String(body.plan), interval: null, granted: true, biller: null, cancel_scheduled: true, current_period_end: `${String(body.until)}T23:59:59.000Z` });
        return DONE;
      }
      case 'DELETE /grant': {
        if (!sub?.granted || sub.status === 'canceled') return { status: 409, json: { error: 'the customer has no given plan' } };
        touch({ status: 'canceled', current_period_end: this.iso() });
        return DONE;
      }
      default: {
        const pdf = /^GET \/invoices\/([^/]+)\/pdf$/.exec(what);
        const invoice = pdf ? held.invoices.find(i => i.ref === decodeURIComponent(pdf[1]!)) : null;
        return invoice ? { status: 200, bytes: invoice.pdf } : { status: 404, json: { error: 'not found' } };
      }
    }
  }

  /** In place of the platform's `fetch`, for `useBillingFetch`. */
  readonly fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    const answer = this.handle({ method: init?.method ?? 'GET', path: url.pathname, query: url.searchParams, body: init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {} }, headers.get('authorization')?.replace(/^Bearer /, '') ?? null);
    if (answer === 'down') throw new TypeError('fetch failed');
    if (answer === 'hang') return new Promise<never>((_resolve, reject) => { init?.signal?.addEventListener('abort', () => reject(init.signal!.reason as Error)); });
    return answer.bytes ? new Response(Buffer.from(answer.bytes), { status: answer.status, headers: { 'content-type': 'application/pdf' } }) : new Response(JSON.stringify(answer.json ?? {}), { status: answer.status, headers: { 'content-type': 'application/json' } });
  };
}
