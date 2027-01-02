import { createHash, randomUUID } from 'node:crypto';
import { signEvent, SIGNATURE_HEADER, type BillingEvent, type Company, type Customer, type Invoice, type OncePurchase, type OnoratApi, type Price, type PriceList, type Subscription, type SubscriptionChange, type UseBill, type UseLine } from '@omn-edge/onorat-client';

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
/** What the plan billed by use counts, each for a month (`clinics`: on sale only where `byUse` is set). */
const USE_PLAN = 'clinics';
const USE_ITEMS: Array<[product: string, name: string, minor: number]> = [['clinic_small', 'Small clinic', 1900], ['clinic_medium', 'Medium clinic', 4900], ['clinic_large', 'Large clinic', 9900], ['clinic_storage', '100 GB more for a clinic', 1500]];
/** A month of it as the service holds it: what was told of it, and the most the buyer agreed to. */
interface Use { from: string; ceiling: number; key: string | null; lines: UseLine[] }

/** A thing bought once: what the service holds of it, and when it was withdrawn from. */
interface Once { payment: string; addon: string; name: string; at: string; minor: number; used: OncePurchase['used']; withdrawnAt: string | null }
interface Held { subscription: Subscription | null; withdrawal: boolean; withdrawnAt?: string | null; once: Once[]; paidAt: string | null; invoices: Array<Invoice & { pdf: Uint8Array }>; deleted: boolean; email: string | null; details: boolean; use?: Use }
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
  readonly checkouts: Array<{ id: string; ref: string; price: string; addon: string | null; email: string; language: string | null; name?: string; top: boolean; ceiling?: number }> = [];
  /** Whether the plan billed by use is on sale. */
  byUse = false;
  /** The products on sale; one taken out is not in the prices. */
  onSale = new Set(AMOUNTS.map(([product]) => product));
  founding: { total: number; left: number; shown: boolean } | null = { total: 500, left: 500, shown: true };
  seller: Company | null = null;
  /** Answers a call first, by its method and path (`POST /v1/customers/u1/checkout`); `down` is no answer at all, `hang` one that never comes (the caller gives up). */
  first: ((call: Call) => Answer | 'down' | 'hang' | undefined) | null = null;
  constructor(readonly origin = STAND_IN.url, readonly now: () => number = Date.now) {}

  of(ref: string): Held {
    let held = this.customers.get(ref);
    if (!held) { held = { subscription: null, withdrawal: false, once: [], paidAt: null, invoices: [], deleted: false, email: null, details: false }; this.customers.set(ref, held); }
    return held;
  }
  priceId = (product: string, period: string): string => `price_${product}_${period}`;
  private iso = (ms = this.now()): string => new Date(ms).toISOString();

  prices(): PriceList {
    return {
      currency: 'EUR', currencies: ['EUR'], items: this.byUse ? USE_ITEMS.map(([product, name, unit_minor]) => ({ product, name, unit_minor })) : [],
      prices: [...AMOUNTS.filter(([product]) => this.onSale.has(product)).map(([product, period, minor]) => ({
        id: this.priceId(product, period), product, period, amount_minor: minor, amount: minor / 100,
        places: product === 'founding' && this.founding ? { ...this.founding, sold_out: this.founding.left === 0 } : null, buyers: 'people' as const, by_use: false,
      })), ...(this.byUse ? [{ id: this.priceId(USE_PLAN, 'month'), product: USE_PLAN, period: 'month' as const, amount_minor: 0, amount: 0, places: null, buyers: 'companies' as const, by_use: true }] : [])],
    };
  }
  private priceOf(id: unknown): { product: string; period: Price['period']; minor: number } | null {
    if (this.byUse && id === this.priceId(USE_PLAN, 'month')) return { product: USE_PLAN, period: 'month', minor: 0 };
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
      ref, subscription: sub, withdrawal: { allowed: !held.withdrawal && running && until > this.now(), until: held.paidAt ? this.iso(until) : null, requested: held.withdrawal, requested_at: held.withdrawal ? held.withdrawnAt ?? this.iso() : null },
      purchases: held.once.map(o => {
        const last = Date.parse(o.at) + 14 * DAY;
        return { payment: o.payment, addon: o.addon, name: o.name, bought_at: o.at, paid_minor: o.minor, currency: 'EUR', used: o.used, withdrawal: { allowed: !o.withdrawnAt && last > this.now() && !(o.used && o.used.used >= o.used.total), until: this.iso(last), requested: !!o.withdrawnAt, requested_at: o.withdrawnAt } };
      }),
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
    if (price.product === USE_PLAN) {
      // Nothing is charged, and nothing invoiced, before a month is over.
      this.hold(ref, { plan: USE_PLAN, interval: 'month' });
      held.use = { from: this.iso(), ceiling: open.ceiling!, key: null, lines: [] };
      return [this.changed(ref, ['started'])];
    }
    if (price.period === 'once') {
      held.once.unshift({ payment, addon: open.addon ?? price.product, name: '100 more pages', at: this.iso(), minor: price.minor, used: null, withdrawnAt: null });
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

  /** The month of a plan billed by use, as it stands or with other lines. */
  useBill(ref: string, lines?: UseLine[]): UseBill {
    const { use, subscription } = this.of(ref);
    const priced = (lines ?? use!.lines).map(l => { const [, name, unit_minor] = USE_ITEMS.find(([p]) => p === l.product)!; return { ...l, name, unit_minor, total_minor: unit_minor * l.quantity }; });
    const total = priced.reduce((sum, l) => sum + l.total_minor, 0);
    return { period: { from: use!.from, to: subscription!.current_period_end! }, currency: 'EUR', lines: priced, total_minor: total, ceiling_minor: use!.ceiling, state: use!.key === null ? 'none' : total > use!.ceiling ? 'over_ceiling' : 'ready' } as UseBill;
  }
  /** The month is over: the app is asked what was used. */
  monthOver(ref: string): BillingEvent {
    const { period } = this.useBill(ref);
    return this.event('use.needed', { customer: ref, plan: USE_PLAN, period_from: period.from, period_end: period.to });
  }
  /** What was told of it is charged, and the next month begins; or, above the most the buyer agreed to, it waits for them. */
  chargeUse(ref: string): BillingEvent[] {
    const held = this.of(ref), bill = this.useBill(ref);
    if (bill.state === 'none') throw new Error('nothing was told of the month');
    if (bill.state === 'over_ceiling') return [this.event('use.over_ceiling', { customer: ref, plan: USE_PLAN, period_end: bill.period.to, total_minor: bill.total_minor, ceiling_minor: bill.ceiling_minor, currency: 'EUR' })];
    held.use = { from: bill.period.to, ceiling: held.use!.ceiling, key: null, lines: [] };
    held.subscription = { ...held.subscription!, status: 'active', current_period_end: this.iso(Date.parse(bill.period.to) + 30 * DAY), updated_at: this.iso() };
    const renewed = this.changed(ref, ['renewed'] as SubscriptionChange[]);
    if (bill.total_minor === 0) return [renewed];
    const number = `TST-${String(held.invoices.length + 1).padStart(4, '0')}`;
    held.invoices.unshift({ ref: `inv_use_${held.invoices.length + 1}`, number, at: this.iso(), credit_note: false, what: 'Spine for clinics', total_minor: bill.total_minor, currency: 'EUR', pdf: Buffer.from('%PDF-1.4\n% an invented invoice\n%%EOF\n') });
    return [renewed, this.event('payment.succeeded', { customer: ref, payment: `pay_${number}`, bought: { kind: 'plan', plan: USE_PLAN } }),
      this.event('invoice.made', { customer: ref, number, credit: false, reason: 'renewal', what: 'Spine for clinics', total_minor: bill.total_minor, currency: 'EUR', next_payment: null, after_withdrawal: false })];
  }
  /** The buyer agrees, on the service's page and by its mail, to another most. */
  agree(ref: string, ceiling: number): void { this.of(ref).use!.ceiling = ceiling; }

  /** The buyer withdraws on the page, from the plan (`payment` null) or from a thing bought once: what the service then holds, and the events it sends. */
  withdraw(ref: string, payment: string | null = null): BillingEvent[] {
    const held = this.of(ref);
    const at = this.iso();
    if (payment !== null) {
      const once = held.once.find(o => o.payment === payment);
      if (!once) throw new Error('no such purchase');
      once.withdrawnAt = at;
      return [this.event('withdrawal.requested', { customer: ref, payment, bought: { kind: 'addon', addon: once.addon, quantity: 1 }, name: once.name, requested_at: at })];
    }
    const plan = held.subscription!.plan;
    held.withdrawal = true;
    held.withdrawnAt = at;
    held.subscription = { ...held.subscription!, status: 'canceled', current_period_end: at, updated_at: new Date(this.now() + 1).toISOString() };
    return [this.event('withdrawal.requested', { customer: ref, payment: null, bought: { kind: 'plan', plan }, name: 'Spine Premium', requested_at: at }), this.changed(ref, ['ended'])];
  }
  /** The seller's answer to a withdrawal. */
  decided(ref: string, over: Partial<Extract<BillingEvent, { type: 'withdrawal.decided' }>['data']> = {}): BillingEvent {
    if (!over.payment) this.of(ref).withdrawal = false;
    return this.event('withdrawal.decided', { customer: ref, payment: null, bought: null, name: 'Spine Premium', refunded_minor: 4900, currency: 'EUR', reason: null, ...over });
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
        if (price.product === USE_PLAN && !(Number(body.ceiling_minor) > 0)) return this.refuse(400, 'ceiling_needed');
        held.email = String(body.email);
        const id = createHash('sha256').update(`${ref}:${this.checkouts.length}`).digest('hex').slice(0, 16);
        this.checkouts.push({ id, ref, price: String(body.price), addon: (body.addon as string | undefined) ?? null, email: String(body.email), language: (body.language as string | null | undefined) ?? null, ...(body.name ? { name: String(body.name) } : {}), top: body.top === true, ...(body.ceiling_minor === undefined ? {} : { ceiling: Number(body.ceiling_minor) }) });
        return says<'checkout'>({ url: `${this.origin}/pay/${id}` });
      }
      case 'PUT /use': {
        if (!running) return this.refuse(409, 'no_subscription');
        if (!held.use) return this.refuse(409, 'not_by_use');
        const said = { key: String(body.key), lines: body.lines as UseLine[] };
        if (Date.parse(String(body.period_end)) !== Date.parse(sub.current_period_end!)) return this.refuse(409, Date.parse(String(body.period_end)) < Date.parse(sub.current_period_end!) ? 'month_settled' : 'other_period');
        if (said.key === held.use.key && JSON.stringify(said.lines) !== JSON.stringify(held.use.lines)) return this.refuse(409, 'use_key_reused');
        held.use = { ...held.use, ...said };
        return says<'sendUse'>(this.useBill(ref));
      }
      case 'POST /use/preview': return running && held.use ? says<'previewUse'>(this.useBill(ref, body.lines as UseLine[] | undefined)) : this.refuse(409, running ? 'not_by_use' : 'no_subscription');
      case 'POST /use/page': return running && held.use ? says<'usePage'>({ url: `${this.origin}/use/${encodeURIComponent(ref)}` }) : this.refuse(409, running ? 'not_by_use' : 'no_subscription');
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
      case 'POST /withdrawal/page': {
        for (const said of (body.used ?? []) as Array<{ payment: string; used: number; total: number }>) {
          const once = held.once.find(o => o.payment === said.payment);
          if (!once) return this.refuse(404, 'no_such_purchase');
          once.used = { used: said.used, total: said.total };
        }
        return says<'withdrawalPage'>({ url: `${this.origin}/withdraw/${encodeURIComponent(ref)}` });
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
        const use = /^PUT \/purchases\/([^/]+)\/used$/.exec(what);
        if (use) {
          const once = held.once.find(o => o.payment === decodeURIComponent(use[1]!));
          if (!once) return this.refuse(404, 'no_such_purchase');
          const said = { used: Number(body.used), total: Number(body.total) };
          if (once.withdrawnAt && once.used && said.used >= once.used.used) return this.refuse(409, 'already_withdrawn');
          once.used = said;
          return DONE;
        }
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
