import http from 'node:http';
import type { BillingEvent } from '@omn-edge/onorat-client';
import { StandInBilling, type Call } from './stand-in-billing.js';

/**
 * The stand-in billing service over HTTP, for the browser checks (`web/browser-check/billing.mjs` starts it with tsx; it is in no build). It answers the app's calls, shows a page to pay
 * on and one for the card, and posts its signed events to Spine (`SPINE_ORIGIN`). A payment is confirmed `CONFIRM_MS` after the buyer has gone back, as a real one is, so the page after
 * paying is seen waiting. Opened over the app's page (`in=overlay`), it says to that page what the service's own does; `POST /stand-in` with `frame: false` has it refuse to be framed. No provider is called and nothing is paid. `POST /stand-in` is the check's own hand on it: a plan held, a renewal that failed, a withdrawal paid back.
 */
const spine = process.env.SPINE_ORIGIN!;
const eventsTo = process.env.SPINE_EVENTS_TO ?? spine;
const confirmMs = Number(process.env.CONFIRM_MS ?? 2500);
const port = Number(process.env.PORT);
const service = new StandInBilling(`http://localhost:${port}`);
service.byUse = true;
service.seller = { name: 'Exemplu Software SRL', cif: '12345678', registerNo: 'J40/1234/2020', street: 'Strada Exemplului 1', city: 'București', county: 'B', sector: '1', postalCode: '010101', email: 'billing@example.com' };

