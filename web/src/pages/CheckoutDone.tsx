import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { planChanged, useBilling } from '../billing';
import { useI18n } from '../i18n';

/**
 * Where the payment provider sends the person back after paying. A plan is the account's only once the provider has told this server (a signed message that takes a few seconds),
 * so the page says it is waiting, asks again every two seconds, and says what was bought once it is there; after a minute it says how it will know instead of waiting on.
 */
const EVERY_MS = 2000;
const GIVE_UP_MS = 60_000;

/** Whether what was bought is the account's: a plan the provider bills, or pages of a top-up left to use. */
export function arrived(bought: string, billing: ReturnType<typeof useBilling>): boolean {
  if (!billing) return false;
  if (bought === 'page_topup') return (billing.addons?.page_topup.pages_left ?? 0) > 0;
  const paid = billing.plan === 'essential' || billing.plan === 'premium' || billing.plan === 'family';
  return paid && billing.subscription?.provider === 'stripe';
}

export default function CheckoutDone() {
  const { t } = useI18n();
  const billing = useBilling();
  const [params] = useSearchParams();
  const bought = params.get('bought') === 'page_topup' ? 'page_topup' : 'plan';
  const here = arrived(bought, billing);
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (here) return;
    const timer = window.setInterval(() => planChanged(), EVERY_MS);
    const stop = window.setTimeout(() => { window.clearInterval(timer); setLate(true); }, GIVE_UP_MS);
    return () => { window.clearInterval(timer); window.clearTimeout(stop); };
  }, [here]);

  const NAME: Record<string, string> = { essential: t('Essential'), premium: t('Premium'), family: t('Family') };
  const GIVES: Record<string, string> = {
    essential: t('You can add 10 pages a month and ask about your records.'),
    premium: t('You can add 30 pages a month, and translation is on.'),
    family: t('You can add 60 pages a month for the household, and keep the records of up to six people.'),
  };
  return (
    <div className="mx-auto max-w-xl space-y-4">
      {!here && !late && <p role="status" className="flex items-center gap-2.5 text-sm text-gray-600"><span aria-hidden="true" className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-gray-300 border-t-brand-600 motion-reduce:animate-none" />{t('Confirming the payment with Stripe…')}</p>}
      {here && (
        <>
          <h1 className="font-display text-[2rem] font-normal leading-tight text-gray-900">
            {bought === 'page_topup' ? t('100 pages added.') : t('{plan} is active.', { plan: NAME[billing!.plan ?? ''] ?? '' })}
          </h1>
          <p className="text-gray-700">{bought === 'page_topup' ? t('They are used once this month’s pages are, and do not run out at the end of the month.') : GIVES[billing!.plan ?? ''] ?? ''}</p>
          <p className="text-sm text-gray-600">{t('The invoice is sent to you by email, and is on your account page.')}</p>
          <div className="flex flex-wrap items-center gap-4 pt-1">
            <Link to="/" className="rounded bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700">{t('Back to your records')}</Link>
            <Link to="/account" className="text-sm text-brand-600 hover:underline">{t('See your plan')}</Link>
          </div>
        </>
      )}
      {!here && late && (
        <>
          <h1 className="font-display text-[1.75rem] font-normal leading-tight text-gray-900">{t('The payment is not confirmed yet.')}</h1>
          <p className="text-gray-700">{t('Stripe usually confirms a payment within seconds. When it does, your plan shows on your account page; nothing more is needed from you. If you were charged and nothing changes within an hour, write to us.')}</p>
          <Link to="/account" className="inline-block rounded bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700">{t('Go to your account')}</Link>
        </>
      )}
    </div>
  );
}
