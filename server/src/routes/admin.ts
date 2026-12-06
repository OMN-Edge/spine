import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { getAccountsStore } from 'spine-core/store/index.js';
import { requireAuth, requireRecentAuth } from 'spine-core/routes/middleware.js';
import { logger } from 'spine-core/logger.js';
import { adminEmails } from '../config.js';
import { may, needs, needsOneOf, requestJobs, holdsAJob } from '../staff/jobs.js';
import { staffRoutes } from './staff.js';
import { supportRoutes } from './support.js';
import { SETTING_JOB } from '../operator-settings.js';
import { approvedMail, deleteAccount, signInLink } from '../identity/index.js';
import { getMailer, sendQuietly } from '../mail/index.js';
import { claimWelcome } from '../lifecycle.js';
import { dashboardOf, type Dashboard } from '../dashboard.js';
import { checklistOf, forgetChecks } from '../admin-checklist.js';
import { changeSetting, operatorSettings } from '../operator-settings.js';
import { changeFairUse, fairUseSections } from '../plans/fair-use-admin.js';
import { syncFairUse } from '../plans/fair-use.js';
import { pageInfo, pagingOf } from './paging.js';
import { anafFromSettings, retryInvoice, settleInvoice } from '../billing/invoicing/queue.js';
import { ANAF_STATES, archivedPdf, archivedSigned, invoiceArchive } from '../billing/invoicing/archive.js';
import { loadBillingConfig } from '../billing/config.js';
import { billingProvider } from '../billing/provider.js';
import { withdrawalAcceptedMail } from '../billing/withdrawal-mail.js';
import { euSalesTotals } from 'billing-service/domain/threshold.js';
import { usedSince } from '../usage-report.js';
import { suggestedRefund } from 'billing-service/domain/withdrawal-share.js';
import { adminCatalogRoutes } from './admin-catalog.js';
import { adminAiRoutes } from './admin-ai.js';
import { adminCodesRoutes } from './admin-codes.js';
import { changeSeller, sellerOf } from '../billing/invoicing/seller.js';
import { invoicingSettings, type InvoicingConfig } from '../billing/invoicing/config.js';
import { buildJournal, periodBounds } from '../billing/invoicing/journal.js';
import { changeVat, vatChosen, vatOf } from '../billing/invoicing/vat.js';
import { invoiceBrand } from '../billing/invoicing/brand.js';
import { EU_VAT_RATES, journalCsv, renderJournalPdf } from 'billing-service/plugins/tax/anaf/index.js';
import { reasonOf } from '../failure.js';
import { recipientOf } from '../mail/i18n.js';
import { utcDay } from '../plans/window.js';

/**
 * The operator's side, by job (SECURITY.md M-57; `staff/jobs.ts`): every route names the job it belongs to and whether it looks or changes, and the
 * server checks it on every request against the signed-in account (never a value the request carries). The administrator is `SPINE_ADMIN_EMAILS`;
 * the other jobs are given on the People page (`routes/staff.ts`). The CLI (`approve-user`) needs none of this. A waiting account holds no records, so
 * refusing one deletes the account and nothing else.
 */
export interface AdminRouteOptions {
  /** The administrators; defaults to `SPINE_ADMIN_EMAILS`, read at each request. Tests give their own. */
  admins?: () => Set<string>;
  /** Whether a job needs two-step sign-in (D17): always in a deployment; a test of something else may leave it out. */
  secondStep?: boolean;
}

/** The invoicing settings as the admin pages read them: settings that cannot be read are invoicing off here (the checklist says why). */
const invoicingNow = (): InvoicingConfig => { try { return invoicingSettings().invoicing; } catch { return { enabled: false }; } };
/** Who numbers the invoices, or null where nobody does. */
const invoicingIssuer = (): 'spine' | 'billyou' | null => { const config = invoicingNow(); return config.enabled ? config.issuer : null; };

