import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { getAccountsStore } from 'spine-core/store/index.js';
import { resetMailer, type Mailer, type MailMessage } from '../mail/index.js';
import { endWithdrawnPlans } from 'billing-service/domain/withdrawal.js';
import { billingContext } from '../billing/client.js';
import { buildTestApp, loginAs } from './helpers/app.js';
import { createTestUser } from './helpers/seed.js';
import { TEST_PASSWORD } from './helpers/seed.js';
import { putSubscription } from './helpers/plans.js';

/** Withdrawing from a purchase (the fourteen days), the buyer's invoice history, and the operator paying it back: a withdrawal within the fourteen days is carried out, never declined. */
const ADMIN = 'admin-withdraw@spine.test';
const ENV = {
  SPINE_BILLING: 'on', SPINE_PAYMENT_PROVIDER: 'stripe', STRIPE_SECRET_KEY: 'sk_test_withdraw', STRIPE_WEBHOOK_SECRET: 'whsec_withdraw',
  SPINE_INVOICING_PROVIDER: 'billyou', SPINE_INVOICING_VAT_PERCENT: '0', SPINE_INVOICING_ZERO_VAT: 'O', BILLYOU_API_KEY: 'bk_withdraw_not_real', BILLYOU_SERIES_ID: 'series_1',
};
const NOW = () => new Date().toISOString();
const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

