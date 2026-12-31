import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { planFor, type Need, type PaidPlan } from 'spine-core/billing/plans';
import { api, ApiError, type BillingView } from '../api';
import { onUpgradeRequest, planChanged, type UpgradeRequest } from '../billing';
import { checkoutProblem, useCheckout } from '../checkout';
import { msg, useI18n } from '../i18n';
import { useFormat } from '../format';
import { buttonClass } from './buttons';
import Modal from './Modal';
import { Loading } from './ui';

/**
 * The one place a person moves to a plan that gives what they asked for, opened wherever a limit was met (`requestUpgrade`) or from the plan card. With a
 * subscription it says what the change costs now, for what is left of the period, and makes it on the saved card in one press (`/api/billing/change`); with
 * none it goes to the payment page for that plan (`checkout.ts`). A member of someone's plan is told to ask the account that pays. Drawn once by the app (`UpgradeHost`).
 */
type PreviewView = Awaited<ReturnType<typeof api.billing.previewChange>>;

/** What the person was doing, said as the dialog's title. */
const NEED_TITLE: Record<Need, string> = {
  people: msg('Add another person'), shares: msg('Another share link'), approval: msg('Approve visitors first'), pages: msg('Keep more pages'), translation: msg('Translate documents'),
  chat: msg('Ask about your records'), files_export: msg('Export with the files'), delegation: msg('Let someone into a profile'), seats: msg('More accounts on the plan'), reading: msg('More AI reading'),
};
/** What the plan offered gives, in one sentence. */
const PLAN_GIVES: Record<PaidPlan, string> = {
  essential: msg('Essential keeps as many pages as you like, reads ten pages a month and answers questions about your records.'),
  premium: msg('Premium adds translation for you and your doctors, exports with the files, and reads thirty pages a month.'),
  family: msg('Family keeps the records of up to six people, with up to six accounts, and twice Premium’s reading, shared.'),
};
const PLAN_NAME: Record<PaidPlan, string> = { essential: msg('Essential'), premium: msg('Premium'), family: msg('Family') };

/**
 * What the dialog offers for a request, from the account's plan: the plan (`planFor` the need, or the one chosen), on which interval (the subscription's own,
 * else yearly), and how: `change` the subscription now, `buy` one on the payment page, `member` (ask the account that pays), or `top` (no plan gives more).
 */
export function upgradeChoice(request: UpgradeRequest, billing: BillingView | null): { target: PaidPlan | null; interval: 'month' | 'year'; mode: 'change' | 'buy' | 'member' | 'top' } {
  const current = billing?.plan ?? 'free';
  const target: PaidPlan | null = 'plan' in request ? request.plan : planFor(request.need, current);
  const s = billing?.subscription;
  const sub = s && s.provider !== 'operator' && s.interval && !s.ends_at && (current === 'essential' || current === 'premium' || current === 'family') ? s : null;
  const interval: 'month' | 'year' = 'plan' in request ? request.interval : sub?.interval ?? 'year';
  if (!target) return { target, interval, mode: 'top' };
  if (billing?.seat === 'member') return { target, interval, mode: 'member' };
  return { target, interval, mode: sub ? 'change' : 'buy' };
}

/** The box's heading: what the person was doing, or the plan chosen, and, once the change is made, that it is: the heading does not go on offering what is done. */
export function upgradeTitle(t: (text: string, values?: Record<string, string | number>) => string, request: UpgradeRequest, target: PaidPlan | null, done: boolean): string {
  const plan = target ? t(PLAN_NAME[target]) : '';
  if (done) return t('You now have {plan}', { plan });
  return 'need' in request ? t(NEED_TITLE[request.need]) : t('Change to {plan}', { plan });
}

