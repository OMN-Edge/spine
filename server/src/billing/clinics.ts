import type { FastifyBaseLogger } from 'fastify';
import { CLINIC_FREE_MONTHS, CLINIC_GRACE_DAYS, CLINIC_PLANS, chargeFor, monthsAfter, type ClinicCharge } from 'spine-core/billing/clinic-plans.js';
import { getAccountsStore } from 'spine-core/store/index.js';
import { logger } from 'spine-core/logger.js';
import type { AccountsStore, AppBilling, ClinicUsed } from 'spine-core/store/types.js';
import { backboneClinicBytes, backbonePayingClinicBytes } from '../config.js';
import { reasonOf } from '../failure.js';
import { getMailer, sendQuietly } from '../mail/index.js';
import { recipientOf } from '../mail/i18n.js';
import { clinicMail, clinicSum, type ClinicMail } from '../plans/clinic-mail.js';
import { CLINICS_PLAN, clinicOfferOf, useLines, type ClinicOffer } from '../plans/clinic-prices.js';
import { billing, BillingError, customerNow, forgetCustomer, pricesNow, useSoFar, type BillingEvent, type Subscription } from './client.js';
import { billingOn, invoiceMailOn } from './settings.js';

/**
 * Paying for clinics (docs/billing.md, "Clinics"): an app's developer pays for all its clinics, each month, once it is over, for what they used. The customer at billing is the app and not the
 * account, since the app outlives it; each payer it has is another customer there. Everything a request asks (may this clinic write, how much may it keep) is read from Spine's own row, which
 * billing's events and the hourly job keep.
 */
const DAY = 86_400_000;
const GRACE = CLINIC_GRACE_DAYS * DAY;
/** When the end of the free months, and the end of writing, are told ahead. */
const FREE_TOLD = 14 * DAY;
const STOP_TOLD = 7 * DAY;
/** The share of the developer's maximum past which they are told before it is reached. */
const NEAR = 0.8;

const CUSTOMER = /^app_([A-Za-z0-9_-]{22})_([1-9]\d{0,5})$/;
export const clinicCustomer = (b: Pick<AppBilling, 'app_id' | 'payer'>): string => `app_${b.app_id}_${b.payer}`;
/** The app a customer of billing is, or null for an account. */
export function appOfCustomer(ref: string): { appId: string; payer: number } | null {
  const m = CUSTOMER.exec(ref);
  return m ? { appId: m[1]!, payer: Number(m[2]) } : null;
}

/** Whether a subscription goes on: its months are charged, or the last is owed. */
export const isLive = (b: Pick<AppBilling, 'status'>): boolean => b.status === 'active' || b.status === 'trialing' || owesPayment(b);
/** A payment was refused: it is tried again, and pausing is what follows where none went through. */
const owesPayment = (b: Pick<AppBilling, 'status'>): boolean => b.status === 'past_due' || b.status === 'paused';
export const stopsAt = (b: AppBilling): string | null => (b.unpaid_since ? new Date(Date.parse(b.unpaid_since) + GRACE).toISOString() : null);
const isStopped = (b: AppBilling, now: number): boolean => b.unpaid_since !== null && Date.parse(b.unpaid_since) + GRACE <= now;

/**
 * What the backbone's routes ask before a clinic writes: whether its app's clinics may, and how much each may keep. While billing runs each has the
 * room of one that pays; in the free months, when nothing is paid yet, no more than the largest size holds.
 */
export async function clinicLimits(appId: string, now = Date.now()): Promise<{ stopped: boolean; bytes: number }> {
  const b = billingOn() ? await getAccountsStore().clinicBilling.get(appId) : null;
  const base = backboneClinicBytes();
  const room = !b || !isLive(b) ? base : Date.parse(b.free_until) > now ? Math.min(backbonePayingClinicBytes(), Math.max(base, CLINIC_PLANS.at(-1)!.bytes)) : backbonePayingClinicBytes();
  return { stopped: b !== null && isStopped(b, now), bytes: room };
}

/**
 * Adds what a clinic's people read of its records to its day, where plans are sold. What a patient reads of their own copy is not counted: a link anyone may hold would run up the bill. One that fails is logged: what was asked for was done.
 */
export async function countClinicRead(log: FastifyBaseLogger, clinicId: string, bytes: number): Promise<void> {
  if (!billingOn()) return;
  try { await getAccountsStore().clinicBilling.countRead(clinicId, new Date().toISOString().slice(0, 10), bytes); } catch (err) {
    log.warn({ err: reasonOf(err), clinic: clinicId }, 'what was read of a clinic was not counted');
  }
}

