import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { buildTestApp, loginAs } from './helpers/app.js';
import { createTestUser, giveJob, TEST_PASSWORD } from './helpers/seed.js';
import { FAMILY_SALE, PREMIUM_SALE, setSale } from './helpers/catalog.js';
import { readNewCode as readCode } from 'billing-service/domain/codes.js';
import { DISCOUNTABLE } from '../plans/products.js';

const readNewCode = (body: unknown, now: Date) => readCode(body, DISCOUNTABLE, now);

/** The operator's discount codes: what a new one may be, and that they are made, listed with Spine's names for what they are for, and turned off, by an administrator only. */
const NOW = new Date('2026-11-23T10:00:00Z');

describe('a new code', () => {
  const good = { code: 'spring30', percent_off: 30, duration: 'once', products: ['premium', 'family'], first_time_only: true, max_redemptions: 30, expires_on: '2027-03-31' };
  it('is read in capitals, with its last day to its end, and checked field by field', () => {
    expect(readNewCode(good, NOW)).toEqual({ ok: true, code: { code: 'SPRING30', percentOff: 30, duration: 'once', months: null, products: ['premium', 'family'], firstTimeOnly: true, maxRedemptions: 30, expiresAt: '2027-03-31T23:59:59.000Z' } });
    expect(readNewCode({ ...good, duration: 'repeating', months: 6 }, NOW)).toMatchObject({ ok: true, code: { duration: 'repeating', months: 6 } });
    expect(readNewCode({ ...good, max_redemptions: null, expires_on: null, products: [] }, NOW)).toMatchObject({ ok: true, code: { maxRedemptions: null, expiresAt: null, products: [] } });
    for (const [bad, why] of [
      [{ code: 'a b' }, 'letters'], [{ code: 'x' }, 'letters'], [{ percent_off: 0 }, 'percentage'], [{ percent_off: 101 }, 'percentage'], [{ percent_off: 12.345 }, 'percentage'],
      [{ duration: 'weekly' }, 'how long'], [{ duration: 'repeating', months: 0 }, 'months'], [{ duration: 'repeating' }, 'months'], [{ products: ['gold'] }, 'a code is for essential, premium, family, page_topup'],
      [{ max_redemptions: 0 }, 'uses'], [{ max_redemptions: 2.5 }, 'uses'], [{ expires_on: '31/03/2027' }, 'date'], [{ expires_on: '2026-11-01' }, 'passed'],
    ] as const) {
      const read = readNewCode({ ...good, ...bad }, NOW);
      expect(read.ok, JSON.stringify(bad)).toBe(false);
      if (!read.ok) expect(read.error).toContain(why);
    }
  });
});

