import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { logger } from 'spine-core/logger.js';
import { requireAuth, requireRecentAuth } from 'spine-core/routes/middleware.js';
import type { DiscountCode } from 'spine-billing/provider.js';
import { loadBillingConfig } from '../billing/config.js';
import { billingProvider } from '../billing/provider.js';
import { CODE_TEXT } from '../billing/codes.js';
import { withCatalog, type Priced } from '../plans/products.js';

/**
 * The discount codes of the operator (`web/src/components/AdminCodes.tsx`), listed to whoever holds the marketing job, made or turned off by an administrator only: made here and kept at the payment provider, which applies them to what it
 * charges (`billing/codes.ts` checks one at checkout). A code is turned off, never deleted, so the payments and invoices that used one still name it. What a code is for is said in
 * Spine's products (Essential, Premium, Family, the top-up), sent as the provider's products of the prices on sale.
 */
const PRODUCTS = ['essential', 'premium', 'family', 'page_topup'] as const;
type Product = (typeof PRODUCTS)[number];

/** The provider's product of each of Spine's products on sale, read from one of its prices. */
async function productIds(config: Priced): Promise<Partial<Record<Product, string>>> {
  if (!config.enabled) return {};
  const provider = billingProvider(config);
  const priceOf: Record<Product, string | null | undefined> = {
    essential: config.essential?.year ?? config.essential?.month, premium: config.prices.year ?? config.prices.month, family: config.family?.year ?? config.family?.month, page_topup: config.addons.pageTopup,
  };
  const out: Partial<Record<Product, string>> = {};
  for (const product of PRODUCTS) {
    const price = priceOf[product];
    if (!price) continue;
    const id = (await provider.readPrice(price)).productId;
    if (id) out[product] = id;
  }
  return out;
}

/** What the administrator sent for a new code, checked; or what is wrong with it. */
export function readNewCode(body: unknown, now = new Date()): { ok: true; code: Omit<DiscountCode, 'id' | 'timesRedeemed' | 'active' | 'productIds'> & { products: Product[] } } | { ok: false; error: string } {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const code = typeof b.code === 'string' ? b.code.trim().toUpperCase() : '';
  if (!CODE_TEXT.test(code)) return { ok: false, error: 'a code is 2 to 40 letters, digits and dashes' };
  const pct = b.percent_off;
  if (typeof pct !== 'number' || !Number.isFinite(pct) || pct <= 0 || pct > 100 || Math.round(pct * 100) !== pct * 100) return { ok: false, error: 'the discount is a percentage from 0.01 to 100' };
  const duration = b.duration;
  if (duration !== 'once' && duration !== 'repeating' && duration !== 'forever') return { ok: false, error: 'for how long is the first payment, a number of months, or as long as the plan runs' };
  const months = duration === 'repeating' ? b.months : null;
  if (duration === 'repeating' && !(typeof months === 'number' && Number.isInteger(months) && months >= 1 && months <= 36)) return { ok: false, error: 'the months are a whole number from 1 to 36' };
  const products = Array.isArray(b.products) ? b.products : [];
  if (products.some(p => !(PRODUCTS as readonly unknown[]).includes(p))) return { ok: false, error: 'a code is for Essential, Premium, Family or the top-up' };
  const max = b.max_redemptions ?? null;
  if (max !== null && !(typeof max === 'number' && Number.isInteger(max) && max >= 1 && max <= 100_000)) return { ok: false, error: 'the number of uses is a whole number from 1, or none for no limit' };
  const until = b.expires_on ?? null;
  let expiresAt: string | null = null;
  if (until !== null) {
    if (typeof until !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(until) || Number.isNaN(Date.parse(`${until}T23:59:59Z`))) return { ok: false, error: 'the last day is a date, YYYY-MM-DD' };
    expiresAt = `${until}T23:59:59.000Z`;
    if (Date.parse(expiresAt) <= now.getTime()) return { ok: false, error: 'the last day has passed' };
  }
  return { ok: true, code: { code, percentOff: pct, duration, months: duration === 'repeating' ? (months as number) : null, products: products as Product[], firstTimeOnly: b.first_time_only === true, maxRedemptions: max as number | null, expiresAt } };
}

