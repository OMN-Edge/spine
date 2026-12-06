import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { getAccountsStore } from 'spine-core/store/index.js';
import { forgetRates } from 'billing-service/domain/bnr.js';
import { resetMailer, type MailMessage } from '../mail/index.js';
import { changeSeller } from 'billing-service/domain/invoices/seller.js';
import { changeVat } from 'billing-service/domain/invoices/vat.js';
import { buildTestApp, loginAs } from './helpers/app.js';
import { createTestUser, TEST_PASSWORD } from './helpers/seed.js';

/**
 * The two invoicing providers, each from a payment to the buyer: Stripe's signed message, the sale read back from Stripe, then who numbers the invoice, whether it goes to e-Factura and whether Spine tells the buyer.
 * Spine always makes the document and the PDF and tells the buyer in its own mail; the provider only numbers the invoice and, where asked, sends it to ANAF (Spine's own link, or Billyou's).
 */
const SECRET = 'whsec_providers';
const BASE = { SPINE_BILLING: 'on', SPINE_PAYMENT_PROVIDER: 'stripe', STRIPE_SECRET_KEY: 'sk_test_providers', STRIPE_WEBHOOK_SECRET: SECRET, SPINE_DOMAIN: 'spine.test', SESSION_SECRET: 'p'.repeat(40) };
const ADMIN = 'admin-providers@spine.test';
const SELLER = { name: 'Exemplu SRL', cif: '12345678', street: 'Str. Exemplului 1', city: 'Cluj-Napoca', county: 'CJ', postalCode: '400000' };
const sign = (body: string) => { const t = Math.floor(Date.now() / 1000); return `t=${t},v1=${createHmac('sha256', SECRET).update(`${t}.${body}`).digest('hex')}`; };