export interface ClinicMonth { from: string; to: string; free: boolean; clinics: Array<ClinicUsed & { charge: ClinicCharge | null }>; total_minor: number | null }

/** What each clinic did in a month and what it comes to. A month that began in the free months costs nothing, and its charges say what it would have. */
async function monthOf(store: AccountsStore, b: AppBilling, offer: ClinicOffer | null, period: { from: string; to: string }): Promise<ClinicMonth> {
  const from = new Date(period.from).toISOString(), to = new Date(period.to).toISOString();
  const clinics = (await store.clinicBilling.use(b.app_id, from, to)).map(c => ({ ...c, charge: chargeFor(c, offer?.prices ?? null) }));
  return { from, to, free: from < b.free_until, clinics, total_minor: offer ? clinics.reduce((sum, c) => sum + (c.charge?.total_minor ?? 0), 0) : null };
}
/** The calendar month, for an app with no subscription to say its own. */
const thisMonth = (now: Date) => ({ from: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString(), to: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString() });

/**
 * Tells billing what an app's clinics used in a month that is over, for it to charge. Once for each month: a list kept already, or a month settled, is done. Throws where billing did not take
 * it, so the event that asked comes again.
 */
async function settle(store: AccountsStore, b: AppBilling, period: { from: string; to: string }): Promise<void> {
  const [month, app] = [await monthOf(store, b, clinicOfferOf(await pricesNow()), period), await store.apps.byId(b.app_id)];
  // An app Spine closed keeps nobody's records in use: its clinics cannot open them.
  const lines = month.free || app?.state === 'declined' ? [] : useLines(month.clinics.map(c => c.charge));
  const ref = clinicCustomer(b);
  try {
    await billing().sendUse(ref, { key: `${ref}-${month.to.slice(0, 10)}`, period_end: period.to, lines });
  } catch (err) {
    if (err instanceof BillingError && ['month_settled', 'use_key_reused', 'use_replaced', 'other_period'].includes(String(err.body.code))) {
      logger.info('a month of an app’s clinics was told to billing before', { app: b.app_id, code: err.body.code });
      return;
    }
    throw err;
  }
}

const keepSubscription = (store: AccountsStore, appId: string, payer: number, sub: Subscription): Promise<boolean> =>
  store.clinicBilling.keep(appId, payer, { status: sub.status, current_period_end: sub.current_period_end, cancel_scheduled: sub.cancel_scheduled }, new Date(sub.updated_at).toISOString());

/** Mails the app's developer, once about the same thing. One with no developer is told when it has one. */
async function tell(store: AccountsStore, b: AppBilling, about: string, mail: (to: ReturnType<typeof recipientOf>) => ClinicMail): Promise<void> {
  if (!getMailer().enabled) return;
  const app = await store.apps.byId(b.app_id);
  const user = app?.user_id ? await store.users.findById(app.user_id) : null;
  if (!app || !user) return;
  const to = recipientOf(user);
  const told = mail(to);
  if (!(await store.clinicBilling.claimMail(b.app_id, told.kind, about))) return;
  // One that did not go is free to be claimed by the next hour's pass.
  if (!(await sendQuietly(clinicMail(to, app.name, told), 'a mail about paying for clinics', { kind: told.kind }))) await store.clinicBilling.claimMail(b.app_id, told.kind, '');
}

/**
 * Brings Spine's row of an app up to how it stands, and mails what follows: its free months begun, a month that waits to be told or agreed to, whether something is owed. Run by the hourly job
 * for every app, and after an event; safe to run twice at once.
 */