export async function adminCodesRoutes(app: FastifyInstance, look: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>, change = look) {
  const enabled = async () => {
    const config = loadBillingConfig();
    if (!config.enabled) return null;
    const priced = await withCatalog(config);
    const provider = billingProvider(config);
    return provider.codes ? { priced, codes: provider.codes } : null;
  };
  const unavailable = { error: 'this instance has no payment provider that holds codes', code: 'no_codes' };

  app.get('/api/admin/codes', { preHandler: [requireAuth, look] }, async (_req, reply) => {
    const on = await enabled();
    if (!on) return reply.status(404).send(unavailable);
    try {
      const [codes, ids] = await Promise.all([on.codes.list(), productIds(on.priced)]);
      // A code is shown with Spine's names for what it is for, where the provider's products are ones Spine sells.
      const named = (c: DiscountCode) => ({ ...c, products: c.productIds ? PRODUCTS.filter(p => ids[p] && c.productIds!.includes(ids[p]!)) : null });
      return reply.header('Cache-Control', 'no-store').send({ codes: codes.map(named), products: PRODUCTS.filter(p => ids[p]) });
    } catch (err) {
      logger.warn('the codes could not be read', { reason: err instanceof Error ? err.message : String(err) });
      return reply.status(502).send({ error: 'the payment provider could not be reached; try again in a moment' });
    }
  });

  app.post<{ Body: unknown }>('/api/admin/codes', { preHandler: [requireAuth, change, requireRecentAuth], config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    const on = await enabled();
    if (!on) return reply.status(404).send(unavailable);
    const read = readNewCode(req.body);
    if (!read.ok) return reply.status(400).send({ error: read.error });
    try {
      if ((await on.codes.find(read.code.code))?.active) return reply.status(409).send({ error: 'a code with these words is on already', code: 'code_exists' });
      const ids = await productIds(on.priced);
      if (read.code.products.some(p => !ids[p])) return reply.status(400).send({ error: 'one of these is not on sale here' });
      const { products, ...rest } = read.code;
      const made = await on.codes.create({ ...rest, productIds: products.length > 0 ? products.map(p => ids[p]!) : null });
      logger.info('a discount code was made', { event: 'code_made', code: made.code, account: req.userId });
      return reply.status(201).send({ code: { ...made, products: products.length > 0 ? products : null } });
    } catch (err) {
      logger.warn('a code could not be made', { reason: err instanceof Error ? err.message : String(err) });
      return reply.status(502).send({ error: 'the payment provider could not make it; try again in a moment' });
    }
  });

  // A code that makes a plan free for as long as it runs is ended for the people using it: their plan stops now and the account goes to the free plan, with its records. Only such a
  // code: anyone else has paid for the period they are in. It is turned off first, so nobody joins meanwhile.
  app.post<{ Params: { id: string } }>('/api/admin/codes/:id/end', { preHandler: [requireAuth, change, requireRecentAuth], config: { rateLimit: { max: 6, timeWindow: '1 minute' } } }, async (req, reply) => {
    const on = await enabled();
    if (!on) return reply.status(404).send(unavailable);
    try {
      const code = (await on.codes.list()).find(c => c.id === req.params.id);
      if (!code) return reply.status(404).send({ error: 'there is no such code' });
      if (code.percentOff !== 100 || code.duration !== 'forever') return reply.status(409).send({ error: 'only a code that makes a plan free for as long as it runs can be ended for the people using it' });
      if (code.active) await on.codes.deactivate(code.id);
      const ended = await on.codes.endFor(code.id);
      logger.info('a free code was ended for the people using it', { event: 'code_end', id: code.id, ended, account: req.userId });
      return reply.send({ ended });
    } catch (err) {
      logger.warn('a code could not be ended for the people using it', { reason: err instanceof Error ? err.message : String(err) });
      return reply.status(502).send({ error: 'the payment provider could not be reached; some plans may have ended: try again in a moment' });
    }
  });

  app.post<{ Params: { id: string } }>('/api/admin/codes/:id/off', { preHandler: [requireAuth, change, requireRecentAuth] }, async (req, reply) => {
    const on = await enabled();
    if (!on) return reply.status(404).send(unavailable);
    if (!/^[A-Za-z0-9_]{3,80}$/.test(req.params.id)) return reply.status(400).send({ error: 'not a code’s id' });
    try {
      await on.codes.deactivate(req.params.id);
      logger.info('a discount code was turned off', { event: 'code_off', id: req.params.id, account: req.userId });
      return reply.send({ ok: true });
    } catch (err) {
      logger.warn('a code could not be turned off', { reason: err instanceof Error ? err.message : String(err) });
      return reply.status(502).send({ error: 'the payment provider could not be reached; try again in a moment' });
    }
  });
}