export function UpgradeHost() {
  const [request, setRequest] = useState<UpgradeRequest | null>(null);
  useEffect(() => onUpgradeRequest(setRequest), []);
  // It belongs to the page it was opened over: once something is bought from it, the app goes on to the page that says so.
  const { pathname } = useLocation();
  useEffect(() => setRequest(null), [pathname]);
  return request ? <UpgradeDialog request={request} onClose={() => setRequest(null)} /> : null;
}

export default function UpgradeDialog({ request, onClose }: { request: UpgradeRequest; onClose: () => void }) {
  const { t } = useI18n();
  const format = useFormat();
  const [billing, setBilling] = useState<BillingView | null>(null);
  const [preview, setPreview] = useState<PreviewView | null>(null);
  const [failed, setError] = useState('');
  const [changingNow, setBusy] = useState(false);
  const checkout = useCheckout();
  const error = failed || checkout.error;
  const busy = changingNow || checkout.busy;
  const [done, setDone] = useState(false);
  // Why the plan cannot be changed now, in the plan card's own words.
  const refused = (err: unknown): string => {
    const code = err instanceof ApiError ? err.code : null;
    if (code === 'preview_expired') return t('The price shown is out of date. Close this and try again.');
    if (code === 'payment_owed') return t('Your last payment did not go through. It is tried again over the next days, and your plan continues meanwhile; update your payment method to keep it.');
    if (code === 'withdrawal_open') return t('You have withdrawn from this purchase. Your plan ends, and within 14 days we pay back what you paid less the days that have passed; the confirmation is in your email.');
    return checkoutProblem(err, t('Something went wrong. Try again.'), t);
  };
  useEffect(() => { api.billing.get().then(setBilling).catch(() => setError(t('Something went wrong. Try again.'))); }, [t]);

  const { target, interval, mode } = upgradeChoice(request, billing);
  const member = mode === 'member';
  const changing = mode === 'change';

  useEffect(() => {
    if (!changing || !target) return;
    setPreview(null);
    api.billing.previewChange(target, interval).then(setPreview).catch(err => setError(refused(err)));
    // `refused` only says `t`'s words
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [changing, target, interval, t]);

  const change = async () => {
    if (!preview || !target) return;
    setBusy(true); setError('');
    try {
      const made = await api.billing.change(target, interval, preview.at);
      if (!made.changed) { window.location.href = made.confirm_url; return; }
      planChanged();
      setDone(true);
    } catch (err) {
      setError(refused(err));
    } finally { setBusy(false); }
  };
  /** Premium by the year is at the founding price while places are left. */
  const founding = (every: 'month' | 'year') => target === 'premium' && every === 'year' && !!billing?.founding;
  const buy = (every: 'month' | 'year') => { if (target) void checkout.buy({ plan: target, interval: every, ...(founding(every) ? { founding: true } : {}) }); };

  const money = (minor: number, currency: string) => format.money(minor, currency);
  const price = (plan: PaidPlan, every: 'month' | 'year') => billing?.prices ? (plan === 'premium' ? (founding(every) ? { ...billing.prices.premium, ...billing.prices.founding } : billing.prices.premium) : billing.prices[plan])?.[every] ?? null : null;
  const title = upgradeTitle(t, request, target, done);

  return (
    <Modal onClose={onClose} labelledBy="upgrade-title" closable={!busy}>
        <h2 id="upgrade-title" className="font-display text-xl text-gray-900">{title}</h2>
        {!billing ? <Loading className="mt-3 text-sm text-gray-500" /> : done ? (
          <>
            <p className="mt-3 text-sm text-gray-700" role="status">{t('Go on with what you were doing.')}</p>
            <div className="mt-4"><button type="button" onClick={onClose} className={buttonClass}>{t('Done')}</button></div>
          </>
        ) : !target ? (
          'need' in request && request.need === 'reading' && billing.addons?.page_topup.buyable ? (
            <>
              {/* The top plan's pages ran out: no plan gives more, a top-up does. */}
              <p className="mt-3 text-sm text-gray-700">{t('Your plan already gives the most pages a month. A top-up adds 100 pages that do not expire with the month.')}</p>
              <div className="mt-5 flex flex-wrap items-center gap-3">
                <button type="button" disabled={busy} onClick={() => void checkout.buy({ addon: 'page_topup' })} className={buttonClass}>{t('Add 100 pages')}</button>
                <button type="button" onClick={onClose} className="text-sm text-gray-600 hover:underline">{t('Not now')}</button>
              </div>
            </>
          ) : <p className="mt-3 text-sm text-gray-700">{t('Your plan already gives the most there is of this.')}</p>
        ) : (
          <>
            <p className="mt-3 text-sm text-gray-700">{t(PLAN_GIVES[target])}</p>
            {member ? (
              <p className="mt-3 text-sm text-gray-700">{t('Your account holds a seat in another account’s plan: ask the account that pays for it to change the plan.')}</p>
            ) : changing ? (
              preview ? (
                <div className="mt-4 rounded-lg bg-gray-50 p-3 text-sm">
                  <p className="text-gray-900"><span className="font-medium">{t(PLAN_NAME[target])}, {interval === 'year' ? t('yearly') : t('monthly')}</span>: <span className="font-medium">{t('{amount} today', { amount: money(preview.due_now.minor, preview.due_now.currency) })}</span></p>
                  <p className="mt-1 text-gray-600">{preview.renews.at
                    ? (interval === 'year' ? t('then {amount} a year from {date}', { amount: money(preview.renews.minor, preview.renews.currency), date: format.date(preview.renews.at) }) : t('then {amount} a month from {date}', { amount: money(preview.renews.minor, preview.renews.currency), date: format.date(preview.renews.at) }))
                    : null}</p>
                  <p className="mt-1 text-xs text-gray-500">{t('Today’s amount is the new plan for the rest of this period, less what is left of the one you paid for. It is charged to the card you pay with.')}</p>
                  {preview.founding_lost && <p className="mt-1 text-xs text-amber-800">{t('Your founding price is for Premium by the year. If you change plan you give it up, and it may not be offered again.')}</p>}
                </div>
              ) : !error ? <p className="mt-4 text-sm text-gray-500">{t('Working out the price…')}</p> : null
            ) : (
              <div className="mt-4 space-y-1 text-sm">
                {price(target, 'year') !== null && <p className="text-gray-700">{t('{plan} for {price} a year', { plan: t(PLAN_NAME[target]), price: format.amount(price(target, 'year')!, billing.prices!.currency) })}</p>}
                {price(target, 'month') !== null && <p className="text-gray-600">{t('or {price} a month', { price: format.amount(price(target, 'month')!, billing.prices!.currency) })}</p>}
              </div>
            )}
            {error && <p className="mt-3 text-sm text-red-600" role="alert">{error}</p>}
            <div className="mt-5 flex flex-wrap items-center gap-3">
              {member ? null : changing ? (
                <button type="button" disabled={busy || !preview} onClick={() => void change()} className={buttonClass}>{busy ? t('Working…') : t('Change to {plan}', { plan: t(PLAN_NAME[target]) })}</button>
              ) : (
                <>
                  <button type="button" disabled={busy || price(target, 'year') === null} onClick={() => buy('year')} className={buttonClass}>{t('Choose {plan} yearly', { plan: t(PLAN_NAME[target]) })}</button>
                  <button type="button" disabled={busy || price(target, 'month') === null} onClick={() => buy('month')} className="text-sm text-brand-600 hover:underline">{t('or monthly')}</button>
                </>
              )}
              <button type="button" disabled={busy} onClick={onClose} className="text-sm text-gray-600 hover:underline">{t('Not now')}</button>
            </div>
          </>
        )}
        <p className="mt-4 text-xs"><Link to="/plans" onClick={onClose} className="text-brand-600 hover:underline">{t('Compare all plans')}</Link></p>
    </Modal>
  );
}