describe.each([
  { provider: 'spine' as const, env: { SPINE_INVOICING_PROVIDER: 'spine', SPINE_INVOICING_SERIES: 'fct' } },
  { provider: 'billyou' as const, env: { SPINE_INVOICING_PROVIDER: 'billyou', BILLYOU_API_KEY: 'bk_providers_not_real', BILLYOU_SERIES_ID: 'series_1' } },
])('a payment invoiced by the $provider provider, e-Factura off', ({ provider, env }) => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  const dir = mkdtempSync(path.join(tmpdir(), `spine-providers-${provider}-`));
  const saved: Record<string, string | undefined> = {};
  const ENV = { ...BASE, ...env };
  const sent: MailMessage[] = [];
  const billyouCalls: string[] = [];
  const anafCalls: string[] = [];
  beforeAll(async () => {
    process.env.DATA_DIR = dir;
    for (const k of [...Object.keys(ENV), 'SPINE_INVOICING_MAIL', 'SPINE_EFACTURA']) saved[k] = process.env[k];
    Object.assign(process.env, ENV);
    app = await buildTestApp({ accounts: { registration: 'approval' }, admin: { admins: () => new Set([ADMIN]) } });
    await createTestUser(ADMIN);
    const store = getAccountsStore();
    expect(await changeSeller(store, SELLER, '2026-01-01T00:00:00.000Z')).toBeNull();
    // Not registered for VAT: no VAT on any invoice, and the mention for it.
    expect(await changeVat(store, { registered: false }, '2026-01-01T00:00:00.000Z')).toBeNull();
  });
  afterAll(async () => {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });
  beforeEach(() => { sent.length = 0; billyouCalls.length = 0; anafCalls.length = 0; resetMailer({ enabled: true, async send(m) { sent.push(m); } }); });
  afterEach(() => { vi.unstubAllGlobals(); forgetRates(); resetMailer(null); delete process.env.SPINE_INVOICING_MAIL; delete process.env.SPINE_EFACTURA; });

  /** Stripe, the National Bank and Billyou, scripted; every call to ANAF or to Billyou is written down so a test can say what was and was not asked. */
  function services(userId: string, session: string) {
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: { method?: string; body?: string } = {}) => {
      const json = (j: unknown, status = 200) => new Response(JSON.stringify(j), { status });
      if (url.includes('anaf.ro')) { anafCalls.push(url); return json({}, 500); }
      if (url.startsWith('https://api.stripe.com/v1/checkout/sessions?payment_intent=')) return json({ data: [{ id: session }] });
      if (url.startsWith('https://api.stripe.com/v1/invoice_payments')) return json({ data: [] });
      if (url.includes('/line_items')) return json({ data: [{ price: { id: 'pri_year' } }] });
      if (url.startsWith(`https://api.stripe.com/v1/checkout/sessions/${session}`)) {
        return json({ id: session, currency: 'eur', created: 1_794_000_000, client_reference_id: userId, customer_details: { name: 'Eva Test', email: 'eva@spine.test', address: { country: 'FR', city: 'Paris', state: 'Ile-de-France' } }, line_items: { data: [{ description: 'Spine Premium', amount_total: 4900, quantity: 1 }] } });
      }
      if (url.startsWith('https://curs.bnr.ro')) return new Response('<DataSet><Body><Cube date="2026-01-01"><Rate currency="EUR">4.9772</Rate></Cube></Body></DataSet>');
      billyouCalls.push(`${init.method ?? 'GET'} ${url}`);
      if (url.includes('/clients?search')) return json({ success: true, data: [] });
      if (url.endsWith('/clients')) return json({ success: true, data: { _id: 'c_1' } });
      if (url.endsWith('/invoices')) return json({ success: true, data: { invoiceId: 'i_1', serialNumber: 'BLU-00007', isDraft: false } });
      if (url.endsWith('/payments')) return json({ success: true, data: { data: [], paymentStatus: 'paid' } });
      return json({ success: false }, 404);
    }));
  }
  const deliver = async (session: string, userId: string) => {
    const raw = JSON.stringify({ id: `evt_${session}`, type: 'checkout.session.completed', created: 1_794_000_000, data: { object: { id: session, mode: 'subscription', payment_status: 'paid', amount_total: 4900, client_reference_id: userId, customer: `cus_${session}`, subscription: `sub_${session}` } } });
    return app.inject({ method: 'POST', url: '/api/billing/webhook', headers: { 'content-type': 'application/json', 'stripe-signature': sign(raw) }, payload: raw });
  };
  const account = async (name: string) => {
    const user = await createTestUser(`${name}@spine.test`);
    return { ...user, cookie: await loginAs(app, user.email, TEST_PASSWORD) };
  };
  /** The number the provider gives the first invoice: Spine's own series, or the service's. */
  const FIRST = provider === 'spine' ? 'FCT-00001' : 'BLU-00007';

  it('numbers the invoice, keeps Spine’s document and tells the buyer once in Spine’s own mail, and sends nothing to ANAF', async () => {
    const buyer = await account(`providers-${provider}-a`);
    services(buyer.id, 'cs_a');
    expect((await deliver('cs_a', buyer.id)).statusCode).toBe(200);
    const row = (await getAccountsStore().billing.invoice('cs_a'))!;
    // Done at once: with e-Factura off there is nothing after the number.
    expect(row.state).toBe('done');
    expect(`${row.series}-${row.number}`).toBe(FIRST);
    // The document Spine makes the PDF from, with the number the provider gave.
    const kept = JSON.parse((await getAccountsStore().billing.invoiceDocument('cs_a')) ?? (await getAccountsStore().billing.efacturaDocument('cs_a'))?.input ?? 'null');
    expect(kept).toMatchObject({ kind: 'invoice', id: FIRST, seller: { name: 'Exemplu SRL' }, buyer: { name: 'Eva Test', country: 'FR' } });
    // The buyer is told by Spine, with a link and nothing attached; the service sends no mail of its own.
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe(buyer.email);
    expect(sent[0]!.text).toContain(FIRST);
    // A receipt: what was bought and the sum (it goes to the person who paid), and no file with it.
    expect(sent[0]!.text).toContain('You bought Premium for €49.00.');
    expect(JSON.stringify(sent[0])).not.toMatch(/attachment/);
    expect(anafCalls).toEqual([]);
    if (provider === 'billyou') {
      expect(billyouCalls.some(c => c.startsWith('POST') && c.endsWith('/invoices'))).toBe(true);
      expect(billyouCalls.some(c => c.includes('/send') || c.includes('/efactura') || c.includes('/anaf'))).toBe(false);
    } else {
      expect(billyouCalls).toEqual([]);
    }
  });

  it('serves the PDF to its buyer only, with the number on it', async () => {
    const buyer = await account(`providers-${provider}-b`);
    const other = await account(`providers-${provider}-other`);
    services(buyer.id, 'cs_b');
    await deliver('cs_b', buyer.id);
    const ask = (cookie: string) => app.inject({ method: 'POST', url: '/api/billing/invoices/pdf', headers: { cookie }, payload: { ref: 'cs_b' } });
    expect((await ask(other.cookie)).statusCode).toBe(404);
    const link = (await ask(buyer.cookie)).json().url as string;
    expect(link).toMatch(/\/api\/billing\/invoice-pdf\/cs_b\?t=/);
    const pdf = await app.inject({ method: 'GET', url: link.replace(/^https:\/\/spine\.test/, ''), headers: { cookie: buyer.cookie } });
    expect(pdf.statusCode).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.rawPayload.subarray(0, 4).toString()).toBe('%PDF');
    // Not for another document.
    expect((await app.inject({ method: 'GET', url: link.replace('cs_b', 'cs_other').replace(/^https:\/\/spine\.test/, ''), headers: { cookie: buyer.cookie } })).statusCode).toBe(404);
  });

  it('tells nobody when the mail is off, and makes the invoice all the same', async () => {
    process.env.SPINE_INVOICING_MAIL = 'off';
    const buyer = await account(`providers-${provider}-c`);
    services(buyer.id, 'cs_c');
    await deliver('cs_c', buyer.id);
    expect((await getAccountsStore().billing.invoice('cs_c'))!.state).toBe('done');
    expect(sent).toEqual([]);
  });

  it('shows the administrator who numbers the invoices: Spine’s series, or the service’s, not set here; and no ANAF page where nothing is sent', async () => {
    const admin = await loginAs(app, ADMIN, TEST_PASSWORD);
    const seller = (await app.inject({ method: 'GET', url: '/api/admin/seller', headers: { cookie: admin } })).json();
    expect(seller).toMatchObject({ issuer: provider, series: provider === 'spine' ? 'FCT' : null });
    expect((await app.inject({ method: 'GET', url: '/api/admin/efactura', headers: { cookie: admin } })).json()).toEqual({ enabled: false });
    expect((await app.inject({ method: 'POST', url: '/api/admin/efactura/authorise', headers: { cookie: admin } })).statusCode).toBe(404);
  });

  it('numbers the next invoice after the first, with no gap and none repeated, and a payment told twice once', async () => {
    const buyer = await account(`providers-${provider}-d`);
    services(buyer.id, 'cs_d1');
    await deliver('cs_d1', buyer.id);
    await deliver('cs_d1', buyer.id);
    services(buyer.id, 'cs_d2');
    await deliver('cs_d2', buyer.id);
    const first = (await getAccountsStore().billing.invoice('cs_d1'))!;
    const second = (await getAccountsStore().billing.invoice('cs_d2'))!;
    expect([first.state, second.state]).toEqual(['done', 'done']);
    if (provider === 'spine') expect(Number(second.number)).toBe(Number(first.number) + 1);
    else expect(billyouCalls.filter(c => c.startsWith('POST') && c.endsWith('/invoices'))).toHaveLength(2);
  });
});

