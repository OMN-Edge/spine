import type { FastifyInstance, FastifyReply } from 'fastify';
import { BillingError, PORTAL_ACTIONS, type PortalAction } from 'billing-client/index.js';
import { getAccountsStore } from 'spine-core/store/index.js';
import { requireAuth } from 'spine-core/routes/middleware.js';
import { logger } from 'spine-core/logger.js';
import { FOUNDING_LIMIT, isUpgrade, subscriptionEntitles, type PaidPlan } from 'spine-core/billing/plans.js';
import { billingDetailsSchema } from 'spine-core/billing/billing-details.js';
import { billing } from '../billing/client.js';
import { billingOn } from '../billing/settings.js';
import { foundingHeld, noteWithdrawal, stillRequested, subscriptionOf, withdrawalOpen } from '../billing/subscription.js';
import { offerOf, onSale, priceFor, pricesOf } from '../plans/products.js';
import { standingOf } from '../plans/seat.js';
import { withdrawalReceivedMail } from '../plans/withdrawal-mail.js';
import { mayBuy, type Addon } from '../plans/addons.js';
import { planView } from '../plans/view.js';
import { utcDay } from '../plans/window.js';
import { alertBilling } from '../staff/notices.js';
import { getMailer, sendQuietly } from '../mail/index.js';
import { recipientLanguage, recipientOf } from '../mail/i18n.js';
import { currentOperator } from '../operator.js';
import { signedLink, linkIsValid } from './signed-link.js';
import { pageInfo, pagingOf } from './paging.js';
import { serverKey } from '../config.js';
import { randomUUID } from 'node:crypto';

const day = (now = new Date()) => utcDay(now);
const NO_PLANS = { error: 'this instance has no plans' };
/** Where the PDF of an invoice is served, at a link the account's own request signs. */
const PDF_PATH = '/api/billing/invoice-pdf';

/** A refusal of billing's, passed on as it came; anything else is the route's own failure. */
async function passing<T>(reply: FastifyReply, call: () => Promise<T>): Promise<T | FastifyReply> {
  try { return await call(); } catch (err) {
    if (err instanceof BillingError) return reply.status(err.status).send(err.body);
    throw err;
  }
}
const sent = (value: unknown): value is FastifyReply => !!value && typeof value === 'object' && 'sent' in value && typeof (value as FastifyReply).send === 'function';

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

/**
 * Plans and payment (SECURITY.md **M-45**, `docs/billing.md`). Spine decides what may be bought (its plans, seats and add-ons) and asks billing for the rest through its client
 * (`billing/client.ts`); it holds which plan an account has (its copy of the subscription, `billing/subscription.ts`), never a card. Everything here is off when `SPINE_BILLING`
 * is: the routes answer that there are no plans.
 */
