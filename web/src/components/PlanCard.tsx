import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { api } from '../api';
import { openProviderPage, planChanged, useBilling } from '../billing';
import { RETRIED, checkoutProblem, retriedAs, useCheckout, type Retried } from '../checkout';
import { useI18n } from '../i18n';
import { useFormat } from '../format';
import { Notice } from './AuthCard';
import { action, buttonClass } from './buttons';
import ArchiveProgress from './ArchiveProgress';
import InvoiceList, { type InvoiceRow } from './InvoiceList';
import { offerPlans, trialDaysLeft, wantsToBuy } from '../plan-offer';
import { extraPages, importLeft } from '../reading-estimate';

/** How many invoices the plan card lists; the rest are on their own page. */
const RECENT_INVOICES = 5;

/** The account's plan: what it is, what has been used, and the ways to change it. Shows nothing on an instance with no plans. */
export default function PlanCard() {
  const { t, tn } = useI18n();
  const format = useFormat();
  const billing = useBilling();
  const [failed, setError] = useState('');
  const [working, setBusy] = useState(false);
  const checkout = useCheckout();
  const error = failed || checkout.error;
  const busy = working || checkout.busy;
  // The account's invoices, and the confirmation of a withdrawal from the purchase.
  const [invoices, setInvoices] = useState<InvoiceRow[]>([]);
  const [invoiceTotal, setInvoiceTotal] = useState(0);
  const [withdrawing, setWithdrawing] = useState(false);
  const [retried, setRetried] = useState<Retried | null>(null);
  // The card is changed on the provider's page, in a tab of its own (`openProviderPage`): what the plan says is read again when this tab is shown again or the
  // other tab says it is back, since it is the billing service's message to this server (not the person's return) that changes it.
  useEffect(() => {
    const back = () => { if (document.visibilityState === 'visible') planChanged(); };
    const shown = (e: PageTransitionEvent) => { if (e.persisted) planChanged(); };
    document.addEventListener('visibilitychange', back);
    window.addEventListener('pageshow', shown);
    return () => { document.removeEventListener('visibilitychange', back); window.removeEventListener('pageshow', shown); };
  }, []);
  const hasInvoices = !!billing?.enabled;
  useEffect(() => { if (hasInvoices) api.billing.invoices(1, RECENT_INVOICES).then(r => { setInvoices(r.invoices); setInvoiceTotal(r.total); }).catch(() => undefined); }, [hasInvoices]);
  if (!billing?.enabled || !billing.plan) return null;

  const day = (iso: string) => format.date(iso);
  const go = async (start: () => Promise<{ url: string }>) => {
    setError('');
    setBusy(true);
    try {
      // The provider's page, not ours, in a tab of its own: the card is typed there, nothing of it ever reaches this server, and this tab stays open, records and all.
      await openProviderPage(start);
      setBusy(false);
    } catch (err) {
      setError(checkoutProblem(err, t('Could not open the payment page'), t));
      setBusy(false);
    }
  };
  /** Stops the plan at the end of what is paid, or sets it to renew again: one press each way, until it has ended. */
  const renew = async (renews: boolean) => {
    setError('');
    setBusy(true);
    try { await api.billing.renewal(renews); planChanged(); } catch (err) { setError(checkoutProblem(err, t('Something went wrong. Try again.'), t)); }
    setBusy(false);
  };
  const withdraw = async () => {
    setError('');
    setBusy(true);
    try { await api.billing.withdraw(); setWithdrawing(false); planChanged(); } catch (err) { setError(checkoutProblem(err, t('Could not send the withdrawal request'), t)); }
    setBusy(false);
  };
  // A payment that failed, charged again now: the provider's own retries come days apart, and someone who just changed the card should not wait for them.
  const retry = async () => {
    setError('');
    setBusy(true);
    try {
      const outcome = await api.billing.retry();
      if (outcome.status === 'confirm') { window.location.href = outcome.url; return; }
      setRetried(outcome.status);
      // The billing service tells the server by its own message, a few seconds later.
      if (outcome.status !== 'declined') window.setTimeout(planChanged, 4000);
    } catch (err) {
      const outcome = retriedAs(err);
      if (outcome) { setRetried(outcome); planChanged(); } else setError(checkoutProblem(err, t('Could not try the payment again'), t));
    }
    setBusy(false);
  };
  const { plan, subscription, ai, vault, shares, prices } = billing;
  const sub = subscription;
  const name = plan === 'family' ? t('Family') : plan === 'premium' ? t('Premium') : plan === 'essential' ? t('Essential') : plan === 'trial' ? t('Free trial') : t('Free');
  // The amounts are the billing service's, in the currency of its prices; where it cannot say what they are, nothing is offered for sale.
  const money = (n: number) => format.amount(n, prices?.currency ?? 'EUR');
  const paid = plan === 'essential' || plan === 'premium' || plan === 'family';
  // A plan that runs and renews can be cancelled; one that is ending, was granted, or is a seat in someone else's has nothing to cancel, and neither has any while the billing service does not answer.
  const cancellable = !!billing.can_renew && !!sub && !sub.ends_at && billing.seat !== 'member';
  // Trying the payment again found it paid, or nothing owed: what asked for it is not shown while the plan is read again.
  const settled = retried === 'paid' || retried === 'nothing';
  const failing = sub?.status === 'past_due' && sub.provider !== 'operator' && !sub.ends_at;
  // The trial's questions and translated pages are totals for the whole trial, shown from the first day. They are the trial's only: a plan that gives none of a thing (the free one) has no total of it to show or to use up.
  const inTrial = plan === 'trial';
  const chat = inTrial && ai?.chat.allowance ? ai.chat : null;
  const translation = inTrial && ai?.translation.allowance ? ai.translation : null;
  const trialUsedUp = inTrial && ((!!chat && chat.used >= chat.allowance!) || (!!translation && translation.used >= translation.allowance!) || (!!ai && !!ai.reading.allowance && ai.reading.used >= ai.reading.allowance));
  // Only adding has an allowance (the pages read); using is not limited, so questions, translation and link traffic are not shown here (the "Your archive" section says what was done).
  const bar = (used: number, of: number) => (
    <span className="block h-1.5 mt-1 rounded bg-gray-200" role="presentation"><span className="block h-1.5 rounded bg-brand-500" style={{ width: `${of > 0 ? Math.min(100, Math.max(1.5, Math.round((used / of) * 100))) : 0}%` }} /></span>
  );
  const r = ai?.reading;
  const reading = {
    left: r && r.allowance !== null ? Math.max(0, r.allowance - r.used) : 0,
    nearly: !!r && r.allowance !== null && r.allowance > 0 && Math.max(r.used / r.allowance, r.own_cap ? (r.own_used ?? 0) / r.own_cap : 0) >= 0.8,
    ownNearly: !!r && !!r.own_cap && (r.own_used ?? 0) / r.own_cap >= 0.8,
  };
  // The trial's own totals, each as a share used: the plans are offered late in the trial or when one is nearly used (`plan-offer.ts`).
  const shares_ = [r && r.allowance !== null && r.allowance > 0 ? r.used / r.allowance : 0, chat ? chat.used / chat.allowance! : 0, translation ? translation.used / translation.allowance! : 0];
  const offer = wantsToBuy(useLocation().search) || offerPlans({ plan, trialEndsAt: billing.trial_ends_at, used: plan === 'trial' ? shares_ : [] });
  // A subscription the provider bills, with no day said for its end or its renewal: the server has the purchase and not yet the provider's word of the subscription.
  const renewalUnknown = !!sub && sub.provider !== 'operator' && !sub.ends_at && !sub.renews_at;
  // A withdrawal asked for ends the plan: nothing renews, and there is nothing to change, cancel or add to. What it means is said where the renewal was.
  const withdrawn = !!billing.withdrawal?.requested;
  return (
    <section className="bg-white border border-gray-200 rounded-lg p-5 mt-6">
      {/* The trial is named once, with its days beside it. */}
      <h2 className="font-medium text-gray-900 mb-1">{t('Your plan')}: {name}{plan === 'trial' && billing.trial_ends_at && `, ${tn(trialDaysLeft(billing.trial_ends_at), '{n} day left', '{n} days left')}`}</h2>
      {plan === 'trial' && billing.trial_ends_at && <p className="text-sm text-gray-500 mb-3">{t('Everything is included until {when}, up to the totals below. After that you are on the free plan unless you choose a paid one: your archive stays visible and you can export it.', { when: day(billing.trial_ends_at) })}</p>}
      {plan === 'free' && <p className="text-sm text-gray-500 mb-3">{t('The free plan keeps your records, the timeline, search, export, the emergency card and one share link. Questions, connections and approving visitors are part of Essential and Premium, and translation of Premium.')}</p>}
      {/* A payment that is failing is not a renewal to come: the day is not said above the sentence that says so. Nor is a day the provider has not said yet (the minute after a purchase). */}
      {withdrawn && <p className="text-sm text-gray-700 mb-3">{t('You have withdrawn from this purchase. Your plan ends, and within 14 days we pay back what you paid less the days that have passed; the confirmation is in your email.')}</p>}
      {sub && !withdrawn && (!(failing || renewalUnknown) || sub.founding) && (
        <p className="text-sm text-gray-500 mb-3">
          {sub.provider === 'operator'
            ? t('Granted to your account until {when}.', { when: day(sub.ends_at ?? '') })
            : sub.ends_at
              ? t('Your subscription ends on {when}; you keep {plan} until then.', { when: day(sub.ends_at), plan: name })
              : failing || !sub.renews_at ? null
              : typeof sub.renews_minor === 'number' && sub.currency
                ? t('Renews on {when} at {amount}.', { when: day(sub.renews_at), amount: format.money(sub.renews_minor, sub.currency) })
                : t('Renews on {when}.', { when: day(sub.renews_at) })}
          {sub.founding && ` ${t('Founding member price, kept for as long as you stay subscribed.')}`}
        </p>
      )}
      {/* A payment that did not go through comes first, with what settles it: before the allowances and anything that is sold. */}
      {sub?.status === 'past_due' && !settled && (
        <div className="mb-3">
        <p className="text-sm text-amber-700 mb-3">
          {sub.stops_at
            ? t('Your last payment did not go through. Your plan stops on {date} unless it goes through: update your payment method, or try the payment again.', { date: day(sub.stops_at) })
            : t('Your last payment did not go through. It is tried again over the next days, and your plan continues meanwhile; update your payment method to keep it.')}
        </p>
        {billing.can_manage && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
            <button disabled={busy} onClick={() => go(() => api.billing.portal())} className={buttonClass}>{t('Update payment method')}</button>
            <button disabled={busy} onClick={() => void retry()} className={action({ kind: 'outlined' })}>{t('Try the payment again')}</button>
          </div>
        )}
        </div>
      )}
      {/* Paused by the provider after the payment failed at every retry: the free plan's limits meanwhile, the records kept, and paying resumes the plan as it was. */}
      {billing.paused && billing.can_manage && !settled && (
        <div className="mb-3">
          <p className="text-sm text-amber-700 mb-3">{t('Your paid plan is paused: its payment did not go through. Your records are all here; the free plan’s limits apply until the payment is made, and then your plan resumes as it was.')}</p>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
            <button disabled={busy} onClick={() => go(() => api.billing.portal())} className={buttonClass}>{t('Update payment method')}</button>
            <button disabled={busy} onClick={() => void retry()} className={action({ kind: 'outlined' })}>{t('Try the payment again')}</button>
            {billing.can_renew && <button disabled={busy} onClick={() => void renew(false)} className="text-brand-600 hover:underline">{t('Cancel plan')}</button>}
          </div>
        </div>
      )}
      {retried && <p role={settled ? 'status' : 'alert'} className={`text-sm mb-3 ${settled ? 'text-gray-700' : 'text-red-700'}`}>{t(RETRIED[retried])}</p>}

      <ul className="text-sm text-gray-700 space-y-3 mb-4">
        {ai && ai.reading.allowance !== null && (
          <li className={reading.nearly ? 'text-amber-700' : undefined}>
            {ai.reading.own_cap !== undefined
              ? tn(reading.left, 'Shared with your household: you can add {n} page {when}', 'Shared with your household: you can add {n} pages {when}', { when: ai.period === 'month' ? t('this month') : t('in the trial') })
              : tn(reading.left, 'You can add {n} page {when}', 'You can add {n} pages {when}', { when: ai.period === 'month' ? t('this month') : t('in the trial') })}
            {ai.reading.own_cap !== undefined && reading.ownNearly && ` · ${t('your part: {left} of {cap} left', { left: Math.max(0, ai.reading.own_cap - (ai.reading.own_used ?? 0)), cap: ai.reading.own_cap })}`}
            {ai.reading.monthly !== undefined && <span className="block text-xs text-gray-500">{t('{n} more every month; what you do not use is kept for up to three months.', { n: ai.reading.monthly })}</span>}
            {reading.nearly && <span className="block text-xs">{ai.period === 'month' ? t('You can add more next month, or upgrade.') : t('The trial’s pages do not start again. Choose a plan to add more.')}</span>}
            {bar(ai.reading.used, ai.reading.allowance)}
          </li>
        )}
        {chat && <li className={chat.used >= chat.allowance! ? 'text-amber-700' : undefined}>{t('Questions in the trial: {used} of {allowance}', { used: chat.used, allowance: chat.allowance! })}{bar(chat.used, chat.allowance!)}</li>}
        {translation && <li className={translation.used >= translation.allowance! ? 'text-amber-700' : undefined}>{t('Translated pages in the trial: {used} of {allowance}', { used: translation.used, allowance: translation.allowance! })}{bar(translation.used, translation.allowance!)}</li>}
        {extraPages(billing) > 0 && (
          <li>
            {/* Where every extra page is the yearly plan's one-off allowance, one line says so; a top-up beside it is told apart below. */}
            {importLeft(billing) === extraPages(billing) ? t('Extra pages: {n} left, the one-off allowance for your archive.', { n: extraPages(billing) }) : t('Extra pages: {n} left', { n: extraPages(billing) })}
            {importLeft(billing) > 0 && importLeft(billing) < extraPages(billing) && <span className="block text-xs text-gray-500">{t('{n} of them are the one-off allowance for your archive that comes with the yearly plan. They are used after this month’s pages.', { n: importLeft(billing) })}</span>}
          </li>
        )}
        {!!billing.limits?.topup_left && billing.limits.pages === null && plan === 'free' && <li>{tn(billing.limits.topup_left, 'You still have {n} page of a top-up: you can add it on the free plan too, beyond the pages it keeps.', 'You still have {n} pages of a top-up: you can add them on the free plan too, beyond the pages it keeps.')}</li>}
        {!!billing.limits?.pages_bonus && <li>{t('Pages you can keep: {n}, with {bonus} from invitations', { n: billing.limits.pages!, bonus: billing.limits.pages_bonus })}</li>}
        {vault && <li>{t('Storage: {used} of {limit} used', { used: format.bytes(vault.used_bytes), limit: format.bytes(vault.limit_bytes) })}{bar(vault.used_bytes, vault.limit_bytes)}</li>}
        {billing.people && <li>{t('People: up to {n}', { n: billing.people.limit })}</li>}
        {/* Share links are limited only on the free plan; on a paid plan nothing about them is a limit to show. */}
        {billing.links && billing.links.views.allowance !== null && <li>{t('Share link views: {used} of {allowance}', { used: billing.links.views.used, allowance: billing.links.views.allowance })} {t('this month')}</li>}
        {shares && shares.limit !== null && <li>{t('Share links: {live} live of {limit}', { live: shares.live, limit: shares.limit })}</li>}
      </ul>
      <ArchiveProgress />

      {error && <Notice kind="error">{error}</Notice>}
      {/* On every plan it is sold for, from the first day; the month's pages running out changes what is said of it and makes the button the prominent one. */}
      {!withdrawn && billing.addons?.page_topup.buyable && prices?.addons?.page_topup !== undefined && (
        <div className="space-y-1 mb-3">
          <p className="text-sm text-gray-700">{reading.nearly
            ? t('Running out of pages? A top-up adds 100 pages that do not expire with the month. A bigger plan gives more pages every month, for less each.')
            : t('100 more pages, bought once. They do not run out at the end of the month.')}</p>
          <button type="button" disabled={busy} onClick={() => void checkout.buy({ addon: 'page_topup' })} className={reading.nearly ? buttonClass : action({ kind: 'outlined' })}>{t('Add 100 pages for {price}', { price: money(prices.addons.page_topup) })}</button>
        </div>
      )}
      {trialUsedUp && <p className="text-sm text-amber-700 mb-3">{t('You have used up one of the trial’s totals. Your archive stays visible and you can export it; to add, ask or translate more, choose a plan.')}{!!billing.founding && ` ${t('Premium by the year is at the founding price while places are left.')}`}</p>}
      {/* The plans, and buying one, are on their own page (`/plans`): here, a way there, made prominent when the trial nears its end or a total is used up. */}
      {/* Not while a withdrawal is being paid back: nothing is sold until it is. */}
      {!paid && !withdrawn && prices && (
        <p className="mb-3 text-sm">
          <Link to="/plans" className={offer ? `${action({ size: 'lg' })} inline-block text-center` : action({ kind: 'outlined' })}>{t('Choose a plan')}</Link>
        </p>
      )}
      {/* What is done with a subscription, shown while there is one: an account the provider knows from a plan that has ended has its invoices below and the plans above. */}
      {billing.can_manage && sub && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
          {paid && !withdrawn && billing.seat !== 'member' && !sub?.ends_at && <Link to="/plans" className={action({ kind: 'outlined' })}>{t('Change plan')}</Link>}
          {/* A plan that was cancelled and has not ended yet is kept by setting it to renew again. */}
          {billing.can_renew && !withdrawn && billing.seat !== 'member' && !!sub.ends_at && <button disabled={busy} onClick={() => void renew(true)} className={action({ kind: 'outlined' })}>{t('Keep {plan}', { plan: name })}</button>}
          {/* An ending plan is not changed; the plans are still there to read, and to choose from when it ends. */}
          {paid && !withdrawn && billing.seat !== 'member' && !!sub?.ends_at && <Link to="/plans" className="text-brand-600 hover:underline">{t('See all plans')}</Link>}
          {cancellable && !withdrawn && <button disabled={busy} onClick={() => void renew(false)} className="text-brand-600 hover:underline">{t('Cancel plan')}</button>}
          {/* The same page as "Update payment method", which stands above while a payment is owed: said once. */}
          {sub.status !== 'past_due' && <button disabled={busy} onClick={() => go(() => api.billing.portal())} className="text-brand-600 hover:underline">{t('Change card')}</button>}
        </div>
      )}
      {billing.can_manage && cancellable && !withdrawn && sub?.renews_at && <p className="text-xs text-gray-500 mt-2">{t('Cancelling stops the renewal: you keep {plan} until {when}.', { plan: name, when: day(sub.renews_at) })}</p>}
      {/* Withdrawing is the other way out, for fourteen days: it asks for the money back, so it is said apart from cancelling. */}
      {billing.can_manage && billing.withdrawal?.allowed && (
        <p className="text-xs text-gray-500 mt-1">
          {t('Bought in the last 14 days? You can withdraw instead and get your money back.')}{' '}
          <button disabled={busy} onClick={() => setWithdrawing(true)} className="text-brand-600 hover:underline">{t('Withdraw from this purchase')}</button>
        </p>
      )}
      {withdrawing && (
        <div className="mt-3 border border-gray-200 rounded-lg p-3 space-y-2">
          <p className="text-sm text-gray-700">{t('You can withdraw from this purchase within 14 days of buying it, with no reason given. Your plan ends, and within 14 days we pay back what you paid less the days that have passed, to the way you paid. We confirm by email at once.')}</p>
          {billing.withdrawal?.until && <p className="text-xs text-gray-500">{t('You can ask until {date}.', { date: day(billing.withdrawal.until) })}</p>}
          <p className="text-xs text-gray-500">{t('Cancelling is something else: it stops the renewal and you keep the plan to the end of what you paid for, with nothing paid back.')}</p>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <button disabled={busy} onClick={() => void withdraw()} className={action({ kind: 'outlined' })}>{t('Withdraw and end my plan')}</button>
            <button type="button" disabled={busy} onClick={() => setWithdrawing(false)} className="text-sm text-brand-600 hover:underline">{t('Keep my plan')}</button>
          </div>
        </div>
      )}
      {invoices.length > 0 && (
        <div className="mt-4">
          <h3 className="text-sm font-medium text-gray-900 mb-1">{t('Invoices')}</h3>
          <InvoiceList invoices={invoices} />
          {invoiceTotal > invoices.length && <Link to="/account/invoices" className="mt-2 inline-block text-sm text-brand-600 hover:underline">{t('All invoices ({count})', { count: invoiceTotal })}</Link>}
        </div>
      )}
    </section>
  );
}