/** With e-Factura on, Billyou sends the invoice it numbered, and the queue follows what ANAF says through it. */
describe('a payment invoiced by Billyou, e-Factura on', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  const dir = mkdtempSync(path.join(tmpdir(), 'spine-providers-efactura-'));
  const saved: Record<string, string | undefined> = {};
  const ENV = { ...BASE, SPINE_INVOICING_PROVIDER: 'billyou', BILLYOU_API_KEY: 'bk_providers_not_real', BILLYOU_SERIES_ID: 'series_1', SPINE_EFACTURA: 'on' };
  const sent: MailMessage[] = [];
  const calls: string[] = [];
  let submission: { status: string; error?: unknown } | null = null;
  beforeAll(async () => {
    process.env.DATA_DIR = dir;
    for (const k of Object.keys(ENV)) saved[k] = process.env[k];
    Object.assign(process.env, ENV);
    app = await buildTestApp({ accounts: { registration: 'approval' } });
    expect(await changeSeller(getAccountsStore(), SELLER, '2026-01-01T00:00:00.000Z')).toBeNull();
    expect(await changeVat(getAccountsStore(), { registered: false }, '2026-01-01T00:00:00.000Z')).toBeNull();
  });
  afterAll(async () => {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });
  beforeEach(() => { sent.length = 0; calls.length = 0; submission = null; resetMailer({ enabled: true, async send(m) { sent.push(m); } }); });
  afterEach(() => { vi.unstubAllGlobals(); forgetRates(); resetMailer(null); });

  function services(userId: string, session: string, country = 'RO') {
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: { method?: string } = {}) => {
      const json = (j: unknown, status = 200) => new Response(JSON.stringify(j), { status });
      if (url.startsWith('https://api.stripe.com/v1/checkout/sessions?payment_intent=')) return json({ data: [{ id: session }] });
      if (url.startsWith('https://api.stripe.com/v1/invoice_payments')) return json({ data: [] });
      if (url.includes('/line_items')) return json({ data: [{ price: { id: 'pri_year' } }] });
      if (url.startsWith(`https://api.stripe.com/v1/checkout/sessions/${session}`)) {
        return json({ id: session, currency: 'eur', created: 1_794_000_000, client_reference_id: userId, customer_details: { name: 'Ion Popescu', email: 'ion@spine.test', address: { country, city: 'Cluj-Napoca', state: 'CJ', line1: 'Str. Mare 5' } }, line_items: { data: [{ description: 'Spine Premium', amount_total: 4900, quantity: 1 }] } });
      }
      if (url.startsWith('https://curs.bnr.ro')) return new Response('<DataSet><Body><Cube date="2026-01-01"><Rate currency="EUR">4.9772</Rate></Cube></Body></DataSet>');
      calls.push(`${init.method ?? 'GET'} ${url.replace('https://app.billyou.ro/api', '')}`);
      if (url.includes('/clients?search')) return json({ success: true, data: [] });
      if (url.endsWith('/clients')) return json({ success: true, data: { _id: 'c_1' } });
      if (url.endsWith('/invoices')) return json({ success: true, data: { invoiceId: 'i_1', serialNumber: 'BLU-00009', isDraft: false } });
      if (url.endsWith('/payments')) return json({ success: true, data: { data: [], paymentStatus: 'paid' } });
      if (url.includes('/efactura/submissions/i_1')) {
        if ((init.method ?? 'GET') === 'GET') return submission ? json({ success: true, data: submission }) : json({ success: false }, 404);
        return json({ success: true, data: submission });
      }
      if (url.endsWith('/efactura/submissions')) { submission = { status: 'validated' }; return json({ success: true, data: submission }); }
      return json({ success: false }, 404);
    }));
  }
  const deliver = async (session: string, userId: string) => {
    const raw = JSON.stringify({ id: `evt_${session}`, type: 'checkout.session.completed', created: 1_794_000_000, data: { object: { id: session, mode: 'subscription', payment_status: 'paid', amount_total: 4900, client_reference_id: userId, customer: `cus_${session}`, subscription: `sub_${session}` } } });
    return app.inject({ method: 'POST', url: '/api/billing/webhook', headers: { 'content-type': 'application/json', 'stripe-signature': sign(raw) }, payload: raw });
  };

  it('numbers the invoice at Billyou, makes Spine’s document with that number, has Billyou send it to e-Factura, and tells the buyer in Spine’s mail', async () => {
    const user = await createTestUser('providers-efactura-a@spine.test');
    services(user.id, 'cs_e1');
    expect((await deliver('cs_e1', user.id)).statusCode).toBe(200);
    expect(await getAccountsStore().billing.invoice('cs_e1')).toMatchObject({ state: 'done', issuer_ref: 'i_1', series: 'BLU', number: '00009' });
    expect(JSON.parse((await getAccountsStore().billing.invoiceDocument('cs_e1'))!)).toMatchObject({ id: 'BLU-00009', buyer: { name: 'Ion Popescu', country: 'RO' } });
    // The order: the invoice is made, then sent; Billyou is asked not to mail it (Spine's mail goes).
    const made = calls.findIndex(c => c === 'POST /invoices');
    const submitted = calls.findIndex(c => c === 'POST /invoices/i_1/efactura/submissions');
    expect(made).toBeGreaterThan(-1);
    expect(submitted).toBeGreaterThan(made);
    expect(calls.some(c => c.includes('/send'))).toBe(false);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toContain('BLU-00009');
  });

  it('keeps asking while ANAF is deciding and stops for the operator where it refuses', async () => {
    const user = await createTestUser('providers-efactura-b@spine.test');
    submission = { status: 'processing' };
    services(user.id, 'cs_e2');
    await deliver('cs_e2', user.id);
    expect(await getAccountsStore().billing.invoice('cs_e2')).toMatchObject({ state: 'issued', number: '00009' });
    const refused = await createTestUser('providers-efactura-c@spine.test');
    submission = { status: 'rejected', error: { message: 'the buyer’s tax number is wrong' } };
    services(refused.id, 'cs_e3');
    await deliver('cs_e3', refused.id);
    expect(await getAccountsStore().billing.invoice('cs_e3')).toMatchObject({ state: 'failed' });
  });
});
