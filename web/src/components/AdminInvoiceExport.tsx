import { useEffect, useState } from 'react';
import { api } from '../api';
import { Notice } from './AuthCard';
import { useI18n } from '../i18n';
import { useFormat } from '../format';

/** The last four quarters that have ended and the one running, newest first, as `YYYY-Qn`: what a One Stop Shop declaration is made for. */
export function recentQuarters(today: Date = new Date(), count = 5): string[] {
  const here = today.getUTCFullYear() * 4 + Math.floor(today.getUTCMonth() / 3);
  return Array.from({ length: count }, (_, i) => `${Math.floor((here - i) / 4)}-Q${((here - i) % 4) + 1}`);
}

/** The twelve months before this one and this one, newest first, as `YYYY-MM`: what an accountant asks for is a month that has ended, which is the first. */
export function recentMonths(today: Date = new Date(), count = 13): string[] {
  return Array.from({ length: count }, (_, i) => {
    const d = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - i, 1));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  });
}

/**
 * The month's invoices and credit notes in one document for the accountant, as a spreadsheet file or a PDF to sign (the server's `billing/invoicing/journal.ts`, which says what it lists
 * and why it is lawful). Offered to an administrator only, since it names every buyer of the month. It opens on the month that has just ended.
 */
export default function AdminInvoiceExport() {
  const { t } = useI18n();
  const format = useFormat();
  const [admin, setAdmin] = useState(false);
  const months = recentMonths();
  const quarters = recentQuarters();
  const [period, setPeriod] = useState(months[1]!);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { api.admin.role().then(r => setAdmin(r.jobs.admin || r.jobs.billing !== 'off')).catch(() => setAdmin(false)); }, []);
  if (!admin) return null;

  const download = async (kind: 'csv' | 'pdf') => {
    setBusy(true); setError('');
    try {
      const blob = await api.admin.invoiceExport(period, kind);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url; link.download = `centralizator-facturi-${period}.${kind}`;
      document.body.appendChild(link); link.click(); link.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('Could not make the summary'));
    } finally { setBusy(false); }
  };
  const button = 'rounded border border-gray-300 px-4 py-1.5 text-sm text-gray-800 hover:bg-gray-100 disabled:opacity-50';
  return (
    <section>
      <h2 className="text-lg font-semibold text-gray-900">{t('Monthly summary for the accountant')}</h2>
      <p className="mt-1 text-sm text-gray-600">{t('The invoices and credit notes of a month or a quarter in one document, for the accountant’s books (OMFP 2634/2015, annex 1, point 20), with the VAT by country and rate for the One Stop Shop declaration. The invoices stay the supporting documents. Only invoices Spine holds a copy of are listed.')}</p>
      <div className="mt-5 rounded-xl border border-gray-200 bg-surface p-5">
        {error && <Notice kind="error">{error}</Notice>}
        <div className="flex flex-wrap items-end gap-3">
          <label className="block text-sm">
            <span className="text-gray-700">{t('Period')}</span>
            <select value={period} onChange={e => setPeriod(e.target.value)} className="mt-1 block rounded-lg border border-gray-300 bg-surface px-3 py-2 outline-none focus:border-brand-500">
              <optgroup label={t('Month')}>{months.map(m => <option key={m} value={m}>{format.month(m)}</option>)}</optgroup>
              <optgroup label={t('Quarter')}>{quarters.map(q => <option key={q} value={q}>{t('Quarter {n} {year}', { n: q.slice(-1), year: q.slice(0, 4) })}</option>)}</optgroup>
            </select>
          </label>
          <button type="button" disabled={busy} onClick={() => void download('csv')} className={button}>{t('Download the spreadsheet (CSV)')}</button>
          <button type="button" disabled={busy} onClick={() => void download('pdf')} className={button}>{t('Download the PDF to sign')}</button>
        </div>
      </div>
    </section>
  );
}
