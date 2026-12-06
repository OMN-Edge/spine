import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, type ArchivedInvoice } from '../api';
import { useI18n } from '../i18n';
import { useFormat } from '../format';
import { Notice } from './AuthCard';
import Pager from './Pager';

type View = Awaited<ReturnType<typeof api.admin.invoiceArchive>>;

/** ANAF's word on a document, in words. */
export function useAnafWords(): (state: ArchivedInvoice['anaf']) => string {
  const { t } = useI18n();
  return state => {
    switch (state) {
      case 'ok': return t('Accepted by ANAF');
      case 'sent': return t('Waiting for ANAF');
      case 'nok': return t('Refused by ANAF');
      case 'abroad': return t('Not sent: the buyer is abroad');
      case 'waiting': return t('Not sent yet');
      default: return '–';
    }
  };
}

/**
 * Every invoice and credit note, newest first (the server's `billing/invoicing/archive.ts`), with its PDF as the buyer has it: found by its number or the buyer's name, a month, or
 * what ANAF said. The month and ANAF's answer are in the address, so the checklist can lead to the refused ones; what is typed is not, since it may be a buyer's name (SECURITY.md S-140).
 */
export default function AdminInvoiceArchive() {
  const { t } = useI18n();
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useState('');
  const month = params.get('month') ?? '';
  const anaf = params.get('anaf') ?? '';
  const page = Math.max(1, Number(params.get('invoices')) || 1);
  const [view, setView] = useState<View | null>(null);
  const [failed, setFailed] = useState(false);
  const set = ({ search: typed, ...changes }: Record<string, string>, keep = false) => { if (typed !== undefined) setSearch(typed); setParams(prev => {
    const next = new URLSearchParams(prev);
    if (!('invoices' in changes)) next.delete('invoices');
    for (const [k, v] of Object.entries(changes)) if (v) next.set(k, v); else next.delete(k);
    return next;
  }, { replace: !keep, preventScrollReset: true }); };

  useEffect(() => {
    let live = true;
    api.admin.invoiceArchive({ search, month, anaf, page }).then(v => { if (live) { setView(v); setFailed(false); } }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [search, month, anaf, page]);

  if (failed) return <Notice kind="error">{t('Could not load the invoices.')}</Notice>;
  if (!view) return null;
  return (
    <section>
      <h2 className="text-lg font-semibold text-gray-900">{t('All invoices and credit notes')}</h2>
      <ArchiveList view={view} filter={{ search, month, anaf }} onFilter={set} onPage={p => set({ invoices: p > 1 ? String(p) : '' }, true)} />
    </section>
  );
}

const control = 'block w-full rounded-lg border border-gray-300 bg-surface px-3 py-2 text-sm outline-none focus:border-brand-500';

export function ArchiveList({ view, filter, onFilter, onPage }: { view: View; filter: { search: string; month: string; anaf: string }; onFilter: (changes: Record<string, string>) => void; onPage: (page: number) => void }) {
  const { t, tx } = useI18n();
  const format = useFormat();
  const anafWord = useAnafWords();
  // What is typed is looked for a moment after the last letter; a search made elsewhere (a credit note's invoice pressed) shows in the box.
  const [typed, setTyped] = useState(filter.search);
  useEffect(() => setTyped(filter.search), [filter.search]);
  useEffect(() => {
    if (typed.trim() === filter.search) return;
    const timer = window.setTimeout(() => onFilter({ search: typed.trim() }), 300);
    return () => window.clearTimeout(timer);
  }, [typed]); // eslint-disable-line react-hooks/exhaustive-deps

  const filtered = !!(filter.search || filter.month || filter.anaf);
  const total = (r: ArchivedInvoice) => (r.total_minor === null || !r.currency ? '–' : format.cents(r.total_minor, r.currency));
  const link = 'px-2 py-2 font-medium text-brand-700 hover:underline';
  // The PDF as the buyer has it, and beside it ANAF's signed copy where ANAF has accepted one of Spine's own: side by side, so a row on a phone keeps its height.
  const pdf = (r: ArchivedInvoice) => (r.pdf || r.signed) && (
    <div className="-my-2 -mr-2 flex shrink-0 justify-end">
      {r.pdf && <a href={`/api/admin/invoices/archive/${encodeURIComponent(r.id)}/pdf`} target="_blank" rel="noopener" aria-label={t('Open the PDF of {number}', { number: r.number })} className={link}>PDF</a>}
      {r.signed && <a href={`/api/admin/invoices/archive/${encodeURIComponent(r.id)}/anaf.zip`} download aria-label={t('Download ANAF’s signed copy of {number}', { number: r.number })} title={t('Download ANAF’s signed copy of {number}', { number: r.number })} className={link}>ZIP</a>}
    </div>
  );
  const other = (n: string) => <button key={n} type="button" onClick={() => { setTyped(n); onFilter({ search: n, month: '', anaf: '' }); }} className="text-brand-700 hover:underline">{n}</button>;
  /** The document it belongs with: the invoice a credit note is for, or the credit notes for an invoice. */
  const related = (r: ArchivedInvoice) => (r.kind === 'credit'
    ? r.reverses ? tx('Credit note for {number}', { number: other(r.reverses) }) : t('Credit note')
    : r.reversed_by.length > 0 ? <>{t('Credit note')} {r.reversed_by.map((n, i) => <span key={n}>{i > 0 && ', '}{other(n)}</span>)}</> : null);
  const anaf = (r: ArchivedInvoice) => <span className={r.anaf === 'nok' ? 'text-red-700' : ''}>{anafWord(r.anaf)}</span>;
  // A column is there only where a row has something to say in it: a service sends its own invoices to ANAF.
  const withAnaf = view.invoices.some(r => r.anaf !== null) || !!filter.anaf;

  return (
    <div className="mt-5 rounded-xl border border-gray-200 bg-surface p-5">
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_12rem_14rem]">
        <input type="search" value={typed} onChange={e => setTyped(e.target.value)} aria-label={t('Search by number or buyer')} placeholder={t('Search by number or buyer')} className={control} />
        <select value={filter.month} onChange={e => onFilter({ month: e.target.value })} aria-label={t('Month')} className={control}>
          <option value="">{t('All months')}</option>
          {view.months.map(m => <option key={m} value={m}>{format.month(m)}</option>)}
        </select>
        <select value={filter.anaf} onChange={e => onFilter({ anaf: e.target.value })} aria-label={t('ANAF’s answer')} className={control}>
          <option value="">{t('Any answer from ANAF')}</option>
          {(['ok', 'sent', 'nok', 'abroad', 'waiting'] as const).map(s => <option key={s} value={s}>{anafWord(s)}</option>)}
        </select>
      </div>
      {view.invoices.length === 0 && (
        <p className="mt-4 text-sm text-gray-600">
          {filtered ? t('No invoice matches.') : t('No invoice has been made yet.')}
          {filtered && <> <button type="button" onClick={() => { setTyped(''); onFilter({ search: '', month: '', anaf: '' }); }} className="text-brand-700 hover:underline">{t('Show all')}</button></>}
        </p>
      )}
      {view.invoices.length > 0 && (
        <>
          <table className="mt-4 hidden w-full text-sm sm:table">
            <thead className="text-left text-gray-600">
              <tr className="border-b border-gray-200">
                <th className="py-2 pr-4 font-normal">{t('Number')}</th><th className="py-2 pr-4 font-normal">{t('Date')}</th><th className="py-2 pr-4 font-normal">{t('Buyer')}</th>
                {withAnaf && <th className="py-2 pr-4 font-normal">ANAF</th>}<th className="py-2 text-right font-normal">{t('Total')}</th><th className="w-16 py-2"><span className="sr-only">PDF</span></th>
              </tr>
            </thead>
            <tbody>
              {view.invoices.map(r => (
                <tr key={r.id} className="border-b border-gray-200 align-top last:border-0">
                  <td className="whitespace-nowrap py-2.5 pr-4"><span className="font-medium text-gray-900">{r.number}</span><div className="text-xs text-gray-600">{related(r)}</div></td>
                  <td className="whitespace-nowrap py-2.5 pr-4">{format.date(r.date)}</td>
                  <td className="py-2.5 pr-4"><span className="break-words">{r.buyer ?? '–'}</span>{r.what && <div className="text-xs text-gray-600">{r.what}</div>}</td>
                  {withAnaf && <td className="py-2.5 pr-4">{anaf(r)}{r.message && <div className="max-w-sm break-words text-xs text-gray-600">{r.message}</div>}</td>}
                  <td className="whitespace-nowrap py-2.5 text-right tabular-nums">{total(r)}</td>
                  <td className="py-2.5 text-right">{pdf(r)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <ul className="mt-3 divide-y divide-gray-200 sm:hidden">
            {view.invoices.map(r => (
              <li key={r.id} className="py-3 text-sm">
                <div className="flex justify-between gap-3"><span className="font-medium text-gray-900">{r.number}</span><span className="tabular-nums">{total(r)}</span></div>
                <div className="flex justify-between gap-3"><span className="min-w-0 break-words text-gray-800">{r.buyer ?? '–'}</span>{pdf(r)}</div>
                <p className="text-gray-600">{format.date(r.date)}{r.anaf !== null && <> · {anaf(r)}</>}</p>
                {related(r) && <p className="text-gray-600">{related(r)}</p>}
                {r.message && <p className="break-words text-xs text-gray-600">{r.message}</p>}
              </li>
            ))}
          </ul>
        </>
      )}
      <Pager page={view.page} total={view.total} limit={view.limit} onPage={onPage} />
    </div>
  );
}