export async function billingRoutes(app: FastifyInstance) {
  // What the pricing page shows, before an account exists: the prices and how many founding places are left.
  app.get('/api/pricing', async (_req, reply) => {
    if (!billingOn()) return reply.header('Cache-Control', 'no-store').send({ enabled: false });
    const list = await billing().prices();
    const offer = offerOf(list);
    const held = await foundingHeld(getAccountsStore());
    // Who sells: the operator, and the page says in whose name (the same name as the footer's company line).
    const seller = { seller: 'operator' as const, seller_name: (await currentOperator())?.name ?? null };
    // `on_sale`: whether the catalog has Premium and the founding price on sale; without them no amount is ever shown, and the page says nothing is on sale rather than "try again".
    const sale = onSale(offer);
    return reply.header('Cache-Control', 'public, max-age=60').send({ enabled: true, on_sale: sale, prices: sale ? pricesOf(list, offer) : null, essential: !!offer.essential, family: !!offer.family, founding_left: Math.max(0, FOUNDING_LIMIT - held), ...seller });
  });

  // The signed-in account's plan, what it has used and what it can change.
  app.get('/api/billing', { preHandler: requireAuth }, async (req, reply) => {
    if (!billingOn()) return reply.header('Cache-Control', 'no-store').send({ enabled: false });
    const view = await planView(getAccountsStore(), req.userId, new Date());
    if (!view) return reply.status(401).send({ error: 'not authenticated' });
    return reply.header('Cache-Control', 'no-store').send(view);
  });

  // The billing details an invoice needs: read to fill the form, and kept by billing. Each read asks the payment provider, so it is limited like the save (S-78).
  app.get('/api/billing/details', { preHandler: requireAuth, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    if (!billingOn()) return reply.status(404).send(NO_PLANS);
    const details = await passing(reply, () => billing().details(req.userId));
    return sent(details) ? details : reply.send({ required: true, details });
  });

  app.put<{ Body: unknown }>('/api/billing/details', { preHandler: requireAuth, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    if (!billingOn()) return reply.status(404).send({ error: 'billing details are not asked for here' });
    const parsed = billingDetailsSchema.safeParse(req.body);
    if (!parsed.success) {
      const first = parsed.error.issues[0]!;
      return reply.status(400).send({ error: first.message, field: first.path.join('.') || null });
    }
    const user = await getAccountsStore().users.findById(req.userId);
    if (!user) return reply.status(404).send({ error: 'not found' });
    const done = await passing(reply, () => billing().saveDetails(req.userId, { details: parsed.data, email: user.email, language: recipientLanguage(user) }));
    return sent(done) ? done : reply.send({ ok: true });
  });

  // Withdrawing from a purchase (the EU's fourteen days): the buyer asks, the plan ends, and the confirmation is mailed; the operator pays back on the admin page.
  app.post('/api/billing/withdraw', { preHandler: requireAuth, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    if (!billingOn()) return reply.status(404).send(NO_PLANS);
    const user = await getAccountsStore().users.findById(req.userId);
    if (!user) return reply.status(404).send({ error: 'not found' });
    const asked = await passing(reply, () => billing().requestWithdrawal(req.userId));
    if (sent(asked)) return asked;
    // Spine's own note of the open request (`billing/subscription.ts`), which its purchases and rewards wait on until billing says it is decided.
    await noteWithdrawal(getAccountsStore(), req.userId, asked.requested_at);
    const ended = await billing().endSubscription(req.userId);
    // The confirmation of the request, on a durable medium, and the operator told: neither says more than that a request was made.
    await sendQuietly(withdrawalReceivedMail(recipientOf(user), asked.requested_at), 'the withdrawal confirmation');
    await alertBilling('a withdrawal request', [`Account ${req.userId} asked to withdraw from its purchase on ${asked.requested_at.slice(0, 10)}.`, ended ? 'The plan has ended.' : 'The plan could not be ended at the payment provider yet; it is tried again every hour.', 'A withdrawal within the fourteen days is not declined: pay back what the days not yet run are worth (or more), within 14 days, on /admin.']);
    return reply.send({ ok: true, requested_at: asked.requested_at });
  });

  // The account's invoices, newest first, with a link to each PDF made when it is asked for.
  app.get<{ Querystring: { page?: string; limit?: string } }>('/api/billing/invoices', { preHandler: requireAuth }, async (req, reply) => {
    const paging = pagingOf(req.query, 20);
    if (!billingOn()) return reply.send({ invoices: [], ...pageInfo(paging, 0) });
    const { total, invoices } = await billing().invoices(req.userId, paging);
    return reply.header('Cache-Control', 'no-store').send({ ...pageInfo(paging, total), invoices });
  });
  app.post<{ Body: { ref?: unknown } }>('/api/billing/invoices/pdf', { preHandler: requireAuth, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    const ref = req.body?.ref;
    if (typeof ref !== 'string' || ref.length === 0 || ref.length > 200) return reply.status(400).send({ error: 'ref is needed' });
    if (!billingOn()) return reply.status(404).send({ error: 'not found' });
    try {
      // Only the account's own: a reference of another's is the same as none.
      const pdf = await billing().invoicePdf(req.userId, ref);
      if (!pdf) return reply.status(404).send({ error: 'not found' });
      // A document billing draws is served here, at a link that lasts ten minutes; one a service holds is at the link it gave.
      return reply.send({ url: 'url' in pdf ? pdf.url : `${PDF_PATH}/${encodeURIComponent(ref)}?t=${signedLink(serverKey('invoice-pdf-links'), ref, new Date())}` });
    } catch (err) {
      logger.warn('an invoice PDF could not be fetched', { reason: err instanceof Error ? err.message : String(err) });
      return reply.status(502).send({ error: 'the invoice could not be fetched; try again in a moment' });
    }
  });

  // The PDF of an invoice, at a link that the account's own request for it signed and that ends in ten minutes, to that account signed in: the address is in request logs (S-140).
  app.get<{ Params: { id: string }; Querystring: { t?: string } }>(`${PDF_PATH}/:id`, { preHandler: requireAuth, config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { id } = req.params;
    if (typeof req.query.t !== 'string' || !linkIsValid(serverKey('invoice-pdf-links'), id, req.query.t, new Date())) return reply.status(404).send({ error: 'not found' });
    try {
      const pdf = billingOn() ? await billing().invoicePdf(req.userId, id) : null;
      if (!pdf || !('pdf' in pdf)) return reply.status(404).send({ error: 'not found' });
      return reply.header('Cache-Control', 'private, no-store').header('Content-Type', 'application/pdf').header('Content-Disposition', 'inline; filename="invoice.pdf"').send(Buffer.from(pdf.pdf));
    } catch (err) {
      logger.warn('an invoice PDF could not be made', { reason: err instanceof Error ? err.message : String(err) });
      return reply.status(502).send({ error: 'the invoice could not be made; try again in a moment' });
    }
  });

  /**
   * What a purchase is: billing's price for a plan and period, or for a thing bought once, with what keeps the account from buying it (a plan it already has, a plan not sold here,
   * a top-up not for its plan). The checkout and its preview ask the same, so the page shows what the checkout will charge.
   */
  const purchaseOf = async (userId: string, body: { interval?: unknown; plan?: unknown; addon?: unknown }) => {
    if (!billingOn()) return { ok: false, status: 404, body: NO_PLANS } as const;
    const store = getAccountsStore();
    const now = new Date();
    const offer = offerOf(await billing().prices({ amounts: false }));
    if (body.addon !== undefined) {
      // The thing bought once, a top-up of pages, for the plans it is meant for; an account with a subscription needs nothing more to buy it.
      if (body.addon !== 'page_topup') return { ok: false, status: 400, body: { error: 'addon must be page_topup' } } as const;
      const addon: Addon = body.addon;
      const price = offer.addons.pageTopup;
      if (!price) return { ok: false, status: 400, body: { error: 'this is not sold here', code: 'plan_not_offered' } } as const;
      const standing = await standingOf(store, userId, now);
      if (!standing || !mayBuy(addon, standing.entitlements.plan)) return { ok: false, status: 409, body: { error: 'this is not for the account’s plan', code: 'plan_not_offered' } } as const;
      return { ok: true, price, addon, plan: null, interval: null, founding: false } as const;
    }
    const interval = body.interval;
    if (interval !== 'month' && interval !== 'year') return { ok: false, status: 400, body: { error: 'interval must be month or year' } } as const;
    const plan = body.plan === 'family' ? 'family' : body.plan === 'essential' ? 'essential' : 'premium';
    if (plan === 'family' && !offer.family) return { ok: false, status: 400, body: { error: 'the family plan is not sold here', code: 'plan_not_offered' } } as const;
    if (plan === 'essential' && !offer.essential) return { ok: false, status: 400, body: { error: 'the Essential plan is not sold here', code: 'plan_not_offered' } } as const;
    const sub = await subscriptionOf(store, userId);
    // A late payment may still be taken, though the plan has stopped or was cancelled: no second one is sold beside it, and it is not a plan to change (S-133).
    if (sub?.status === 'past_due') return { ok: false, status: 409, body: { error: 'the last payment did not go through and may still be tried again', code: 'payment_owed' } } as const;
    if (subscriptionEntitles(sub, now)) return { ok: false, status: 409, body: { error: 'this account already has a plan; change it from the billing page', code: 'already_subscribed' } } as const;
    // The withdrawal is paid back first: until then the account's purchase is the one it is for, which the refund is worked out from.
    if (await withdrawalOpen(store, userId, { confirm: stillRequested })) return { ok: false, status: 409, body: { error: 'the last purchase is being paid back', code: 'withdrawal_open' } } as const;
    // The founding price goes to the first places on the yearly plan; it is locked for as long as the subscription runs.
    const founding = plan === 'premium' && interval === 'year' && (await foundingHeld(store)) < FOUNDING_LIMIT;
    const price = priceFor(offer, plan, interval, founding);
    if (!price) return { ok: false, status: 400, body: { error: 'this is not sold here', code: 'plan_not_offered' } } as const;
    return { ok: true, price, addon: null, plan, interval, founding } as const;
  };

  // What the checkout page shows before the person pays: the price, a code and what it changes, what is paid today and at the next payment, and the billing details held.
  app.get<{ Querystring: { plan?: string; interval?: string; addon?: string; code?: string } }>('/api/billing/checkout', { preHandler: requireAuth, config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
    const purchase = await purchaseOf(req.userId, req.query);
    if (!purchase.ok) return reply.status(purchase.status).send(purchase.body);
    const preview = await passing(reply, () => billing().checkoutPreview(req.userId, { price: purchase.price, ...(req.query.code ? { code: req.query.code } : {}), interval: purchase.interval }));
    if (sent(preview)) return preview;
    return reply.header('Cache-Control', 'no-store').send({
      plan: purchase.plan, interval: purchase.interval, addon: purchase.addon, founding: purchase.founding, ...preview,
      renews_on: purchase.interval ? renewalDay(new Date(), purchase.interval) : null,
    });
  });

  app.post<{ Body: { interval?: unknown; plan?: unknown; addon?: unknown; code?: unknown } }>('/api/billing/checkout', { preHandler: requireAuth, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const purchase = await purchaseOf(req.userId, req.body ?? {});
    if (!purchase.ok) return reply.status(purchase.status).send(purchase.body);
    const user = await getAccountsStore().users.findById(req.userId);
    if (!user) return reply.status(404).send({ error: 'not found' });
    const code = req.body?.code;
    if (code !== undefined && code !== null && code !== '' && typeof code !== 'string') return reply.status(409).send({ error: 'there is no such code', code: 'code_unknown' });
    const started = await passing(reply, () => billing().checkout(req.userId, {
      price: purchase.price, ...(typeof code === 'string' && code !== '' ? { code } : {}), ...(purchase.addon ? { addon: purchase.addon } : {}),
      email: user.email, language: user.language,
      // The family plan is the highest: a code that makes it free forever leaves nothing a later change could charge for.
      top: purchase.plan === 'family',
    }));
    return sent(started) ? started : reply.send(started);
  });

  /**
   * A change of plan made now, on the subscription the account pays: to a higher plan on the same interval, or to the yearly price from the monthly (`isUpgrade`), charged at once
   * for what is left of the period, with what was paid for it counted. Only the account that pays changes it; a member of a family plan is told to ask that account. Moving down,
   * or from yearly to monthly, is not offered here (it would pay back; the provider's page does it at renewal). The founding price is a price of Premium's yearly plan: a move to
   * another plan leaves it, and the preview says so.
   */
  const changeOf = async (userId: string, plan: unknown, interval: unknown) => {
    if (!billingOn()) return { ok: false, error: 404, body: NO_PLANS } as const;
    if (plan !== 'essential' && plan !== 'premium' && plan !== 'family') return { ok: false, error: 400, body: { error: 'plan must be essential, premium or family' } } as const;
    if (interval !== 'month' && interval !== 'year') return { ok: false, error: 400, body: { error: 'interval must be month or year' } } as const;
    const store = getAccountsStore();
    const now = new Date();
    const standing = await standingOf(store, userId, now);
    if (standing?.seat === 'member') return { ok: false, error: 403, body: { error: 'the account that pays for the plan changes it', code: 'not_the_payer' } } as const;
    const sub = await subscriptionOf(store, userId);
    // A subscription a payment provider bills (not a plan the operator gave); billing checks it is the provider's in use.
    if (!sub || !subscriptionEntitles(sub, now) || sub.kind === 'granted' || !sub.interval || sub.cancel_scheduled) {
      return { ok: false, error: 409, body: { error: 'this account has no running subscription to change', code: 'no_subscription' } } as const;
    }
    // Moving up counts what is left of the period as paid, and a withdrawal pays back what was: neither is changed while money is owed, either way (SECURITY.md S-134).
    if (sub.status !== 'active' && sub.status !== 'trialing') return { ok: false, error: 409, body: { error: 'the last payment did not go through: pay it first, then change the plan', code: 'payment_owed' } } as const;
    if (await withdrawalOpen(store, userId, { confirm: stillRequested })) return { ok: false, error: 409, body: { error: 'this purchase is being withdrawn from', code: 'withdrawal_open' } } as const;
    const from = sub.plan as PaidPlan;
    if (!isUpgrade(from, sub.interval, plan, interval)) return { ok: false, error: 409, body: { error: 'only a change to a higher plan, or to yearly, is made here', code: 'not_an_upgrade' } } as const;
    const price = priceFor(offerOf(await billing().prices({ amounts: false })), plan, interval);
    if (!price) return { ok: false, error: 400, body: { error: 'this is not sold here', code: 'plan_not_offered' } } as const;
    return { ok: true, interval: sub.interval, price, from, founding_lost: sub.founding && !(plan === 'premium' && interval === 'year') } as const;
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
    const preview = await passing(reply, () => billing().changePreview(req.userId, { price: change.price, at }));
    if (sent(preview)) return preview;
    return reply.header('Cache-Control', 'no-store').send({
      plan: req.query.plan, interval: req.query.interval, at, from: { plan: change.from, interval: change.interval }, ...preview, founding_lost: change.founding_lost,
    });
  });

  app.post<{ Body: { plan?: unknown; interval?: unknown; at?: unknown } }>('/api/billing/change', { preHandler: requireAuth, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const asked = await changeOf(req.userId, req.body?.plan, req.body?.interval);
    if (!asked.ok) return reply.status(asked.error).send(asked.body);
    const at = changeAt(req.body?.at);
    if (at === null) return reply.status(409).send({ error: 'the price shown is out of date; look at it again', code: 'preview_expired' });
    // One change at a time, each checked against the subscription as the provider holds it then: two at once, or one before the last one's message, could otherwise move down.
    const { usage } = getAccountsStore();
    const claim = randomUUID();
    const started = Date.now();
    if (!(await usage.claimWork(req.userId, CHANGE_CLAIM, claim, new Date(started + 2 * 60_000).toISOString(), new Date(started).toISOString()))) {
      return reply.status(409).send({ error: 'the plan is being changed; try again in a moment', code: 'change_running' });
    }
    try {
      const fresh = await passing(reply, () => billing().customer(req.userId, { refresh: true }));
      if (sent(fresh)) return fresh;
      const change = await changeOf(req.userId, req.body?.plan, req.body?.interval);
      if (!change.ok) return reply.status(change.error).send(change.body);
      // One change for one preview: pressing twice, or a retry, is not charged twice (billing makes it once for the preview's moment).
      const outcome = await passing(reply, () => billing().change(req.userId, { price: change.price, at }));
      if (sent(outcome)) return outcome;
      if (!outcome.changed) return reply.send({ changed: false, confirm_url: outcome.confirm_url });
      await getAccountsStore().metrics.bump(`plan_changed_${String(req.body?.plan)}`, day());
      return reply.send({ changed: true, plan: req.body?.plan, interval: req.body?.interval });
    } finally {
      await usage.releaseWork(req.userId, CHANGE_CLAIM, claim, new Date().toISOString());
    }
  });

  // A payment that failed, charged again now to the payment method the account has (after changing the card, the buyer need not wait for the provider's next try).
  app.post('/api/billing/retry', { preHandler: requireAuth, config: { rateLimit: { max: 5, timeWindow: '10 minutes' } } }, async (req, reply) => {
    if (!billingOn()) return reply.status(404).send(NO_PLANS);
    const outcome = await passing(reply, () => billing().retry(req.userId));
    return sent(outcome) ? outcome : reply.send(outcome);
  });

  // The provider's page for the card, invoices, switching and cancelling, opened where the person asked: the overview, or straight to cancelling or to the card. Spine holds none of that.
  app.post<{ Body: { action?: unknown } | null }>('/api/billing/portal', { preHandler: requireAuth, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    if (!billingOn()) return reply.status(404).send(NO_PLANS);
    const action = req.body?.action ?? 'overview';
    if (typeof action !== 'string' || !PORTAL_ACTIONS.includes(action as PortalAction)) return reply.status(400).send({ error: 'action must be overview, cancel or payment_method' });
    const opened = await passing(reply, () => billing().portal(req.userId, action as PortalAction));
    return sent(opened) ? opened : reply.send(opened);
  });

  // The payment provider's signed messages, handed to billing as they came: the signature is over the body exactly as sent, which a parsed copy is not. Its own scope for that.
  await app.register(async hooks => {
    hooks.addContentTypeParser('application/json', { parseAs: 'string', bodyLimit: 256 * 1024 }, (_req, body, done) => done(null, body));
    hooks.post<{ Body: string }>('/api/billing/webhook', { config: { rateLimit: { max: 300, timeWindow: '1 minute' } } }, async (req, reply) => {
      if (!billingOn()) return reply.status(404).send({ error: 'not found' });
      const answer = await billing().admin.providerWebhook(req.headers, typeof req.body === 'string' ? req.body : '');
      return reply.status(answer.status).send(answer.body);
    });
  });
}
