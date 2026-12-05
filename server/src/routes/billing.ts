import type { FastifyInstance } from 'fastify';
import { getAccountsStore } from 'spine-core/store/index.js';
import { requireAuth } from 'spine-core/routes/middleware.js';
import { logger } from 'spine-core/logger.js';
import { COUNTS, FOUNDING_LIMIT, PAST_DUE_GRACE_DAYS, isUpgrade, linkKey, meterKey, subscriptionEntitles, trialEnd, type Count, type PaidPlan } from 'spine-core/billing/plans.js';
import { loadBillingConfig } from '../billing/config.js';
import { loadPrices } from '../billing/catalog.js';
import { renewalOf } from '../billing/renewal.js';
import { awaitingWord, confirmSubscription } from '../billing/confirm.js';
import { billingProvider, MANAGE_ACTIONS, type Buyer, type ManageAction } from '../billing/provider.js';
import { applyProviderEvent, awaitsProvider, type Outcome } from 'spine-billing/events.js';
import { plansFor } from '../plans/mapping.js';
import { withCatalog, type Priced } from '../plans/products.js';
import { vaultBytesFor, liveSharesFor } from '../plans/entitlements.js';
import { importGrant, pagesAllowed } from '../plans/carry.js';
import { TOTALS, totalKey } from '../plans/totals.js';
import { standingOf } from '../plans/seat.js';
import { inviteToken, keptBonus, rewardsOnTheWay, MAX_REWARDED, BONUS_PAGES, REWARD_PAGES } from '../plans/invitations.js';
import { billingDetailsSchema } from 'spine-core/billing/billing-details.js';
import { contextFromSettings, efacturaFromSettings, invoiceNewPayment, reverseRefunded } from '../billing/invoicing/queue.js';
import { linkIsValid, signedLink } from 'spine-anaf/index.js';
import { ownPdf, pdfKeyOf } from '../billing/invoicing/own-pdf.js';
import { invoiceSummary } from '../billing/invoicing/summary.js';
import { PDF_PATH } from 'spine-billing/invoicing/efactura.js';
import { alertOperator } from '../billing/invoicing/alert.js';
import { withdrawalReceivedMail } from '../billing/withdrawal-mail.js';
import { endWithdrawnPlan } from '../billing/withdrawal.js';
import { getMailer } from '../mail/index.js';
import { randomUUID } from 'node:crypto';
import { grantOnce, mayBuy, takeBack, topupLeft, type Addon } from '../plans/addons.js';
import { currentOperator } from '../operator.js';
import { recipientLanguage } from '../mail/i18n.js';
import { pageInfo, pagingOf } from './paging.js';
import { CODE_PROBLEMS, checkCode, orderOf, type CodeCheck, type CodeProblem } from '../billing/codes.js';

/** The billing configuration with what the operator's catalog has on sale (`plans/products.ts`): what the pricing page shows and a checkout charges. */
async function pricesConfig(): Promise<Priced | { enabled: false }> {
  const config = loadBillingConfig();
  return config.enabled ? withCatalog(config) : config;
}

const day = (now = new Date()) => now.toISOString().slice(0, 10);

/** Who is buying, for a provider that fills in its form and attaches a purchase to the customer it already has for the account. */
async function buyerOf(userId: string): Promise<Buyer | undefined> {
  const store = getAccountsStore();
  const [user, sub, held] = await Promise.all([store.users.findById(userId), store.billing.get(userId), store.billing.customerOf(userId)]);
  // The customer the account gave its billing details as, else the one a subscription already has (which holds none).
  return user ? { customerId: held ?? sub?.customer_id ?? null, email: user.email, language: user.language, hasDetails: held !== null } : undefined;
}

/** The day a plan whose payment is failing stops giving what it gives, unless the payment goes through first: the grace after the period's end (`subscriptionEntitles`). */
function stopsAt(sub: { status: string; current_period_end: string | null }): string | null {
  if (sub.status !== 'past_due' || !sub.current_period_end) return null;
  return new Date(Date.parse(sub.current_period_end) + PAST_DUE_GRACE_DAYS * 86_400_000).toISOString();
}

/**
 * The day a plan bought on `from` next renews, as the provider counts it: the same day of the next month or year, and the month's last day where it has no such day
 * (bought on 31 January, renewed on 28 or 29 February). Shown before the purchase; after it the provider's own day is shown.
 */
export function renewalDay(from: Date, interval: 'month' | 'year'): string {
  const months = from.getUTCFullYear() * 12 + from.getUTCMonth() + (interval === 'year' ? 12 : 1);
  const year = Math.floor(months / 12), month = months % 12;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(from.getUTCDate(), lastDay))).toISOString().slice(0, 10);
}

/** The days a buyer has to withdraw from a purchase (EU consumer law, for a digital service). */
const WITHDRAWAL_DAYS = 14;

/**
 * Whether the account may ask to withdraw from its purchase: where the operator is the seller (Stripe), with a subscription that runs, no request open already, and within
 * fourteen days of the day this subscription was bought (`started_at`: a later plan has its own fourteen days, a renewal has none); for a subscription from before that day
 * was kept, of the account's first payment, where the invoices record it. The operator decides each request; this only says whether to offer the button.
 */
async function withdrawalOf(userId: string, config: ReturnType<typeof loadBillingConfig>): Promise<{ allowed: boolean; until: string | null; requested: boolean }> {
  const store = getAccountsStore();
  const [sub, open, first] = await Promise.all([store.billing.get(userId), store.billing.openWithdrawalOf(userId), store.billing.firstPaymentAt(userId)]);
  const bought = sub?.started_at ?? first;
  const until = bought ? new Date(Date.parse(bought) + WITHDRAWAL_DAYS * 86_400_000).toISOString() : null;
  const running = config.enabled && sub?.provider === 'stripe' && !!sub.subscription_id && subscriptionEntitles(sub, new Date());
  return { allowed: !!running && !open && (until === null || Date.parse(until) > Date.now()), until, requested: !!open };
}