describe('the codes page', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  const dir = mkdtempSync(path.join(tmpdir(), 'spine-admin-codes-'));
  const ADMIN = 'admin-codes@spine.test';
  const ENV = { SPINE_BILLING: 'on', SPINE_PAYMENT_PROVIDER: 'stripe', STRIPE_SECRET_KEY: 'sk_test_admin_codes', STRIPE_WEBHOOK_SECRET: 'whsec_admin_codes' };
  const saved: Record<string, string | undefined> = {};
  const held: Record<string, unknown>[] = [];
  const asked: Array<{ url: string; form: URLSearchParams }> = [];
  beforeAll(async () => {
    process.env.DATA_DIR = dir;
    for (const k of Object.keys(ENV)) saved[k] = process.env[k];
    Object.assign(process.env, ENV);
    app = await buildTestApp({ admin: { admins: () => new Set([ADMIN]) } });
    await createTestUser(ADMIN);
    await createTestUser('reader-codes@spine.test');
    await setSale({ ...PREMIUM_SALE, ...FAMILY_SALE });
  });
  afterAll(async () => {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });
  afterEach(() => { vi.unstubAllGlobals(); });
  /** Stripe, holding the codes made: a coupon and its promotion code for each, and the prices of Premium and Family with their products. */
  const stripe = () => vi.stubGlobal('fetch', vi.fn(async (url: string, init: { method?: string; body?: string }) => {
    const u = String(url);
    const form = new URLSearchParams(init?.body ?? '');
    asked.push({ url: u, form });
    if (u.includes('/v1/prices/')) return new Response(JSON.stringify({ id: 'pri', unit_amount: 4900, currency: 'eur', product: u.includes('family') ? 'prod_fam' : 'prod_prem', recurring: { interval: 'year' } }));
    if (u.endsWith('/v1/coupons')) return new Response(JSON.stringify({ id: `co_${held.length}` }));
    if (u.endsWith('/v1/promotion_codes') && init?.method === 'POST') {
      const promo = { id: `promo_${held.length}`, code: form.get('code'), active: true, times_redeemed: 0, max_redemptions: Number(form.get('max_redemptions')) || null, restrictions: { first_time_transaction: form.get('restrictions[first_time_transaction]') === 'true' },
        promotion: { type: 'coupon', coupon: { id: form.get('promotion[coupon]'), percent_off: 30, duration: 'once', valid: true, applies_to: { products: [...asked.filter(a => a.url.endsWith('/v1/coupons')).at(-1)!.form.entries()].filter(([k]) => k.startsWith('applies_to')).map(([, v]) => v) } } } };
      held.push(promo);
      return new Response(JSON.stringify(promo));
    }
    if (u.includes('/v1/promotion_codes/') && u.length > 0 && init?.method === 'POST') { const id = u.split('/').pop(); for (const p of held) if (p.id === id) p.active = false; return new Response(JSON.stringify({ id })); }
    if (u.includes('/v1/promotion_codes')) { const typed = new URL(u).searchParams.get('code'); return new Response(JSON.stringify({ data: typed ? held.filter(p => String(p.code).toLowerCase() === typed.toLowerCase()) : held })); }
    return new Response(JSON.stringify({}), { status: 404 });
  }));
  const as = (email: string) => loginAs(app, email, TEST_PASSWORD);
  const make = (cookie: string, body: Record<string, unknown>) => app.inject({ method: 'POST', url: '/api/admin/codes', headers: { cookie }, payload: body });

  it('is for an administrator, not for the role that only reads, nor anyone signed out', async () => {
    stripe();
    expect((await app.inject({ method: 'GET', url: '/api/admin/codes' })).statusCode).toBe(401);
    const reader = await as('reader-codes@spine.test');
    expect((await app.inject({ method: 'GET', url: '/api/admin/codes', headers: { cookie: reader } })).statusCode).toBe(403);
    expect((await make(reader, { code: 'X1' })).statusCode).toBe(403);
  });

  it('lists the codes to the marketing job, which cannot make one or turn one off, even at its change level: a code can take a plan’s whole price', async () => {
    stripe();
    await createTestUser('marketing-codes@spine.test');
    const marketing = await as('marketing-codes@spine.test');
    await giveJob('marketing-codes@spine.test', { marketing: 'change' });
    expect((await app.inject({ method: 'GET', url: '/api/admin/codes', headers: { cookie: marketing } })).statusCode).toBe(200);
    expect((await make(marketing, { code: 'FREE100', percent_off: 100, duration: 'forever', products: ['premium'] })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: '/api/admin/codes/promo_0/off', headers: { cookie: marketing } })).statusCode).toBe(403);
  });

  it('makes a code at Stripe for the plans chosen, as their products, lists it with Spine’s names for them, and refuses a second one of the same words while it is on', async () => {
    stripe();
    const admin = await as(ADMIN);
    const made = await make(admin, { code: 'spring30', percent_off: 30, duration: 'once', products: ['family'], first_time_only: true, max_redemptions: 30, expires_on: '2099-03-31' });
    expect(made.statusCode, made.body).toBe(201);
    expect(made.json().code).toMatchObject({ code: 'SPRING30', products: ['family'], firstTimeOnly: true, maxRedemptions: 30 });
    expect(asked.find(a => a.url.endsWith('/v1/coupons'))!.form.get('applies_to[products][0]')).toBe('prod_fam');
    const listed = (await app.inject({ method: 'GET', url: '/api/admin/codes', headers: { cookie: admin } })).json();
    expect(listed.products).toEqual(['premium', 'family']);
    expect(listed.codes).toMatchObject([{ code: 'SPRING30', products: ['family'], active: true }]);
    expect((await make(admin, { code: 'SPRING30', percent_off: 10, duration: 'once' })).json()).toMatchObject({ code: 'code_exists' });
    expect((await make(admin, { code: 'TOPUP', percent_off: 10, duration: 'once', products: ['page_topup'] })).statusCode).toBe(400); // not on sale here
    expect((await make(admin, { code: 'BAD', percent_off: 200, duration: 'once' })).statusCode).toBe(400);
  });

  it('ends a code that is free for as long as a plan runs for the people using it, once it is off; no other, since its people have paid; an administrator’s alone', async () => {
    const order: string[] = [];
    stripe();
    const answers = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: { method?: string; body?: string }) => {
      const u = String(url);
      if (u.includes('/v1/subscriptions/') && init?.method === 'DELETE') { order.push(u.split('/').pop()!); return new Response('{}'); }
      if (u.includes('/v1/subscriptions')) return new Response(JSON.stringify({ data: [{ id: 'sub_family', discounts: [{ promotion_code: 'promo_free' }] }, { id: 'sub_paying', discounts: [] }], has_more: false }));
      if (u.endsWith('/v1/promotion_codes/promo_free')) order.push('off');
      return answers(url, init as RequestInit);
    }));
    const free = { id: 'promo_free', code: 'FAMILIE', active: true, times_redeemed: 1, max_redemptions: null, restrictions: {}, promotion: { type: 'coupon', coupon: { id: 'co_f', percent_off: 100, duration: 'forever', valid: true } } };
    held.push(free);
    const end = async (id: string, who = ADMIN) => app.inject({ method: 'POST', url: `/api/admin/codes/${id}/end`, headers: { cookie: await as(who) } });
    expect((await end('promo_free', 'reader-codes@spine.test')).statusCode).toBe(403);
    expect((await end(String(held[0]!.id))).statusCode).toBe(409);
    expect((await end('promo_none')).statusCode).toBe(404);
    expect(order).toEqual([]);
    expect((await end('promo_free')).json()).toEqual({ ended: 1 });
    expect(order).toEqual(['off', 'sub_family']);
    held.splice(held.indexOf(free), 1);
  });

  it('turns a code off, never deleting it, after which a code of the same words may be made again', async () => {
    stripe();
    const admin = await as(ADMIN);
    const id = held[0]!.id as string;
    expect((await app.inject({ method: 'POST', url: `/api/admin/codes/${id}/off`, headers: { cookie: admin } })).statusCode).toBe(200);
    expect(asked.some(a => a.url.endsWith(`/v1/promotion_codes/${id}`) && a.form.get('active') === 'false')).toBe(true);
    expect(asked.some(a => a.url.includes('DELETE'))).toBe(false);
    expect((await app.inject({ method: 'GET', url: '/api/admin/codes', headers: { cookie: admin } })).json().codes[0]).toMatchObject({ active: false });
    expect((await make(admin, { code: 'SPRING30', percent_off: 30, duration: 'forever' })).statusCode).toBe(201);
  });
});