/** Posted until Spine takes it, as the service does; given up after half a minute. */
async function send(events: BillingEvent[]): Promise<void> {
  for (const event of events) {
    for (let tries = 0; tries < 60; tries++) {
      const { body, headers } = service.posted(event);
      const taken = await fetch(`${eventsTo}/api/billing/events`, { method: 'POST', headers, body }).then(r => r.ok, () => false);
      if (taken) break;
      await new Promise(done => setTimeout(done, 500));
    }
  }
}
/** Whether the page to pay on may be shown over the app's: the service allows the site of the app's return address, and no other. */
let framed = true;
/** What the page in the frame tells the page it is over (`openCheckout` of the client listens): `data-say` at once, `data-press` when it is pressed. */
const OVER_JS = `const say = text => parent.postMessage({ onorat: 'checkout', ...JSON.parse(text) }, ${JSON.stringify(spine)});
for (const e of document.querySelectorAll('[data-say]')) say(e.dataset.say);
for (const e of document.querySelectorAll('[data-press]')) e.addEventListener('click', () => say(e.dataset.press));`;
const escaped = (text: string) => text.replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`);
/** Every page's beginning. Its script does something only on a page that has something to say (`OVER_JS`). */
const HEAD = '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Payment (stand-in)</title><script src="/over.js" defer></script><body style="font:16px system-ui;margin:3rem auto;max-width:28rem">';

http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', service.origin);
  const html = (body: string, status = 200) => { res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': `frame-ancestors ${framed ? spine : "'none'"}` }); res.write(HEAD); res.end(body); };
  const to = (location: string) => { res.writeHead(303, { location }); res.end(); };
  const chunks: Buffer[] = [];
  req.on('data', (c: Buffer) => chunks.push(c));
  req.on('end', () => {
    const raw = Buffer.concat(chunks).toString('utf8');
    const paying = /^\/pay\/([0-9a-f]+)(\/done)?$/.exec(url.pathname);
    if (paying) {
      const open = service.checkouts.find(c => c.id === paying[1]);
      if (!open) return html('<h1>No such page</h1>', 404);
      const price = service.prices().prices.find(p => p.id === open.price)!;
      const over = url.searchParams.get('in') === 'overlay';
      if (req.method !== 'POST') {
        return html(`<h1>Pay ${escaped(String(price.amount))} EUR</h1><p>${escaped(price.product)}, for ${escaped(open.email)}. Nothing is paid here: this page stands in for the billing service’s.</p>
          <form method="post" action="/pay/${open.id}/done${over ? '?in=overlay' : ''}"><button>Pay</button></form>
          ${over ? `<p data-say="${escaped(JSON.stringify({ type: 'ready' }))}"><button data-press="${escaped(JSON.stringify({ type: 'left' }))}">Leave</button></p>` : `<p><a href="${escaped(spine)}/checkout/done?onorat=back">Leave</a></p>`}`);
      }
      setTimeout(() => void send(service.pay(open.ref)), confirmMs);
      const back = `${spine}/checkout/done?onorat=done&bought=${encodeURIComponent(price.product)}`;
      return over ? html(`<h1 data-say="${escaped(JSON.stringify({ type: 'done', url: back }))}">Paid</h1>`) : to(back);
    }
    const using = /^\/use\/([^/]+)$/.exec(url.pathname);
    if (using) {
      const ref = decodeURIComponent(using[1]!);
      const over = url.searchParams.get('in') === 'overlay';
      const closing = over ? `<button data-press="${escaped(JSON.stringify({ type: 'close' }))}">Close</button>` : `<a href="${escaped(spine)}/clinic-apps">Close</a>`;
      if (req.method === 'POST') {
        service.agree(ref, Number(new URLSearchParams(raw).get('most')) * 100);
        // A month that waited for this is charged now.
        if (service.useBill(ref).state === 'ready') setTimeout(() => void send(service.chargeUse(ref)), 300);
        return html(`<h1>Agreed</h1><p>${closing}</p>`);
      }
      const bill = service.useBill(ref);
      return html(`<h1 ${over ? `data-say="${escaped(JSON.stringify({ type: 'ready' }))}"` : ''}>A month comes to ${bill.total_minor / 100} EUR</h1><form method="post"><label>At most <input name="most" value="${bill.ceiling_minor / 100}"></label> <button>Agree</button></form><p>${closing}</p>`);
    }
    const leaving = /^\/withdraw\/([^/]+)$/.exec(url.pathname);
    if (leaving) {
      const ref = decodeURIComponent(leaving[1]!);
      const { withdrawal, purchases, subscription } = service.customer(ref);
      const over = url.searchParams.get('in') === 'overlay';
      const closing = over ? `<button data-press="${escaped(JSON.stringify({ type: 'close' }))}">Close</button>` : `<a href="${escaped(spine)}/account">Close</a>`;
      if (req.method === 'POST') {
        const payment = new URLSearchParams(raw).get('payment') || null;
        setTimeout(() => void send(service.withdraw(ref, payment)), 300);
        return html(`<h1 ${over ? `data-say="${escaped(JSON.stringify({ type: 'withdrawn' }))}"` : ''}>You have withdrawn</h1><p>${closing}</p>`);
      }
      const from = [...(withdrawal.allowed ? [['', `the plan ${subscription!.plan}`]] : []), ...purchases.filter(o => o.withdrawal.allowed).map(o => [o.payment, `${o.name}, ${o.used?.used ?? 0} of ${o.used?.total ?? '?'} used`])];
      return html(`<h1 ${over ? `data-say="${escaped(JSON.stringify({ type: 'ready' }))}"` : ''}>Withdraw</h1>${from.map(([payment, what]) => `<form method="post"><input type="hidden" name="payment" value="${escaped(payment!)}"><p>From ${escaped(what!)}</p><button>Confirm withdrawal: ${payment ? 'pages' : 'plan'}</button></form>`).join('')}<p>${closing}</p>`);
    }
    if (url.pathname === '/over.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); return void res.end(OVER_JS); }
    if (url.pathname.startsWith('/card/')) return html(`<h1>Your card</h1><p><a href="${escaped(spine)}/checkout/done?onorat=done">Return to Spine</a></p>`);
    if (url.pathname === '/stand-in' && req.method === 'POST') {
      const order = JSON.parse(raw) as { do: 'hold' | 'fail' | 'settle' | 'refund' | 'invoices' | 'state' | 'month'; ref: string; over?: Record<string, unknown>; count?: number; frame?: boolean };
      if (order.frame !== undefined) framed = order.frame;
      const held = service.of(order.ref);
      let events: BillingEvent[] = [];
      if (order.do === 'hold') { service.hold(order.ref, order.over); events = [service.changed(order.ref, ['started'])]; }
      if (order.do === 'fail' && held.subscription) { service.hold(order.ref, { ...held.subscription, status: 'past_due', current_period_end: new Date().toISOString(), updated_at: new Date().toISOString() }); events = [service.changed(order.ref, ['payment_failed'])]; }
      // Paid at the provider, and the word of it not come yet.
      if (order.do === 'settle' && held.subscription) service.hold(order.ref, { ...held.subscription, status: 'active', updated_at: new Date().toISOString() });
      if (order.do === 'refund') events = [service.decided(order.ref, { refunded_minor: 100 })];
      // A month of clinics is over: Spine is asked what was used, and what it answers is charged, or waits to be agreed to.
      if (order.do === 'month') return void send([service.monthOver(order.ref)]).then(() => send(service.chargeUse(order.ref))).then(() => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}'); });
      if (order.do === 'invoices') {
        for (let n = 1; n <= (order.count ?? 1); n++) held.invoices.unshift({ ref: `inv_seed_${n}`, number: `TST-${String(n).padStart(4, '0')}`, at: new Date(Date.UTC(2026, 0, 1) + n * 86_400_000).toISOString(), credit_note: n % 13 === 0, what: 'Spine Premium', total_minor: n % 13 === 0 ? -499 : 499, currency: 'EUR', pdf: Buffer.from('%PDF-1.4\n% an invented invoice\n%%EOF\n') });
      }
      return void send(events).then(() => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ checkouts: service.checkouts, calls: service.calls.length, subscription: service.of(order.ref).subscription })); });
    }
    if (!url.pathname.startsWith('/v1/')) return html('<h1>Stand-in billing</h1>', url.pathname === '/' ? 200 : 404);
    const call: Call = { method: req.method ?? 'GET', path: url.pathname, query: url.searchParams, body: raw ? JSON.parse(raw) as Record<string, unknown> : {} };
    const answer = service.handle(call, req.headers.authorization?.replace(/^Bearer /, '') ?? null);
    if (answer === 'down') return void req.socket.destroy();
    if (answer === 'hang') return;
    res.writeHead(answer.status, { 'content-type': answer.bytes ? 'application/pdf' : 'application/json' });
    res.end(answer.bytes ? Buffer.from(answer.bytes) : JSON.stringify(answer.json ?? {}));
  });
}).listen(port, () => console.log('ready'));