/** Whether a purchase here needs the billing details first: wherever there are plans. The payment provider's page is not where a buyer is described: the invoice, and the PDF the buyer is given, are made from what the app collected, whichever service issues it. */
function needsDetails(config: ReturnType<typeof loadBillingConfig>): boolean {
  return config.enabled;
}

/**
 * Plans and payment (SECURITY.md **M-45**, `docs/billing.md`). The server holds which plan an account has, never a card: the person pays on
 * the provider's page and the provider tells this server, by a signed message, what became of it. Everything here is off when
 * `SPINE_BILLING` is: the routes answer that there are no plans.
 */
export async function billingRoutes(app: FastifyInstance) {
  // What the pricing page shows, before an account exists: the prices and how many founding places are left.
  app.get('/api/pricing', async (_req, reply) => {
    const config = await pricesConfig();
    if (!config.enabled) return reply.header('Cache-Control', 'no-store').send({ enabled: false });
    const held = await getAccountsStore().billing.foundingHeld();
    // Who sells: the operator, and the page says in whose name (the same name as the footer's company line).
    const seller = { seller: 'operator' as const, seller_name: (await currentOperator())?.name ?? null };
    // `on_sale`: whether the catalog has sent Premium and the founding price; without them no amount is ever shown, and the page says nothing is on sale rather than "try again".
    const onSale = !!(config.prices.year && config.prices.month && config.prices.founding);
    return reply.header('Cache-Control', 'public, max-age=60').send({ enabled: true, on_sale: onSale, prices: onSale ? await loadPrices(config) : null, essential: !!config.essential, family: !!config.family, founding_left: Math.max(0, FOUNDING_LIMIT - held), ...seller });
  });

  // The signed-in account's plan, what it has used and what it can change.
  app.get('/api/billing', { preHandler: requireAuth }, async (req, reply) => {
    const config = await pricesConfig();
    if (!config.enabled) return reply.header('Cache-Control', 'no-store').send({ enabled: false });
    const store = getAccountsStore();
    const user = await store.users.findById(req.userId);
    if (!user) return reply.status(401).send({ error: 'not authenticated' });
    const now = new Date();
    let sub = await store.billing.get(req.userId);
    // A purchase whose subscription message has not come half a minute on: the provider is asked for it, so the plan's renewal is the provider's day (`billing/confirm.ts`).
    if (sub && awaitingWord(config, sub, now.getTime()) === 'purchase' && (await confirmSubscription(config, sub, now.getTime())) === 'applied') sub = await store.billing.get(req.userId);
    // A seat in another's plan has that plan, and its allowances are the plan's, counted in a pool under the account that pays, with each account
    // held to a cap of its own (SECURITY.md M-52).
    const standing = (await standingOf(store, req.userId, now))!;
    const e = standing.entitlements;
    const pooled = standing.seat !== 'none';
    // A count a person sees: what the plan (or the account) has used, and the allowance, or none (null) where only adding is limited and using is not.
    const finite = (n: number) => (Number.isFinite(n) ? n : null);
    const read = async (meter: Count) => {
      const own = await store.usage.aiUsed(req.userId, meterKey(meter, e, now));
      const plan = pooled ? await store.usage.aiUsed(standing.holder, meterKey(meter, e, now, true)) : own;
      // The one-off import is for a yearly plan only (`plans/carry.ts`): a monthly plan shows none.
      const grant = (n: number) => (meter === 'import' ? importGrant(n, standing.subscription?.interval ?? null) : n);
      const cap = e.memberCap ? finite(grant(e.memberCap[meter])) : null;
      // The pages carry from month to month on a paid plan: the allowance is what can be added by the end of this month, and `monthly` what each month adds.
      const carries = meter === 'pages' && e.carryMonths > 1 && e.aiPeriod === 'month';
      const allowance = carries ? await pagesAllowed(store, pooled ? standing.holder : req.userId, e, e.allowance.pages, now, pooled) : finite(grant(e.allowance[meter]));
      const ownCap = carries && e.memberCap ? await pagesAllowed(store, req.userId, e, e.memberCap.pages, now, false) : cap;
      return {
        used: plan,
        allowance,
        ...(carries ? { monthly: e.allowance.pages } : {}),
        ...(ownCap !== null ? { own_used: own, own_cap: ownCap } : {}),
      };
    };
    // What links send, and what the owner's own devices read: the plan's views and bytes of the month (plans/links.ts).
    const linkUse = async (what: 'views' | 'egress') => store.usage.aiUsed(pooled ? standing.holder : req.userId, linkKey(what, now, pooled));
    const totals = Object.fromEntries(await Promise.all(TOTALS.map(async c => [c, await store.usage.aiUsed(req.userId, totalKey(c))] as const)));
    const topup = await topupLeft(store, req.userId);
    const [meters, vault, shares, vaultLimit, sharesLimit, held, pool, linkViews, linkBytes] = await Promise.all([
      Promise.all(COUNTS.map(async m => [m, await read(m)] as const)).then(Object.fromEntries),
      store.vault.usage(req.userId),
      store.shared.usage(req.userId, now.toISOString()),
      vaultBytesFor(req.userId),
      liveSharesFor(req.userId),
      store.billing.foundingHeld(),
      pooled ? store.family.pool(standing.holder, now.toISOString()) : Promise.resolve(null),
      linkUse('views'), linkUse('egress'),
    ]);
    // What the next payment will be, as the provider says it (`billing/renewal.ts`): the page names the sum beside the day. The day is the provider's too: until its
    // subscription message has replaced the end a purchase was given for the meantime (`awaitsProvider`), none is said.
    const renewal = sub && subscriptionEntitles(sub, now) ? await renewalOf(config, sub) : null;
    return reply.header('Cache-Control', 'no-store').send({
      enabled: true,
      plan: e.plan,
      seat: standing.seat,
      trial_ends_at: e.plan === 'trial' ? trialEnd(user) : null,
      subscription: sub && subscriptionEntitles(sub, now)
        ? { status: sub.status, interval: sub.interval, founding: sub.founding, ends_at: sub.cancel_scheduled ? stopsAt(sub) ?? sub.current_period_end : null, renews_at: sub.cancel_scheduled || sub.status === 'past_due' || awaitsProvider(sub) ? null : sub.current_period_end, renews_minor: renewal?.minor ?? null, currency: renewal?.currency ?? null, provider: sub.provider, stops_at: stopsAt(sub) }
        : null,
      can_manage: !!sub?.customer_id && sub.provider === config.provider,
      // A plan paused after its payment failed (by the payment provider after its last try, or here once the grace has passed): nothing is given until it is paid, and paying resumes it.
      paused: !!sub && (sub.status === 'paused' || (sub.status === 'past_due' && !subscriptionEntitles(sub, now))) && sub.provider === config.provider && !!sub.subscription_id,
      // Whether a purchase asks for the billing details first (the operator issues the invoices).
      billing_details: needsDetails(config),
      // Whether to offer withdrawing from the purchase (the fourteen days), and until when.
      withdrawal: await withdrawalOf(req.userId, config),
      // Reading is by the month (the trial's, once); chat and translation are always by the month.
      // What a person sees counted: pages read, questions asked, pages translated, and the archive import. Only adding has an allowance; using is counted.
      ai: { period: e.aiPeriod, reading: meters.pages, chat: meters.messages, translation: meters.translated, import: meters.import },
      // What this account has done in all (never the pool's): pages read for it, questions answered, pages translated.
      totals: totals,
      // Only the free plan limits them: null is no limit, only counted.
      links: { views: { used: linkViews, allowance: finite(e.linkViews) }, bytes: { used: linkBytes, allowance: finite(e.linkBytes) } },
      // On a plan with seats storage and links are the plan's, over all its accounts: what is shown is the plan's, not this account's share of it.
      vault: { used_bytes: pool ? pool.bytes : vault.bytes, limit_bytes: pooled ? Math.min(e.vaultBytes ?? vaultLimit, vaultLimit * standing.entitlements.seats) : vaultLimit },
      // Only the free plan limits how many are live; null is no limit but the instance's.
      shares: { live: pool ? pool.links : shares.bundles, limit: e.liveShares === null ? null : sharesLimit },
      // What is bought once: which of them this account may buy now (and the operator sells), and what is left of it.
      addons: {
        page_topup: { buyable: !!config.addons.pageTopup && mayBuy('page_topup', e.plan), pages_left: topup },
      },
      // The link this account can send: both sides get pages when someone makes an account with it, and it is rewarded for at most `max` of them.
      // `on_the_way`: the day each reward still waiting arrives (a purchase's withdrawal window), never who bought.
      invite: { token: inviteToken(req.userId), pages: BONUS_PAGES, reward_pages: REWARD_PAGES, rewarded: Math.min(MAX_REWARDED, await store.usage.aiUsed(req.userId, 'bonus:rewarded')), max: MAX_REWARDED, on_the_way: await rewardsOnTheWay(store, req.userId) },
      features: { translation: e.translation, chat: e.chat, linking: e.linking, related: e.related, files_export: e.filesExport, approval_mode: e.approvalMode, delegation: e.delegation },
      people: { limit: e.profiles },
      // What the app holds itself to, because the server cannot count into sealed records (`core/src/plan-limits.ts`).
      // While pages of a top-up are left, the plan's limit on pages kept does not stop them being added: they were paid for, and each one added is still counted against the
      // top-up by the relay, which refuses once it is used (the vault's bytes stay limited too). Once it is, the limit holds again; nothing kept is ever taken away.
      limits: await (async () => {
        if (e.keptPages === null) return { pages: null, pages_bonus: 0, topup_left: 0 };
        const [bonus, left] = await Promise.all([keptBonus(store, req.userId), topupLeft(store, req.userId)]);
        return { pages: left > 0 ? null : e.keptPages + bonus, pages_bonus: bonus, topup_left: left };
      })(),
      seats: { limit: e.seats },
      prices: await loadPrices(config),
      essential: !!config.essential,
      family: !!config.family,
      founding_left: Math.max(0, FOUNDING_LIMIT - held),
    });
  });

  // The billing details an invoice needs (where the operator issues invoices): read to fill the form, and kept as the provider's customer, never here.
  // Each read asks the provider with the operator's key, so it is limited like the save: a loop of reads would otherwise spend the operator's own rate at Stripe (S-78).
  app.get('/api/billing/details', { preHandler: requireAuth, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    const config = loadBillingConfig();
    if (!config.enabled) return reply.status(404).send({ error: 'this instance has no plans' });
    if (!needsDetails(config)) return reply.send({ required: false, details: null });
    const customer = await getAccountsStore().billing.customerOf(req.userId);
    try {
      return reply.send({ required: true, details: customer ? await billingProvider(config).readBuyer(customer) : null });
    } catch (err) {
      logger.warn('billing details could not be read', { reason: err instanceof Error ? err.message : String(err) });
      return reply.status(502).send({ error: 'the payment provider could not be reached; try again in a moment' });
    }
  });

  app.put<{ Body: unknown }>('/api/billing/details', { preHandler: requireAuth, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const config = loadBillingConfig();
    if (!config.enabled || !needsDetails(config)) return reply.status(404).send({ error: 'billing details are not asked for here' });
    const parsed = billingDetailsSchema.safeParse(req.body);
    if (!parsed.success) {
      const first = parsed.error.issues[0]!;
      return reply.status(400).send({ error: first.message, field: first.path.join('.') || null });
    }
    const store = getAccountsStore();
    const user = await store.users.findById(req.userId);
    if (!user) return reply.status(404).send({ error: 'not found' });
    try {
      const customerId = await billingProvider(config).saveBuyer({ userId: req.userId, email: user.email, customerId: await store.billing.customerOf(req.userId), details: parsed.data, language: recipientLanguage(user) });
      await store.billing.setCustomer(req.userId, customerId, new Date().toISOString());
      return reply.send({ ok: true });
    } catch (err) {
      logger.warn('billing details could not be saved', { reason: err instanceof Error ? err.message : String(err) });
      return reply.status(502).send({ error: 'the payment provider could not be reached; try again in a moment' });
    }
  });

  // Withdrawing from a purchase (the EU's fourteen days): the buyer asks, the plan ends, and the confirmation is mailed; the operator pays back on the admin page.
  app.post('/api/billing/withdraw', { preHandler: requireAuth, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const config = loadBillingConfig();
    if (!config.enabled) return reply.status(404).send({ error: 'this instance has no plans' });
    const state = await withdrawalOf(req.userId, config);
    if (state.requested) return reply.status(409).send({ error: 'a request is open already', code: 'withdrawal_open' });
    if (!state.allowed) return reply.status(409).send({ error: 'this purchase cannot be withdrawn from here', code: 'withdrawal_not_allowed' });
    const store = getAccountsStore();
    const user = await store.users.findById(req.userId);
    if (!user) return reply.status(404).send({ error: 'not found' });
    const at = new Date().toISOString();
    const request = { id: randomUUID(), user_id: req.userId, subscription_id: (await store.billing.get(req.userId))?.subscription_id ?? null };
    if (!(await store.billing.requestWithdrawal(request.id, req.userId, at, request.subscription_id))) return reply.status(409).send({ error: 'a request is open already', code: 'withdrawal_open' });
    await store.metrics.bump('withdrawal_requested', day());
    const ended = await endWithdrawnPlan(request);
    // The confirmation of the request, on a durable medium, and the operator told: neither says more than that a request was made.
    const mailer = getMailer();
    if (mailer.enabled) await mailer.send(withdrawalReceivedMail({ email: user.email, language: user.language, time_zone: user.time_zone, display_name: user.display_name }, at)).catch(err => logger.warn('the withdrawal confirmation could not be sent', { reason: err instanceof Error ? err.message : String(err) }));
    await alertOperator('a withdrawal request', [`Account ${req.userId} asked to withdraw from its purchase on ${at.slice(0, 10)}.`, ended ? 'The plan has ended.' : 'The plan could not be ended at the payment provider yet; it is tried again every hour.', 'A withdrawal within the fourteen days is not declined: pay back what the days not yet run are worth (or more), within 14 days, on /admin.']);
    return reply.send({ ok: true, requested_at: at });
  });

  // The account's invoices, newest first, with a link to each PDF made when it is asked for (the service's link does not last).
  app.get<{ Querystring: { page?: string; limit?: string } }>('/api/billing/invoices', { preHandler: requireAuth }, async (req, reply) => {
    const config = loadBillingConfig();
    const paging = pagingOf(req.query, 20);
    if (!config.enabled || !needsDetails(config)) return reply.send({ invoices: [], ...pageInfo(paging, 0) });
    const [rows, total] = await Promise.all([getAccountsStore().billing.invoicesMadeOf(req.userId, paging.limit, paging.offset), getAccountsStore().billing.invoicesMadeCountOf(req.userId)]);
    // What each is for and its total, from the document kept for it; neither where none is kept.
    const said = await Promise.all(rows.map(r => invoiceSummary(r)));
    return reply.header('Cache-Control', 'no-store').send({
      ...pageInfo(paging, total),
      invoices: rows.map((r, i) => ({
        ref: r.ref, number: r.series ? `${r.series}-${r.number}` : r.number, at: r.created_at, credit_note: r.ref.startsWith('storno:'),
        what: said[i]?.what ?? null, total_minor: said[i]?.totalMinor ?? null, currency: said[i]?.currency ?? null,
      })),
    });
  });
  app.post<{ Body: { ref?: unknown } }>('/api/billing/invoices/pdf', { preHandler: requireAuth, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    const ref = req.body?.ref;
    if (typeof ref !== 'string' || ref.length === 0 || ref.length > 200) return reply.status(400).send({ error: 'ref is needed' });
    const row = await getAccountsStore().billing.invoice(ref);
    // Only the account's own: a reference of another's is the same as none.
    if (!row || row.user_id !== req.userId || !row.issuer_ref) return reply.status(404).send({ error: 'not found' });
    try {
      const ctx = contextFromSettings();
      if (!ctx) return reply.status(404).send({ error: 'not found' });
      // An invoice a service issued is read in Spine's own PDF where its copy was kept (`billing/invoicing/own-pdf.ts`), the service's where not (made before a seller was saved).
      if (!efacturaFromSettings() && await getAccountsStore().billing.invoiceDocument(ref)) {
        return reply.send({ url: `${PDF_PATH}/${encodeURIComponent(ref)}?t=${signedLink(pdfKeyOf(process.env.SESSION_SECRET ?? ''), ref, new Date())}` });
      }
      // The service that made it holds it, though the settings may name another since.
      const madeBy = !row.issuer || row.issuer === ctx.issuer.id ? ctx.issuer : ctx.issuerNamed?.(row.issuer) ?? null;
      if (!madeBy) return reply.status(404).send({ error: 'not found' });
      return reply.send({ url: await madeBy.pdfUrl({ id: row.issuer_ref }) });
    } catch (err) {
      logger.warn('an invoice PDF could not be fetched', { reason: err instanceof Error ? err.message : String(err) });
      return reply.status(502).send({ error: 'the invoice could not be fetched; try again in a moment' });
    }
  });

  // The PDF of an invoice Spine made itself (`SPINE_INVOICING_PROVIDER=spine`), or of the copy it kept of one a service issued, at a link that the account's own request for it signed and that ends in ten minutes, to that account signed in: the address is in request logs (S-140).
  app.get<{ Params: { id: string }; Querystring: { t?: string } }>(`${PDF_PATH}/:id`, { preHandler: requireAuth, config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
    const efactura = efacturaFromSettings();
    const { id } = req.params;
    const key = efactura?.pdfKey ?? pdfKeyOf(process.env.SESSION_SECRET ?? '');
    if (typeof req.query.t !== 'string' || !linkIsValid(key, id, req.query.t, new Date())) return reply.status(404).send({ error: 'not found' });
    if (!(await getAccountsStore().billing.invoicesOf(req.userId)).some(r => r.ref === id || r.issuer_ref === id)) return reply.status(404).send({ error: 'not found' });
    try {
      const pdf = efactura ? await efactura.issuer.pdf(id) : await ownPdf(id);
      if (!pdf) return reply.status(404).send({ error: 'not found' });
      return reply.header('Cache-Control', 'private, no-store').header('Content-Type', 'application/pdf').header('Content-Disposition', 'inline; filename="invoice.pdf"').send(pdf);
    } catch (err) {
      logger.warn('an invoice PDF could not be made', { reason: err instanceof Error ? err.message : String(err) });
      return reply.status(502).send({ error: 'the invoice could not be made; try again in a moment' });
    }
  });

  // Starts a purchase: a transaction at the provider for the price the account is offered, and where to send the person to pay it.
  /**
   * What a purchase is: the provider's price for a plan and period, or for a thing bought once, with what keeps the account from buying it (a plan it already has, a plan not sold
   * here, a top-up not for its plan). The checkout and its preview ask the same, so the page shows what the checkout will charge.
   */
  const purchaseOf = async (userId: string, body: { interval?: unknown; plan?: unknown; addon?: unknown }) => {
    const config = await pricesConfig();
    if (!config.enabled) return { ok: false, status: 404, body: { error: 'this instance has no plans' } } as const;
    const store = getAccountsStore();
    const now = new Date();
    if (body.addon !== undefined) {
      // The thing bought once, a top-up of pages, for the plans it is meant for; an account with a subscription needs nothing more to buy it.
      if (body.addon !== 'page_topup') return { ok: false, status: 400, body: { error: 'addon must be page_topup' } } as const;
      const addon: Addon = body.addon;
      const price = config.addons.pageTopup;
      if (!price) return { ok: false, status: 400, body: { error: 'this is not sold here', code: 'plan_not_offered' } } as const;
      const standing = await standingOf(store, userId, now);
      if (!standing || !mayBuy(addon, standing.entitlements.plan)) return { ok: false, status: 409, body: { error: 'this is not for the account’s plan', code: 'plan_not_offered' } } as const;
      return { ok: true, config, price, addon, plan: null, interval: null, founding: false } as const;
    }
    const interval = body.interval;
    if (interval !== 'month' && interval !== 'year') return { ok: false, status: 400, body: { error: 'interval must be month or year' } } as const;
    const plan = body.plan === 'family' ? 'family' : body.plan === 'essential' ? 'essential' : 'premium';
    if (plan === 'family' && !config.family) return { ok: false, status: 400, body: { error: 'the family plan is not sold here', code: 'plan_not_offered' } } as const;
    if (plan === 'essential' && !config.essential) return { ok: false, status: 400, body: { error: 'the Essential plan is not sold here', code: 'plan_not_offered' } } as const;
    const sub = await store.billing.get(userId);
    // A late payment may still be taken, though the plan has stopped or was cancelled: no second one is sold beside it, and it is not a plan to change (S-133).
    if (sub?.status === 'past_due') return { ok: false, status: 409, body: { error: 'the last payment did not go through and may still be tried again', code: 'payment_owed' } } as const;
    if (subscriptionEntitles(sub, now)) return { ok: false, status: 409, body: { error: 'this account already has a plan; change it from the billing page', code: 'already_subscribed' } } as const;
    // The withdrawal is paid back first: until then the account's purchase is the one it is for, which the refund is worked out from.
    if (await store.billing.openWithdrawalOf(userId)) return { ok: false, status: 409, body: { error: 'the last purchase is being paid back', code: 'withdrawal_open' } } as const;
    // The founding price goes to the first places on the yearly plan; it is locked for as long as the subscription runs.
    const founding = plan === 'premium' && interval === 'year' && (await store.billing.foundingHeld()) < FOUNDING_LIMIT;
    const price = plan === 'family' ? config.family![interval] : plan === 'essential' ? config.essential![interval] : founding ? config.prices.founding : interval === 'year' ? config.prices.year : config.prices.month;
    if (!price) return { ok: false, status: 400, body: { error: 'this is not sold here', code: 'plan_not_offered' } } as const;
    return { ok: true, config, price, addon: null, plan, interval, founding } as const;
  };

  /** The code typed for a purchase, checked (`billing/codes.ts`): its own words where it cannot be used. Null where none was typed. */
  const codeFor = async (userId: string, typed: unknown, provider: ReturnType<typeof billingProvider>, price: string): Promise<CodeCheck | null> => {
    if (typed === undefined || typed === null || typed === '') return null;
    if (typeof typed !== 'string' || !provider.codes) return { ok: false, problem: 'code_unknown' };
    const [reading, paid] = await Promise.all([provider.readPrice(price), getAccountsStore().billing.firstPaymentAt(userId)]);
    return checkCode(provider.codes, typed.trim(), { productId: reading.productId ?? null, paidBefore: !!paid });
  };
  const problemBody = (problem: CodeProblem) => ({ error: CODE_PROBLEMS[problem], code: problem });

  // What the checkout page shows before the person pays: the price, a code and what it changes, what is paid today and at the next payment, and the billing details held.
  app.get<{ Querystring: { plan?: string; interval?: string; addon?: string; code?: string } }>('/api/billing/checkout', { preHandler: requireAuth, config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
    const purchase = await purchaseOf(req.userId, req.query);
    if (!purchase.ok) return reply.status(purchase.status).send(purchase.body);
    const provider = billingProvider(purchase.config);
    try {
      const [reading, checked, customer] = await Promise.all([provider.readPrice(purchase.price), codeFor(req.userId, req.query.code, provider, purchase.price), getAccountsStore().billing.customerOf(req.userId)]);
      const details = customer ? await provider.readBuyer(customer) : null;
      const code = checked?.ok ? checked.code : null;
      const order = orderOf(Math.round(reading.amount * 100), purchase.interval, code);
      const renewsOn = purchase.interval ? renewalDay(new Date(), purchase.interval) : null;
      return reply.header('Cache-Control', 'no-store').send({
        plan: purchase.plan, interval: purchase.interval, addon: purchase.addon, founding: purchase.founding, currency: reading.currency.toUpperCase(),
        price_minor: order.priceMinor, discount_minor: order.discountMinor, today_minor: order.todayMinor, renews_minor: order.renewsMinor, renews_on: renewsOn,
        code: code ? { code: code.code, percent_off: code.percentOff, duration: code.duration, months: code.months } : null,
        code_problem: checked && !checked.ok ? problemBody(checked.problem) : null,
        details,
      });
    } catch (err) {
      logger.warn('a checkout could not be priced', { reason: err instanceof Error ? err.message : String(err) });
      return reply.status(502).send({ error: 'the payment provider could not be reached; try again in a moment' });
    }
  });

  app.post<{ Body: { interval?: unknown; plan?: unknown; addon?: unknown; code?: unknown } }>('/api/billing/checkout', { preHandler: requireAuth, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const purchase = await purchaseOf(req.userId, req.body ?? {});
    if (!purchase.ok) return reply.status(purchase.status).send(purchase.body);
    const buyer = await buyerOf(req.userId);
    if (needsDetails(purchase.config) && !buyer?.hasDetails) return reply.status(409).send({ error: 'the billing details are needed first', code: 'billing_details_required' });
    const provider = billingProvider(purchase.config);
    try {
      const checked = await codeFor(req.userId, req.body?.code, provider, purchase.price);
      if (checked && !checked.ok) return reply.status(409).send(problemBody(checked.problem));
      const url = await provider.createCheckout(purchase.price, req.userId, purchase.addon ?? undefined, buyer, checked ? { id: checked.code.id, // For every plan, or for the highest: a move to a plan the code does not cover is charged, and needs a card.
        alwaysFree: checked.code.percentOff === 100 && checked.code.duration === 'forever' && (!checked.code.productIds || purchase.plan === 'family') } : undefined);
      await getAccountsStore().metrics.bump(purchase.addon ? `checkout_started_${purchase.addon}` : 'checkout_started', day());
      if (checked) await getAccountsStore().metrics.bump('checkout_with_code', day());
      return reply.send({ url });
    } catch (err) {
      logger.warn('a checkout could not be started', { reason: err instanceof Error ? err.message : String(err) });
      return reply.status(502).send({ error: 'the payment provider could not be reached; try again in a moment' });
    }
  });

  /**
   * A change of plan made now, on the subscription the account pays: to a higher plan on the same interval, or to the yearly price from the monthly
   * (`isUpgrade`), charged at once for what is left of the period, with what was paid for it counted. Only the account that pays changes it; a member of
   * a family plan is told to ask that account. Moving down, or from yearly to monthly, is not offered here (it would pay back; the provider's page does it
   * at renewal). The founding price is a price of Premium's yearly plan: a move to another plan leaves it, and the preview says so.
   */
  const changeOf = async (userId: string, plan: unknown, interval: unknown) => {
    const config = await pricesConfig();
    if (!config.enabled) return { ok: false, error: 404, body: { error: 'this instance has no plans' } } as const;
    if (plan !== 'essential' && plan !== 'premium' && plan !== 'family') return { ok: false, error: 400, body: { error: 'plan must be essential, premium or family' } } as const;
    if (interval !== 'month' && interval !== 'year') return { ok: false, error: 400, body: { error: 'interval must be month or year' } } as const;
    const store = getAccountsStore();
    const now = new Date();
    const standing = await standingOf(store, userId, now);
    if (standing?.seat === 'member') return { ok: false, error: 403, body: { error: 'the account that pays for the plan changes it', code: 'not_the_payer' } } as const;
    const sub = await store.billing.get(userId);
    if (!sub || !subscriptionEntitles(sub, now) || !sub.subscription_id || sub.provider !== config.provider || !sub.interval || sub.cancel_scheduled) {
      return { ok: false, error: 409, body: { error: 'this account has no running subscription to change', code: 'no_subscription' } } as const;
    }
    // Moving up counts what is left of the period as paid, and a withdrawal pays back what was: neither is changed while money is owed, either way (SECURITY.md S-134).
    if (sub.status !== 'active' && sub.status !== 'trialing') return { ok: false, error: 409, body: { error: 'the last payment did not go through: pay it first, then change the plan', code: 'payment_owed' } } as const;
    if (await store.billing.openWithdrawalOf(userId)) return { ok: false, error: 409, body: { error: 'this purchase is being withdrawn from', code: 'withdrawal_open' } } as const;
    const from = sub.plan as PaidPlan;
    if (!isUpgrade(from, sub.interval, plan, interval)) return { ok: false, error: 409, body: { error: 'only a change to a higher plan, or to yearly, is made here', code: 'not_an_upgrade' } } as const;
    const price = plan === 'family' ? config.family?.[interval] : plan === 'essential' ? config.essential?.[interval] : interval === 'year' ? config.prices.year : config.prices.month;
    if (!price) return { ok: false, error: 400, body: { error: 'this is not sold here', code: 'plan_not_offered' } } as const;
    return { ok: true, config, sub: { ...sub, subscription_id: sub.subscription_id }, price, from, founding_lost: sub.founding && !(plan === 'premium' && interval === 'year') } as const;
  };
  /** The moment the change is counted from: the preview's, sent back with the change so it costs what was shown, if it is recent. */
  const CHANGE_WINDOW_S = 15 * 60;
  const CHANGE_CLAIM = 'plan-change';
  const changeAt = (given: unknown, now = Math.floor(Date.now() / 1000)): number | null =>
    typeof given === 'number' && Number.isInteger(given) && given <= now + 5 && now - given <= CHANGE_WINDOW_S ? given : null;

  app.get<{ Querystring: { plan?: string; interval?: string } }>('/api/billing/change', { preHandler: requireAuth, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    const change = await changeOf(req.userId, req.query.plan, req.query.interval);
    if (!change.ok) return reply.status(change.error).send(change.body);
    const at = Math.floor(Date.now() / 1000);
    try {
      const preview = await billingProvider(change.config).previewChange(change.sub.subscription_id, change.price, at);
      return reply.header('Cache-Control', 'no-store').send({
        plan: req.query.plan, interval: req.query.interval, at, from: { plan: change.from, interval: change.sub.interval },
        due_now: { minor: preview.dueNowMinor, currency: preview.currency }, renews: { minor: preview.renewsMinor, currency: preview.currency, at: preview.renewsAt },
        founding_lost: change.founding_lost,
      });
    } catch (err) {
      logger.warn('a change of plan could not be priced', { reason: err instanceof Error ? err.message : String(err) });
      return reply.status(502).send({ error: 'the payment provider could not be reached; try again in a moment' });
    }
  });

  app.post<{ Body: { plan?: unknown; interval?: unknown; at?: unknown } }>('/api/billing/change', { preHandler: requireAuth, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const asked = await changeOf(req.userId, req.body?.plan, req.body?.interval);
    if (!asked.ok) return reply.status(asked.error).send(asked.body);
    const at = changeAt(req.body?.at);
    if (at === null) return reply.status(409).send({ error: 'the price shown is out of date; look at it again', code: 'preview_expired' });
    const provider = billingProvider(asked.config);
    // One change at a time, each checked against the subscription as the provider holds it then: two at once, or one before the last one's message, could otherwise move down.
    const { usage } = getAccountsStore();
    const claim = randomUUID();
    const started = Date.now();
    if (!(await usage.claimWork(req.userId, CHANGE_CLAIM, claim, new Date(started + 2 * 60_000).toISOString(), new Date(started).toISOString()))) {
      return reply.status(409).send({ error: 'the plan is being changed; try again in a moment', code: 'change_running' });
    }
    try {
      const held = await provider.readSubscription(asked.sub.subscription_id);
      if (held) await applyProviderEvent(provider.id, held, await plansFor(asked.config));
      const change = await changeOf(req.userId, req.body?.plan, req.body?.interval);
      if (!change.ok) return reply.status(change.error).send(change.body);
      // One change for one preview: pressing twice, or a retry, is not charged twice.
      const outcome = await provider.changePlan(change.sub.subscription_id, change.price, at, `change:${req.userId}:${change.price}:${at}`);
      if (outcome.status === 'confirm') return reply.send({ changed: false, confirm_url: outcome.url });
      // Applied here as its message would be, so the plan is the new one when the page asks; the message, when it comes, says the same.
      await applyProviderEvent(provider.id, outcome.event, await plansFor(change.config));
      await getAccountsStore().metrics.bump(`plan_changed_${String(req.body?.plan)}`, day());
      return reply.send({ changed: true, plan: req.body?.plan, interval: req.body?.interval });
    } catch (err) {
      logger.warn('a change of plan could not be made', { reason: err instanceof Error ? err.message : String(err) });
      return reply.status(502).send({ error: 'the payment provider could not be reached; nothing was changed. Try again in a moment' });
    } finally {
      await usage.releaseWork(req.userId, CHANGE_CLAIM, claim, new Date().toISOString());
    }
  });

  // The provider's page for the card, invoices, switching and cancelling, opened where the person asked: the overview, or straight to cancelling or to the card. Spine holds none of that.
  // A payment that failed, charged again now to the payment method the account has (after changing the card, the buyer need not wait for the provider's next try).
  app.post('/api/billing/retry', { preHandler: requireAuth, config: { rateLimit: { max: 5, timeWindow: '10 minutes' } } }, async (req, reply) => {
    const config = loadBillingConfig();
    if (!config.enabled) return reply.status(404).send({ error: 'this instance has no plans' });
    const sub = await getAccountsStore().billing.get(req.userId);
    if (!sub?.subscription_id || sub.provider !== config.provider || (sub.status !== 'past_due' && sub.status !== 'paused')) return reply.status(409).send({ error: 'no payment is owed', code: 'nothing_owed' });
    try {
      const outcome = await billingProvider(config).retryPayment(sub.subscription_id, `retry:${sub.subscription_id}:${randomUUID()}`);
      logger.info('a failed payment was tried again', { event: 'payment_retry', outcome: outcome.status });
      return reply.send(outcome);
    } catch (err) {
      logger.warn('a failed payment could not be tried again', { reason: err instanceof Error ? err.message : String(err) });
      return reply.status(502).send({ error: 'the payment provider could not be reached; try again in a moment' });
    }
  });

  app.post<{ Body: { action?: unknown } | null }>('/api/billing/portal', { preHandler: requireAuth, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const config = loadBillingConfig();
    if (!config.enabled) return reply.status(404).send({ error: 'this instance has no plans' });
    const action = req.body?.action ?? 'overview';
    if (typeof action !== 'string' || !MANAGE_ACTIONS.includes(action as ManageAction)) return reply.status(400).send({ error: 'action must be overview, cancel or payment_method' });
    const sub = await getAccountsStore().billing.get(req.userId);
    if (!sub?.customer_id || sub.provider !== config.provider) return reply.status(404).send({ error: 'there is nothing to manage' });
    try {
      return reply.send({ url: await billingProvider(config).manageUrl(sub.customer_id, sub.subscription_id, action as ManageAction) });
    } catch (err) {
      logger.warn('a billing portal could not be opened', { reason: err instanceof Error ? err.message : String(err) });
      return reply.status(502).send({ error: 'the payment provider could not be reached; try again in a moment' });
    }
  });

  // The provider's signed messages. Its own scope, because the signature is over the body exactly as sent, which a parsed copy is not.
  await app.register(async hooks => {
    hooks.addContentTypeParser('application/json', { parseAs: 'string', bodyLimit: 256 * 1024 }, (_req, body, done) => done(null, body));
    hooks.post<{ Body: string }>('/api/billing/webhook', { config: { rateLimit: { max: 300, timeWindow: '1 minute' } } }, async (req, reply) => {
      const config = loadBillingConfig();
      if (!config.enabled) return reply.status(404).send({ error: 'not found' });
      const raw = typeof req.body === 'string' ? req.body : '';
      const provider = billingProvider(config);
      const read = await provider.readWebhook(req.headers, raw);
      if (!read.ok) return reply.status(read.status).send({ error: read.error });
      const event = read.event;

      const store = getAccountsStore();
      // A payment the operator invoices (the provider is not the seller): queued by the provider's reference for it, however the event goes on, and tried at once.
      if (event.kind === 'payment' && event.saleRef) {
        const payer = event.userId ?? (event.subscriptionId ? (await store.billing.findBySubscription(event.subscriptionId))?.user_id ?? null : null);
        await invoiceNewPayment(event.saleRef, payer);
      }
      // A payment disputed with the buyer's bank is the operator's to answer, at the provider; told once.
      if (event.kind === 'dispute') {
        if (await store.billing.recordEvent(event.id, new Date().toISOString())) {
          await alertOperator('a payment is disputed', [`A buyer disputes the payment ${event.chargeId ?? ''} with their bank (${event.disputeId}).`, 'Answer it at the payment provider before its deadline. What was bought goes on until you end it there.']);
        }
        return reply.send({ ok: true });
      }
      // A refund reverses the invoice made for the payment, and takes back the pages of a top-up; it changes no plan.
      if (event.kind === 'refund') {
        await reverseRefunded(event.saleRefs, event.full, event.id, undefined, event.paidMinor !== undefined ? { paidMinor: event.paidMinor, refunds: event.refunds ?? [] } : undefined);
        if (event.userId && event.paidMinor && (await store.users.findById(event.userId))) {
          for (const ref of event.saleRefs) await takeBack(store, event.userId, ref, event.refundedMinor, event.paidMinor);
        }
        await store.billing.recordEvent(event.id, new Date().toISOString());
        return reply.send({ ok: true });
      }
      // What is bought once is not a subscription's message: it is applied once per transaction, and nothing else about the account changes.
      const plans = await plansFor(config);
      const addon = event.kind === 'payment' ? plans.addonOf(event.priceIds) : null;
      if (addon && event.kind === 'payment') {
        const buyer = event.userId;
        if (!buyer || !event.transactionId || !(await store.users.findById(buyer))) return reply.send({ ok: true });
        const granted = await grantOnce(store, buyer, addon, event.transactionId).catch(err => {
          logger.error('a purchase could not be applied', { reason: err instanceof Error ? err.message : String(err) });
          return null;
        });
        if (granted === null) return reply.status(409).send({ error: 'not applied yet' });
        if (granted) { await store.metrics.bump(`addon_${addon}`, day()); await store.metrics.bump('paid_event', day()); }
        return reply.send({ ok: true });
      }
      const outcome = await applyProviderEvent(provider.id, event, plans).catch(err => {
        logger.error('a payment event could not be applied', { type: event.kind, reason: err instanceof Error ? err.message : String(err) });
        return 'unresolved' as Outcome;
      });
      // Not yet understood (a subscription message ahead of the purchase's): not acknowledged, so the provider sends it again.
      if (outcome === 'unresolved') return reply.status(409).send({ error: 'not applied yet' });
      // Applied twice is harmless (the state is written whole, newest event wins); what must happen once, like a count, happens on the first.
      const first = await store.billing.recordEvent(event.id, new Date().toISOString());
      if (first && outcome === 'applied') await store.metrics.bump('paid_event', day());
      if (first) await store.billing.pruneEvents(new Date(Date.now() - 45 * 24 * 3600e3).toISOString());
      return reply.send({ ok: true });
    });
  });
}