export async function reviewApp(store: AccountsStore, appId: string, now = new Date()): Promise<void> {
  const rows = store.clinicBilling;
  const app = await store.apps.byId(appId);
  if (!app) return;
  const offer = clinicOfferOf(await pricesNow());
  if (offer && app.state === 'open') await rows.start(appId, monthsAfter(now, CLINIC_FREE_MONTHS).toISOString());
  let b = await rows.get(appId);
  if (!b) return;
  const ref = clinicCustomer(b);

  if (app.state === 'declined') {
    // Closed by Spine: nothing more is charged (`settle`), and the plan ends with its month.
    if (isLive(b) && !b.cancel_scheduled) {
      forgetCustomer(ref);
      try { await keepSubscription(store, appId, b.payer, await billing().setRenewal(ref, false)); } catch (err) {
        // Ended there already: the event that says so is on its way.
        if (!(err instanceof BillingError && err.status === 409)) throw err;
      }
    }
    return rows.setUnpaid(appId, null);
  }

  let month = await monthOf(store, b, offer, thisMonth(now));
  let ceiling: number | null = null;
  let bill = isLive(b) ? await useSoFar(ref) : null;
  if (bill) {
    // The event that asks for a month is sent once: one that never came is made up for here.
    if (bill.state === 'none' && Date.parse(bill.period.to) <= now.getTime()) { await settle(store, b, bill.period); bill = (await useSoFar(ref)) ?? bill; }
    await rows.setOver(appId, bill.state === 'over_ceiling' ? now.toISOString() : null);
    ceiling = bill.ceiling_minor;
    month = await monthOf(store, b, offer, bill.period);
    if (bill.state === 'over_ceiling') {
      const { period, total_minor: total, ceiling_minor: most, currency } = bill;
      // Its days count from when it was first known.
      const since = (await rows.get(appId))?.unpaid_since ?? now.toISOString();
      const until = new Date(Date.parse(since) + GRACE).toISOString();
      await tell(store, b, `${period.to}:${total}`, to => ({ kind: 'over', total: clinicSum(to, total, currency), most: clinicSum(to, most, currency), until }));
    }
  }
  b = (await rows.get(appId)) ?? b;
  const charged = month.clinics.some(c => c.charge !== null);
  const free = Date.parse(b.free_until) > now.getTime();
  // An app with no developer waits to be given one: nobody can pay for it until then.
  const owed = app.user_id !== null && (isLive(b) ? owesPayment(b) || b.over_since !== null : !free && charged && (offer !== null || b.subscribed));
  // Billing that was stopped after the free months leaves no days more: they would be free, and again each time it was set up and stopped.
  const ended = !isLive(b) && b.status !== null && b.current_period_end !== null && b.current_period_end > b.free_until;
  await rows.setUnpaid(appId, owed ? new Date(now.getTime() - (ended ? GRACE : 0)).toISOString() : null);
  b = (await rows.get(appId)) ?? b;

  if (!isLive(b) && free && charged && offer && Date.parse(b.free_until) - now.getTime() <= FREE_TOLD) {
    const { free_until: on } = b, total = month.total_minor;
    await tell(store, b, on, to => ({ kind: 'free_ending', on, total: total ? clinicSum(to, total, offer.currency) : null }));
  }
  if (isLive(b) && b.over_since === null && ceiling !== null && offer && !month.free && month.total_minor !== null && month.total_minor >= ceiling * NEAR) {
    const total = month.total_minor, most = ceiling;
    await tell(store, b, `${month.to}:${most}`, to => ({ kind: 'near', total: clinicSum(to, total, offer.currency), most: clinicSum(to, most, offer.currency) }));
  }
  if (b.unpaid_since) {
    const since = b.unpaid_since, until = stopsAt(b)!, left = Date.parse(until) - now.getTime();
    const why = b.status !== null && b.status !== 'canceled' ? 'payment' as const : 'set_up' as const;
    if (left <= 0) await tell(store, b, since, () => ({ kind: 'stopped' }));
    else if (left <= STOP_TOLD) await tell(store, b, since, () => ({ kind: 'stopping', until }));
    // One that waits for an agreement was told so above.
    else if (b.over_since === null) await tell(store, b, since, () => ({ kind: 'unpaid', why, until }));
  }
}

/** The hourly pass over every app. One that fails is said and the rest go on. Answers how many failed, by throwing where any did: the job is then seen to have failed. */
export async function reviewClinicApps(store: AccountsStore, now = new Date()): Promise<void> {
  if (!billingOn()) return;
  // Counts older than any month still to be told (one waits thirty days at most at billing).
  await store.clinicBilling.pruneReads(new Date(now.getTime() - 100 * DAY).toISOString().slice(0, 10));
  let failed = 0;
  for (const { id } of await store.clinicBilling.apps()) {
    try { await reviewApp(store, id, now); } catch (err) { failed++; logger.warn('how an app stands with paying for its clinics could not be read', { app: id, reason: reasonOf(err) }); }
  }
  if (failed > 0) throw new Error(`${failed} clinic apps could not be reviewed`);
}

