import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { isUpgrade, PLANS, type PaidPlan } from 'spine-core/billing/plans';
import { api, type BillingView } from '../api';
import { planChanged, planStanding, requestUpgrade, useBilling } from '../billing';
import { checkoutProblem, useCheckout } from '../checkout';
import { useI18n } from '../i18n';
import { useFormat } from '../format';
import { Notice } from '../components/AuthCard';
import { trialDaysLeft } from '../plan-offer';
import { Loading } from '../components/ui';
import { action as actionButton } from '../components/buttons';

/**
 * The plans, inside the app: every way to a plan comes here (Buy on the pricing page after signing in, Change plan on the account, Compare in the dialog at a limit). The period is
 * chosen once, at the top (the pricing page's choice comes in the address). Without a subscription, a plan goes on to the billing service's payment page (`checkout.ts`); with one, a higher plan is changed to at once, in the dialog that says what it
 * costs now (`UpgradeDialog`), and a smaller one is chosen when this one ends: a plan is stopped here, and set to renew again here until it has ended. A plan that is ending (cancelled, or
 * granted until a day) is still the person's: the page says until when, offers the way to keep it, and sells nothing over it. The page's body is drawn once the plan is known,
 * so it opens on the period the person pays by.
 */
type Period = 'year' | 'month';
const ORDER: PaidPlan[] = ['essential', 'premium', 'family'];

export default function Plans() {
  const { t } = useI18n();
  const billing = useBilling();
  if (!billing) return <Loading className="text-gray-500" />;
  if (!billing.enabled || !billing.prices) return <p className="text-gray-700">{t('Plans are not sold on this Spine.')}</p>;
  return <PlansBody billing={billing} prices={billing.prices} />;
}

