import { useState } from 'react';
import { api } from '../api';
import { useI18n } from '../i18n';
import { useFormat } from '../format';
import { Notice } from './AuthCard';

/** One invoice or credit note: its number and day, and, where the document was kept, what it is for and its total, tax included (a credit note's is below nought). */
export type InvoiceRow = { ref: string; number: string; at: string; credit_note: boolean; what?: string | null; total_minor?: number | null; currency?: string | null };

/**
 * The account's invoices and credit notes, each with its number, its day, what it is for, its total and a Download. A PDF opens in a window made at the press (a link got after a wait is taken for a pop-up),
 * then pointed at the link the service gave, which is asked for when pressed because it does not last. The same list is on the plan card (the newest few) and on the page of all of them.
 */
export default function InvoiceList({ invoices }: { invoices: InvoiceRow[] }) {
  const { t } = useI18n();
  const format = useFormat();
  const [error, setError] = useState('');
  const open = async (ref: string) => {
    setError('');
    const opened = window.open('', '_blank');
    if (opened) opened.opener = null;
    try {
      const { url } = await api.billing.invoicePdf(ref);
      if (opened) opened.location.href = url; else window.location.assign(url);
    } catch (err) {
      opened?.close();
      setError(err instanceof Error ? err.message : t('Could not open the invoice'));
    }
  };
  return (
    <>
      {error && <Notice kind="error">{error}</Notice>}
      <ul className="divide-y divide-gray-100 text-sm">
        {invoices.map(i => (
          // The number and the day keep their place; what it is for takes the room there is, and the total stands by the Download. On a phone the row wraps after the day.
          <li key={i.ref} className="py-2 flex flex-wrap items-baseline gap-x-4 gap-y-0.5">
            <span className="text-gray-900 tabular-nums">{i.number}</span>
            <span className="text-gray-500 tabular-nums">{format.date(i.at)}</span>
            <span className="flex-1 basis-40 min-w-0 text-gray-700">{[i.credit_note ? t('Credit note') : null, i.what].filter(Boolean).join(', ')}</span>
            {typeof i.total_minor === 'number' && i.currency && <span className="text-gray-900 tabular-nums">{format.money(i.total_minor, i.currency)}</span>}
            <button type="button" onClick={() => void open(i.ref)} className="text-brand-600 hover:underline">{t('Download')}</button>
          </li>
        ))}
      </ul>
    </>
  );
}
