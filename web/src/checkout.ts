import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { openCheckout, openUse, openWithdrawal } from '@omn-edge/onorat-client/checkout';
import { api, ApiError, type Purchase } from './api';
import { planChanged } from './billing';
import { msg, useI18n } from './i18n';

/** A refusal in the screens' own words: the server's sentence is English and written for a log, so only its code is read. */
const PROBLEMS: Record<string, string> = {
  already_subscribed: msg('You already have a plan. Change it on the plans page.'),
  plan_just_paid: msg('You have just paid for a plan. It shows here within a minute.'),
  payment_owed: msg('Your last payment did not go through and may still be tried again. You can choose a plan once it is paid or is no longer tried; your account page shows how to pay it.'),
  withdrawal_open: msg('You have withdrawn from your last purchase. You can choose a plan again once it has been paid back.'),
  plan_not_offered: msg('This is not sold for your account.'),
  not_the_payer: msg('Your account holds a seat in another account’s plan: the account that pays for it chooses the plan.'),
  founding_gone: msg('The last founding place has just been taken. The price shown now is the usual one.'),
  customer_deleted: msg('The deletion of your account has begun and is not finished, so nothing can be bought. Delete the account again on your account page to finish it, or write to us.'),
  billing_unreachable: msg('The payment service does not answer just now. Try again in a moment.'),
};
export function checkoutProblem(err: unknown, otherwise: string, t: (s: string) => string = s => s): string {
  const words = err instanceof ApiError && err.code ? PROBLEMS[err.code] : undefined;
  return words ? t(words) : otherwise;
}

/** The same pages for a clinic app's developer (`components/ClinicBilling.tsx`), which follows them in its own way: this file is the one that opens the service's pages (S16). */
export { openCheckout, openUse };

/** What trying a failed payment again came to, in the plan card's words. */
export type Retried = 'paid' | 'declined' | 'nothing';
export const RETRIED: Record<Retried, string> = {
  paid: msg('The payment went through. Your plan goes on.'),
  declined: msg('The payment was refused again. Update your payment method, then try again.'),
  nothing: msg('Nothing is owed, so nothing was charged.'),
};
/** The same for what an app's clinics used, where there is no plan that goes on. */
export const RETRIED_APP: Record<Retried, string> = { ...RETRIED, paid: msg('The payment went through.') };
/** A refusal that is an outcome and no problem: nothing is owed any more (paid meanwhile, in another tab or by the provider's own next try). */
export const retriedAs = (err: unknown): Retried | null => (err instanceof ApiError && err.code === 'nothing_owed' ? 'nothing' : null);

/** The path in this app of the address the buyer comes back to. The client has checked that it is this site's. */
export const pathOf = (address: string): string => { const { pathname, search } = new URL(address); return pathname + search; };

/**
 * Buying: the billing service's payment page opens over this one, in a frame, and asks for the details for the invoice, a code, the consent and the card. None of it is typed in Spine
 * or reaches it. Paid, the app goes on to `/checkout/done` (`pages/CheckoutDone.tsx`) without loading anew, so the records stay open; that it was paid is the server's to learn, from
 * the signed event. Closed without paying, the person is where they were. Where the page cannot be framed (a proxy whose policy does not name the service, an address not saved there),
 * the client sends this tab to the page itself, which comes back to the same address. `busy` stays on until the page has gone, so a second press starts nothing; where the browser
 * brings this page back as it was (Back), it is off again.
 *
 * `withdraw` opens the service's page to withdraw from a purchase the same way. The service confirms the withdrawal by mail and tells the server; closed, how the account stands is read again.
 */
export function useCheckout(): { buy: (what: Purchase) => Promise<void>; withdraw: () => Promise<void>; busy: boolean; error: string } {
  const { t } = useI18n();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const shown = (e: PageTransitionEvent) => { if (e.persisted) setBusy(false); };
    window.addEventListener('pageshow', shown);
    return () => window.removeEventListener('pageshow', shown);
  }, []);
  const buy = useCallback(async (what: Purchase) => {
    setError('');
    setBusy(true);
    try {
      const { url } = await api.billing.checkout(what);
      openCheckout(url, {
        onDone: back => {
          setBusy(false);
          navigate(pathOf(back));
          // A session that ended while the page was open: the address is loaded anew, which asks to sign in and comes back to it.
          api.billing.get({ paid: true }).catch(err => { if (err instanceof ApiError && err.status === 401) window.location.assign(pathOf(back)); });
        },
        // Closed: unpaid, or paid a moment before it was. How the account stands is asked before anything can be bought again.
        onLeft: () => { void api.billing.get({ paid: true }).then(planChanged, () => undefined).finally(() => setBusy(false)); },
      });
    } catch (err) {
      setError(checkoutProblem(err, t('Could not open the payment page'), t));
      // What is on sale, or what the account has, is not what was shown: read again.
      if (err instanceof ApiError && err.code !== 'billing_unreachable') planChanged();
      setBusy(false);
    }
  }, [t, navigate]);
  const withdraw = useCallback(async () => {
    setError('');
    setBusy(true);
    try {
      const { url } = await api.billing.withdrawalPage();
      openWithdrawal(url, { onLeft: () => { void api.billing.get({ paid: true }).then(planChanged, () => undefined).finally(() => setBusy(false)); } });
    } catch (err) {
      setError(checkoutProblem(err, t('Could not open the page to withdraw'), t));
      // What can be withdrawn from is not what was shown: read again.
      if (err instanceof ApiError && err.code !== 'billing_unreachable') planChanged();
      setBusy(false);
    }
  }, [t]);
  return { buy, withdraw, busy, error };
}
