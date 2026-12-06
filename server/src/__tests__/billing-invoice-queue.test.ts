import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { getAccountsStore } from 'spine-core/store/index.js';
import { draftOf, issuerOf, MAX_ATTEMPTS, processInvoice, reverseRefunded, type InvoicingContext } from '../billing/invoicing/queue.js';
import { InvoiceError, type InvoiceDraft, type InvoiceIssuer, type IssuedInvoice } from 'billing-service/plugins/invoicing/issuer.js';
import type { Sale } from '../billing/provider.js';
import { buildTestApp } from './helpers/app.js';

/** The queue of invoices the operator owes (`billing/invoicing/queue.ts`): what is done with a payment, and what a failure of the service does and does not lose. */
const SALE: Sale = { reason: 'purchase', paidAt: '2026-11-15T10:00:00.000Z', currency: 'EUR', buyer: { name: 'Eva Test', email: 'eva@spine.test', country: 'FR' }, lines: [{ name: 'Spine Premium', amountMinor: 4900, quantity: 1 }] };
const CONFIG = { enabled: true as const, issuer: 'billyou' as const, vatPercent: 21, efactura: false, mail: true, billyou: { apiKey: 'k', seriesId: 's', zeroVat: null } };

interface Fake { issuer: InvoiceIssuer; drafts: InvoiceDraft[]; sent: number; reversed: string[]; parts: Array<{ reason: string; part?: { key: string; grossMinor: number } }> }
/** An issuer that answers from a script: each call to `issue` takes the next answer, an `Error` being thrown. */
function fake(answers: Array<IssuedInvoice | Error>, over: { repeatSafe?: boolean; reversesPart?: boolean; anaf?: Array<{ sent: boolean; code: number; text: string } | Error>; reverse?: Array<IssuedInvoice | null | Error> } = {}): Fake {
  const out: Fake = { drafts: [], sent: 0, reversed: [], parts: [], issuer: undefined as never };
  out.issuer = {
    id: 'fake', repeatSafe: over.repeatSafe ?? true, ...(over.reversesPart ? { reversesPart: true } : {}),
    async issue(draft) { out.drafts.push(draft); const next = answers.shift(); if (!next) throw new Error('unexpected call'); if (next instanceof Error) throw next; return next; },
    async pdfUrl() { return 'https://pdf.example/x.pdf'; },
    async reverse(invoice, reason, _on, part) { out.reversed.push(invoice.id); out.parts.push({ reason, ...(part ? { part } : {}) }); const next = over.reverse?.shift(); if (next === undefined) throw new Error('unexpected reverse'); if (next instanceof Error) throw next; return next; },
    async sendToAnaf() { out.sent++; const next = over.anaf?.shift() ?? { sent: true, code: 1, text: '' }; if (next instanceof Error) throw next; return next; },
  };
  return out;
}
const MADE: IssuedInvoice = { id: 'inv_1', series: 'SPN', number: '00001', link: null };
const ctx = (f: Fake, at: string, over: Partial<InvoicingContext> = {}, config: Partial<typeof CONFIG> = {}): InvoicingContext => ({ issuer: f.issuer, config: { ...CONFIG, ...config }, readSale: async () => SALE, now: () => new Date(at), ...over });
const T0 = '2026-11-15T12:00:00.000Z';
const plus = (iso: string, ms: number) => new Date(Date.parse(iso) + ms).toISOString();
let n = 0;
const queued = async (at = T0, userId: string | null = null) => { const ref = `cs_queue_${++n}`; expect(await getAccountsStore().billing.queueInvoice(ref, userId, at)).toBe(true); return ref; };

