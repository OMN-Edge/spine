import { useState } from 'react';
import { Link } from 'react-router-dom';
import { isUpgrade, type PaidPlan } from 'spine-core/billing/plans';
import { requestUpgrade, useBilling } from '../billing';
import { useI18n } from '../i18n';
import { useFormat } from '../format';
import { trialDaysLeft } from '../plan-offer';

/**
 * The plans, inside the app: every way to a plan comes here (Buy on the pricing page after signing in, Change plan on the account, Compare in the dialog at a limit). The period is
 * chosen once, at the top. Without a subscription, a plan goes on to the checkout (`Checkout.tsx`); with one, a higher plan is changed to at once, in the dialog that says what it
 * costs now (`UpgradeDialog`), and a smaller one is chosen when this one ends, since the provider's page does not move a plan down here.
 */
type Period = 'year' | 'month';
const ORDER: PaidPlan[] = ['essential', 'premium', 'family'];

export default function Plans() {
  const { t, tn } = useI18n();
  const format = useFormat();
  const billing = useBilling();
  const [period, setPeriod] = useState<Period>(billing?.subscription?.interval ?? 'year');
  if (!billing) return <p className="text-gray-500">{t('Loading…')}</p>;
  if (!billing.enabled || !billing.prices) return <p className="text-gray-700">{t('Plans are not sold on this Spine.')}</p>;

  const prices = billing.prices;
  const money = (n: number) => format.amount(n, prices.currency);
  const current = billing.plan;
  const sub = billing.subscription;
  const subscribed = !!sub && sub.provider === 'stripe' && !!sub.interval && !sub.ends_at && (current === 'essential' || current === 'premium' || current === 'family');
  const member = billing.seat === 'member';
  const sold = (p: PaidPlan) => (p === 'essential' ? !!billing.essential && !!prices.essential : p === 'family' ? !!billing.family && !!prices.family : true);
  const amount = (p: PaidPlan): number | null => {
    if (p === 'premium') return period === 'year' && billing.founding_left ? prices.founding.year : prices.premium[period];
    return (p === 'essential' ? prices.essential : prices.family)?.[period] ?? null;
  };
  const NAME: Record<PaidPlan, string> = { essential: t('Essential'), premium: t('Premium'), family: t('Family') };
  const GIVES: Record<PaidPlan, string[]> = {
    essential: [t('10 pages a month'), t('Questions about your records'), t('2 GB'), t('1 person')],
    premium: [t('30 pages a month'), t('Translation'), ...(period === 'year' ? [t('250 pages once to bring in an archive')] : []), t('5 GB'), t('1 person')],
    family: [t('60 pages a month, shared'), t('Up to 6 people'), t('Children’s records and teenagers’ own accounts'), t('25 GB')],
  };

  /** What a plan's row offers: its checkout, a change now, or a word on why not. */
  const action = (p: PaidPlan) => {
    const primary = p === 'premium';
    const cls = primary
      ? 'inline-flex justify-center rounded bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700'
      : 'inline-flex justify-center rounded border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-900 hover:bg-gray-50';
    if (member) return null;
    if (subscribed) {
      if (p === current && sub!.interval === period) return <span className="rounded-full bg-brand-50 px-2.5 py-1 text-xs font-medium text-brand-700">{t('Your plan')}</span>;
      if (isUpgrade(current as PaidPlan, sub!.interval!, p, period)) return <button type="button" onClick={() => requestUpgrade({ plan: p, interval: period })} className={cls}>{t('Change to {plan}', { plan: NAME[p] })}</button>;
      return <span className="max-w-[14rem] text-right text-xs text-gray-500">{t('Choose it when your plan ends: cancel, and pick it then.')}</span>;
    }
    return <Link to={`/checkout?plan=${p}&interval=${period}`} className={cls}>{t('Choose {plan}', { plan: NAME[p] })}</Link>;
  };

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div className="space-y-2">
        <h1 className="font-display text-[1.75rem] font-normal leading-tight text-gray-900">{t('Plans')}</h1>
        <p className="text-sm text-gray-600">
          {member ? t('Your account holds a seat in another account’s plan: the account that pays for it chooses the plan.')
            : current === 'trial' && billing.trial_ends_at ? tn(trialDaysLeft(billing.trial_ends_at), 'You are on the free trial, {n} day left. Choose a plan now or later: what you added stays yours either way.', 'You are on the free trial, {n} days left. Choose a plan now or later: what you added stays yours either way.')
            : subscribed ? t('A higher plan is changed to at once; you pay today only for the rest of this period.')
            : t('Choose a plan. What you added stays yours whatever you choose.')}
        </p>
      </div>

      <div role="group" aria-label={t('Billing period')} className="inline-flex rounded-md border border-gray-200 bg-white p-0.5">
        {(['year', 'month'] as const).map(p => (
          <button key={p} type="button" aria-pressed={period === p} onClick={() => setPeriod(p)}
            className={`rounded px-3.5 py-1.5 text-sm ${period === p ? 'bg-brand-50 font-medium text-gray-900' : 'text-gray-600 hover:text-gray-900'}`}>
            {p === 'year' ? t('Yearly · two months free') : t('Monthly')}
          </button>
        ))}
      </div>

      <ul className="divide-y divide-gray-200 rounded-lg border border-gray-200 bg-white">
        {ORDER.filter(sold).map(p => {
          const price = amount(p);
          return (
            <li key={p} className="grid gap-3 px-5 py-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
              <div className="min-w-0">
                <h2 className="flex flex-wrap items-baseline gap-2 font-medium text-gray-900">
                  {NAME[p]}
                  {p === 'premium' && period === 'year' && !!billing.founding_left && !subscribed && <span className="rounded-full bg-brand-50 px-2 py-0.5 text-xs font-medium text-brand-700">{t('Founding price')}</span>}
                </h2>
                <ul className="mt-1 flex flex-wrap gap-x-3.5 gap-y-0.5 text-sm text-gray-600">{GIVES[p].map(g => <li key={g}>{g}</li>)}</ul>
              </div>
              <div className="flex items-center justify-between gap-4 sm:flex-col sm:items-end sm:gap-1.5">
                {price !== null && (
                  <p className="text-right">
                    <span className="font-display text-xl text-gray-900 tabular-nums">{money(price)}</span>{' '}
                    <span className="text-xs text-gray-500">{period === 'year' ? t('a year') : t('a month')}</span>
                  </p>
                )}
                {action(p)}
              </div>
            </li>
          );
        })}
      </ul>

      {prices.addons?.page_topup !== undefined && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-gray-200 bg-white px-5 py-4">
          <div className="min-w-0">
            <h2 className="font-medium text-gray-900">{t('100 more pages')}</h2>
            <p className="text-sm text-gray-600">{t('Once, on a plan. They do not run out at the end of the month.')}</p>
          </div>
          {billing.addons?.page_topup.buyable
            ? <Link to="/checkout?addon=page_topup" className="inline-flex rounded border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-900 hover:bg-gray-50">{t('Add 100 pages for {price}', { price: money(prices.addons.page_topup) })}</Link>
            : <span className="text-sm text-gray-500"><span className="tabular-nums">{money(prices.addons.page_topup)}</span> · {t('on a plan only')}</span>}
        </div>
      )}

      <p className="text-xs text-gray-500">{t('Renews until you cancel, and you can cancel at any time. In the first 14 days you can have your money back.')} <Link to="/refunds" className="underline">{t('Refund policy')}</Link></p>
    </div>
  );
}
