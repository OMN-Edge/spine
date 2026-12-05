import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { BUCHAREST, RO_COUNTIES, type BillingDetails } from 'spine-core/billing/billing-details';
import { api, ApiError, type CheckoutPreview } from '../api';
import { planStanding, requestUpgrade, useBilling } from '../billing';
import { msg, useI18n } from '../i18n';
import { useFormat } from '../format';
import { useProfiles } from '../profiles';
import { realName } from '../own-name';
import BillingDetailsForm from '../components/BillingDetailsForm';
import { Notice } from '../components/AuthCard';
import { Loading } from '../components/ui';

/**
 * Spine's checkout: everything before the card, which is typed on the payment provider's page and never reaches Spine. What is bought (a plan and period, or the page top-up), the
 * billing details the invoice needs (shown when held, asked for when not), a code, and how to pay; beside them, the order as the invoice will carry it, drawn as a sheet of paper.
 * On a phone the sheet comes last, with the button, so its first line (what is bought, and today's sum) stands above the form too: nobody fills in an address before seeing the price.
 * The amounts are the server's (`GET /api/billing/checkout`), worked out from the provider's price and code, so what is shown is what is charged. A subscription is changed in the
 * dialog that says what the change costs now (`UpgradeDialog`), not here.
 */
type Item = { plan: 'essential' | 'premium' | 'family'; interval: 'month' | 'year' } | { addon: 'page_topup' };

export function itemOf(params: URLSearchParams): Item | null {
  if (params.get('addon') === 'page_topup') return { addon: 'page_topup' };
  const plan = params.get('plan');
  const interval = params.get('interval') === 'month' ? 'month' : 'year';
  return plan === 'essential' || plan === 'premium' || plan === 'family' ? { plan, interval } : null;
}

/** A refusal in the page's own words: the server's sentence is English and written for a log, so only its code is read. */
const PROBLEMS: Record<string, string> = {
  already_subscribed: msg('You already have a plan. Change it on the plans page.'),
  payment_owed: msg('Your last payment did not go through and may still be tried again. You can choose a plan once it is paid or is no longer tried; your account page shows how to pay it.'),
  withdrawal_open: msg('You have withdrawn from your last purchase. You can choose a plan again once it has been paid back.'),
  plan_not_offered: msg('This is not sold for your account.'),
  billing_details_required: msg('Save the billing details first.'),
  not_the_payer: msg('Your account holds a seat in another account’s plan: the account that pays for it chooses the plan.'),
};
export function checkoutProblem(err: unknown, otherwise: string, t: (s: string) => string = s => s): string {
  const words = err instanceof ApiError && err.code ? PROBLEMS[err.code] : undefined;
  return words ? t(words) : otherwise;
}

