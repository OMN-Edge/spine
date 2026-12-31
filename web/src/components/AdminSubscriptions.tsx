import { useEffect, useState } from 'react';
import { api } from '../api';
import { useI18n } from '../i18n';
import { useFormat } from '../format';
import Pager, { usePage } from './Pager';
import { msg } from '../i18n';

type Row = Awaited<ReturnType<typeof api.admin.subscriptions>>['subscriptions'][number];

/** The plan, the biller and the state of a subscription in words, not as the codes the server holds them in. */
export const PLAN_NAMES: Record<string, string> = { essential: msg('Essential'), premium: msg('Premium'), family: msg('Family'), free: msg('Free'), trial: msg('Free trial') };
const STATES: Record<string, string> = { active: msg('Active'), trialing: msg('Trial'), past_due: msg('Payment late'), canceled: msg('Cancelled'), paused: msg('Paused'), incomplete: msg('Not completed'), unpaid: msg('Unpaid') };

/**
 * What each account with a subscription has, for an address in SPINE_ADMIN_EMAILS: the plan and its interval, whether it is paid for or was
 * granted by the operator, its state and when what is paid for ends or renews. Nothing of what an account holds; the server refuses anyone else, which reads as nothing.
 * The invoices, the withdrawals, the codes, the prices and the refunds are on the billing service's own dashboard, which names a customer by the account's id: a link there, and the id on each row.
 */
export default function AdminSubscriptions() {
  const { t } = useI18n();
  const format = useFormat();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [paging, setPaging] = useState({ total: 0, limit: 25 });
  const [dashboard, setDashboard] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const [page, setPage] = usePage();
  useEffect(() => { api.admin.subscriptions(page).then(r => { setRows(r.subscriptions); setDashboard(r.dashboard); setPaging({ total: r.total, limit: r.limit }); }).catch(() => setError(true)); }, [page]);

  if (error) return <p className="text-red-700">{t('Could not load the subscriptions.')}</p>;
  if (rows === null) return null;
  const day = (iso: string | null) => (iso ? format.date(iso) : '–');
  const plan = (r: Row) => `${t(PLAN_NAMES[r.plan] ?? r.plan)}${r.interval === 'year' ? ` (${t('yearly')})` : r.interval === 'month' ? ` (${t('monthly')})` : ''}${r.founding ? ` · ${t('founding')}` : ''}`;
  const biller = (r: Row) => (r.provider === 'operator' ? t('You (granted)') : t('Paid for'));
  // A plan the operator granted has no payment behind it: it says until when it was given.
  const state = (r: Row) => (r.provider === 'operator' ? t('Granted until {date}', { date: day(r.until) }) : `${t(STATES[r.status] ?? r.status)}${r.ends ? ` · ${t('ends then')}` : ''}`);
  return (
    <section>
      <h2 className="text-lg font-semibold text-gray-900">{t('Subscriptions')}</h2>
      <div className="mt-5 rounded-xl border border-gray-200 bg-surface p-5">
      {dashboard && <p className="mb-4 max-w-2xl text-sm text-gray-700">{t('Invoices, withdrawals, discount codes, prices and refunds are on the billing service’s dashboard, where each customer is found by the account id below.')} <a href={dashboard} target="_blank" rel="noopener noreferrer" className="text-brand-700 underline">{t('Open the billing dashboard')}</a></p>}
      <p className="text-sm text-gray-600 mb-4">{paging.total === 0 ? t('No account has a subscription.') : t('{total} in all.', { total: paging.total })}</p>
      {rows.length > 0 && (
        <>
          <div className="hidden overflow-x-auto sm:block">
            <table className="w-full text-sm">
              <thead className="text-left text-gray-600"><tr className="border-b border-gray-200"><th className="py-2 pr-4 font-normal">{t('Account')}</th><th className="py-2 pr-4 font-normal">{t('Plan')}</th><th className="py-2 pr-4 font-normal">{t('How it is paid')}</th><th className="py-2 pr-4 font-normal">{t('State')}</th><th className="py-2 font-normal">{t('Paid until')}</th></tr></thead>
              <tbody>
                {rows.map(r => (
                  <tr key={r.account} className="border-b border-gray-200 align-top last:border-0">
                    <td className="py-2 pr-4 break-all">{r.email ?? '—'}<span className="block select-all text-xs text-gray-500">{r.account}</span></td>
                    <td className="py-2 pr-4">{plan(r)}</td>
                    <td className="py-2 pr-4">{biller(r)}</td>
                    <td className="py-2 pr-4">{state(r)}</td>
                    <td className="py-2">{day(r.until)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {/* A phone's width has no room for five columns: each account is two lines instead. */}
          <ul className="divide-y divide-gray-200 sm:hidden">
            {rows.map(r => (
              <li key={r.account} className="py-3 text-sm">
                <p className="break-all">{r.email ?? '—'}</p>
                <p className="select-all break-all text-xs text-gray-500">{r.account}</p>
                <p className="text-gray-600">{plan(r)} · {biller(r)}</p>
                <p className="text-gray-600">{state(r)}{r.provider === 'operator' ? '' : ` · ${t('Paid until')} ${day(r.until)}`}</p>
              </li>
            ))}
          </ul>
        </>
      )}
      <Pager page={page} total={paging.total} limit={paging.limit} onPage={setPage} />
    </div>
    </section>
  );
}
