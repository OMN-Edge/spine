import { getAccountsStore } from 'spine-core/store/index.js';
import type { AccountsStore } from 'spine-core/store/types.js';
import { logger } from 'spine-core/logger.js';
import { subscriptionEntitles } from 'spine-core/billing/plans.js';
import { MailRefusedError, getMailer, sendQuietly } from '../mail/index.js';
import { recipientOf } from '../mail/i18n.js';
import { grantOnce, takeBack } from '../plans/addons.js';
import { noteInviteePurchase } from '../plans/invitations.js';
import { invoiceReadyMail } from '../plans/invoice-mail.js';
import { planPausedMail } from '../plans/plan-mail.js';
import { withdrawalDecidedMail } from '../plans/withdrawal-mail.js';
import { utcDay } from '../plans/window.js';
import { logFailure } from '../failure.js';
import { forgetCustomer, forgetPrices, type BillingEvent, type Subscription, type SubscriptionChange } from './client.js';
import { appOfCustomer, onClinicEvent } from './clinics.js';
import { invoiceMailOn } from './settings.js';
import { keepPlan, noteWithdrawal, withdrawalOpenNow } from './subscription.js';
import { topupWithdrawn } from './withdrawal.js';

/**
 * Spine's reactions to what billing tells it (docs/billing.md, "Events"), in Spine's own terms: what its plans, seats and gates read (its copy of the subscription), an invitation
 * rewarded, the pages of a top-up given and taken back (when it is paid back or withdrawn from), and its own mails, in the person's language. The service posts each event signed; `receive.ts` checks it and calls this once.
 * Throwing tells the service the event was not applied, so it comes again; what is done once (a top-up's pages) is claimed under the account first. An event of a kind Spine has no
 * use for (a payment link's, a platform's) changes nothing.
 */
export async function onBillingEvent(event: BillingEvent): Promise<void> {
  const store = getAccountsStore();
  if ('customer' in event.data && event.data.customer) {
    forgetCustomer(event.data.customer);
    // A clinic app's, not an account's (`clinics.ts`).
    const app = appOfCustomer(event.data.customer);
    if (app) return onClinicEvent(event, app);
  }
  switch (event.type) {
    case 'subscription.changed': return subscriptionChanged(store, event.data.customer, event.data.subscription, event.data.changes);
    case 'payment.succeeded': {
      const { customer, payment, bought } = event.data;
      if (!(await store.users.findById(customer))) return;
      // Applied once per payment, whatever number of times billing tells of it (`plans/addons.ts`); a failure is billing's to send again.
      if (bought.kind === 'addon') {
        if (bought.addon !== 'page_topup' || !(await grantOnce(store, customer, bought.addon, payment))) return;
        await store.metrics.bump(`addon_${bought.addon}`, utcDay(new Date(event.at)));
      }
      await store.metrics.bump('paid_event', utcDay(new Date(event.at)));
      return;
    }
    case 'payment.refunded': {
      const { customer, payments, amount_minor: refunded, paid_minor: paid } = event.data;
      // What a thing bought once gave is taken back, in the share paid back (SECURITY.md S-135); a plan's refund changes nothing here (its subscription's own event does).
      if (!customer || !paid || !(await store.users.findById(customer))) return;
      for (const payment of payments) await takeBack(store, customer, payment, event.id, refunded, paid);
      return;
    }
    case 'invoice.made': return invoiceMade(store, event.data);
    case 'withdrawal.requested': {
      // The service has confirmed it to the buyer and told the seller, and ends a plan by itself (`subscription.changed` says so).
      const { customer, payment, bought, requested_at: at } = event.data;
      if (!(await store.users.findById(customer))) return;
      if (payment === null) {
        await noteWithdrawal(store, customer, at);
        // Told late, it may be decided already: billing's answer now is the last word.
        await withdrawalOpenNow(store, customer);
      }
      else if (!bought || (bought.kind === 'addon' && bought.addon === 'page_topup')) await topupWithdrawn(store, customer, payment);
      return;
    }
    case 'withdrawal.decided': {
      const { customer, payment, name, refunded_minor: refunded, currency, reason } = event.data;
      // Decided: the request from a plan is no longer open (`subscription.ts`), before anything is mailed. One from a top-up never held up a plan.
      if (payment === null) await noteWithdrawal(store, customer, null);
      const user = await store.users.findById(customer);
      if (user) await sendQuietly(withdrawalDecidedMail(recipientOf(user), { name, plan: payment === null, refundedMinor: refunded, currency, nothing: reason !== null }), 'a withdrawal mail');
      return;
    }
    default: return;
  }
}

/**
 * The mail a change of the subscription calls for: a plan paused, which says what Spine gives meanwhile. A payment that did not go through, a card that expires and a renewal ahead
 * are the billing service's reminders, and a payment that went through is told by its invoice: one payment, one mail.
 */
async function subscriptionChanged(store: AccountsStore, userId: string, sub: Subscription, changes: SubscriptionChange[]): Promise<void> {
  if (changes.includes('started')) forgetPrices();
  // An account that is gone has no copy to keep.
  if (!(await store.users.findById(userId))) return;
  // Spine's copy of the subscription (`subscription.ts`), what its plans, seats and gates read: a later word replaces it, an earlier one (repeated or late) does not.
  // Nothing follows from a word it refused (a reward, a mail): it is no longer how the account stands. The same event sent again after it failed half way is taken, and finishes.
  if (!(await keepPlan(store, userId, sub))) return;
  // The first plan an invited account buys rewards whoever invited it (`plans/invitations.ts`), once its fourteen days have passed; a plan the operator gave is no purchase.
  if (!sub.granted && subscriptionEntitles(sub, new Date())) await noteInviteePurchase(store, userId).catch(logFailure('rewarding an invitation', { account: userId }));
  if (!changes.includes('paused') || !getMailer().enabled) return;
  const user = await store.users.findById(userId);
  if (user) await sendQuietly(planPausedMail(user), 'a mail about a plan’s payment', { which: 'paused' });
}

/**
 * Tells the account that an invoice or a credit note is ready, by a short mail with a link and nothing attached (and nothing of the records), where `SPINE_INVOICING_MAIL` is on: what
 * was bought and the sum, and a plan's next payment. A credit note that follows a withdrawal paid back is not mailed: the withdrawal's own mail said the sum and that it follows.
 */
async function invoiceMade(store: AccountsStore, made: Extract<BillingEvent, { type: 'invoice.made' }>['data']): Promise<void> {
  const mailer = getMailer();
  if (!mailer.enabled || !invoiceMailOn() || (made.credit && made.after_withdrawal)) return;
  const user = await store.users.findById(made.customer);
  if (!user) return;
  const mail = invoiceReadyMail(recipientOf(user), {
    number: made.number, credit: made.credit, reason: made.reason, what: made.what, totalMinor: made.total_minor, currency: made.currency,
    renewal: made.next_payment,
  });
  try { await mailer.send(mail); } catch (err) {
    // A mail that could not go now is tried again with the event. One the mail provider refuses for what it is (an address it does not take) would be refused each time, twice a day
    // for good: said once in the log, and the invoice is on the account page.
    if (!(err instanceof MailRefusedError)) throw err;
    logger.warn('the mail about an invoice was refused for good and is not tried again', { account: made.customer, reason: err.message });
  }
}
