import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import { Notice } from './AuthCard';
import { useI18n } from '../i18n';
import { useFormat } from '../format';
import Pager, { usePage } from './Pager';

type Row = Awaited<ReturnType<typeof api.admin.withdrawals>>['requests'][number];

/**
 * The buyers who asked to withdraw from a purchase (the fourteen days), for the operator to pay back: what the days not yet run are worth (the suggestion), all of it, or an
 * amount, each of which also ends the plan. A withdrawal within the fourteen days is not refused (`docs/legal/refunds.md`). Only an administrator's buttons work; a refusal is
 * shown as the server words it. A request that could not be done at the payment provider stays here to be tried again.
 */
export default function AdminWithdrawals() {
  const { t, tn } = useI18n();
  const format = useFormat();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState('');
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [paging, setPaging] = useState({ total: 0, limit: 25 });
  const [page, setPage] = usePage();
  const load = useCallback(() => { api.admin.withdrawals(page).then(r => { setRows(r.requests); setPaging({ total: r.total, limit: r.limit }); }).catch(() => setError(t('Could not load the withdrawal requests.'))); }, [t, page]);
  useEffect(load, [load]);

  const decide = async (id: string, extra: { amount?: number } = {}) => {
    setError('');
    try { await api.admin.decideWithdrawal(id, extra); load(); } catch (err) { setError(err instanceof Error ? err.message : t('Could not decide the request')); }
  };
  if (rows === null && !error) return null;
  return (
    <section>
      <h2 className="text-lg font-semibold text-gray-900">{t('Withdrawal requests')}</h2>
      <div className="mt-5 rounded-xl border border-gray-200 bg-surface p-5">
      {error && <Notice kind="error">{error}</Notice>}
      {rows && <p className="text-sm text-gray-600 mb-3">{paging.total === 0 ? t('No one has asked to withdraw.') : tn(paging.total, '{n} request is waiting.', '{n} requests are waiting.')}</p>}
      <ul className="divide-y divide-gray-200">
        {rows?.map(row => {
          const amount = Number(amounts[row.id]);
          return (
            <li key={row.id} className="py-3 space-y-2">
              <div className="text-sm text-gray-900 break-all">{row.email ?? '—'}{row.plan ? ` · ${row.plan}${row.interval ? ` (${row.interval})` : ''}` : ''}</div>
              <div className="text-xs text-gray-600">{t('Requested {date}', { date: format.date(row.requested_at) })}{row.first_payment ? ` · ${t('First payment {date}', { date: format.date(row.first_payment) })}` : ''}</div>
              <div className="text-xs text-gray-800">
                {row.used === null ? t('What was used since the purchase is not known.') : row.used.pages + row.used.questions + row.used.translated === 0
                  ? t('Nothing used since the purchase.')
                  : t('Used since the purchase: {pages} pages read, {questions} questions, {translated} pages translated.', row.used)}
                {row.earlier_refunds > 0 ? ` ${t('Paid back before: {n}.', { n: row.earlier_refunds })}` : ''}
              </div>
              {row.suggested && (() => {
                const sg = row.suggested;
                const money = (minor: number) => format.money(minor, sg.currency);
                return (
                  <div className="flex flex-wrap items-center gap-2 text-sm text-gray-900">
                    <span>{t('Suggested: pay back {amount} and keep {kept}, for {days} of {period} days.', { amount: money(sg.refundMinor), kept: money(sg.keptMinor), days: sg.days, period: sg.periodDays })}</span>
                    {sg.refundMinor > 0 && <button type="button" onClick={() => void decide(row.id, { amount: sg.refundMinor / 100 })} className="rounded bg-brand-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-brand-700">{t('Pay back the suggested amount and end the plan')}</button>}
                  </div>
                );
              })()}
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" onClick={() => void decide(row.id)} className="rounded bg-brand-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-brand-700">{t('Refund in full and end the plan')}</button>
                <input aria-label={t('Amount')} inputMode="decimal" placeholder={t('Amount')} value={amounts[row.id] ?? ''} onChange={e => setAmounts(a => ({ ...a, [row.id]: e.target.value }))} className="w-24 rounded border border-gray-300 bg-surface px-3 py-1.5 text-sm outline-none focus:border-brand-500" />
                <button type="button" disabled={!(amount > 0)} onClick={() => void decide(row.id, { amount })} className="rounded border border-gray-300 px-4 py-1.5 text-sm text-gray-800 hover:bg-gray-100 disabled:opacity-50">{t('Refund this amount and end the plan')}</button>
              </div>
            </li>
          );
        })}
      </ul>
      <Pager page={page} total={paging.total} limit={paging.limit} onPage={setPage} />
    </div>
    </section>
  );
}