describe('the queue of invoices', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  const dir = mkdtempSync(path.join(tmpdir(), 'spine-invoices-'));
  beforeAll(async () => { process.env.DATA_DIR = dir; app = await buildTestApp(); });
  afterAll(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });
  const row = (ref: string) => getAccountsStore().billing.invoice(ref);

  it('takes a payment once, whatever the account, however many times it is told', async () => {
    const store = getAccountsStore();
    expect(await store.billing.queueInvoice('cs_twice', 'user-gone', T0)).toBe(true);
    expect(await store.billing.queueInvoice('cs_twice', 'user-gone', plus(T0, 1000))).toBe(false);
    expect(await row('cs_twice')).toMatchObject({ state: 'pending', attempts: 0, user_id: 'user-gone', issuer_ref: null });
  });

  it('issues the invoice from the sale and the operator’s VAT, under the payment’s reference, and records only its number', async () => {
    const f = fake([MADE]);
    const ref = await queued();
    expect(await processInvoice(ref, ctx(f, T0))).toBe('done');
    expect(f.drafts).toEqual([{ ...draftOf(ref, SALE, CONFIG), id: ref }]);
    expect(f.drafts[0]).toMatchObject({ id: ref, currency: 'EUR', sendEmail: false, lines: [{ name: 'Spine Premium', amountMinor: 4900, quantity: 1, vatPercent: 21 }] });
    expect(await row(ref)).toMatchObject({ state: 'done', issuer_ref: 'inv_1', series: 'SPN', number: '00001', last_error: null });
    expect(Object.keys((await row(ref))!).join()).not.toMatch(/name|email|address|amount/);
    // Done is done: asked again, nothing is issued.
    expect(await processInvoice(ref, ctx(f, plus(T0, 60_000)))).toBe('done');
    expect(f.drafts).toHaveLength(1);
  });

  it('puts the VAT the buyer\u2019s own on the lines where the context gives it, by the day of the payment, and the config\u2019s where it does not', async () => {
    const f = fake([MADE, { ...MADE, id: 'inv_2' }]);
    const asked: Array<[string, string]> = [];
    const vat = async (country: string, day: string) => { asked.push([country, day]); return { percent: country === 'RO' ? 21 : 0 }; };
    const first = await queued();
    expect(await processInvoice(first, ctx(f, T0, { vat, readSale: async () => ({ ...SALE, buyer: { ...SALE.buyer, country: 'RO' } }) }))).toBe('done');
    const second = await queued();
    expect(await processInvoice(second, ctx(f, T0, { vat }))).toBe('done');
    expect(asked).toEqual([['RO', '2026-11-15'], ['FR', '2026-11-15']]);
    expect(f.drafts.map(d => d.lines[0]!.vatPercent)).toEqual([21, 0]);
  });

  it('tells the account once that the invoice is made, where Spine is to tell the buyer (the issuer never mails), and never fails the invoice if the telling fails', async () => {
    const f = fake([MADE]);
    const ref = await queued(T0, 'user-told');
    const told: unknown[] = [];
    expect(await processInvoice(ref, ctx(f, T0, { made: async d => { told.push(d); } }, { mail: true }))).toBe('done');
    expect(await processInvoice(ref, ctx(f, plus(T0, 60_000), { made: async d => { told.push(d); } }, { mail: true }))).toBe('done');
    // With what the mail says of the payment: what it was (a plan bought), the subscription its next payment is asked by, and the issuer's reference its kept document is found by.
    expect(told).toEqual([{ ref, issuerRef: MADE.id, userId: 'user-told', number: 'SPN-00001', credit: false, reason: 'purchase', subscriptionId: null }]);
    // With the mail off nobody is told of, and no issuer is asked to mail either.
    const g = fake([MADE]);
    const other = await queued(T0, 'user-told');
    const none: unknown[] = [];
    await processInvoice(other, ctx(g, T0, { made: async d => { none.push(d); } }, { mail: false }));
    expect(none).toEqual([]);
    // A mail that cannot be sent leaves the invoice made.
    const h = fake([MADE]);
    const broken = await queued(T0, 'user-told');
    expect(await processInvoice(broken, ctx(h, T0, { made: async () => { throw new Error('mailer down'); } }, { mail: true }))).toBe('done');
  });

  it('sends it to e-Factura when the operator asked, and says so when ANAF refuses it', async () => {
    const ok = fake([MADE], { anaf: [{ sent: true, code: 1, text: 'validated' }] });
    const a = await queued();
    expect(await processInvoice(a, ctx(ok, T0, {}, { efactura: true }))).toBe('done');
    expect(ok.sent).toBe(1);

    const refused = fake([MADE], { anaf: [{ sent: false, code: 2, text: 'no street' }] });
    const b = await queued();
    expect(await processInvoice(b, ctx(refused, T0, {}, { efactura: true }))).toBe('failed');
    expect(await row(b)).toMatchObject({ state: 'failed', issuer_ref: 'inv_1', last_error: 'e-Factura refused it: no street' });

    const abroad = fake([MADE], { anaf: [{ sent: false, code: -1, text: 'not required: the buyer is not Romanian' }] });
    const c = await queued();
    expect(await processInvoice(c, ctx(abroad, T0, {}, { efactura: true }))).toBe('done');
    expect((await row(c))!.last_error).toContain('not required');
  });

  it('keeps asking ANAF while it is deciding, once an hour (the hourly work passes the queue), without making the invoice again, and is done when it says yes', async () => {
    const f = fake([MADE], { anaf: [{ sent: true, code: 0, text: 'processing' }, { sent: true, code: 0, text: 'processing' }, { sent: true, code: 1, text: '' }] });
    const ref = await queued();
    const c = (at: string) => ctx(f, at, {}, { efactura: true });
    expect(await processInvoice(ref, c(T0))).toBe('issued');
    const first = (await row(ref))!;
    expect(Date.parse(first.next_attempt_at) - Date.parse(T0)).toBe(60 * 60_000);
    // Too early: ANAF is not asked.
    expect(await processInvoice(ref, c(plus(T0, 60_000)))).toBe('issued');
    expect(f.sent).toBe(1);
    expect(await processInvoice(ref, c(plus(T0, 60 * 60_000)))).toBe('issued');
    expect(await processInvoice(ref, c(plus(T0, 120 * 60_000)))).toBe('done');
    expect(f.drafts).toHaveLength(1);
    expect(f.sent).toBe(3);
  });

  it('leaves it to the operator when ANAF is still deciding after a day', async () => {
    const f = fake([MADE], { anaf: Array.from({ length: 300 }, () => ({ sent: true, code: 0, text: 'processing' })) });
    const ref = await queued();
    let at = T0;
    let state: string | null = 'pending';
    for (let i = 0; i < 300 && (state === 'pending' || state === 'issued'); i++) { state = await processInvoice(ref, ctx(f, at, {}, { efactura: true })); at = plus(at, 60 * 60_000); }
    expect(state).toBe('check');
    // A day of hourly asks, not twelve.
    expect(Date.parse(at) - Date.parse(T0)).toBeLessThanOrEqual(26 * 3_600_000);
    expect((await row(ref))!.last_error).toContain('still deciding');
  });

  it('does not issue the invoice again when only the e-Factura step has to be tried again', async () => {
    const f = fake([MADE], { anaf: [new InvoiceError('ANAF is down', true, 503), { sent: true, code: 1, text: '' }] });
    const ref = await queued();
    expect(await processInvoice(ref, ctx(f, T0, {}, { efactura: true }))).toBe('issued');
    expect(await row(ref)).toMatchObject({ state: 'issued', attempts: 1, issuer_ref: 'inv_1' });
    expect(await processInvoice(ref, ctx(f, plus(T0, 3 * 60_000), {}, { efactura: true }))).toBe('done');
    expect(f.drafts).toHaveLength(1);
    expect(f.sent).toBe(2);
  });

  it('tries again later after a failure that may pass, with longer waits, and not before its time', async () => {
    const f = fake([new InvoiceError('limit', true, 429), new InvoiceError('limit', true, 429), MADE]);
    const ref = await queued();
    expect(await processInvoice(ref, ctx(f, T0))).toBe('pending');
    const first = (await row(ref))!;
    expect(first).toMatchObject({ attempts: 1, last_error: 'limit' });
    expect(Date.parse(first.next_attempt_at) - Date.parse(T0)).toBe(2 * 60_000);
    // Too early: nothing is asked of the service.
    expect(await processInvoice(ref, ctx(f, plus(T0, 60_000)))).toBe('pending');
    expect(f.drafts).toHaveLength(1);
    expect(await processInvoice(ref, ctx(f, plus(T0, 2 * 60_000)))).toBe('pending');
    expect(Date.parse((await row(ref))!.next_attempt_at) - Date.parse(plus(T0, 2 * 60_000))).toBe(4 * 60_000);
    expect(await processInvoice(ref, ctx(f, plus(T0, 6 * 60_000)))).toBe('done');
  });

  it('lists what is due, oldest first, and not what waits or is over', async () => {
    const store = getAccountsStore();
    const early = await queued('2026-11-15T11:00:00.000Z');
    const later = await queued('2026-11-15T11:30:00.000Z');
    const waiting = await queued(plus(T0, 3_600_000));
    const due = (await store.billing.invoicesDue(T0, 100)).map(r => r.ref);
    expect(due.indexOf(early)).toBeLessThan(due.indexOf(later));
    expect(due).not.toContain(waiting);
    expect(await store.billing.invoicesDue(T0, 1)).toHaveLength(1);
  });

  it('leaves a refused invoice to the operator, at once, and says why', async () => {
    const f = fake([new InvoiceError('Billyou answered 400 REGISTRY_INVALID_TAX_ID: Invalid Romanian tax ID', false, 400)]);
    const ref = await queued();
    expect(await processInvoice(ref, ctx(f, T0))).toBe('failed');
    expect(await row(ref)).toMatchObject({ state: 'failed', attempts: 1, last_error: expect.stringContaining('REGISTRY_INVALID_TAX_ID') });
    expect((await getAccountsStore().billing.invoicesDue(plus(T0, 99 * 3_600_000), 1000)).map(r => r.ref)).not.toContain(ref);
  });

  it('does not repeat an attempt that had no answer at a service that cannot tell a repeat from a new invoice, and does at one that can', async () => {
    const unsure = fake([new InvoiceError('could not be reached', true, null)], { repeatSafe: false });
    const a = await queued();
    expect(await processInvoice(a, ctx(unsure, T0))).toBe('check');
    expect(await processInvoice(a, ctx(unsure, plus(T0, 99 * 3_600_000)))).toBe('check');
    expect(unsure.drafts).toHaveLength(1);
    // A limit says the service did nothing, so a repeat is safe there too.
    const limited = fake([new InvoiceError('limit', true, 429), MADE], { repeatSafe: false });
    const b = await queued();
    expect(await processInvoice(b, ctx(limited, T0))).toBe('pending');
    // A service that replays the first invoice for a repeated payment may be asked again after no answer.
    const safe = fake([new InvoiceError('could not be reached', true, null)], { repeatSafe: true });
    const c = await queued();
    expect(await processInvoice(c, ctx(safe, T0))).toBe('pending');
  });

  it('gives up after the tenth try and says so', async () => {
    const f = fake(Array.from({ length: MAX_ATTEMPTS }, () => new InvoiceError('down', true, 503)));
    const ref = await queued();
    let at = T0;
    let state: string | null = 'pending';
    for (let i = 0; i < MAX_ATTEMPTS && state === 'pending'; i++) {
      state = await processInvoice(ref, ctx(f, at));
      at = plus(at, 7 * 3_600_000);
    }
    expect(state).toBe('failed');
    expect(f.drafts).toHaveLength(MAX_ATTEMPTS);
    expect((await row(ref))!.last_error).toContain(`tried ${MAX_ATTEMPTS} times`);
  });

  it('tries again when the payment provider cannot be read, and issues nothing', async () => {
    const f = fake([MADE]);
    const ref = await queued();
    expect(await processInvoice(ref, ctx(f, T0, { readSale: async () => { throw new Error('the payment provider answered 500'); } }))).toBe('pending');
    expect(f.drafts).toHaveLength(0);
    expect(await row(ref)).toMatchObject({ attempts: 1, last_error: 'the payment provider answered 500' });
  });

  it('is taken by one of two passes at once: made, sent and told of once (S-139)', async () => {
    const f = fake([MADE, MADE], { anaf: [{ sent: true, code: 0, text: '' }, { sent: true, code: 0, text: '' }] });
    const ref = await queued();
    const told: unknown[] = [];
    const c = ctx(f, T0, { made: async d => { told.push(d); } }, { efactura: true, mail: true });
    await Promise.all([processInvoice(ref, c), processInvoice(ref, c)]);
    expect([f.drafts.length, f.sent, told.length]).toEqual([1, 1, 1]);
    // While it is being sent it is still taken: the hourly work does not send it too.
    const g = fake([MADE]);
    const second = await queued();
    let due: string[] = ['not asked'];
    g.issuer.sendToAnaf = async () => { due = (await getAccountsStore().billing.invoicesDue(T0, 1000)).map(r => r.ref); return { sent: true, code: 1, text: '' }; };
    expect(await processInvoice(second, ctx(g, T0, {}, { efactura: true }))).toBe('done');
    expect(due).not.toContain(second);
  });

  it('is left for a look, and not sent again, when the upload had no answer (S-139)', async () => {
    const f = fake([MADE], { anaf: [{ sent: false, code: 3, text: 'no answer' }] });
    const ref = await queued();
    expect(await processInvoice(ref, ctx(f, T0, {}, { efactura: true }))).toBe('check');
    expect(await processInvoice(ref, ctx(f, plus(T0, 86_400_000), {}, { efactura: true }))).toBe('check');
    expect(f.sent).toBe(1);
  });

  it('is never reversed for more than was paid back, and is reversed though it stopped at ANAF (S-139)', async () => {
    const store = getAccountsStore();
    const storno = (n: number): IssuedInvoice => ({ id: `s_${n}`, series: 'SPN', number: `1000${n}`, link: null });
    const f = fake([], { reversesPart: true, reverse: [1, 2, 3, 4, 5, 6].map(storno) });
    const paid = async (state: 'done' | 'check' = 'done') => { const ref = await queued(); await store.billing.updateInvoice(ref, { state, issuer_ref: `inv_${ref}`, series: 'SPN', number: '9' }, T0); return ref; };
    const c = ctx(f, T0);
    // Part is paid back and that refund fails at the bank; then the whole is.
    const failed = await paid();
    await reverseRefunded([failed], false, 'e1', c, { paidMinor: 1190, refunds: [{ id: 're_1', minor: 1000 }] });
    await reverseRefunded([failed], true, 'e2', c, { paidMinor: 1190, refunds: [{ id: 're_2', minor: 1190 }] });
    expect(await row(`storno:${failed}`)).toBeNull();
    expect(await row(`storno:${failed}:re_2`)).toMatchObject({ refund_minor: 190 });
    // The provider's list of refunds could not be read for the second.
    const unread = await paid();
    await reverseRefunded([unread], false, 'e3', c, { paidMinor: 1190, refunds: [{ id: 're_3', minor: 1000 }] });
    await reverseRefunded([unread], true, 'e4', c, { paidMinor: 1190, refunds: [] });
    expect(await store.billing.partsReversed(unread)).toBe(1190);
    // Told again with the list: nothing more.
    await reverseRefunded([unread], true, 'e5', c, { paidMinor: 1190, refunds: [{ id: 're_3', minor: 1000 }, { id: 're_4', minor: 190 }] });
    expect(await store.billing.partsReversed(unread)).toBe(1190);
    // Numbered, and ANAF had not decided after a day.
    const stopped = await paid('check');
    await reverseRefunded([stopped], true, 'e6', c, { paidMinor: 1190, refunds: [{ id: 're_5', minor: 1190 }] });
    expect(await row(`storno:${stopped}`)).toMatchObject({ state: 'done', issuer_ref: 's_5' });
  });

  it('knows no payment it was not told of', async () => {
    expect(await processInvoice('cs_unknown', ctx(fake([]), T0))).toBeNull();
  });

  it('reverses the invoice made for a payment with a storno, queued under its own reference with the original’s refs, and records the storno’s number', async () => {
    const original = fake([MADE]);
    const ref = await queued();
    await processInvoice(ref, ctx(original, T0));
    const f = fake([], { reverse: [{ id: 'storno_1', series: 'SPN', number: '00002', link: null }] });
    const storno = `storno:${ref}`;
    const store = getAccountsStore();
    await store.billing.queueInvoice(storno, null, T0);
    await store.billing.updateInvoice(storno, { issuer_ref: 'inv_1', series: 'SPN', number: '00001' }, T0);
    expect(await processInvoice(storno, ctx(f, T0))).toBe('done');
    expect(f.reversed).toEqual(['inv_1']);
    expect(await row(storno)).toMatchObject({ state: 'done', issuer_ref: 'storno_1', number: '00002' });
  });

  it('reverses an invoice with the service that made it, though the settings name another since, and sends that storno to e-Factura from there', async () => {
    // Made by the service named then; the settings now name another (Billyou, then Spine's own numbering: two payments of 4 Dec 2026 were refunded so).
    const then = fake([MADE], { reverse: [{ id: 'storno_then', series: 'BY', number: '00007', link: null }], anaf: [{ sent: true, code: 1, text: '' }] });
    then.issuer = { ...then.issuer, id: 'billyou' };
    const ref = await queued();
    await processInvoice(ref, ctx(then, T0));
    expect(await row(ref)).toMatchObject({ issuer: 'billyou' });
    const now = fake([]);
    await reverseRefunded([ref], true, 're_1', ctx(now, T0, { issuerNamed: id => (id === 'billyou' ? then.issuer : null) }, { efactura: true }));
    expect(now.reversed).toEqual([]);
    expect(then.reversed).toEqual(['inv_1']);
    expect(then.sent).toBe(1);
    expect(await row(`storno:${ref}`)).toMatchObject({ state: 'done', issuer: 'billyou', issuer_ref: 'storno_then', number: '00007' });
  });

  it('reverses with Billyou an invoice of Billyou\'s from before the row said who made it, though the settings name Spine\'s own numbering', async () => {
    // The live service, 6 Dec 2026: a refund of a payment invoiced by Billyou on 23 Nov went to its own numbering, which answered "there is no invoice".
    const store = getAccountsStore();
    const ref = `cs_before_${++n}`;
    await store.billing.queueInvoice(ref, null, T0);
    await store.billing.updateInvoice(ref, { state: 'done', issuer_ref: '6b048156ffa245944cd22dbe', series: 'BY', number: '00004' }, T0);
    expect((await row(ref))!.issuer).toBeNull();
    const billyou = fake([], { reverse: [{ id: 'storno_by', series: 'BY', number: '00005', link: null }] });
    billyou.issuer = { ...billyou.issuer, id: 'billyou' };
    const own = fake([]);
    own.issuer = { ...own.issuer, id: 'spine' };
    await reverseRefunded([ref], true, 're_3', ctx(own, T0, { issuerNamed: id => (id === 'billyou' ? billyou.issuer : null) }));
    expect(own.reversed).toEqual([]);
    expect(billyou.reversed).toEqual(['6b048156ffa245944cd22dbe']);
    expect(await row(`storno:${ref}`)).toMatchObject({ state: 'done', issuer_ref: 'storno_by' });
    // One of the settings' own, from before as well, stays with it.
    expect(issuerOf({ issuer: null, issuer_ref: 'cs_test_paid_1' }, { issuer: own.issuer }).name).toBe('spine');
    expect(issuerOf({ issuer: 'spine', issuer_ref: '6b048156ffa245944cd22dbe' }, { issuer: own.issuer }).name).toBe('spine');
  });

  it('leaves to the operator, with the reason, a storno whose service is no longer set up, and sends nothing to the one the settings name', async () => {
    const then = fake([MADE]);
    then.issuer = { ...then.issuer, id: 'billyou' };
    const ref = await queued();
    await processInvoice(ref, ctx(then, T0));
    const now = fake([], { reverse: [{ id: 'wrong', series: 'X', number: '1', link: null }] });
    await reverseRefunded([ref], true, 're_2', ctx(now, T0));
    expect(now.reversed).toEqual([]);
    expect(await row(`storno:${ref}`)).toMatchObject({ state: 'failed' });
    expect((await row(`storno:${ref}`))!.last_error).toContain('made by billyou, which is no longer set up here');
  });

  it('is done where the service says it was reversed already, and sends a storno to e-Factura when the operator asked', async () => {
    const store = getAccountsStore();
    const again = `storno:cs_again_${++n}`;
    await store.billing.queueInvoice(again, null, T0);
    await store.billing.updateInvoice(again, { issuer_ref: 'inv_1', series: 'SPN', number: '00001' }, T0);
    expect(await processInvoice(again, ctx(fake([], { reverse: [null] }), T0))).toBe('done');
    expect((await row(again))!.last_error).toContain('already');

    const sent = fake([], { reverse: [{ id: 'storno_2', series: 'SPN', number: '00003', link: null }], anaf: [{ sent: true, code: 1, text: '' }] });
    const key = `storno:cs_anaf_${++n}`;
    await store.billing.queueInvoice(key, null, T0);
    await store.billing.updateInvoice(key, { issuer_ref: 'inv_9', series: 'SPN', number: '00009' }, T0);
    expect(await processInvoice(key, ctx(sent, T0, {}, { efactura: true }))).toBe('done');
    expect(sent.sent).toBe(1);
  });

  it('leaves a refund of part of a payment, and of a payment whose invoice is not made, to the operator, with the reason, and a payment never queued alone', async () => {
    const store = getAccountsStore();
    const made = await queued();
    await store.billing.updateInvoice(made, { state: 'done', issuer_ref: 'inv_1', series: 'SPN', number: '00001' }, T0);
    await reverseRefunded([made], false, 're_part', ctx(fake([]), T0));
    expect(await row(`storno:${made}:re_part`)).toMatchObject({ state: 'check', last_error: expect.stringContaining('part of the payment') });
    const notMade = await queued();
    await reverseRefunded([notMade], true, 're_early', ctx(fake([]), T0));
    expect(await row(`storno:${notMade}:re_early`)).toMatchObject({ state: 'check', last_error: expect.stringContaining('before its invoice was made') });
    const reversible = await queued();
    await store.billing.updateInvoice(reversible, { state: 'done', issuer_ref: 'inv_5', series: 'SPN', number: '00005' }, T0);
    const g = fake([], { reverse: [{ id: 'storno_5', series: 'SPN', number: '00006', link: null }] });
    await reverseRefunded(['cs_unknown', reversible], true, 're_full', ctx(g, T0));
    expect(g.reversed).toEqual(['inv_5']);
    expect(await row(`storno:${reversible}`)).toMatchObject({ state: 'done', issuer_ref: 'storno_5', number: '00006' });
    await reverseRefunded(['cs_never_queued'], true, 're_none', ctx(fake([]), T0));
    expect(await row('storno:cs_never_queued')).toBeNull();
    // Told again: the same row, not a second.
    await reverseRefunded([made], false, 're_part', ctx(fake([]), T0));
    expect((await store.billing.invoicesDue('2999-01-01T00:00:00Z', 1000)).filter(r => r.ref.startsWith(`storno:${made}`))).toHaveLength(0);
  });

  it('reverses a refund of part of a payment by itself where the issuer can: one storno for each refund, of what it paid back, its share of the EU sales, once each', async () => {
    const store = getAccountsStore();
    const paid = await queued(T0, 'user-withdrew');
    await store.billing.updateInvoice(paid, { state: 'done', issuer_ref: 'inv_7', series: 'SPN', number: '00007', eu_minor: 8900 }, T0);
    const g = fake([], { reversesPart: true, reverse: [{ id: 'storno_7a', series: 'SPN', number: '00008', link: null }, { id: 'storno_7b', series: 'SPN', number: '00009', link: null }] });
    const kept: Array<{ ref: string; reverses: string | null }> = [];
    const c = ctx(g, T0, { keep: async d => { kept.push({ ref: d.ref, reverses: d.reverses }); } });
    // A withdrawal paid back less the day used: 88.76 of 89.00.
    await reverseRefunded([paid], false, 'evt_1', c, { paidMinor: 8900, refunds: [{ id: 're_a', minor: 8876 }] });
    expect(await row(`storno:${paid}:re_a`)).toMatchObject({ state: 'done', issuer_ref: 'storno_7a', refund_minor: 8876, eu_minor: -8876 });
    expect(g.parts).toEqual([{ reason: 'Rambursare parțială', part: { key: 're_a', grossMinor: 8876 } }]);
    expect(kept).toEqual([{ ref: `storno:${paid}:re_a`, reverses: paid }]);
    // The rest paid back later: the provider lists both; the first is not reversed again, and the whole invoice is never reversed on top.
    await reverseRefunded([paid], true, 'evt_2', c, { paidMinor: 8900, refunds: [{ id: 're_b', minor: 24 }, { id: 're_a', minor: 8876 }] });
    expect(g.parts.map(p => p.part)).toEqual([{ key: 're_a', grossMinor: 8876 }, { key: 're_b', grossMinor: 24 }]);
    expect(await row(`storno:${paid}:re_b`)).toMatchObject({ state: 'done', refund_minor: 24, eu_minor: -24 });
    expect(await row(`storno:${paid}`)).toBeNull();
    // A whole payment refunded at once is still the whole invoice, with no part.
    const whole = await queued();
    await store.billing.updateInvoice(whole, { state: 'done', issuer_ref: 'inv_8', series: 'SPN', number: '00010' }, T0);
    const h = fake([], { reversesPart: true, reverse: [{ id: 'storno_8', series: 'SPN', number: '00011', link: null }] });
    await reverseRefunded([whole], true, 'evt_3', ctx(h, T0), { paidMinor: 4900, refunds: [{ id: 're_c', minor: 4900 }] });
    expect(h.parts).toEqual([{ reason: 'Rambursare' }]);
    expect(await row(`storno:${whole}`)).toMatchObject({ state: 'done', refund_minor: null });
    // An issuer that reverses only whole invoices (Billyou) leaves the part to the operator, as before.
    const other = await queued();
    await store.billing.updateInvoice(other, { state: 'done', issuer_ref: 'inv_9', series: 'SPN', number: '00012' }, T0);
    await reverseRefunded([other], false, 'evt_4', ctx(fake([]), T0), { paidMinor: 4900, refunds: [{ id: 're_d', minor: 1000 }] });
    expect(await row(`storno:${other}:evt_4`)).toMatchObject({ state: 'check', last_error: expect.stringContaining('reverses only whole invoices') });
  });
});