/** What Spine does about billing's events for an app: its row is brought up to them, and a month asked for is told. Throwing has the event come again. */
export async function onClinicEvent(event: BillingEvent, at: { appId: string; payer: number }): Promise<void> {
  const store = getAccountsStore();
  const b = await store.clinicBilling.get(at.appId);
  // Of a payer who left, or an app that is gone: nothing of it is the app's now.
  if (!b || b.payer !== at.payer) return;
  switch (event.type) {
    case 'subscription.changed':
      if (event.data.subscription.plan !== CLINICS_PLAN) { logger.error('billing has a subscription of an app to a product that is not the clinics’', { app: at.appId, product: event.data.subscription.plan }); return; }
      await keepSubscription(store, at.appId, at.payer, event.data.subscription);
      break;
    case 'use.needed': await settle(store, b, { from: event.data.period_from, to: event.data.period_end }); break;
    case 'use.over_ceiling': break;
    case 'payment.succeeded': {
      // How the plan stands is read first: one that ended just after it was paid left nothing owed.
      const { subscription } = await customerNow(clinicCustomer(b), { refresh: true });
      if (subscription?.plan === CLINICS_PLAN) await keepSubscription(store, at.appId, at.payer, subscription);
      await store.clinicBilling.settled(at.appId);
      break;
    }
    case 'invoice.made': {
      const { number, credit, total_minor: total, currency } = event.data;
      if (invoiceMailOn()) await tell(store, b, number, to => ({ kind: 'invoice', number, credit, total: total !== null && currency ? clinicSum(to, Math.abs(total), currency) : null }));
      return;
    }
    default: return;
  }
  // What follows is made up for by the next hour's pass where billing does not answer now.
  await reviewApp(store, at.appId).catch(err => logger.warn('how an app stands with paying for its clinics could not be read', { app: at.appId, reason: reasonOf(err) }));
}

/** Reads the subscription anew from billing, for the page that waits for it. Where billing does not answer, Spine's row stands. */
async function inStep(store: AccountsStore, b: AppBilling, refresh: boolean): Promise<AppBilling> {
  try {
    const { subscription } = await customerNow(clinicCustomer(b), { refresh });
    if (subscription?.plan === CLINICS_PLAN && (await keepSubscription(store, b.app_id, b.payer, subscription))) await reviewApp(store, b.app_id);
  } catch (err) { logger.warn('billing did not say how an app stands; Spine’s own row is shown', { app: b.app_id, reason: reasonOf(err) }); }
  return (await store.clinicBilling.get(b.app_id)) ?? b;
}

/** What the developer is shown: what each clinic used this month and what it comes to, and how the app stands. Null where clinic plans are not on sale and the app never had one. */
export async function clinicBillingView(store: AccountsStore, appId: string, { paid = false, now = new Date() }: { paid?: boolean; now?: Date } = {}) {
  const offer = clinicOfferOf(await pricesNow());
  let b = await store.clinicBilling.get(appId);
  if (!b && offer) { await reviewApp(store, appId, now); b = await store.clinicBilling.get(appId); }
  if (!b || (!offer && !b.subscribed)) return null;
  if (b.status !== null || paid) b = await inStep(store, b, paid);
  let period = thisMonth(now), ceiling: number | null = null, over: { total_minor: number } | null = null;
  if (isLive(b)) {
    try {
      const bill = await useSoFar(clinicCustomer(b));
      if (bill) { period = bill.period; ceiling = bill.ceiling_minor; }
      if (bill?.state === 'over_ceiling') over = { total_minor: bill.total_minor };
    } catch (err) { logger.warn('billing did not say what an app’s month comes to', { app: appId, reason: reasonOf(err) }); }
  }
  const month = await monthOf(store, b, offer, period);
  return {
    enabled: true as const, currency: offer?.currency ?? null, prices: offer?.prices ?? null, free_until: b.free_until,
    period: { from: month.from, to: month.to, free: month.free }, clinics: month.clinics.map(({ id, name, treated, patients, stored_bytes, read_bytes, charge }) => ({ id, name, treated, patients, stored_bytes, read_bytes, charge })),
    total_minor: month.total_minor, ceiling_minor: ceiling, over,
    subscription: b.status === null ? null : { status: b.status, live: isLive(b), ends_at: b.cancel_scheduled || b.status === 'canceled' ? b.current_period_end : null },
    had_plan: b.subscribed, unpaid_since: b.unpaid_since, month_unpaid: b.month_unpaid, stops_at: stopsAt(b), stopped: isStopped(b, now.getTime()),
  };
}
export type ClinicBillingView = NonNullable<Awaited<ReturnType<typeof clinicBillingView>>>;

/**
 * An account that leaves billing takes its apps' payers with it: the card of each is deleted there, and the app waits for its next developer as one that is not paid for. The months still
 * running are not charged.
 */
export async function appsLeaveBilling(store: AccountsStore, userId: string): Promise<void> {
  for (const app of await store.apps.mine(userId)) {
    const b = await store.clinicBilling.get(app.id);
    if (!b) continue;
    try { await billing().deleteCustomer(clinicCustomer(b)); } catch (err) {
      if (!(err instanceof BillingError && (err.status === 404 || err.status === 410))) throw err;
    } finally { forgetCustomer(clinicCustomer(b)); }
    await store.clinicBilling.payerLeft(app.id, b.payer);
  }
}
