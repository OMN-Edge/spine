import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { getAccountsStore } from 'spine-core/store/index.js';
import { requireAuth, requireRecentAuth } from 'spine-core/routes/middleware.js';
import { logger } from 'spine-core/logger.js';
import { billing } from '../billing/client.js';
import { sendAdminReply } from '../billing/reply.js';
import { usedSince } from '../usage-report.js';
import { pageInfo, pagingOf } from './paging.js';

type Guard = (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
export interface BillingDoors {
  /** Billing's job, to look and to change. */
  look: Guard;
  change: Guard;
  /** The marketing job, which sees the codes; the administrators, who make and end them. */
  marketing: Guard;
  admins: Guard;
  /** Whether the person may change what billing's pages show (the page offers it or not). */
  canChange: (req: FastifyRequest) => Promise<boolean>;
}

/**
 * The operator's billing pages (SECURITY.md M-57: every route names the job it belongs to and whether it looks or changes; the server checks it against the signed-in account). What
 * each shows and does is billing's admin API (`billing().admin`): the answers go to the page as they came, and Spine adds who a customer is and what it used, which billing does not
 * know. A change asks for a recently typed password, and is logged with who made it.
 */
export async function adminBillingRoutes(app: FastifyInstance, doors: BillingDoors) {
  const admin = () => billing().admin;
  const changed = (req: FastifyRequest, event: string, fields: Record<string, unknown> = {}) => logger.info('the operator changed billing', { event, account: req.userId, ...fields });

  // The invoices owed (docs/billing.md): how many are in each state, the ones that stopped and why, and the EU consumer sales against the yearly threshold. A reference and the
  // service's own words, never a buyer. The operator mends one (retry, or settle by hand).
  app.get<{ Querystring: { page?: string; limit?: string } }>('/api/admin/invoices', { preHandler: [requireAuth, doors.look] }, async (req, reply) => {
    const paging = pagingOf(req.query);
    return sendAdminReply(reply, await admin().invoices(paging), { page: paging.page, limit: paging.limit });
  });
  app.post<{ Body: { ref?: unknown; action?: unknown } }>('/api/admin/invoices', { preHandler: [requireAuth, doors.change, requireRecentAuth] }, async (req, reply) => {
    const { ref, action } = req.body ?? {};
    if (typeof ref !== 'string' || ref.length === 0 || ref.length > 200 || (action !== 'retry' && action !== 'settle')) return reply.status(400).send({ error: 'ref and an action, retry or settle, are needed' });
    const done = await admin().invoiceAction(ref, action);
    if (done.status === 200) changed(req, `invoice_${action}`, { ref });
    return sendAdminReply(reply, done);
  });

  // Every invoice and credit note that has a number, with its buyer, and each one's PDF as the buyer has it. What is looked for is in the body, since it may be a buyer's name: an
  // address is in request logs (S-140).
  app.post<{ Body: Record<string, unknown> | undefined }>('/api/admin/invoices/find', { preHandler: [requireAuth, doors.look] }, async (req, reply) => {
    const paging = pagingOf(req.body);
    return sendAdminReply(reply, await admin().findInvoices(req.body ?? {}, paging), { page: paging.page, limit: paging.limit });
  });
  app.get<{ Params: { id: string } }>('/api/admin/invoices/archive/:id/pdf', { preHandler: [requireAuth, doors.look], config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req, reply) =>
    sendAdminReply(reply, await admin().invoiceFile(req.params.id, 'pdf')));
  // The tax authority's signed answer (the original with its signature), which it keeps for 60 days and billing for as long as the invoice.
  app.get<{ Params: { id: string } }>('/api/admin/invoices/archive/:id/anaf.zip', { preHandler: [requireAuth, doors.look], config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req, reply) =>
    sendAdminReply(reply, await admin().invoiceFile(req.params.id, 'signed')));

  // The month's invoices and credit notes in one document for the accountant: it lists every buyer of the month by name, so it is billing's.
  app.get<{ Querystring: { period?: string; format?: string } }>('/api/admin/invoices/export', { preHandler: [requireAuth, doors.look], config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    const made = await admin().journal(req.query.period ?? '', req.query.format ?? 'csv');
    if (made.file) logger.info('the period\'s invoices were exported', { event: 'invoice_export', period: req.query.period, account: req.userId });
    return sendAdminReply(reply, made);
  });

  // The link to the tax authority (docs/efactura.md): whether the operator has authorised it, and until when. The operator starts the authorisation here and finishes it in a browser
  // that holds the certificate; the authority sends the browser back to the callback, which has no session to rely on (the cookie is SameSite=strict and the redirect comes from another
  // site), so what it checks is the one-time `state` that only a recently typed password could have asked for.
  app.get('/api/admin/efactura', { preHandler: [requireAuth, doors.look] }, async (_req, reply) => sendAdminReply(reply, await admin().taxLink('status')));
  // A document as the authority's own converter draws it, for the operator to compare with billing's. The service is public.
  app.get<{ Params: { id: string } }>('/api/admin/efactura/:id/anaf-pdf', { preHandler: [requireAuth, doors.look], config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) =>
    sendAdminReply(reply, await admin().taxLinkView(req.params.id)));
  app.post('/api/admin/efactura/authorise', { preHandler: [requireAuth, doors.change, requireRecentAuth] }, async (_req, reply) => sendAdminReply(reply, await admin().taxLink('authorise')));
  // The authority's test service for the token: whether the authorisation is accepted, with nothing sent.
  app.post('/api/admin/efactura/test', { preHandler: [requireAuth, doors.change], config: { rateLimit: { max: 6, timeWindow: '1 minute' } } }, async (_req, reply) => sendAdminReply(reply, await admin().taxLink('test')));
  app.get<{ Querystring: { code?: string; state?: string; error?: string } }>('/api/admin/efactura/callback', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { code, state } = req.query;
    const ok = typeof code === 'string' && typeof state === 'string' && code.length <= 2000 && state.length <= 200 && await admin().taxLinkComplete(code, state);
    const outcome = ok ? 'ok' : 'error';
    return reply.header('Cache-Control', 'no-store').redirect(`/admin/billing/company?efactura=${outcome}`);
  });

  // What is sold and for how much: the catalog an administrator edits and sends to the payment provider.
  app.get('/api/admin/catalog', { preHandler: [requireAuth, doors.look] }, async (_req, reply) => sendAdminReply(reply, await admin().catalog()));
  app.put<{ Params: { id: string }; Body: unknown }>('/api/admin/catalog/:id', { preHandler: [requireAuth, doors.change, requireRecentAuth] }, async (req, reply) => {
    const done = await admin().catalogProduct(req.params.id, req.body ?? {});
    if (done.status === 200) changed(req, 'catalog_product', { product: req.params.id });
    return sendAdminReply(reply, done);
  });
  app.put<{ Params: { id: string }; Body: unknown }>('/api/admin/catalog/:id/price', { preHandler: [requireAuth, doors.change, requireRecentAuth] }, async (req, reply) => {
    const done = await admin().catalogPrice(req.params.id, req.body ?? {});
    if (done.status === 200) changed(req, 'catalog_price', { product: req.params.id });
    return sendAdminReply(reply, done);
  });
  app.post('/api/admin/catalog/publish', { preHandler: [requireAuth, doors.change, requireRecentAuth], config: { rateLimit: { max: 6, timeWindow: '1 minute' } } }, async (req, reply) => {
    const done = await admin().catalogPublish();
    if (done.status === 200) changed(req, 'catalog_publish');
    return sendAdminReply(reply, done);
  });
  app.post('/api/admin/catalog/check', { preHandler: [requireAuth, doors.change], config: { rateLimit: { max: 6, timeWindow: '1 minute' } } }, async (_req, reply) => sendAdminReply(reply, await admin().catalogCheck()));

  // Discount codes: seen by whoever holds the marketing job; made, turned off and ended by an administrator only: a code can take a plan's whole price.
  app.get('/api/admin/codes', { preHandler: [requireAuth, doors.marketing] }, async (_req, reply) => sendAdminReply(reply, await admin().codes()));
  app.post<{ Body: unknown }>('/api/admin/codes', { preHandler: [requireAuth, doors.admins, requireRecentAuth], config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    const done = await admin().createCode(req.body);
    if (done.status === 201) changed(req, 'code_made');
    return sendAdminReply(reply, done);
  });
  app.post<{ Params: { id: string } }>('/api/admin/codes/:id/end', { preHandler: [requireAuth, doors.admins, requireRecentAuth], config: { rateLimit: { max: 6, timeWindow: '1 minute' } } }, async (req, reply) => {
    const done = await admin().codeEnd(req.params.id);
    if (done.status === 200) changed(req, 'code_end', { id: req.params.id });
    return sendAdminReply(reply, done);
  });
  app.post<{ Params: { id: string } }>('/api/admin/codes/:id/off', { preHandler: [requireAuth, doors.admins, requireRecentAuth] }, async (req, reply) => {
    const done = await admin().codeOff(req.params.id);
    if (done.status === 200) changed(req, 'code_off', { id: req.params.id });
    return sendAdminReply(reply, done);
  });

  // Buyers' requests to withdraw from a purchase. A withdrawal within the fourteen days is carried out, not refused (`docs/legal/refunds.md`): the operator pays back the days not
  // yet run (the suggestion), or more, and the plan ends. The buyer is told (`billing/events.ts`). Spine adds who asked and what the account used since the purchase.
  app.get<{ Querystring: { page?: string; limit?: string } }>('/api/admin/withdrawals', { preHandler: [requireAuth, doors.look] }, async (req, reply) => {
    const store = getAccountsStore();
    const paging = pagingOf(req.query);
    const { total, requests } = await admin().withdrawals(paging);
    const rows = await Promise.all(requests.map(async ({ customer, ...w }) => ({
      ...w, email: (await store.users.findById(customer))?.email ?? null,
      // What was used since the purchase: for the operator to see a pattern; it does not change what is paid back.
      used: w.first_payment ? await usedSince(store, customer, new Date(w.first_payment)) : null,
    })));
    return reply.header('Cache-Control', 'no-store').send({ requests: rows, ...pageInfo(paging, total) });
  });
  app.post<{ Body: { id?: unknown; action?: unknown; amount?: unknown } }>('/api/admin/withdrawals', { preHandler: [requireAuth, doors.change, requireRecentAuth] }, async (req, reply) => {
    const { id, action, amount } = req.body ?? {};
    if (action === 'decline') return reply.status(400).send({ error: 'a withdrawal within the fourteen days is not declined: pay back what the days not yet run are worth, or more' });
    if (typeof id !== 'string' || action !== 'refund') return reply.status(400).send({ error: 'id and the action refund are needed' });
    if (amount !== undefined && amount !== null && !(typeof amount === 'number' && Number.isFinite(amount) && amount > 0 && amount <= 100_000)) return reply.status(400).send({ error: 'amount must be a positive number' });
    const done = await admin().refundWithdrawal(id, typeof amount === 'number' ? amount : null);
    if (done.status === 200) changed(req, 'withdrawal_refunded', { id });
    return sendAdminReply(reply, done);
  });

  // Who the invoices are made out by, and whether the company is registered for VAT: read by billing's job, changed by those who may change it.
  app.get('/api/admin/seller', { preHandler: [requireAuth, doors.look] }, async (req, reply) => sendAdminReply(reply, await admin().seller(), { can_edit: await doors.canChange(req) }));
  app.put<{ Body: unknown }>('/api/admin/seller', { preHandler: [requireAuth, doors.change, requireRecentAuth] }, async (req, reply) => {
    const done = await admin().saveSeller(req.body);
    if (done.status === 200) changed(req, 'invoice_seller');
    return sendAdminReply(reply, done);
  });
  app.get('/api/admin/vat', { preHandler: [requireAuth, doors.look] }, async (req, reply) => sendAdminReply(reply, await admin().vat(), { can_edit: await doors.canChange(req) }));
  app.put<{ Body: unknown }>('/api/admin/vat', { preHandler: [requireAuth, doors.change, requireRecentAuth] }, async (req, reply) => {
    const done = await admin().saveVat(req.body);
    if (done.status === 200) changed(req, 'invoice_vat');
    return sendAdminReply(reply, done);
  });

  // What each account with a subscription has: the plan, who bills it, its state and when it ends or renews. Billing's list, with the account's address.
  app.get<{ Querystring: { page?: string; limit?: string } }>('/api/admin/subscriptions', { preHandler: [requireAuth, doors.look] }, async (req, reply) => {
    const store = getAccountsStore();
    const paging = pagingOf(req.query);
    const { total, subscriptions } = await admin().subscriptions(paging);
    const out = await Promise.all(subscriptions.map(async ({ customer, ...r }) => ({ email: (await store.users.findById(customer))?.email ?? null, ...r })));
    return reply.header('Cache-Control', 'no-store').send({ subscriptions: out, ...pageInfo(paging, total) });
  });
}
