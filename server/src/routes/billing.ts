import type { FastifyInstance, FastifyReply } from 'fastify';
import { getAccountsStore } from 'spine-core/store/index.js';
import { requireAuth } from 'spine-core/routes/middleware.js';
import { logger } from 'spine-core/logger.js';
import { isUpgrade, subscriptionEntitles, type PaidPlan } from 'spine-core/billing/plans.js';
import { billing, BillingError, forgetCustomer, forgetPrices, pricesNow } from '../billing/client.js';
import { receiveEvent, SIGNATURE_HEADER } from '../billing/receive.js';
import { billingOn } from '../billing/settings.js';
import { customerInStep, keepAnswer, noteWithdrawal, planInTheWay, stillRequested, subscriptionOf, withdrawalOpen } from '../billing/subscription.js';
import { offerOf, onSale, priceFor, pricesOf } from '../plans/products.js';
import { standingOf } from '../plans/seat.js';
import { withdrawalReceivedMail } from '../plans/withdrawal-mail.js';
import { mayBuy, noteTopupAsked, type Addon } from '../plans/addons.js';
import { planView } from '../plans/view.js';
import { utcDay } from '../plans/window.js';
import { alertBilling } from '../staff/notices.js';
import { getMailer, sendQuietly } from '../mail/index.js';
import { recipientLanguage, recipientOf } from '../mail/i18n.js';
import { currentOperator } from '../operator.js';
import { signedLink, linkIsValid } from './signed-link.js';
import { pageInfo, pagingOf } from './paging.js';
import { serverKey } from '../config.js';
import { logFailure, reasonOf } from '../failure.js';
import { randomUUID } from 'node:crypto';

const day = (now = new Date()) => utcDay(now);
/** The last founding place was taken, or is held by a payment page open now, since the prices were shown. */
const FOUNDING_GONE = { error: 'the founding places are taken', code: 'founding_gone' };
const NO_PLANS = { error: 'this instance has no plans' };
/** Where the PDF of an invoice is served, at a link the account's own request signs. */
const PDF_PATH = '/api/billing/invoice-pdf';

/** Billing did not answer, or answered that it could not: said as such, so the page can say "try again" rather than that something broke. */
const UNREACHABLE = { error: 'the billing service did not answer; try again in a moment', code: 'billing_unreachable' };

/** A refusal of billing's, passed on with its status and its code; one that says the service or its key is at fault (401, 5xx), or no answer at all, is `UNREACHABLE`. Null where the refusal was sent: the caller returns the reply. */
async function asking<T>(reply: FastifyReply, call: () => Promise<T>): Promise<{ value: T } | null> {
  // Null, never the reply itself: a reply is a thenable, and awaiting one gives nothing back to tell a refusal by.
  try { return { value: await call() }; } catch (err) {
    if (err instanceof BillingError && err.status >= 400 && err.status < 500 && err.status !== 401) reply.status(err.status).send({ error: err.body.error, ...(err.body.code ? { code: err.body.code } : {}) });
    else {
      logger.warn('billing did not answer', { reason: reasonOf(err) });
      reply.status(502).send(UNREACHABLE);
    }
    return null;
  }
}

/**
 * Plans and payment (SECURITY.md **M-45**, `docs/billing.md`). Spine decides what may be bought (its plans, seats and add-ons) and asks billing for the rest through its client
 * (`billing/client.ts`); it holds which plan an account has (its copy of the subscription, `billing/subscription.ts`), never a card, a name or an address. What is bought is paid for on the service's own page,
 * where the browser goes and comes back from (`/checkout/done`). Everything here is off when `SPINE_BILLING`
 * is: the routes answer that there are no plans.
 */