export function PlansBody({ billing, prices }: { billing: BillingView; prices: NonNullable<BillingView['prices']> }) {
  const { t, tn } = useI18n();
  const format = useFormat();
  const asked = useSearchParams()[0].get('interval');
  const [period, setPeriod] = useState<Period>(billing.subscription?.interval ?? (asked === 'month' ? 'month' : 'year'));
  const [failed, setFailed] = useState('');
  const [setting, setSetting] = useState(false);
  const checkout = useCheckout();
  const error = failed || checkout.error;
  const busy = setting || checkout.busy;

  const money = (n: number) => format.amount(n, prices.currency);
  const current = billing.plan;
  const sub = billing.subscription;
  const standing = planStanding(billing);
  const subscribed = standing === 'running';
  const ending = standing === 'ending';
  const member = billing.seat === 'member';
  const sold = (p: PaidPlan) => (p === 'essential' ? !!billing.essential && !!prices.essential : p === 'family' ? !!billing.family && !!prices.family : true);
  /** Premium by the year is at the founding price while places are left: the list's price is then shown struck beside it. */
  const founding = (p: PaidPlan) => p === 'premium' && period === 'year' && !!billing.founding;
  const usual = (p: PaidPlan): number | null => (founding(p) && prices.premium.year !== prices.founding.year ? prices.premium.year : null);
  const amount = (p: PaidPlan): number | null => {
    if (p === 'premium') return founding(p) ? prices.founding.year : prices.premium[period];
    return (p === 'essential' ? prices.essential : prices.family)?.[period] ?? null;
  };
  const NAME: Record<PaidPlan, string> = { essential: t('Essential'), premium: t('Premium'), family: t('Family') };
  /**
   * What a plan gives: the same things in the same order on each (pages, questions, translation, storage, people), so the rows compare, read from the plans
   * themselves (`PLANS`). Under them, a line each for what does not compare: the pages for an archive, which come with the year, and what only Family has.
   */
  const gives = (p: PaidPlan): { text: string; lacking?: boolean }[] => {
    const plan = PLANS[p];
    return [
      { text: p === 'family' ? tn(plan.allowance.pages, '{n} page a month, shared', '{n} pages a month, shared') : tn(plan.allowance.pages, '{n} page a month', '{n} pages a month') },
      { text: t('Questions about your records') },
      plan.translation ? { text: t('Translation') } : { text: t('No translation'), lacking: true },
      ...(plan.vaultBytes !== null ? [{ text: format.bytes(plan.vaultBytes) }] : []),
      { text: plan.profiles === 1 ? t('1 person') : t('Up to {n} people', { n: plan.profiles }) },
    ];
  };
  const more = (p: PaidPlan): string[] => [
    period === 'year'
      ? tn(PLANS[p].allowance.import, '{n} page once, to bring in an archive', '{n} pages once, to bring in an archive')
      : tn(PLANS[p].allowance.import, 'By the year it adds {n} page once, for an archive', 'By the year it adds {n} pages once, for an archive'),
    ...(p === 'family' ? [t('Children’s records and teenagers’ own accounts')] : []),
  ];
  // Whether anything is above what is paid for: a higher plan, or the same one by the year.
  const higher = subscribed && ORDER.filter(sold).some(p => (['year', 'month'] as const).some(every => isUpgrade(current as PaidPlan, sub!.interval!, p, every)));

  /** Stops the plan at the end of what is paid, or sets it to renew again. */
  const renew = async (renews: boolean) => {
    setFailed('');
    setSetting(true);
    try { await api.billing.renewal(renews); planChanged(); } catch (err) { setFailed(checkoutProblem(err, t('Something went wrong. Try again.'), t)); }
    setSetting(false);
  };
  /** What a plan's row offers: its payment page, a change now, or a word on why not. */
  const action = (p: PaidPlan) => {
    const primary = p === 'premium';
    const cls = primary
      ? `${actionButton()} inline-flex justify-center`
      : `${actionButton({ kind: 'outlined' })} inline-flex justify-center`;
    if (member) return null;
    if (subscribed) {
      if (p === current && sub!.interval === period) return <span className="rounded-full bg-brand-50 px-2.5 py-1 text-xs font-medium text-brand-700">{t('Your plan')}</span>;
      if (isUpgrade(current as PaidPlan, sub!.interval!, p, period)) return <button type="button" onClick={() => requestUpgrade({ plan: p, interval: period })} className={cls}>{t('Change to {plan}', { plan: NAME[p] })}</button>;
      return (
        <span className="max-w-[14rem] text-right text-xs text-gray-500">
          {billing.can_renew
            ? <>{t('Choose it when your plan ends: cancel, and pick it then.')}{' '}<button type="button" disabled={busy} onClick={() => void renew(false)} className="text-brand-600 hover:underline">{t('Cancel plan')}</button></>
            : t('Choose it when your plan ends.')}
        </span>
      );
    }
    if (ending) {
      if (p !== current) return <span className="max-w-[14rem] text-right text-xs text-gray-500">{t('Choose it when your plan ends.')}</span>;
      return !sub!.interval || sub!.interval === period ? <span className="rounded-full bg-brand-50 px-2.5 py-1 text-xs font-medium text-brand-700">{sub!.ends_at ? t('Your plan until {date}', { date: format.date(sub!.ends_at) }) : t('Your plan')}</span> : null;
    }
    return <button type="button" disabled={busy} onClick={() => void checkout.buy({ plan: p, interval: period, ...(founding(p) ? { founding: true } : {}) })} className={cls}>{t('Choose {plan}', { plan: NAME[p] })}</button>;
  };

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div className="space-y-2">
        <h1 className="font-display text-[1.75rem] font-normal leading-tight text-gray-900">{t('Plans')}</h1>
        <p className="text-sm text-gray-600">
          {member ? t('Your account holds a seat in another account’s plan: the account that pays for it chooses the plan.')
            : current === 'trial' && billing.trial_ends_at ? tn(trialDaysLeft(billing.trial_ends_at), 'You are on the free trial, {n} day left. Choose a plan now or later: what you added stays yours either way.', 'You are on the free trial, {n} days left. Choose a plan now or later: what you added stays yours either way.')
            : subscribed && higher ? t('A higher plan is changed to at once; you pay today only for the rest of this period.')
            : subscribed ? t('You have the largest plan. A smaller one can be chosen when it ends.')
            : ending && sub!.provider === 'operator' ? `${t('Granted to your account until {when}.', { when: sub!.ends_at ? format.date(sub!.ends_at) : '' })} ${t('You can choose a plan when it ends.')}`
            : ending ? <>{t('{plan} is yours until {date} and then ends.', { plan: NAME[current as PaidPlan], date: sub!.ends_at ? format.date(sub!.ends_at) : '' })}{billing.can_renew && <>{' '}<button type="button" disabled={busy} onClick={() => void renew(true)} className="font-medium text-brand-600 hover:underline">{t('Keep {plan}', { plan: NAME[current as PaidPlan] })}</button></>}</>
            : t('Choose a plan. What you added stays yours whatever you choose.')}
        </p>
      </div>

      {error && <Notice kind="error">{error}</Notice>}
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
                  {founding(p) && standing === 'none' && <span className="rounded-full bg-brand-50 px-2 py-0.5 text-xs font-medium text-brand-700">{t('Founding price')}</span>}
                </h2>
                <ul className="mt-1.5 grid grid-cols-2 gap-x-4 gap-y-0.5 text-sm text-gray-600 sm:grid-cols-3">
                  {gives(p).map(g => <li key={g.text} className={g.lacking ? 'text-gray-500' : undefined}>{g.text}</li>)}
                  {more(p).map(line => <li key={line} className="col-span-full">{line}</li>)}
                </ul>
              </div>
              <div className="flex items-center justify-between gap-4 sm:flex-col sm:items-end sm:gap-1.5">
                {price !== null && (
                  <p className="text-right">
                    {usual(p) !== null && <><s className="text-sm text-gray-500 tabular-nums"><span className="sr-only">{t('Usual price')}: </span>{money(usual(p)!)}</s>{' '}</>}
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
      {/* Someone who keeps several people's records (the trial holds six) reads "1 person" above: what becomes of the others is said here. */}
      {!member && (billing.people?.limit ?? 1) > 1 && <p className="text-sm text-gray-600">{t('On a plan for one person, the people you have already added stay, with their records; another person cannot be added.')}</p>}

      {prices.addons?.page_topup !== undefined && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-gray-200 bg-white px-5 py-4">
          <div className="min-w-0">
            <h2 className="font-medium text-gray-900">{t('100 more pages')}</h2>
            <p className="text-sm text-gray-600">{t('Once, on a plan. They do not run out at the end of the month.')}</p>
          </div>
          {billing.addons?.page_topup.buyable
            ? <button type="button" disabled={busy} onClick={() => void checkout.buy({ addon: 'page_topup' })} className={`${actionButton({ kind: 'outlined' })} inline-flex`}>{t('Add 100 pages for {price}', { price: money(prices.addons.page_topup) })}</button>
            : <span className="text-sm text-gray-500"><span className="tabular-nums">{money(prices.addons.page_topup)}</span> · {t('on a plan only')}</span>}
        </div>
      )}

      <p className="text-xs text-gray-500">{t('You pay on the page of our billing service, which asks for the details of the invoice, a discount code if you have one, and your card. The card never reaches Spine.')}</p>
      <p className="text-xs text-gray-500">{t('Renews until you cancel, and you can cancel at any time. In the first 14 days you can withdraw with a button on your account page and get your money back, less the days that have passed.')} <Link to="/refunds" className="underline">{t('Refund policy')}</Link></p>
    </div>
  );
}