export default function Checkout() {
  const { t } = useI18n();
  const format = useFormat();
  const billing = useBilling();
  const [params] = useSearchParams();
  const item = itemOf(params);
  const key = item ? ('addon' in item ? item.addon : `${item.plan}:${item.interval}`) : '';
  const [preview, setPreview] = useState<CheckoutPreview | null>(null);
  const [failed, setFailed] = useState('');
  const [code, setCode] = useState('');
  const [applied, setApplied] = useState('');
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { people } = useProfiles(true);
  // Whose name the form starts from: the account's own first person, where they have written a name ("Me" is what a new account calls its records, and a child buys nothing).
  const own = people?.profiles.find(p => !p.shared);
  const buyer = own && own.kind !== 'child' ? realName(own.name) : '';

  const load = useCallback(async (withCode: string) => {
    if (!item) return;
    setFailed('');
    try { setPreview(await api.billing.checkoutPreview(item, withCode || undefined)); } catch (err) { setFailed(checkoutProblem(err, t('Something went wrong. Try again.'), t)); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, t]);
  useEffect(() => { void load(applied); }, [load, applied]);

  const standing = billing ? planStanding(billing) : 'none';
  const subscribed = standing === 'running';
  if (!item) return <Missing />;
  if ('plan' in item && standing === 'ending') {
    // A plan that is ending is still theirs, and nothing is sold over it: until when, and the way to keep it (the provider's page, where the renewal is put back).
    const sub = billing!.subscription!;
    const mine = billing!.plan === 'family' ? t('Family') : billing!.plan === 'essential' ? t('Essential') : t('Premium');
    const when = sub.ends_at ? format.date(sub.ends_at) : '';
    const keep = () => { setError(''); api.billing.portal().then(r => window.location.assign(r.url)).catch(() => setError(t('Could not open the payment page'))); };
    return (
      <div className="mx-auto max-w-xl space-y-4">
        <h1 className="font-display text-[1.75rem] font-normal leading-tight text-gray-900">{t('Check out')}</h1>
        <p className="text-sm text-gray-700">{sub.provider === 'stripe' ? t('{plan} is yours until {date} and then ends.', { plan: mine, date: when }) : t('Granted to your account until {when}.', { when })} {t('You can choose a plan when it ends.')}</p>
        {error && <Notice kind="error">{error}</Notice>}
        <div className="flex flex-wrap gap-3">
          {sub.provider === 'stripe' && <button type="button" onClick={keep} className="rounded bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700">{t('Keep {plan}', { plan: mine })}</button>}
          <Link to="/plans" className="self-center text-sm text-brand-600 hover:underline">{t('See the plans')}</Link>
        </div>
      </div>
    );
  }
  if (item && 'plan' in item && subscribed) {
    // A plan is not bought twice: a higher one is changed to, in the dialog that says what it costs now.
    return (
      <div className="mx-auto max-w-xl space-y-4">
        <h1 className="font-display text-[1.75rem] font-normal leading-tight text-gray-900">{t('Check out')}</h1>
        <p className="text-sm text-gray-700">{t('You already have a plan. A higher plan is changed to at once, and you pay today only for the rest of this period.')}</p>
        <div className="flex flex-wrap gap-3"><button type="button" onClick={() => requestUpgrade({ plan: item.plan, interval: item.interval })} className="rounded bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700">{t('See what the change costs')}</button><Link to="/plans" className="self-center text-sm text-brand-600 hover:underline">{t('Back to the plans')}</Link></div>
      </div>
    );
  }

  const NAME = { essential: t('Essential'), premium: t('Premium'), family: t('Family') } as const;
  const what = 'addon' in item ? t('100 more pages') : `${NAME[item.plan]}, ${item.interval === 'year' ? t('yearly') : t('monthly')}`;
  const line = 'addon' in item ? t('100 more pages, once') : item.interval === 'year' ? t('{plan}, 1 year', { plan: NAME[item.plan] }) : t('{plan}, 1 month', { plan: NAME[item.plan] });
  const money = (minor: number) => format.money(minor, preview?.currency ?? 'EUR');
  const details = preview?.details ?? null;
  const asking = editing || (!!preview && !details);

  const apply = (e: FormEvent) => { e.preventDefault(); setApplied(code.trim()); };
  const remove = () => { setCode(''); setApplied(''); };
  const pay = async () => {
    setError('');
    setBusy(true);
    try {
      const codeNow = preview?.code ? applied : undefined;
      const { url } = 'addon' in item ? await api.billing.addon('page_topup', codeNow) : await api.billing.checkout(item.interval, item.plan, codeNow);
      // The provider's page, not ours: the card is typed there.
      window.location.assign(url);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'billing_details_required') setEditing(true);
      setError(checkoutProblem(err, t('Could not open the payment page'), t));
      setBusy(false);
    }
  };

  const codeWords = (c: NonNullable<CheckoutPreview['code']>) => c.duration === 'once'
    ? ('addon' in item ? t('{code}: {pct}% off.', { code: c.code, pct: c.percent_off }) : t('{code}: {pct}% off the first payment.', { code: c.code, pct: c.percent_off }))
    : c.duration === 'forever' ? t('{code}: {pct}% off for as long as the plan runs.', { code: c.code, pct: c.percent_off })
    : t('{code}: {pct}% off for {months} months.', { code: c.code, pct: c.percent_off, months: c.months ?? 0 });

  return (
    <div className="mx-auto max-w-5xl">
      <ol aria-label={t('Steps')} className="mb-5 flex flex-wrap gap-x-5 gap-y-1 text-sm text-gray-500">
        <li><Link to="/plans" className="hover:underline">{t('Plan')}</Link></li>
        <li aria-current="step" className="font-medium text-gray-900">{t('Details')}</li>
        <li>{t('Card, on Stripe')}</li>
      </ol>
      <div className="grid items-start gap-7 md:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
        <div className="space-y-4">
          <h1 className="font-display text-[1.75rem] font-normal leading-tight text-gray-900">{t('Check out')}</h1>
          {failed && <p role="alert" className="text-sm text-red-700">{failed}</p>}
          <OrderHead what={what} today={preview ? money(preview.today_minor) : null} />

          <section className="rounded-lg border border-gray-200 bg-white p-5">
            {asking ? (
              <BillingDetailsForm initial={details} suggestedName={buyer} onCancel={() => setEditing(false)} onSaved={() => { setEditing(false); void load(applied); }} />
            ) : (
              <>
                <div className="flex items-baseline justify-between gap-3"><h2 className="font-medium text-gray-900">{t('Billing details')}</h2><button type="button" onClick={() => setEditing(true)} className="text-sm text-brand-600 hover:underline">{t('Change')}</button></div>
                {details ? <HeldDetails d={details} /> : <Loading className="mt-2 text-sm text-gray-500" />}
              </>
            )}
          </section>

          <section className="rounded-lg border border-gray-200 bg-white p-5">
            <h2 className="mb-2 font-medium text-gray-900">{t('Code')}</h2>
            <form onSubmit={apply} className="flex flex-wrap gap-2">
              <label htmlFor="checkout-code" className="sr-only">{t('Code')}</label>
              <input id="checkout-code" value={code} onChange={e => setCode(e.target.value)} placeholder={t('If you have one')} autoComplete="off" autoCapitalize="characters" spellCheck={false}
                className="min-w-0 flex-1 basis-44 rounded border border-gray-300 bg-white px-3 py-2 text-sm" />
              {preview?.code
                ? <button type="button" onClick={remove} className="rounded border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-900 hover:bg-gray-50">{t('Remove')}</button>
                : <button type="submit" disabled={!code.trim()} className="rounded border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-900 hover:bg-gray-50 disabled:opacity-50">{t('Apply')}</button>}
            </form>
            {preview?.code && <p role="status" className="mt-2 text-sm text-green-700">{codeWords(preview.code)}{' '}{preview.code.percent_off === 100 && 'plan' in item ? t('A card is still asked for, and the plan renews at its price unless you cancel.') : ''}</p>}
            {applied && preview?.code_problem && <p role="alert" className="mt-2 text-sm text-red-700">{t('{code}: {why}.', { code: applied.toUpperCase(), why: t(CODE_WORDS[preview.code_problem.code] ?? preview.code_problem.error) })}</p>}
          </section>

          <section className="rounded-lg border border-gray-200 bg-white p-5">
            <h2 className="mb-2 font-medium text-gray-900">{t('Payment')}</h2>
            <label htmlFor="pay-card" className="flex items-start gap-3 rounded-md border border-brand-600 p-3">
              <input id="pay-card" type="radio" name="pay" defaultChecked className="mt-1" />
              <span className="text-sm"><span className="font-medium text-gray-900">{t('Card')}</span><span className="block text-gray-600">{t('You enter it on Stripe’s secure page next; Spine never sees it.')}</span></span>
            </label>
          </section>
        </div>

        <aside aria-label={t('Order')} className="space-y-3.5 rounded-sm bg-sheet p-5 text-sheet-ink shadow-[0_1px_0_rgba(21,34,30,.06),0_14px_30px_-18px_rgba(21,34,30,.45)] md:sticky md:top-6">
          <div>
            <h2 className="font-display text-lg font-medium">{what}</h2>
            {preview?.founding && <p className="text-xs text-sheet-ink/70">{t('Founding member price, kept for as long as you stay subscribed.')}</p>}
          </div>
          {preview ? (
            <>
              <div className="space-y-1.5 text-sm tabular-nums">
                <p className="flex justify-between gap-3"><span>{line}</span><span>{money(preview.price_minor)}</span></p>
                {preview.code && preview.discount_minor > 0 && <p className="flex justify-between gap-3 text-brass"><span>{t('{code}, {pct}% off', { code: preview.code.code, pct: preview.code.percent_off })}</span><span>−{money(preview.discount_minor)}</span></p>}
              </div>
              <div className="border-t border-dashed border-sheet-ink/25" />
              <p className="flex items-baseline justify-between font-semibold"><span>{t('Today')}</span><span className="font-display text-2xl font-medium tabular-nums">{money(preview.today_minor)}</span></p>
              <p className="text-xs text-sheet-ink/70">
                {preview.renews_minor !== null && preview.renews_on
                  ? t('Renews on {date} at {amount}. Cancel at any time; withdraw within 14 days.', { date: format.date(preview.renews_on), amount: money(preview.renews_minor) })
                  : t('Bought once. The pages do not run out at the end of the month. Within 14 days you can withdraw by writing to us; the pages not used are paid back.')}
              </p>
            </>
          ) : !failed ? <p className="text-sm text-sheet-ink/60">{t('Working out the price…')}</p> : null}
          {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
          <button type="button" disabled={busy || !preview || asking} onClick={() => void pay()} className={`w-full rounded px-4 py-2.5 text-sm font-medium ${asking ? 'border border-sheet-ink/40 text-sheet-ink/80' : 'bg-brand-600 text-white hover:bg-brand-700 disabled:opacity-50'}`}>
            {busy ? t('Opening the payment page…') : t('Continue to payment')}
          </button>
          {asking && <p className="text-xs text-sheet-ink/70">{t('Save the billing details first.')}</p>}
        </aside>
      </div>
    </div>
  );
}

/** Why a code cannot be used, in the screens' words (the server's codes, `billing/codes.ts`). */
const CODE_WORDS: Record<string, string> = {
  code_unknown: msg('there is no such code'),
  code_off: msg('this code is no longer valid'),
  code_expired: msg('this code has expired'),
  code_used_up: msg('this code has been used as many times as it may be'),
  code_other_plan: msg('this code is not for this purchase'),
  code_first_purchase: msg('this code is for a first purchase, and this account has paid for a plan before'),
};

/** On a phone, where the sheet is the last thing on the page: its head, torn off and put first (what is bought, and today's sum once it is worked out). */
export function OrderHead({ what, today }: { what: string; today: string | null }) {
  const { t } = useI18n();
  return (
    <p className="flex items-baseline justify-between gap-3 rounded-sm bg-sheet px-4 py-2.5 text-sm text-sheet-ink md:hidden">
      <span className="font-display text-base font-medium">{what}</span>
      {today && <span className="shrink-0 tabular-nums">{t('Today')} <span className="font-semibold">{today}</span></span>}
    </p>
  );
}

/** The details an account holds, as the invoice will write them. */
export function HeldDetails({ d }: { d: BillingDetails }) {
  const { t, lang } = useI18n();
  const country = (() => { try { return new Intl.DisplayNames([lang], { type: 'region' }).of(d.country) ?? d.country; } catch { return d.country; } })();
  // As a letter writes it, and as the invoice does: the county by its name, and Bucharest's sector where the county would repeat the city.
  const county = d.county === BUCHAREST ? (d.sector ? `Sector ${d.sector}` : '') : RO_COUNTIES.find(c => c.code === d.county)?.name ?? d.county;
  const place = [d.address, [d.postalCode, d.city].filter(Boolean).join(' '), county, country].filter(Boolean).join(', ');
  return (
    <dl className="mt-2 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
      <dt className="text-gray-500">{t('Name')}</dt><dd className="text-gray-900">{d.name}</dd>
      <dt className="text-gray-500">{t('Address')}</dt><dd className="text-gray-900">{place}</dd>
    </dl>
  );
}

function Missing() {
  const { t } = useI18n();
  return <p className="text-gray-700">{t('Nothing to check out.')} <Link to="/plans" className="text-brand-600 hover:underline">{t('See the plans')}</Link></p>;
}
