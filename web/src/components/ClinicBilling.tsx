import { useCallback, useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { CLINIC_EXTRA_BYTES, CLINIC_PLANS, type ClinicPlan } from 'spine-core/billing/clinic-plans';
import { api } from '../api';
import type { ClinicBillingView } from '../api/apps';
import { openProviderPage } from '../billing';
import { checkoutProblem, openCheckout, openUse, RETRIED_APP, retriedAs, type Retried } from '../checkout';
import { useFormat } from '../format';
import { msg, useI18n } from '../i18n';
import { Notice } from './AuthCard';
import { action } from './buttons';
import InvoiceList, { type InvoiceRow } from './InvoiceList';

/** The sizes a clinic is charged for, as the developers' page and the table of an app's clinics call them. */
export const CLINIC_SIZE: Record<ClinicPlan, string> = { small: msg('Small'), medium: msg('Medium'), large: msg('Large') };
export type Shown = Extract<ClinicBillingView, { enabled: true }>;

/** What the form starts with as the most a month may cost: twice what this month comes to, in tens, and fifty at the least, so a clinic can grow before it is asked about again. */
export const suggestedMaximum = (totalMinor: number | null): number => Math.max(50, Math.ceil(((totalMinor ?? 0) * 2) / 1000) * 10);

/** Just back from the payment page, the billing service may not have told the server yet: asked every two seconds, for a minute. */
const EVERY_MS = 2000;
const TRIES = 30;

/**
 * What an app's clinics cost and how they are paid for (docs/billing.md, "Clinics"), for whoever registered the app: each clinic's month, what it comes to, the most it may come to, and the
 * invoices. Nobody chooses a size: each clinic is charged for the one that costs the least for what it used. The company's details, the card and the agreement to a sum are typed on the
 * billing service's own pages. Draws nothing where clinic plans are not on sale.
 */
export default function ClinicBilling({ appId }: { appId: string }) {
  const { t } = useI18n();
  const [view, setView] = useState<Shown | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [retried, setRetried] = useState<Retried | null>(null);
  // Counted down while a payment page just left may still be told of.
  const [waiting, setWaiting] = useState(0);
  const back = new URLSearchParams(useLocation().search).get('paid') === '1';
  const load = useCallback(async (paid = false) => {
    try { const r = await api.apps.billing(appId, paid); setView(r.enabled ? r : null); setFailed(false); return r.enabled ? r : null; } catch { setFailed(true); return null; }
  }, [appId]);
  useEffect(() => { void load(back); }, [load, back]);
  // The card is changed in a tab of its own: read again when this one is shown again.
  useEffect(() => {
    const shown = () => { if (document.visibilityState === 'visible') void load(); };
    document.addEventListener('visibilitychange', shown);
    return () => document.removeEventListener('visibilitychange', shown);
  }, [load]);
  useEffect(() => {
    if (waiting === 0) return;
    const timer = window.setTimeout(() => { void load(true).then(r => setWaiting(n => (r?.subscription?.live ? 0 : n - 1))); }, EVERY_MS);
    return () => window.clearTimeout(timer);
  }, [waiting, load]);

  const doing = async (what: () => Promise<void>, otherwise: string) => {
    setError(''); setBusy(true);
    try { await what(); } catch (err) { setError(checkoutProblem(err, otherwise, t)); setBusy(false); }
  };
  const setUp = (ceiling: number) => doing(async () => {
    const { url } = await api.apps.billingCheckout(appId, ceiling);
    openCheckout(url, { onDone: () => { setBusy(false); setWaiting(TRIES); }, onLeft: () => { void load(true).finally(() => setBusy(false)); } });
  }, t('Could not open the payment page'));
  const agree = () => doing(async () => {
    const { url } = await api.apps.billingCeiling(appId);
    const again = () => { void load(true).finally(() => setBusy(false)); };
    openUse(url, { onDone: again, onLeft: again });
  }, t('Could not open the payment page'));
  const card = () => doing(async () => { await openProviderPage(() => api.apps.billingPortal(appId)); setBusy(false); }, t('Could not open the payment page'));
  const renew = (renews: boolean) => doing(async () => { await api.apps.billingRenewal(appId, renews); await load(); setBusy(false); }, t('Something went wrong. Try again.'));
  const retry = () => doing(async () => {
    try {
      const outcome = await api.apps.billingRetry(appId);
      if (outcome.status === 'confirm') { window.location.href = outcome.url; return; }
      setRetried(outcome.status);
    } catch (err) {
      const outcome = retriedAs(err);
      if (!outcome) throw err;
      setRetried(outcome);
    }
    await load(true);
    setBusy(false);
  }, t('Could not try the payment again'));

  if (failed && !view) return <p className="mt-4 text-sm text-gray-600">{t('What its clinics cost could not be loaded. Try again in a moment.')}</p>;
  if (!view) return null;
  return (
    <div className="mt-4 border-t border-gray-200 pt-4">
      <ClinicBillingCard view={view} busy={busy || waiting > 0} waiting={waiting > 0} retried={retried} onSetUp={setUp} onAgree={agree} onCard={card} onRenew={renew} onRetry={retry} />
      {error && <div className="mt-3"><Notice kind="error">{error}</Notice></div>}
      {view.had_plan && <Invoices appId={appId} />}
    </div>
  );
}

/** The section itself, from what is known. */
export function ClinicBillingCard({ view, busy, waiting, retried, onSetUp, onAgree, onCard, onRenew, onRetry }: {
  view: Shown; busy: boolean; waiting: boolean; retried: Retried | null;
  onSetUp: (ceilingMinor: number) => void; onAgree: () => void; onCard: () => void; onRenew: (renews: boolean) => void; onRetry: () => void;
}) {
  const { t } = useI18n();
  const format = useFormat();
  const [stopping, setStopping] = useState(false);
  const { subscription: sub, currency } = view;
  const money = (minor: number) => format.money(minor, currency ?? 'EUR');
  const live = !!sub?.live;
  const failing = live && (sub.status === 'past_due' || sub.status === 'paused');
  const free = Date.parse(view.free_until) > Date.now();
  const used = view.clinics.length > 0;
  const quiet = action({ kind: 'outlined', size: 'sm' });

  const standing = view.month_unpaid ? t('A month of it was never paid, so billing cannot be set up again here. Open Ask and press “Write to a person”: we will send you a way to pay it. Until then its clinics can read and export their records, and add none.')
    : view.stopped && !live ? t('Its clinics can read and export their records, and add none until billing is set up.')
    : view.stopped
    ? t('Its clinics can read and export their records, and add none until what they used is paid for.')
    : view.unpaid_since && view.stops_at ? t('Its clinics work as before until {date}. After that they can read and export their records, and add none.', { date: format.date(view.stops_at) }) : null;
  const plain = waiting ? null
    : live && sub.ends_at ? t('Billing stops on {date}. What its clinics used until then is charged.', { date: format.date(sub.ends_at) })
    : live ? (view.ceiling_minor === null ? t('You pay after each month for what its clinics used.') : t('You pay after each month for what its clinics used, up to {amount}. A month above that is not charged until you agree to it.', { amount: money(view.ceiling_minor) }))
    : free ? t('Free until {date}. After that you pay after each month for what its clinics used. Signing people in and sending visits stay free.', { date: format.date(view.free_until) })
    : t('You pay after each month for what its clinics used. Signing people in and sending visits stay free.');
  return (
    <section>
      <h2 className="font-medium text-gray-900">{t('What its clinics cost')}</h2>
      {waiting && <p role="status" className="mt-1 text-sm text-gray-700">{t('Waiting for the payment page’s answer…')}</p>}
      {view.over && <p className="mt-1 text-sm text-amber-700">{t('Last month came to {amount}, more than your maximum, so nothing was charged. Agree to it to pay it.', { amount: money(view.over.total_minor) })}</p>}
      {failing && retried !== 'paid' && retried !== 'nothing' && <p className="mt-1 text-sm text-amber-700">{t('The last payment did not go through. Change the card, or try it again.')}</p>}
      {standing && !waiting && <p className="mt-1 text-sm text-amber-700">{standing}</p>}
      {plain && <p className="mt-1 text-sm text-gray-700">{plain}</p>}
      {retried && <p role="status" className="mt-1 text-sm text-gray-700">{t(RETRIED_APP[retried])}</p>}

      {used && (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full border-collapse text-sm">
            <caption className="sr-only">{t('What each clinic used this month')}</caption>
            <thead>
              <tr className="text-left text-xs text-gray-500">
                <th scope="col" className="border-b border-gray-200 py-1.5 pr-3 font-medium">{t('Clinic')}</th>
                {[t('Patients treated'), t('Keeps'), t('Downloaded'), t('Size')].map(h => <th key={h} scope="col" className="hidden border-b border-gray-200 py-1.5 pr-3 font-medium sm:table-cell">{h}</th>)}
                <th scope="col" className="border-b border-gray-200 py-1.5 text-right font-medium">{t('Cost')}</th>
              </tr>
            </thead>
            <tbody>
              {view.clinics.map(c => (
                <tr key={c.id} className="align-baseline text-gray-900">
                  <th scope="row" className="min-w-[7rem] border-b border-gray-100 py-1.5 pr-3 text-left font-normal [overflow-wrap:anywhere]">
                    {c.name}
                    {/* On a phone the columns between the name and the cost are this line under the name. */}
                    <span className="mt-0.5 block text-xs text-gray-600 sm:hidden">{t('Patients treated: {n}. Keeps {kept}, downloaded {read}.', { n: format.number(c.treated), kept: format.bytes(c.stored_bytes), read: format.bytes(c.read_bytes) })} <Size charge={c.charge} /></span>
                  </th>
                  <td className="hidden border-b border-gray-100 py-1.5 pr-3 tabular-nums sm:table-cell">{format.number(c.treated)}</td>
                  <td className="hidden whitespace-nowrap border-b border-gray-100 py-1.5 pr-3 tabular-nums sm:table-cell">{format.bytes(c.stored_bytes)}</td>
                  <td className="hidden whitespace-nowrap border-b border-gray-100 py-1.5 pr-3 tabular-nums sm:table-cell">{format.bytes(c.read_bytes)}</td>
                  <td className="hidden border-b border-gray-100 py-1.5 pr-3 sm:table-cell"><Size charge={c.charge} /></td>
                  <td className="border-b border-gray-100 py-1.5 text-right tabular-nums">{c.charge?.total_minor ? money(c.charge.total_minor) : money(0)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {used && view.total_minor !== null && (
        <p className="mt-2 text-sm text-gray-900">
          {view.period.free ? t('This month is free. What they use now would come to {amount} a month.', { amount: money(view.total_minor) }) : t('This month so far: {amount}. It ends on {date}.', { amount: money(view.total_minor), date: format.date(view.period.to) })}
        </p>
      )}
      {!used && <p className="mt-2 text-sm text-gray-600">{t('No clinic keeps records through it yet.')}</p>}

      {!live && !waiting && !view.month_unpaid && view.prices && <SetUp key={view.total_minor === null ? 0 : suggestedMaximum(view.total_minor)} start={suggestedMaximum(view.total_minor)} currency={currency ?? 'EUR'} busy={busy} onSetUp={onSetUp} />}
      {live && (
        <div className="mt-3 flex flex-wrap gap-2">
          {view.over && <button type="button" disabled={busy} onClick={onAgree} className={action({ size: 'sm' })}>{t('Agree to the sum')}</button>}
          {failing && <button type="button" disabled={busy} onClick={onRetry} className={action({ size: 'sm' })}>{t('Try the payment again')}</button>}
          {!view.over && <button type="button" disabled={busy} onClick={onAgree} className={quiet}>{t('Change the maximum')}</button>}
          <button type="button" disabled={busy} onClick={onCard} className={quiet}>{t('Update payment method')}</button>
          {sub.ends_at ? <button type="button" disabled={busy} onClick={() => onRenew(true)} className={quiet}>{t('Go on paying each month')}</button>
            : !stopping && <button type="button" disabled={busy} onClick={() => setStopping(true)} className={quiet}>{t('Stop billing')}</button>}
        </div>
      )}
      {live && stopping && !sub.ends_at && (
        <div className="mt-3 rounded border border-gray-200 p-3">
          <p className="text-sm text-gray-800">{t('Billing stops when this month ends. From then on, or from the end of the free months if that is later, its clinics can read and export their records and add none until you set it up again.')}</p>
          <p className="mt-3 flex flex-wrap gap-2">
            <button type="button" disabled={busy} onClick={() => { setStopping(false); onRenew(false); }} className={action({ kind: 'danger', size: 'sm' })}>{t('Stop billing')}</button>
            <button type="button" onClick={() => setStopping(false)} className={quiet}>{t('Cancel')}</button>
          </p>
        </div>
      )}
    </section>
  );
}

/** The size a clinic is charged for, with the room beyond it. */
function Size({ charge }: { charge: Shown['clinics'][number]['charge'] }) {
  const { t } = useI18n();
  const format = useFormat();
  if (!charge) return <>{t('Free')}</>;
  return <>{t(CLINIC_SIZE[charge.plan])}{charge.extra > 0 && <span className="whitespace-nowrap text-gray-600"> + {format.number(charge.extra)} × {format.bytes(CLINIC_EXTRA_BYTES)}</span>}</>;
}

/** Setting billing up: the most a month may cost, and on to the payment page for the rest. */
function SetUp({ start, currency, busy, onSetUp }: { start: number; currency: string; busy: boolean; onSetUp: (ceilingMinor: number) => void }) {
  const { t } = useI18n();
  const format = useFormat();
  const [most, setMost] = useState(String(start));
  const sum = Number(most);
  // The server's own bounds (`routes/clinic-billing.ts`).
  const fits = most.trim() !== '' && Number.isInteger(sum) && sum >= 10 && sum <= 100_000;
  return (
    <form className="mt-4" onSubmit={e => { e.preventDefault(); if (fits) onSetUp(sum * 100); }}>
      <label className="block text-sm text-gray-800">
        {t('The most a month may cost, in {currency}', { currency: format.symbol(currency) })}
        <input type="number" inputMode="numeric" min={10} max={100_000} step={1} value={most} onChange={e => setMost(e.target.value)} aria-describedby="clinic-most" className="mt-1 block w-32 rounded border border-gray-300 px-3 py-2 tabular-nums" />
      </label>
      <p id="clinic-most" className="mt-1 text-xs text-gray-600">{t('A month above it is not charged until you agree, by a mail sent to you. You can change it later.')}</p>
      <button type="submit" disabled={busy || !fits} className={`mt-3 ${action()}`}>{t('Set up billing')}</button>
      <p className="mt-2 text-sm text-gray-600">{t('Your company’s details and the card are asked for next. Nothing is charged today.')}</p>
    </form>
  );
}

function Invoices({ appId }: { appId: string }) {
  const { t } = useI18n();
  const [list, setList] = useState<{ invoices: InvoiceRow[]; more: boolean; page: number } | null>(null);
  const [error, setError] = useState(false);
  const more = (page: number) => { setError(false); api.apps.billingInvoices(appId, page).then(r => setList(l => ({ invoices: [...(l?.invoices ?? []), ...r.invoices], page, more: r.page * r.limit < r.total }))).catch(() => setError(true)); };
  return (
    <div className="mt-4">
      {list === null ? <button type="button" onClick={() => more(1)} className="text-sm text-brand-700 underline">{t('Invoices')}</button> : (
        <>
          <h3 className="text-sm font-medium text-gray-900">{t('Invoices')}</h3>
          {list.invoices.length === 0 ? <p className="mt-1 text-sm text-gray-600">{t('None yet. The first is made when the first month is paid.')}</p> : <InvoiceList invoices={list.invoices} pdf={ref => api.apps.billingInvoicePdf(appId, ref)} />}
          {list.more && <button type="button" onClick={() => more(list.page + 1)} className="mt-2 text-sm text-brand-700 underline">{t('Show more')}</button>}
        </>
      )}
      {error && <p role="alert" className="mt-2 text-sm text-red-600">{t('Could not load this page.')}</p>}
    </div>
  );
}

/** What a clinic costs, as the developers' page shows it: the sizes and their limits as the product keeps them, the prices as the billing service has them. */
export function ClinicPrices({ currency, prices }: { currency: string; prices: Record<ClinicPlan | 'storage', number> }) {
  const { t } = useI18n();
  const format = useFormat();
  return (
    <div className="overflow-x-auto">
      <table className="w-full max-w-2xl border-collapse text-left">
        <thead><tr className="text-sm text-ink/70">{[t('Size'), t('Patients treated'), t('Room for records'), t('A month')].map(h => <th key={h} scope="col" className="border-b border-ink/20 py-2 pr-4 font-medium">{h}</th>)}</tr></thead>
        <tbody>
          {CLINIC_PLANS.map(p => (
            <tr key={p.plan}>
              <th scope="row" className="border-b border-ink/10 py-3 pr-4 font-display text-xl font-normal">{t(CLINIC_SIZE[p.plan])}</th>
              <td className="border-b border-ink/10 py-3 pr-4 tabular-nums">{t('up to {n}', { n: format.number(p.patients) })}</td>
              <td className="border-b border-ink/10 py-3 pr-4 tabular-nums">{format.bytes(p.bytes)}</td>
              <td className="border-b border-ink/10 py-3 pr-4 font-display text-xl tabular-nums">{format.money(prices[p.plan], currency)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