describe('withdrawing from a purchase', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  let sent: MailMessage[];
  const fakeMailer: Mailer = { get enabled() { return true; }, async send(m) { sent.push(m); } };
  const dir = mkdtempSync(path.join(tmpdir(), 'spine-withdrawal-'));
  const saved: Record<string, string | undefined> = {};
  const store = () => getAccountsStore();
  beforeAll(async () => {
    process.env.DATA_DIR = dir;
    for (const k of Object.keys(ENV)) saved[k] = process.env[k];
    Object.assign(process.env, ENV);
    app = await buildTestApp({ accounts: { registration: 'approval' }, admin: { admins: () => new Set([ADMIN]) } });
    await createTestUser(ADMIN);
  });
  afterAll(async () => {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });
  // Asking to withdraw ends the plan at Stripe: no answer there unless a test gives one.
  beforeEach(() => { sent = []; resetMailer(fakeMailer); stripe({}); });
  afterEach(() => { vi.unstubAllGlobals(); resetMailer(null); });

  /** A buyer with a Stripe subscription whose first payment was `days` ago, and its invoice. */
  async function buyer(name: string, days: number) {
    const user = await createTestUser(`${name}@spine.test`);
    await putSubscription(store(), { user_id: user.id, provider: 'stripe', customer_id: `cus_${name}`, subscription_id: `sub_${name}`, interval: 'month', plan: 'premium', status: 'active', founding: false, current_period_end: new Date(Date.now() + 20 * 86_400_000).toISOString(), cancel_scheduled: false, updated_at: ago(1 / 24), started_at: ago(days) });
    await store().billing.queueInvoice(`cs_${name}`, user.id, ago(days));
    await store().billing.updateInvoice(`cs_${name}`, { state: 'done', issuer_ref: `inv_${name}`, series: 'SPN', number: '00001' }, ago(days));
    return { ...user, cookie: await loginAs(app, user.email, TEST_PASSWORD) };
  }
  const stripe = (answers: Record<string, unknown>) => {
    const calls: Array<{ method: string; url: string; form: URLSearchParams; headers: Record<string, string> }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: { method?: string; body?: string; headers?: Record<string, string> }) => {
      calls.push({ method: init?.method ?? 'GET', url: String(url), form: new URLSearchParams(init?.body ?? ''), headers: init?.headers ?? {} });
      const key = Object.keys(answers).find(k => String(url).includes(k));
      if (!key) return new Response('{}', { status: 404 });
      const a = answers[key] as { status?: number; json: unknown };
      return new Response(JSON.stringify(a.json), { status: a.status ?? 200 });
    }));
    return calls;
  };

  it('is offered within fourteen days of the first payment, with the day it ends, and not after, nor twice', async () => {
    const early = await buyer('wd-early', 3);
    const plan = (await app.inject({ method: 'GET', url: '/api/billing', headers: { cookie: early.cookie } })).json();
    expect(plan.withdrawal).toMatchObject({ allowed: true, requested: false });
    expect(Math.abs(Date.parse(plan.withdrawal.until) - Date.parse(ago(3)) - 14 * 86_400_000)).toBeLessThan(60_000);
    const late = await buyer('wd-late', 15);
    expect((await app.inject({ method: 'GET', url: '/api/billing', headers: { cookie: late.cookie } })).json().withdrawal).toMatchObject({ allowed: false });
    expect((await app.inject({ method: 'POST', url: '/api/billing/withdraw', headers: { cookie: late.cookie }, payload: {} })).statusCode).toBe(409);
  });

  it('counts the fourteen days from the day this plan was bought, not from the account’s first payment ever', async () => {
    // A top-up bought forty days ago, then a plan bought three days ago: the plan has its own fourteen days.
    const user = await createTestUser('wd-second@spine.test');
    await store().billing.queueInvoice('cs_wd-second-topup', user.id, ago(40));
    await putSubscription(store(), { user_id: user.id, provider: 'stripe', customer_id: 'cus_wd-second', subscription_id: 'sub_wd-second-a', interval: 'month', plan: 'premium', status: 'active', founding: false, current_period_end: new Date(Date.now() + 20 * 86_400_000).toISOString(), cancel_scheduled: false, updated_at: ago(3) });
    const cookie = await loginAs(app, user.email, TEST_PASSWORD);
    const first = (await app.inject({ method: 'GET', url: '/api/billing', headers: { cookie } })).json().withdrawal;
    expect(first).toMatchObject({ allowed: true });
    expect(Math.abs(Date.parse(first.until) - Date.parse(ago(3)) - 14 * 86_400_000)).toBeLessThan(60_000);
    // A renewal's message, weeks later in the row's own time, opens no new fourteen days.
    await putSubscription(store(), { ...(await store().billing.get(user.id))!, updated_at: NOW() });
    expect((await store().billing.get(user.id))!.started_at).toBe((first.until as string) && new Date(Date.parse(first.until) - 14 * 86_400_000).toISOString());
    // Another subscription bought later is another purchase.
    await putSubscription(store(), { ...(await store().billing.get(user.id))!, subscription_id: 'sub_wd-second-b', started_at: undefined, updated_at: NOW() });
    expect(Date.parse((await store().billing.get(user.id))!.started_at!)).toBeGreaterThan(Date.now() - 60_000);
  });

  it('sends the confirmation of the request to the buyer, in the buyer’s language, and keeps one request open', async () => {
    const b = await buyer('wd-ask', 2);
    await store().users.setLanguage(b.id, 'ro');
    const res = await app.inject({ method: 'POST', url: '/api/billing/withdraw', headers: { cookie: b.cookie }, payload: {} });
    expect(res.statusCode).toBe(200);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe(b.email);
    expect(sent[0]!.subject).toBe('Cererea ta de retragere');
    // What follows is said, not asked: the plan ends and the money comes back less the days gone.
    expect(sent[0]!.text).toContain('Planul tău se încheie, iar în 14 zile îți rambursăm ce ai plătit, mai puțin zilele care au trecut');
    expect(sent[0]!.text).not.toContain('acceptată');
    expect(await store().billing.openWithdrawalOf(b.id)).toMatchObject({ state: 'requested' });
    const again = await app.inject({ method: 'POST', url: '/api/billing/withdraw', headers: { cookie: b.cookie }, payload: {} });
    expect(again.statusCode).toBe(409);
    expect(again.json()).toMatchObject({ code: 'withdrawal_open' });
    expect((await app.inject({ method: 'GET', url: '/api/billing', headers: { cookie: b.cookie } })).json().withdrawal).toMatchObject({ allowed: false, requested: true });
  });

  it('ends the plan when it is asked for, before anything is paid back, and sells no other until it is', async () => {
    const b = await buyer('wd-ends', 2);
    const canceled = { id: 'sub_wd-ends', status: 'canceled', customer: 'cus_wd-ends', items: { data: [] }, metadata: { user_id: b.id } };
    const calls = stripe({ '/v1/subscriptions/sub_wd-ends': { json: canceled } });
    expect((await app.inject({ method: 'POST', url: '/api/billing/withdraw', headers: { cookie: b.cookie }, remoteAddress: '10.8.0.1', payload: {} })).statusCode).toBe(200);
    expect(calls.map(c => c.method)).toEqual(['DELETE', 'GET']);
    const view = (await app.inject({ method: 'GET', url: '/api/billing', headers: { cookie: b.cookie } })).json();
    expect(view).toMatchObject({ subscription: null, withdrawal: { requested: true } });
    expect(view.plan).not.toBe('premium');
    expect(await store().billing.openWithdrawalOf(b.id)).toMatchObject({ state: 'requested', refunded_minor: null });
    expect((await app.inject({ method: 'POST', url: '/api/billing/checkout', headers: { cookie: b.cookie }, payload: { plan: 'premium', interval: 'year' } })).json().code).toBe('withdrawal_open');
  });

  it('keeps the request when Stripe cannot end the plan, and the hourly work ends it', async () => {
    const b = await buyer('wd-later', 2);
    stripe({ '/v1/subscriptions/sub_wd-later': { status: 500, json: {} } });
    expect((await app.inject({ method: 'POST', url: '/api/billing/withdraw', headers: { cookie: b.cookie }, remoteAddress: '10.8.0.2', payload: {} })).statusCode).toBe(200);
    expect((await store().billing.get(b.id))!.status).toBe('active');
    stripe({ '/v1/subscriptions/sub_wd-later': { json: { id: 'sub_wd-later', status: 'canceled', items: { data: [] }, metadata: { user_id: b.id } } } });
    await endWithdrawnPlans(billingContext());
    expect((await store().billing.get(b.id))!.status).toBe('canceled');
    const calls = stripe({ '/v1/subscriptions/sub_wd-later': { json: {} } });
    await endWithdrawnPlans(billingContext());
    expect(calls.filter(c => c.url.includes('sub_wd-later'))).toEqual([]);
  });

  it('lists the open requests for the operator, who alone decides them', async () => {
    const b = await buyer('wd-list', 1);
    await app.inject({ method: 'POST', url: '/api/billing/withdraw', headers: { cookie: b.cookie }, payload: {} });
    expect((await app.inject({ method: 'GET', url: '/api/admin/withdrawals', headers: { cookie: b.cookie } })).statusCode).toBe(403);
    const admin = await loginAs(app, ADMIN, TEST_PASSWORD);
    // The last payment is read from Stripe to suggest what to pay back: the days not yet run, whatever was used in them.
    stripe({ '/v1/invoices': { json: { data: [{ amount_paid: 1900, currency: 'eur' }] } } });
    const list = (await app.inject({ method: 'GET', url: '/api/admin/withdrawals', headers: { cookie: admin } })).json().requests as Array<{ email: string; plan: string; suggested: { refundMinor: number; keptMinor: number; days: number } }>;
    const row = list.find(r => r.email === b.email)!;
    expect(row).toMatchObject({ plan: 'premium', suggested: { currency: 'EUR', days: expect.any(Number) } });
    expect(row.suggested.keptMinor).toBeGreaterThan(0);
    expect(row.suggested.refundMinor + row.suggested.keptMinor).toBe(1900);
    expect(row.suggested).not.toHaveProperty('basis');
    vi.unstubAllGlobals();
    const id = (await store().billing.openWithdrawalOf(b.id))!.id;
    expect((await app.inject({ method: 'POST', url: '/api/admin/withdrawals', headers: { cookie: b.cookie }, payload: { id, action: 'refund' } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: '/api/admin/withdrawals', headers: { cookie: admin }, payload: { id, action: 'refund', amount: -3 } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: '/api/admin/withdrawals', headers: { cookie: admin }, payload: { id: 'nope', action: 'refund' } })).statusCode).toBe(409);
    // A withdrawal within the fourteen days is carried out, not refused: there is no decline, and the request stays to be paid back.
    expect((await app.inject({ method: 'POST', url: '/api/admin/withdrawals', headers: { cookie: admin }, payload: { id, action: 'decline', note: 'Used.' } })).statusCode).toBe(400);
    expect((await store().billing.withdrawal(id))!.state).toBe('requested');
  });

  it('suggests and pays back every payment since the purchase, a change of plan within the days included, newest first', async () => {
    const b = await buyer('wd-two', 5);
    await app.inject({ method: 'POST', url: '/api/billing/withdraw', headers: { cookie: b.cookie }, payload: {} });
    const admin = await loginAs(app, ADMIN, TEST_PASSWORD);
    const unix = (days: number) => Math.floor((Date.now() - days * 86_400_000) / 1000);
    // The upgrade two days ago and the purchase five days ago; a payment of a month before the purchase is not part of it.
    const invoices = { data: [
      { id: 'in_up', amount_paid: 5780, currency: 'eur', created: unix(2) },
      { id: 'in_first', amount_paid: 3120, currency: 'eur', created: unix(5) },
      { id: 'in_old', amount_paid: 1900, currency: 'eur', created: unix(40) },
    ] };
    stripe({ '/v1/invoices': { json: invoices } });
    const list = (await app.inject({ method: 'GET', url: '/api/admin/withdrawals', headers: { cookie: admin } })).json().requests as Array<{ email: string; suggested: { refundMinor: number; keptMinor: number; payments: number } }>;
    const row = list.find(r => r.email === b.email)!;
    expect(row.suggested.payments).toBe(2);
    expect(row.suggested.refundMinor + row.suggested.keptMinor).toBe(5780 + 3120);
    vi.unstubAllGlobals();
    const calls = stripe({
      '/v1/invoices?': { json: invoices },
      'invoice=in_up': { json: { data: [{ payment: { payment_intent: 'pi_up' } }] } },
      'invoice=in_first': { json: { data: [{ payment: { payment_intent: 'pi_first' } }] } },
      '/v1/subscriptions/sub_wd-two': { json: { id: 'sub_wd-two', status: 'canceled' } },
      '/v1/refunds': { json: { id: 're_x', amount: 0, currency: 'eur' } },
    });
    // The amount comes back as Stripe says; here each refund answers what it was asked for.
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: { method?: string; body?: string; headers?: Record<string, string> }) => {
      const form = new URLSearchParams(init?.body ?? '');
      calls.push({ method: init?.method ?? 'GET', url: String(url), form, headers: init?.headers ?? {} });
      const u = String(url);
      if (u.includes('/v1/refunds')) return new Response(JSON.stringify({ amount: Number(form.get('amount')), currency: 'eur' }));
      if (u.includes('invoice=in_up')) return new Response(JSON.stringify({ data: [{ payment: { payment_intent: 'pi_up' } }] }));
      if (u.includes('invoice=in_first')) return new Response(JSON.stringify({ data: [{ payment: { payment_intent: 'pi_first' } }] }));
      if (u.includes('/v1/invoices')) return new Response(JSON.stringify(invoices));
      return new Response(JSON.stringify({ id: 'sub_wd-two', status: 'canceled' }));
    }));
    const id = (await store().billing.openWithdrawalOf(b.id))!.id;
    const res = await app.inject({ method: 'POST', url: '/api/admin/withdrawals', headers: { cookie: admin }, payload: { id, action: 'refund', amount: 70 } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ refunded: 70, currency: 'EUR' });
    const refunds = calls.filter(c => c.url.includes('/v1/refunds'));
    expect(refunds.map(c => [c.form.get('payment_intent'), c.form.get('amount')])).toEqual([['pi_up', '5780'], ['pi_first', '1220']]);
    expect(refunds.map(c => c.headers['idempotency-key'])).toEqual([`withdrawal:${id}:refund`, `withdrawal:${id}:refund:2`]);
  });

  it('ends the plan and pays the last payment back, in full or in part, when the operator says so, tells the buyer, and has the refund reverse the invoice', async () => {
    const b = await buyer('wd-refund', 4);
    await app.inject({ method: 'POST', url: '/api/billing/withdraw', headers: { cookie: b.cookie }, payload: {} });
    sent.length = 0;
    const calls = stripe({
      '/v1/invoices?': { json: { data: [{ id: 'in_1' }] } },
      '/v1/invoice_payments': { json: { data: [{ payment: { payment_intent: 'pi_1' } }] } },
      '/v1/subscriptions/sub_wd-refund': { json: { id: 'sub_wd-refund', status: 'canceled' } },
      '/v1/refunds': { json: { id: 're_1', amount: 499, currency: 'eur' } },
    });
    const admin = await loginAs(app, ADMIN, TEST_PASSWORD);
    const id = (await store().billing.openWithdrawalOf(b.id))!.id;
    const res = await app.inject({ method: 'POST', url: '/api/admin/withdrawals', headers: { cookie: admin }, payload: { id, action: 'refund' } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ refunded: 4.99, currency: 'EUR' });
    // The plan first, then the money; each made once for the request.
    expect(calls.map(c => `${c.method} ${c.url.replace('https://api.stripe.com', '').split('?')[0]}`)).toEqual(['GET /v1/invoices', 'GET /v1/invoice_payments', 'DELETE /v1/subscriptions/sub_wd-refund', 'POST /v1/refunds']);
    expect(calls[2]!.headers['idempotency-key']).toBe(`withdrawal:${id}:end`);
    expect(calls[3]!.headers['idempotency-key']).toBe(`withdrawal:${id}:refund`);
    expect(calls[3]!.form.get('payment_intent')).toBe('pi_1');
    expect(calls[3]!.form.has('amount')).toBe(false);
    expect(await store().billing.withdrawal(id)).toMatchObject({ state: 'refunded', refunded_minor: 499 });
    const accepted = sent.find(m => m.subject === 'You have withdrawn from your purchase');
    expect(accepted?.to).toBe(b.email);
    expect(accepted?.text).toContain('€4.99');
    // Decided: a second decision is refused.
    expect((await app.inject({ method: 'POST', url: '/api/admin/withdrawals', headers: { cookie: admin }, payload: { id, action: 'refund' } })).statusCode).toBe(409);

    const part = await buyer('wd-part', 5);
    await app.inject({ method: 'POST', url: '/api/billing/withdraw', headers: { cookie: part.cookie }, payload: {} });
    const partCalls = stripe({
      '/v1/invoices?': { json: { data: [{ id: 'in_2' }] } },
      '/v1/invoice_payments': { json: { data: [{ payment: { payment_intent: 'pi_2' } }] } },
      '/v1/subscriptions/sub_wd-part': { status: 404, json: { error: { code: 'resource_missing' } } },
      '/v1/refunds': { json: { id: 're_2', amount: 250, currency: 'eur' } },
    });
    const partId = (await store().billing.openWithdrawalOf(part.id))!.id;
    expect((await app.inject({ method: 'POST', url: '/api/admin/withdrawals', headers: { cookie: admin }, payload: { id: partId, action: 'refund', amount: 2.5 } })).statusCode).toBe(200);
    expect(partCalls[3]!.form.get('amount')).toBe('250');
    expect(await store().billing.withdrawal(partId)).toMatchObject({ state: 'refunded', refunded_minor: 250 });
  });

  it('leaves the request open and says so when the provider cannot do it', async () => {
    const b = await buyer('wd-fail', 2);
    await app.inject({ method: 'POST', url: '/api/billing/withdraw', headers: { cookie: b.cookie }, payload: {} });
    stripe({ '/v1/invoices?': { status: 500, json: {} } });
    const admin = await loginAs(app, ADMIN, TEST_PASSWORD);
    const id = (await store().billing.openWithdrawalOf(b.id))!.id;
    const failed = await app.inject({ method: 'POST', url: '/api/admin/withdrawals', headers: { cookie: admin }, payload: { id, action: 'refund' } });
    expect(failed.statusCode).toBe(502);
    expect((await store().billing.withdrawal(id))!.state).toBe('requested');
  });

  it('is paid back, for the subscription it was asked for, though the account has been deleted since (S-137)', async () => {
    const b = await buyer('wd-gone', 2);
    expect((await app.inject({ method: 'POST', url: '/api/billing/withdraw', headers: { cookie: b.cookie }, payload: {} })).statusCode).toBe(200);
    await putSubscription(store(), { ...(await store().billing.get(b.id))!, cancel_scheduled: true });
    expect((await app.inject({ method: 'POST', url: '/api/account/delete', headers: { cookie: b.cookie }, payload: { confirm: b.email } })).statusCode).toBe(200);
    const calls = stripe({
      '/v1/invoices?': { json: { data: [{ id: 'in_g' }] } }, '/v1/invoice_payments': { json: { data: [{ payment: { payment_intent: 'pi_g' } }] } },
      '/v1/subscriptions/sub_wd-gone': { json: { id: 'sub_wd-gone', status: 'canceled' } }, '/v1/refunds': { json: { id: 're_g', amount: 499, currency: 'eur' } },
    });
    const id = (await store().billing.openWithdrawalOf(b.id))!.id;
    const admin = await loginAs(app, ADMIN, TEST_PASSWORD);
    expect((await app.inject({ method: 'POST', url: '/api/admin/withdrawals', headers: { cookie: admin }, payload: { id, action: 'refund' } })).json()).toMatchObject({ refunded: 4.99 });
    expect(calls.some(c => c.method === 'DELETE' && c.url.includes('sub_wd-gone'))).toBe(true);
    expect(await store().billing.withdrawal(id)).toMatchObject({ state: 'refunded', subscription_id: 'sub_wd-gone' });
  });

  it('charges a failing payment again when the buyer asks, says the day the plan stops, and refuses when nothing is owed', async () => {
    const b = await buyer('retry', 40);
    expect((await app.inject({ method: 'POST', url: '/api/billing/retry', headers: { cookie: b.cookie }, payload: {} })).json()).toMatchObject({ code: 'nothing_owed' });
    const sub = (await store().billing.get(b.id))!;
    const end = new Date(Date.now() - 2 * 86_400_000).toISOString();
    await putSubscription(store(), { ...sub, status: 'past_due', current_period_end: end });
    const view = (await app.inject({ method: 'GET', url: '/api/billing', headers: { cookie: b.cookie } })).json();
    expect(Date.parse(view.subscription.stops_at) - Date.parse(end)).toBe(7 * 86_400_000);
    const calls = stripe({ '/v1/subscriptions/sub_retry': { json: { id: 'sub_retry', latest_invoice: { id: 'in_r', status: 'open' } } }, '/v1/invoices/in_r/pay': { json: { id: 'in_r', status: 'paid' } } });
    const res = await app.inject({ method: 'POST', url: '/api/billing/retry', headers: { cookie: b.cookie }, payload: {} });
    expect(res.json()).toEqual({ status: 'paid' });
    expect(calls.map(c => c.method)).toEqual(['GET', 'POST']);
    // Past the grace, with Stripe still trying: no plan, said as a paused one, and no second plan is sold beside the one that may yet be charged (S-133).
    await putSubscription(store(), { ...sub, status: 'past_due', current_period_end: new Date(Date.now() - 8 * 86_400_000).toISOString() });
    expect((await app.inject({ method: 'GET', url: '/api/billing', headers: { cookie: b.cookie } })).json()).toMatchObject({ paused: true, subscription: null });
    expect((await app.inject({ method: 'POST', url: '/api/billing/checkout', headers: { cookie: b.cookie }, payload: { plan: 'premium', interval: 'year' } })).json().code).toBe('payment_owed');
    // Paused by Stripe after its last retry: the plan gives nothing, the view says it is paused, and the payment can still be made from here.
    await putSubscription(store(), { ...sub, status: 'paused', current_period_end: end });
    const paused = (await app.inject({ method: 'GET', url: '/api/billing', headers: { cookie: b.cookie } })).json();
    // Not the paid plan any more: the account falls back to what it has without one (here a new account's trial).
    expect(paused).toMatchObject({ paused: true, subscription: null });
    expect(paused.plan).not.toBe('premium');
    expect((await app.inject({ method: 'POST', url: '/api/billing/retry', headers: { cookie: b.cookie }, payload: {} })).json()).toEqual({ status: 'paid' });
    vi.unstubAllGlobals();
  });

  it('lists the account’s invoices, and gives the PDF of its own alone', async () => {
    const b = await buyer('wd-inv', 2);
    const list = (await app.inject({ method: 'GET', url: '/api/billing/invoices', headers: { cookie: b.cookie } })).json().invoices as Array<{ ref: string; number: string; credit_note: boolean }>;
    // An invoice with no document kept for it (a service's, made before a seller was saved) is its number and day alone.
    expect(list).toEqual([{ ref: 'cs_wd-inv', number: 'SPN-00001', at: expect.any(String), credit_note: false, what: null, total_minor: null, currency: null }]);
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (String(url).endsWith('/invoices/inv_wd-inv/pdf')
      ? new Response(JSON.stringify({ success: true, data: { downloadUrl: 'https://files.example/a.pdf?sig=1', expiresIn: 600 } }))
      : new Response('{}', { status: 404 }))));
    const pdf = await app.inject({ method: 'POST', url: '/api/billing/invoices/pdf', headers: { cookie: b.cookie }, payload: { ref: 'cs_wd-inv' } });
    expect(pdf.json()).toEqual({ url: 'https://files.example/a.pdf?sig=1' });
    // Another account's reference is the same as none.
    const other = await buyer('wd-inv2', 2);
    expect((await app.inject({ method: 'POST', url: '/api/billing/invoices/pdf', headers: { cookie: other.cookie }, payload: { ref: 'cs_wd-inv' } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: '/api/billing/invoices/pdf', headers: { cookie: b.cookie }, payload: {} })).statusCode).toBe(400);
  });

  it('says what each invoice is for and its total, tax included, from the document kept for it; a credit note’s is below nought', async () => {
    const b = await buyer('wd-sum', 2);
    const doc = { kind: 'invoice', id: 'SPN-00001', issueDate: '2026-11-26', currency: 'EUR', seller: { name: 'Example SRL' }, buyer: { name: 'Eva Test', country: 'RO' }, lines: [{ name: 'Spine Premium', quantity: 1, netMinor: 2622, vatPercent: 19 }, { name: 'Another line', quantity: 1, netMinor: 100, vatPercent: 19 }], zeroVat: { category: 'O', reason: '' }, paid: true };
    await store().billing.keepInvoiceDocument('cs_wd-sum', JSON.stringify(doc), NOW());
    await store().billing.queueInvoice('storno:cs_wd-sum:re_1', b.id, NOW());
    await store().billing.updateInvoice('storno:cs_wd-sum:re_1', { state: 'done', issuer_ref: 'inv_wd-sum-c', series: 'SPN', number: '00002' }, NOW());
    await store().billing.keepInvoiceDocument('storno:cs_wd-sum:re_1', JSON.stringify({ ...doc, kind: 'credit', id: 'SPN-00002', reverses: 'SPN-00001' }), NOW());
    const list = (await app.inject({ method: 'GET', url: '/api/billing/invoices', headers: { cookie: b.cookie } })).json().invoices as Array<{ number: string; what: string; total_minor: number; currency: string }>;
    expect(list.map(i => [i.number, i.what, i.total_minor, i.currency]).sort()).toEqual([['SPN-00001', 'Spine Premium', 3239, 'EUR'], ['SPN-00002', 'Spine Premium', -3239, 'EUR']]);
  });
});