export async function billingRoutes(app: FastifyInstance) {
  // What the pricing page shows, before an account exists: the prices and how many founding places are left.
  app.get('/api/pricing', async (_req, reply) => {
    if (!billingOn()) return reply.header('Cache-Control', 'no-store').send({ enabled: false });
    // Where billing does not answer the page has no amounts and says so (`on_sale` with no prices), and is not kept by a browser.
    const [list, operator] = await Promise.all([
      pricesNow().catch(err => { logger.warn('billing did not say what is on sale', { reason: reasonOf(err) }); return undefined; }),
      currentOperator(),
    ]);
    // Who sells: the operator, and the page says in whose name (the same name as the footer's company line).
    const seller = { seller: 'operator' as const, seller_name: operator?.name ?? null };
    if (list === undefined) return reply.header('Cache-Control', 'no-store').send({ enabled: true, on_sale: true, prices: null, essential: false, family: false, founding: null, ...seller });
    const offer = offerOf(list);
    // `on_sale`: whether Premium is on sale; without them no amount is ever shown, and the page says nothing is on sale rather than "try again".
    const sale = onSale(offer);
    return reply.header('Cache-Control', 'public, max-age=60').send({ enabled: true, on_sale: sale, prices: sale ? pricesOf(list, offer) : null, essential: !!offer.essential, family: !!offer.family, founding: offer.founding ? { places: offer.founding.places } : null, ...seller });
  });

  // The signed-in account's plan, what it has used and what it can change.
  // `paid=1` is the page a buyer comes back to: billing then asks the payment provider, which is limited per account by how long an answer is kept (`customerNow`).
  app.get<{ Querystring: { paid?: string } }>('/api/billing', { preHandler: requireAuth }, async (req, reply) => {
    if (!billingOn()) return reply.header('Cache-Control', 'no-store').send({ enabled: false });
    const view = await planView(getAccountsStore(), req.userId, new Date(), { paid: req.query.paid === '1' });
    if (!view) return reply.status(401).send({ error: 'not authenticated' });
    return reply.header('Cache-Control', 'no-store').send(view);
  });

  // Withdrawing from a purchase (the EU's fourteen days): the buyer asks, the plan ends, and the confirmation is mailed; the operator pays back on the billing service's dashboard.
  // `name` is what the buyer gave as theirs: it is in their confirmation and is not kept.
  app.post<{ Body: { name?: unknown } | undefined }>('/api/billing/withdraw', { preHandler: requireAuth, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    if (!billingOn()) return reply.status(404).send(NO_PLANS);
    const user = await getAccountsStore().users.findById(req.userId);
    if (!user) return reply.status(404).send({ error: 'not found' });
    const given = req.body?.name;
    if (given !== undefined && given !== null && (typeof given !== 'string' || given.length > 200)) return reply.status(400).send({ error: 'name must be a short text' });
    const name = typeof given === 'string' ? given.replace(/\s+/g, ' ').trim() || null : null;
    const requestedAt = new Date().toISOString();
    // What the plan was, for the confirmation: read before it ends.
    const held = await subscriptionOf(getAccountsStore(), req.userId);
    const noted = await getAccountsStore().plans.withdrawalOf(req.userId);
    const asked = await asking(reply, async () => {
      try { await billing().requestWithdrawal(req.userId); } catch (err) {
        // Billing took the request and its answer was lost: Spine never noted it, so the plan is still to be ended and the buyer to be told. One that is noted was dealt with already.
        if (noted || !(err instanceof BillingError && err.body.code === 'withdrawal_open')) throw err;
      }
    });
    forgetCustomer(req.userId);
    if (!asked) return reply;
    // Spine's own note of the open request (`billing/subscription.ts`), which its purchases and rewards wait on until billing says it is decided.
    await noteWithdrawal(getAccountsStore(), req.userId, requestedAt);
    // The plan ends now. Where billing cannot end it at once it goes on trying, and tells Spine when it has.
    const ended = await billing().endSubscription(req.userId).catch(err => { logger.warn('a plan withdrawn from could not be ended yet', { account: req.userId, reason: reasonOf(err) }); return false; });
    forgetCustomer(req.userId);
    if (ended) await customerInStep(getAccountsStore(), req.userId);
    // The confirmation of the request, on a durable medium, with what was declared; the operator is told that a request was made, and that its confirmation did not go where it did not.
    const confirmed = await sendQuietly(withdrawalReceivedMail(recipientOf(user), requestedAt, { name, plan: held?.plan ?? 'premium', interval: held?.interval ?? null, boughtAt: held?.started_at ?? null }), 'the withdrawal confirmation');
    await alertBilling('a withdrawal request', [`Account ${req.userId} asked to withdraw from its purchase on ${requestedAt.slice(0, 10)}.`, ended ? 'The plan has ended.' : 'The plan could not be ended yet; the billing service goes on trying.', 'A withdrawal within the fourteen days is not declined: pay back what the days not yet run are worth (or more), within 14 days, on the billing service\'s dashboard.', ...(confirmed ? [] : ['The confirmation the law asks for could not be mailed to the buyer: write to them that the request was received, with its day and time.'])]);
    return reply.send({ ok: true, requested_at: requestedAt });
  });

  // The account's invoices, newest first, with a link to each PDF made when it is asked for.
  app.get<{ Querystring: { page?: string; limit?: string } }>('/api/billing/invoices', { preHandler: requireAuth }, async (req, reply) => {
    const paging = pagingOf(req.query, 20);
    if (!billingOn()) return reply.send({ invoices: [], ...pageInfo(paging, 0) });
    const found = await asking(reply, () => billing().invoices(req.userId, { limit: paging.limit, offset: paging.offset }));
    if (!found) return reply;
    const { total, invoices } = found.value;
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
      return reply.send({ url: `${PDF_PATH}/${encodeURIComponent(ref)}?t=${signedLink(serverKey('invoice-pdf-links'), ref, new Date())}` });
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
      if (!pdf) return reply.status(404).send({ error: 'not found' });
      return reply.header('Cache-Control', 'private, no-store').header('Content-Type', 'application/pdf').header('Content-Disposition', 'inline; filename="invoice.pdf"').send(Buffer.from(pdf));
    } catch (err) {
      logger.warn('an invoice PDF could not be made', { reason: err instanceof Error ? err.message : String(err) });
      return reply.status(502).send({ error: 'the invoice could not be made; try again in a moment' });
    }
  });

  /**
   * What a purchase is: billing's price for a plan and period, or for a thing bought once, with what keeps the account from buying it (a plan it already has, a plan not sold here,
   * a top-up not for its plan).
   */
  const purchaseOf = async (userId: string, body: { interval?: unknown; plan?: unknown; addon?: unknown; founding?: unknown }) => {
    if (!billingOn()) return { ok: false, status: 404, body: NO_PLANS } as const;
    const store = getAccountsStore();
    const now = new Date();
    const offer = offerOf(await pricesNow({ fresh: true }));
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
    const sub = await planInTheWay(store, userId, now);
    // A late payment may still be taken, though the plan has stopped or was cancelled: no second one is sold beside it, and it is not a plan to change (S-133).
    if (sub?.status === 'past_due') return { ok: false, status: 409, body: { error: 'the last payment did not go through and may still be tried again', code: 'payment_owed' } } as const;
    if (subscriptionEntitles(sub, now)) return { ok: false, status: 409, body: { error: 'this account already has a plan; change it from the billing page', code: 'already_subscribed' } } as const;
    // The withdrawal is paid back first: until then the account's purchase is the one it is for, which the refund is worked out from.
    if (await withdrawalOpen(store, userId, { confirm: stillRequested })) return { ok: false, status: 409, body: { error: 'the last purchase is being paid back', code: 'withdrawal_open' } } as const;
    // The founding price goes to the first places on the yearly plan; it is locked for as long as the subscription runs. A person who was shown it and is too late is told, not sent to
    // a page that asks for more than they saw.
    const founding = plan === 'premium' && interval === 'year' && offer.founding !== null;
    if (body.founding === true && !founding) return { ok: false, status: 409, body: FOUNDING_GONE } as const;
    const price = priceFor(offer, plan, interval, founding);
    if (!price) return { ok: false, status: 400, body: { error: 'this is not sold here', code: 'plan_not_offered' } } as const;
    return { ok: true, price, addon: null, plan, interval, founding } as const;
  };

  // Buying: the app opens the billing service's payment page over its own, where the details for the invoice, a code, the consent and the card are asked for, and comes back to
  // `/checkout/done`, or to the plans. What is bought becomes the account's by the service's event, never by the page it came back to.
  app.post<{ Body: { interval?: unknown; plan?: unknown; addon?: unknown; founding?: unknown } }>('/api/billing/checkout', { preHandler: requireAuth, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const found = await asking(reply, () => purchaseOf(req.userId, req.body ?? {}));
    if (!found) return reply;
    const purchase = found.value;
    if (!purchase.ok) return reply.status(purchase.status).send(purchase.body);
    const user = await getAccountsStore().users.findById(req.userId);
    if (!user) return reply.status(404).send({ error: 'not found' });
    // The page the buyer comes back to waits for this purchase, not for pages that were there before it (`plans/addons.ts`).
    if (purchase.addon) await noteTopupAsked(getAccountsStore(), req.userId);
    const started = await asking(reply, async () => {
      try {
        return await billing().checkout(req.userId, {
          price: purchase.price, ...(purchase.addon ? { addon: purchase.addon } : {}), email: user.email, language: recipientLanguage(user),
          // The family plan is the highest: a code that makes it free forever leaves nothing a later change could charge for.
          top: purchase.plan === 'family',
        });
      } catch (err) {
        if (purchase.founding && err instanceof BillingError && (err.body.code === 'sold_out' || err.body.code === 'places_held')) { forgetPrices(); throw new BillingError(409, FOUNDING_GONE); }
        throw err;
      }
    });
    if (!started) return reply;
    // A count of the day for the operator's numbers, never whose.
    await getAccountsStore().metrics.bump(purchase.addon ? `checkout_started_${purchase.addon}` : 'checkout_started', day()).catch(logFailure('counting a checkout'));
    return reply.send({ url: started.value.url });
  });

  /**
   * A change of plan made now, on the subscription the account pays: to a higher plan on the same interval, or to the yearly price from the monthly (`isUpgrade`), charged at once
   * for what is left of the period, with what was paid for it counted. Only the account that pays changes it; a member of a family plan is told to ask that account. Moving down,
   * or from yearly to monthly, is not offered here (it would pay back): the plan is stopped and the smaller one chosen when it ends. The founding price is a price of Premium's yearly plan: a move to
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
    const price = priceFor(offerOf(await pricesNow({ fresh: true })), plan, interval);
    if (!price) return { ok: false, error: 400, body: { error: 'this is not sold here', code: 'plan_not_offered' } } as const;
    return { ok: true, interval: sub.interval, price, from, founding_lost: sub.founding && !(plan === 'premium' && interval === 'year') } as const;
  };
  /** The moment the change is counted from: the preview's, sent back with the change so it costs what was shown, if it is recent. */
  const CHANGE_WINDOW_S = 15 * 60;
  const CHANGE_CLAIM = 'plan-change';
  const changeAt = (given: unknown, now = Math.floor(Date.now() / 1000)): number | null =>
    typeof given === 'number' && Number.isInteger(given) && given <= now + 5 && now - given <= CHANGE_WINDOW_S ? given : null;

  app.get<{ Querystring: { plan?: string; interval?: string } }>('/api/billing/change', { preHandler: requireAuth, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    const allowed = await asking(reply, () => changeOf(req.userId, req.query.plan, req.query.interval));
    if (!allowed) return reply;
    const change = allowed.value;
    if (!change.ok) return reply.status(change.error).send(change.body);
    const at = Math.floor(Date.now() / 1000);
    const preview = await asking(reply, () => billing().changePreview(req.userId, { price: change.price, at }));
    if (!preview) return reply;
    return reply.header('Cache-Control', 'no-store').send({
      plan: req.query.plan, interval: req.query.interval, at, from: { plan: change.from, interval: change.interval }, ...preview.value, founding_lost: change.founding_lost,
    });
  });

  app.post<{ Body: { plan?: unknown; interval?: unknown; at?: unknown } }>('/api/billing/change', { preHandler: requireAuth, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const asked = await asking(reply, () => changeOf(req.userId, req.body?.plan, req.body?.interval));
    if (!asked) return reply;
    if (!asked.value.ok) return reply.status(asked.value.error).send(asked.value.body);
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
      forgetCustomer(req.userId);
      if (!(await customerInStep(getAccountsStore(), req.userId, { refresh: true }))) return reply.status(502).send(UNREACHABLE);
      const allowed = await asking(reply, () => changeOf(req.userId, req.body?.plan, req.body?.interval));
      if (!allowed) return reply;
      const change = allowed.value;
      if (!change.ok) return reply.status(change.error).send(change.body);
      // One change for one preview: pressing twice, or a retry, is not charged twice (billing makes it once for the preview's moment).
      const made = await asking(reply, () => billing().change(req.userId, { price: change.price, at }));
      forgetCustomer(req.userId);
      if (!made) return reply;
      const outcome = made.value;
      if (!outcome.changed) return reply.send({ changed: false, confirm_url: outcome.confirm_url });
      // What it is now, kept without waiting for the event that says the same.
      await customerInStep(getAccountsStore(), req.userId);
      await getAccountsStore().metrics.bump(`plan_changed_${String(req.body?.plan)}`, day());
      return reply.send({ changed: true, plan: req.body?.plan, interval: req.body?.interval });
    } finally {
      await usage.releaseWork(req.userId, CHANGE_CLAIM, claim, new Date().toISOString());
    }
  });

  // A payment that failed, charged again now to the payment method the account has (after changing the card, the buyer need not wait for the provider's next try).
  app.post('/api/billing/retry', { preHandler: requireAuth, config: { rateLimit: { max: 5, timeWindow: '10 minutes' } } }, async (req, reply) => {
    if (!billingOn()) return reply.status(404).send(NO_PLANS);
    const tried = await asking(reply, () => billing().retry(req.userId));
    forgetCustomer(req.userId);
    if (!tried) return reply;
    // Paid now, or paid before Spine was told: how it stands is read again.
    if (tried.value.status === 'paid' || tried.value.status === 'nothing') await customerInStep(getAccountsStore(), req.userId, { refresh: true });
    return reply.send(tried.value);
  });

  // The page where the card is changed, at the payment provider: Spine never sees one.
  app.post('/api/billing/portal', { preHandler: requireAuth, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    if (!billingOn()) return reply.status(404).send(NO_PLANS);
    const opened = await asking(reply, () => billing().portal(req.userId, 'payment_method'));
    return opened ? reply.send({ url: opened.value.url }) : reply;
  });

  // Stopping the plan at the end of what is paid, and setting it to renew again until then: the person's own, in one press each.
  app.put<{ Body: { renews?: unknown } | null }>('/api/billing/renewal', { preHandler: requireAuth, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    if (!billingOn()) return reply.status(404).send(NO_PLANS);
    const renews = req.body?.renews;
    if (typeof renews !== 'boolean') return reply.status(400).send({ error: 'renews must be true or false' });
    const set = await asking(reply, () => billing().setRenewal(req.userId, renews));
    if (!set) return reply;
    const now = set.value;
    await keepAnswer(getAccountsStore(), req.userId, now);
    return reply.send({ renews: !now.cancel_scheduled, ends_at: now.cancel_scheduled ? now.current_period_end : null });
  });

  // The billing service's signed events (`billing/receive.ts`), read as they came: the signature is over the body exactly as sent, which a parsed copy is not. Its own scope for that.
  // No session and no origin: the signature is what says who sends it.
  await app.register(async hooks => {
    hooks.removeAllContentTypeParsers();
    hooks.addContentTypeParser('application/json', { parseAs: 'string', bodyLimit: 256 * 1024 }, (_req, body, done) => done(null, body));
    hooks.post<{ Body: string }>('/api/billing/events', { config: { rateLimit: { max: 600, timeWindow: '1 minute' } } }, async (req, reply) => {
      if (!billingOn()) return reply.status(404).send({ error: 'not found' });
      const signature = req.headers[SIGNATURE_HEADER.toLowerCase()];
      const answer = await receiveEvent(typeof signature === 'string' ? signature : undefined, typeof req.body === 'string' ? req.body : '');
      return reply.header('Cache-Control', 'no-store').status(answer.status).send(answer.body);
    });
  });
}