export async function adminRoutes(app: FastifyInstance, opts: AdminRouteOptions = {}) {
  const admins = opts.admins ?? (() => adminEmails());
  const doors = { admins, secondStep: opts.secondStep ?? true };
  const onlyAdmins = needs(doors, 'service');
  const door = (job: Parameters<typeof needs>[1], level: Parameters<typeof needs>[2] = 'look') => needs(doors, job, level);
  const canChange = async (req: FastifyRequest, job: Parameters<typeof needs>[1]) => may(await requestJobs(req, doors), job, 'change');

  // What the signed-in account may do on the operator's side, so the account page offers a way there to those who hold a job, and the side shows each person their own jobs.
  app.get('/api/admin/role', { preHandler: [requireAuth] }, async (req, reply) => {
    const jobs = await requestJobs(req, doors);
    return reply.header('Cache-Control', 'no-store').send({ role: jobs.admin ? 'admin' : holdsAJob(jobs) ? 'staff' : null, jobs });
  });

  await staffRoutes(app, doors);
  await supportRoutes(app, doors);

  // The numbers the operator and the marketing role look at: counts and the plans accounts are on, never a person (`dashboard.ts`). Worked out at most once a minute.
  let memo: { at: number; value: Dashboard } | null = null;
  // The numbers walk every account, so a second request while they are being worked out waits for the same answer instead of starting another walk.
  let working: Promise<Dashboard> | null = null;
  const numbers = async (): Promise<Dashboard> => {
    if (!memo || Date.now() - memo.at > 60_000) {
      working ??= dashboardOf(getAccountsStore()).finally(() => { working = null; });
      memo = { at: Date.now(), value: await working };
    }
    return memo.value;
  };
  app.get('/api/admin/dashboard', { preHandler: [requireAuth, door('marketing')] }, async (_req, reply) => reply.header('Cache-Control', 'no-store').send(await numbers()));

  // The checklist (`admin-checklist.ts`): the setup steps left and what needs someone now, as ids and numbers, which Today shows each person under their jobs. Anyone with a job sees it; the pages it leads to say who may act.
  const anyJob = needsOneOf(doors, [['support', 'look'], ['billing', 'look'], ['marketing', 'look']]);
  app.get('/api/admin/checklist', { preHandler: [requireAuth, anyJob] }, async (req, reply) => {
    return reply.header('Cache-Control', 'no-store').send({ ...(await checklistOf(getAccountsStore(), numbers)), can_act: (await requestJobs(req, doors)).admin });
  });

  // The invoices the operator owes (docs/billing.md): how many are in each state, the ones that stopped and why, and the EU consumer sales against the yearly threshold. A
  // reference and the service's own words, never a buyer. The operator mends one (retry, or settle by hand) with a recently typed password.
  app.get<{ Querystring: { page?: string; limit?: string } }>('/api/admin/invoices', { preHandler: [requireAuth, door('billing')] }, async (req, reply) => {
    const store = getAccountsStore();
    const paging = pagingOf(req.query);
    const [counts, stopped, eu] = await Promise.all([store.billing.invoiceCounts(), store.billing.invoicesStopped(paging.limit, paging.offset), euSalesTotals(store)]);
    return reply.header('Cache-Control', 'no-store').send({
      counts, ...pageInfo(paging, counts.failed + counts.check),
      stopped: stopped.map(r => ({ ref: r.ref, state: r.state, attempts: r.attempts, reason: r.last_error, invoice: r.series ? `${r.series}-${r.number}` : null, at: r.updated_at, can_retry: r.state !== 'issued' && !(r.ref.startsWith('storno:') && !r.issuer_ref) })),
      eu: { year: eu.year, this_year: eu.thisYear / 100, last_year: eu.lastYear / 100, limit: eu.limit / 100 },
    });
  });
  app.post<{ Body: { ref?: unknown; action?: unknown } }>('/api/admin/invoices', { preHandler: [requireAuth, door('billing', 'change'), requireRecentAuth] }, async (req, reply) => {
    const { ref, action } = req.body ?? {};
    if (typeof ref !== 'string' || ref.length === 0 || ref.length > 200 || (action !== 'retry' && action !== 'settle')) return reply.status(400).send({ error: 'ref and an action, retry or settle, are needed' });
    const done = await (action === 'retry' ? retryInvoice(ref) : settleInvoice(ref));
    return done.ok ? reply.send({ ok: true }) : reply.status(409).send({ error: done.error });
  });

  // Every invoice and credit note that has a number, with its buyer, and each one's PDF as the buyer has it (`billing/invoicing/archive.ts`).
  // What is looked for is in the body, since it may be a buyer's name: an address is in request logs (S-140).
  app.post<{ Body: { page?: unknown; limit?: unknown; search?: unknown; month?: unknown; anaf?: unknown } | undefined }>('/api/admin/invoices/find', { preHandler: [requireAuth, door('billing')] }, async (req, reply) => {
    const paging = pagingOf(req.body);
    const { search, month, anaf } = req.body ?? {};
    const { total, months, rows } = await invoiceArchive({
      search: typeof search === 'string' ? search.slice(0, 100) : undefined, month: typeof month === 'string' && /^\d{4}-\d{2}$/.test(month) ? month : undefined,
      anaf: (ANAF_STATES as readonly unknown[]).includes(anaf) ? (anaf as string) : undefined,
    }, paging.limit, paging.offset);
    return reply.header('Cache-Control', 'no-store').send({ ...pageInfo(paging, total), months, invoices: rows });
  });
  app.get<{ Params: { id: string } }>('/api/admin/invoices/archive/:id/pdf', { preHandler: [requireAuth, door('billing')], config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req, reply) => {
    const made = await archivedPdf(req.params.id);
    if (!made) return reply.status(404).send({ error: 'no copy of this invoice was kept' });
    return reply.header('Cache-Control', 'private, no-store').header('Content-Type', 'application/pdf').header('Content-Disposition', `inline; filename="${made.number.replace(/[^A-Za-z0-9_.-]/g, '_')}.pdf"`).send(made.pdf);
  });
  // ANAF's signed answer (the e-Factura original with ANAF's signature), which ANAF keeps for 60 days and Spine for as long as the invoice.
  app.get<{ Params: { id: string } }>('/api/admin/invoices/archive/:id/anaf.zip', { preHandler: [requireAuth, door('billing')], config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req, reply) => {
    const kept = await archivedSigned(req.params.id);
    if (!kept) return reply.status(404).send({ error: 'ANAF has not given a signed copy of this document' });
    return reply.header('Cache-Control', 'private, no-store').header('Content-Type', 'application/zip').header('Content-Disposition', `attachment; filename="${kept.number.replace(/[^A-Za-z0-9_.-]/g, '_')}-ANAF.zip"`).send(kept.zip);
  });

  // Spine's own link to ANAF's e-Factura (`SPINE_INVOICING_PROVIDER=spine` with `SPINE_EFACTURA=on`, docs/efactura.md): whether the operator has authorised it, and until when.
  // The operator starts the authorisation here and finishes it in a browser that holds the certificate; ANAF sends the browser back to the callback, which has no session to rely on (the
  // cookie is SameSite=strict and the redirect comes from another site), so what it checks is the one-time `state` that only a recently typed password could have asked for.
  app.get('/api/admin/efactura', { preHandler: [requireAuth, door('billing')] }, async (_req, reply) => {
    const efactura = anafFromSettings();
    if (!efactura) return reply.header('Cache-Control', 'no-store').send({ enabled: false });
    const status = await efactura.link.status();
    const { series, mode, redirectUri } = efactura.config;
    const seller = await sellerOf(getAccountsStore());
    return reply.header('Cache-Control', 'no-store').send({
      enabled: true, mode, series, redirect_uri: redirectUri, seller: seller ? { name: seller.name, cif: seller.cif } : null, ...status,
    });
  });
  // An invoice as the Ministry's own converter draws it from the XML ANAF takes, for the operator to compare with Spine's (`GET /api/billing/invoice-pdf/:id` is the buyer's). The service is public; it needs nothing from ANAF.
  app.get<{ Params: { id: string } }>('/api/admin/efactura/:id/anaf-pdf', { preHandler: [requireAuth, door('billing')], config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    const efactura = anafFromSettings();
    if (!efactura) return reply.status(404).send({ error: 'e-Factura is not on here' });
    try {
      return reply.header('Cache-Control', 'private, no-store').header('Content-Type', 'application/pdf').header('Content-Disposition', 'inline; filename="anaf-view.pdf"').send(await efactura.issuer.pdfByAnaf(req.params.id));
    } catch (err) {
      return reply.status(502).send({ error: err instanceof Error ? err.message : 'the Ministry’s converter did not answer' });
    }
  });
  app.post('/api/admin/efactura/authorise', { preHandler: [requireAuth, door('billing', 'change'), requireRecentAuth] }, async (_req, reply) => {
    const efactura = anafFromSettings();
    if (!efactura) return reply.status(404).send({ error: 'e-Factura is not on here' });
    return reply.header('Cache-Control', 'no-store').send({ url: await efactura.link.authorisationUrl() });
  });
  // ANAF's test service for the token: whether the authorisation is accepted, with nothing sent to e-Factura. An administrator's, since it uses the operator's token.
  app.post('/api/admin/efactura/test', { preHandler: [requireAuth, door('billing', 'change')], config: { rateLimit: { max: 6, timeWindow: '1 minute' } } }, async (_req, reply) => {
    const efactura = anafFromSettings();
    if (!efactura) return reply.status(404).send({ error: 'e-Factura is not on here' });
    return reply.header('Cache-Control', 'no-store').send(await efactura.link.hello());
  });
  app.get<{ Querystring: { code?: string; state?: string; error?: string } }>('/api/admin/efactura/callback', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { code, state } = req.query;
    const back = (outcome: 'ok' | 'error') => reply.header('Cache-Control', 'no-store').redirect(`/admin/billing/company?efactura=${outcome}`);
    const efactura = anafFromSettings();
    if (!efactura || typeof code !== 'string' || typeof state !== 'string' || code.length > 2000 || state.length > 200) return back('error');
    try {
      await efactura.link.complete(code, state);
      return back('ok');
    } catch (err) {
      logger.warn('the ANAF authorisation was not completed', { reason: reasonOf(err) });
      return back('error');
    }
  });

  // What is sold and for how much (`billing/products.ts`): the catalog an administrator edits and sends to the payment provider.
  await adminCatalogRoutes(app, door('billing'), door('billing', 'change'));
  await adminAiRoutes(app, onlyAdmins);
  // Seen by whoever holds the marketing job; made and turned off by an administrator only: a code can take a plan's whole price.
  await adminCodesRoutes(app, door('marketing'), onlyAdmins);

  // Buyers' requests to withdraw from a purchase. A withdrawal within the fourteen days is carried out, not refused (`docs/legal/refunds.md`): the operator pays back the days not
  // yet run (the suggestion), or more, and the plan ends. The refund then reaches `charge.refunded`, which has the invoice reversed. The buyer is told.
  app.get<{ Querystring: { page?: string; limit?: string } }>('/api/admin/withdrawals', { preHandler: [requireAuth, door('billing')] }, async (req, reply) => {
    const store = getAccountsStore();
    const paging = pagingOf(req.query);
    const [open, total] = await Promise.all([store.billing.withdrawals('requested', paging.limit, paging.offset), store.billing.withdrawalCount('requested')]);
    const config = loadBillingConfig();
    const rows = await Promise.all(open.map(async w => {
      const [user, sub, earliest] = await Promise.all([store.users.findById(w.user_id), store.billing.get(w.user_id), store.billing.firstPaymentAt(w.user_id)]);
      // The purchase is this subscription's (a later plan is its own purchase); one from before its day was kept is counted from the account's first payment.
      const first = sub?.started_at ?? earliest;
      // What was used since the purchase and how many times the account has been paid back before: for the operator to see a pattern; neither changes what is paid back.
      const used = first ? await usedSince(store, w.user_id, new Date(first)) : null;
      // What to pay back, as a suggestion (`packages/billing/src/withdrawal-share.ts`): needs what was paid since the purchase (a change of plan within the days is a
      // second payment of it), which only the provider knows; a provider that cannot say gives none.
      let suggested: (ReturnType<typeof suggestedRefund> & { payments: number }) | null = null;
      if (first && sub?.subscription_id && sub.interval && config.enabled && sub.provider === config.provider) {
        const paid = await billingProvider(config).paidSince(sub.subscription_id, first).catch(() => null);
        if (paid) suggested = { ...suggestedRefund({ paidMinor: paid.amountMinor, currency: paid.currency, interval: sub.interval, paidAt: new Date(first), asked: new Date(w.requested_at) }), payments: paid.payments };
      }
      return {
        id: w.id, email: user?.email ?? null, plan: sub?.plan ?? null, interval: sub?.interval ?? null, requested_at: w.requested_at, first_payment: first, used, suggested,
        earlier_refunds: await store.billing.refundedWithdrawalsOf(w.user_id),
      };
    }));
    return reply.header('Cache-Control', 'no-store').send({ requests: rows, ...pageInfo(paging, total) });
  });
  app.post<{ Body: { id?: unknown; action?: unknown; amount?: unknown } }>('/api/admin/withdrawals', { preHandler: [requireAuth, door('billing', 'change'), requireRecentAuth] }, async (req, reply) => {
    const { id, action, amount } = req.body ?? {};
    if (action === 'decline') return reply.status(400).send({ error: 'a withdrawal within the fourteen days is not declined: pay back what the days not yet run are worth, or more' });
    if (typeof id !== 'string' || action !== 'refund') return reply.status(400).send({ error: 'id and the action refund are needed' });
    if (amount !== undefined && amount !== null && !(typeof amount === 'number' && Number.isFinite(amount) && amount > 0 && amount <= 100_000)) return reply.status(400).send({ error: 'amount must be a positive number' });
    const store = getAccountsStore();
    const request = await store.billing.withdrawal(id);
    if (!request || request.state !== 'requested') return reply.status(409).send({ error: 'there is no open request with this id' });
    const user = await store.users.findById(request.user_id);
    const at = new Date().toISOString();
    const mailer = getMailer();
    const tell = async (message: ReturnType<typeof withdrawalAcceptedMail>) => { await sendQuietly(message, 'a withdrawal mail'); };
    const config = loadBillingConfig();
    const sub = await store.billing.get(request.user_id);
    // The one the request is for: the account may be gone, or have another since (SECURITY.md S-137).
    const subscriptionId = request.subscription_id ?? (config.enabled && sub?.provider === config.provider ? sub.subscription_id : null);
    if (!config.enabled || !subscriptionId) return reply.status(409).send({ error: 'there is no subscription to end and pay back here: refund it at the payment provider' });
    try {
      const since = (sub?.subscription_id === subscriptionId ? sub.started_at : null) ?? await store.billing.firstPaymentAt(request.user_id);
      const paid = await billingProvider(config).withdraw({ subscriptionId, amountMinor: typeof amount === 'number' ? Math.round(amount * 100) : null, key: `withdrawal:${id}`, since });
      await store.billing.decideWithdrawal(id, { state: 'refunded', refundedMinor: paid.refundedMinor, note: null }, at);
      await store.metrics.bump('withdrawal_refunded', at.slice(0, 10));
      if (user) await tell(withdrawalAcceptedMail(recipientOf(user), paid.refundedMinor, paid.currency));
      return reply.send({ ok: true, refunded: paid.refundedMinor / 100, currency: paid.currency });
    } catch (err) {
      logger.warn('a withdrawal could not be paid back', { reason: reasonOf(err) });
      return reply.status(502).send({ error: 'the payment provider could not do it; nothing is marked as decided, so it can be tried again' });
    }
  });

  // The settings the operator's pages change (`operator-settings.ts`), each of a job (`SETTING_JOB`): the targets and the reminders are marketing's, the AI's
  // are the service's. Each person reads those of their jobs and changes those they may change. A change is checked against the setting's bounds and
  // takes effect within half a minute everywhere, the numbers at once.
  const settingsDoor = needsOneOf(doors, [['marketing', 'look'], ['service', 'look']]);
  app.get('/api/admin/settings', { preHandler: [requireAuth, settingsDoor] }, async (req, reply) => {
    const jobs = await requestJobs(req, doors);
    const settings = (await operatorSettings(getAccountsStore())).filter(s => may(jobs, SETTING_JOB(s.key), 'look'));
    return reply.header('Cache-Control', 'no-store').send({ settings: settings.map(({ fallbackOf: _f, ...s }) => ({ ...s, can_edit: may(jobs, SETTING_JOB(s.key), 'change') })), can_edit: settings.some(s => may(jobs, SETTING_JOB(s.key), 'change')) });
  });
  app.put<{ Body: { key?: unknown; value?: unknown } }>('/api/admin/settings', { preHandler: [requireAuth, settingsDoor, requireRecentAuth] }, async (req, reply) => {
    if (typeof req.body?.key === 'string' && !may(await requestJobs(req, doors), SETTING_JOB(req.body.key), 'change')) return reply.status(403).send({ error: 'this setting is another job’s' });
    const problem = await changeSetting(getAccountsStore(), req.body?.key, req.body?.value ?? null, new Date().toISOString());
    if (problem) return reply.status(400).send({ error: problem });
    memo = null;
    logger.info('an operator setting was changed', { event: 'operator_setting', key: req.body?.key, account: req.userId });
    const jobs = await requestJobs(req, doors);
    const settings = (await operatorSettings(getAccountsStore())).filter(s => may(jobs, SETTING_JOB(s.key), 'look'));
    return reply.send({ settings: settings.map(({ fallbackOf: _f, ...s }) => ({ ...s, can_edit: may(jobs, SETTING_JOB(s.key), 'change') })) });
  });

  // Who the invoices are made out by (`billing/invoicing/seller.ts`): read by the marketing role too, changed by an administrator. It is what Spine's own PDF of an invoice a service issued shows.
  app.get('/api/admin/seller', { preHandler: [requireAuth, door('billing')] }, async (req, reply) => {
    const config = invoicingNow();
    const issuer = config.enabled ? config.issuer : null;
    const series = config.enabled && config.issuer === 'spine' ? config.direct.series : null;
    return reply.header('Cache-Control', 'no-store').send({ seller: await sellerOf(getAccountsStore()), issuer, series, can_edit: await canChange(req, 'billing') });
  });
  app.put<{ Body: unknown }>('/api/admin/seller', { preHandler: [requireAuth, door('billing', 'change'), requireRecentAuth] }, async (req, reply) => {
    const problem = await changeSeller(getAccountsStore(), req.body, new Date().toISOString());
    if (problem) return reply.status(400).send({ error: problem });
    logger.info('the seller on invoices was changed', { event: 'invoice_seller', account: req.userId });
    return reply.send({ seller: await sellerOf(getAccountsStore()) });
  });

  // The month's invoices and credit notes in one document for the accountant (`billing/invoicing/journal.ts`): a CSV a spreadsheet opens, or a PDF to print and sign. Billing's, who may
  // look being the accountant: it lists every buyer of the month by name. Nothing is kept of it; it is drawn from the documents each time.
  app.get<{ Querystring: { period?: string; format?: string } }>('/api/admin/invoices/export', { preHandler: [requireAuth, door('billing')], config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    const config = invoicingNow();
    if (!config.enabled) return reply.status(404).send({ error: 'the operator does not issue invoices here' });
    const period = req.query.period ?? '';
    const format = req.query.format ?? 'csv';
    if (format !== 'csv' && format !== 'pdf') return reply.status(400).send({ error: 'the format is csv or pdf' });
    const made = await buildJournal(period);
    if (!made.ok) return reply.status(made.error.startsWith('the period') ? 400 : 409).send({ error: made.error });
    if (periodBounds(period).from > utcDay(new Date())) return reply.status(400).send({ error: 'that period has not begun' });
    logger.info('the period\'s invoices were exported', { event: 'invoice_export', period, format, account: req.userId, rows: made.journal.rows.length });
    const name = `centralizator-facturi-${period}.${format}`;
    reply.header('Cache-Control', 'private, no-store').header('Content-Disposition', `attachment; filename="${name}"`);
    if (format === 'csv') return reply.header('Content-Type', 'text/csv; charset=utf-8').send(journalCsv(made.journal));
    return reply.header('Content-Type', 'application/pdf').send(await renderJournalPdf(made.journal, { brand: invoiceBrand() }));
  });

  // Whether the company is registered for VAT, from which day, and whether it has joined the One Stop Shop (`billing/invoicing/vat.ts`): what decides the VAT on each invoice Spine's own e-Factura link makes.
  // Read by the marketing role too, changed by an administrator who has typed the password lately.
  app.get('/api/admin/vat', { preHandler: [requireAuth, door('billing')] }, async (req, reply) => {
    const issuer = invoicingIssuer();
    const seller = await sellerOf(getAccountsStore());
    return reply.header('Cache-Control', 'no-store').send({ vat: await vatOf(getAccountsStore()), chosen: await vatChosen(getAccountsStore()), issuer, seller_has_vat_id: !!seller?.vatId, romania_rate: EU_VAT_RATES.RO, oss_available: issuer === 'spine', can_edit: await canChange(req, 'billing') });
  });
  app.put<{ Body: unknown }>('/api/admin/vat', { preHandler: [requireAuth, door('billing', 'change'), requireRecentAuth] }, async (req, reply) => {
    const issuer = invoicingIssuer();
    const problem = await changeVat(getAccountsStore(), req.body, new Date().toISOString(), { oss: issuer === 'spine' });
    if (problem) return reply.status(400).send({ error: problem });
    forgetChecks('turnover');
    logger.info('the VAT settings were changed', { event: 'invoice_vat', account: req.userId });
    return reply.send({ vat: await vatOf(getAccountsStore()) });
  });

  // The hidden fair-use ceilings (`plans/fair-use-admin.ts`): an administrator only, for both reading and changing, because they are never shown to anyone
  // else, the marketing role included.
  app.get('/api/admin/fair-use', { preHandler: [requireAuth, onlyAdmins] }, async (_req, reply) => {
    await syncFairUse(getAccountsStore());
    return reply.header('Cache-Control', 'no-store').send({ sections: fairUseSections() });
  });
  app.put<{ Body: { path?: unknown; value?: unknown } }>('/api/admin/fair-use', { preHandler: [requireAuth, onlyAdmins, requireRecentAuth] }, async (req, reply) => {
    const problem = await changeFairUse(getAccountsStore(), req.body?.path, req.body?.value ?? null, new Date().toISOString());
    if (problem) return reply.status(400).send({ error: problem });
    logger.info('a fair-use ceiling was changed', { event: 'fair_use_change', path: req.body?.path, account: req.userId });
    return reply.send({ sections: fairUseSections() });
  });

  // What each account with a subscription has: the plan, who bills it, its state and when it ends or renews. Billing's list.
  app.get<{ Querystring: { page?: string; limit?: string } }>('/api/admin/subscriptions', { preHandler: [requireAuth, door('billing')] }, async (req, reply) => {
    const store = getAccountsStore();
    const paging = pagingOf(req.query);
    const [rows, total] = await Promise.all([store.billing.subscriptions(paging.limit, paging.offset), store.billing.subscriptionCount()]);
    const out = await Promise.all(rows.map(async r => ({
      email: (await store.users.findById(r.user_id))?.email ?? null, plan: r.plan, interval: r.interval, provider: r.provider, status: r.status, founding: r.founding,
      until: r.current_period_end, ends: r.cancel_scheduled,
    })));
    return reply.header('Cache-Control', 'no-store').send({ subscriptions: out, ...pageInfo(paging, total) });
  });

  app.get<{ Querystring: { page?: string; limit?: string } }>('/api/admin/accounts', { preHandler: [requireAuth, door('support')] }, async (req, reply) => {
    const paging = pagingOf(req.query);
    const store = getAccountsStore();
    const [waiting, total] = await Promise.all([store.users.listWaiting(paging.limit, paging.offset), store.users.countWaiting()]);
    return reply.send({ ...pageInfo(paging, total), pending: waiting.map(u => ({ id: u.id, email: u.email, created_at: u.created_at, email_confirmed: !!u.email_verified_at })) });
  });

  app.post<{ Params: { id: string } }>('/api/admin/accounts/:id/approve', { preHandler: [requireAuth, door('support', 'change'), requireRecentAuth] }, async (req, reply) => {
    const store = getAccountsStore();
    const user = await store.users.findById(req.params.id);
    // Approving stands for confirming the address only where no mail can confirm it: with a mailer the person opens their link first. And an address the settings name as an
    // administrator's is approved by an administrator, or whoever holds the support job could ask for an account at one nobody uses and let themselves in (S-138).
    if (user?.approved === 0 && admins().has(user.email.toLowerCase()) && !(await requestJobs(req, doors)).admin) return reply.status(403).send({ error: 'only an administrator can approve this address' });
    if (user?.approved === 0 && !user.email_verified_at && getMailer().enabled) return reply.status(409).send({ error: 'the address is not confirmed yet: the person opens the link in their mail first', code: 'email_not_verified' });
    if (!user || !(await store.users.approve(user.id, new Date().toISOString()))) return reply.status(404).send({ error: 'no such account waiting for approval' });
    logger.info('an account was approved', { by: req.userId, userId: user.id });
    if (getMailer().enabled) void sendQuietly(approvedMail(user, signInLink(), await claimWelcome(store, user.id)), 'the approval mail', { userId: user.id });
    return reply.send({ ok: true });
  });

  app.post<{ Params: { id: string } }>('/api/admin/accounts/:id/refuse', { preHandler: [requireAuth, door('support', 'change'), requireRecentAuth] }, async (req, reply) => {
    const user = await getAccountsStore().users.findById(req.params.id);
    // Only one that is still waiting: an approved account's records are its owner's, and are not the administrator's to remove.
    if (!user || user.approved !== 0) return reply.status(404).send({ error: 'no such account waiting for approval' });
    await deleteAccount(user.id);
    logger.info('an account request was refused', { by: req.userId, userId: user.id });
    return reply.send({ ok: true });
  });
}
