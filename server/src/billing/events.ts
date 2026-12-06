import type { BillingEvent, Subscription, SubscriptionChange } from 'billing-client/index.js';
import { getAccountsStore } from 'spine-core/store/index.js';
import type { AccountsStore } from 'spine-core/store/types.js';
import { subscriptionEntitles } from 'spine-core/billing/plans.js';
import { getMailer, sendQuietly } from '../mail/index.js';
import { recipientOf } from '../mail/i18n.js';
import { grantOnce, takeBack, type Addon } from '../plans/addons.js';
import { noteInviteePurchase } from '../plans/invitations.js';
import { invoiceReadyMail } from '../plans/invoice-mail.js';
import { paymentFailedMail, planPausedMail, planResumedMail } from '../plans/plan-mail.js';
import { withdrawalAcceptedMail } from '../plans/withdrawal-mail.js';
import { utcDay } from '../plans/window.js';
import { logFailure } from '../failure.js';
import { invoiceMailOn } from './settings.js';
import { EARLIER_FOUNDING_MARK, keepPlan, noteWithdrawal } from './subscription.js';

/**
 * Spine's reactions to what billing tells it (docs/billing-service.md, "Events to the app"), in Spine's own terms: what its plans, seats and gates read (its copy of the
 * subscription), a founding place taken, an invitation rewarded, the pages of a top-up given and taken back, and its own mails, in the person's language. Billing in this process
 * delivers each event here at once (`client.ts`); the service of step 2 posts the same events to Spine's webhook, which checks the signature (`verifyEvent`) and calls this.
 * Throwing tells billing the event was not applied, so it comes again; what is done once (a founding place, a top-up's pages) is claimed under the account first.
 */
export async function onBillingEvent(event: BillingEvent): Promise<void> {
  const store = getAccountsStore();
  switch (event.type) {
    case 'subscription.changed': return subscriptionChanged(store, event.data.customer, event.data.subscription, event.data.changes, new Date(event.at));
    case 'payment.succeeded': {
      const { customer, payment, bought } = event.data;
      if (bought.kind !== 'addon' || !(await store.users.findById(customer))) return;
      // Applied once per payment, whatever number of times billing tells of it (`plans/addons.ts`); a failure is billing's to send again.
      if (await grantOnce(store, customer, bought.addon as Addon, payment)) {
        await store.metrics.bump(`addon_${bought.addon}`, utcDay(new Date(event.at)));
        await store.metrics.bump('paid_event', utcDay(new Date(event.at)));
      }
      return;
    }
    case 'payment.refunded': {
      const { customer, payments, amount_minor: refunded, paid_minor: paid } = event.data;
      // What a thing bought once gave is taken back, in the share paid back (SECURITY.md S-135); a plan's refund changes nothing here (its subscription's own event does).
      if (!customer || !paid || !(await store.users.findById(customer))) return;
      for (const payment of payments) await takeBack(store, customer, payment, refunded, paid);
      return;
    }
    case 'invoice.made': return invoiceMade(store, event.data);
    case 'withdrawal.decided': {
      // Decided: the request is no longer open (`subscription.ts`), before anything is mailed.
      await noteWithdrawal(store, event.data.customer, null);
      const user = await store.users.findById(event.data.customer);
      if (user) await sendQuietly(withdrawalAcceptedMail(recipientOf(user), event.data.refunded_minor, event.data.currency), 'a withdrawal mail');
      return;
    }
  }
}

/** The mail a change of the subscription calls for: a payment that did not go through (from a plan that was paid), a plan paused, one back once paid. */
const MAILS: Array<[SubscriptionChange, typeof paymentFailedMail]> = [['payment_failed', paymentFailedMail], ['paused', planPausedMail], ['resumed', planResumedMail]];

async function subscriptionChanged(store: AccountsStore, userId: string, sub: Subscription, changes: SubscriptionChange[], at: Date): Promise<void> {
  // An account that is gone has no copy to keep (billing tells of a deleted customer's subscription only to alert its operator).
  if (!(await store.users.findById(userId))) return;
  // Spine's copy of the subscription (`subscription.ts`), what its plans, seats and gates read: a later word replaces it, an earlier one (repeated or late) does not.
  await keepPlan(store, userId, sub, at.toISOString());
  // A founding place is taken for good the first time an account has the founding price: counted once, by the day and with no account in the count, so it is not given back
  // when the subscription ends or the account is deleted (the founding price is for the first who ever bought it). The account's mark in its copy makes it once; one marked
  // before the copy was counted then.
  if (sub.founding && (await store.plans.takeFounding(userId)) && (await store.usage.aiUsed(userId, EARLIER_FOUNDING_MARK)) === 0) await store.metrics.bump('founding_taken', utcDay(new Date()));
  // The first plan an invited account buys rewards whoever invited it (`plans/invitations.ts`), once its fourteen days have passed; a plan the operator gave is no purchase.
  if (!sub.granted && subscriptionEntitles(sub, at)) await noteInviteePurchase(store, userId).catch(logFailure('rewarding an invitation', { account: userId }));
  const mail = MAILS.find(([change]) => changes.includes(change));
  if (!mail || !getMailer().enabled) return;
  const user = await store.users.findById(userId);
  if (user) await sendQuietly(mail[1](user), 'a mail about a plan’s payment', { which: mail[0] });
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
  await mailer.send(invoiceReadyMail(recipientOf(user), {
    number: made.number, credit: made.credit, reason: made.reason, what: made.what, totalMinor: made.total_minor, currency: made.currency,
    renewal: made.next_payment,
  }));
}
