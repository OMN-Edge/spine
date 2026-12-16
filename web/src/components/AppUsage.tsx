import { useState } from 'react';
import type { AppUsage as Usage } from '../api';
import { useI18n } from '../i18n';
import { useFormat } from '../format';

/**
 * What a clinic's app used, month by month, and what it holds now (docs/integrations.md, "What an app uses"): shown to whoever registered it and to
 * the support job, from one of the two routes that answer it. Loaded when opened. Counts only: no person is named. Its clinics' patients are counted
 * by their care files: all on file, and those with anything written to them this month.
 */
export default function AppUsage({ load }: { load: () => Promise<Usage> }) {
  const { t } = useI18n();
  const format = useFormat();
  const [usage, setUsage] = useState<Usage | null>(null);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState(false);
  const toggle = () => {
    setOpen(o => !o);
    if (!usage) { setError(false); load().then(setUsage).catch(() => setError(true)); }
  };
  const n = (v: number | undefined) => format.number(v ?? 0);
  const withBytes = (count: number | undefined, bytes: number | undefined) => (count ? `${n(count)} (${format.bytes(bytes ?? 0)})` : n(0));
  return (
    <div className="mt-3">
      <button type="button" aria-expanded={open} onClick={toggle} className="text-sm text-brand-700 underline">{open ? t('Hide what it used') : t('What it used')}</button>
      {open && error && <p role="alert" className="mt-2 text-sm text-red-600">{t('Could not load this page.')}</p>}
      {open && usage && (
        <div className="mt-2">
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-sm">
            <dt className="text-gray-500">{t('People who allow it now')}</dt><dd className="tabular-nums text-gray-900">{n(usage.now.connected)}</dd>
            <dt className="text-gray-500">{t('Clinics kept on Spine')}</dt><dd className="tabular-nums text-gray-900">{usage.now.clinics ? `${n(usage.now.clinics)} (${format.bytes(usage.now.stored_bytes)})` : n(0)}</dd>
            <dt className="text-gray-500">{t('Patients on file')}</dt><dd className="tabular-nums text-gray-900">{n(usage.now.patients)}</dd>
            <dt className="text-gray-500">{t('Patients treated this month')}</dt><dd className="tabular-nums text-gray-900">{n(usage.now.treated)}</dd>
          </dl>
          {usage.months.length === 0 ? <p className="mt-1 text-sm text-gray-600">{t('Nothing used yet.')}</p> : (
            <div className="mt-2 overflow-x-auto">
              <table className="w-full border-collapse text-xs">
                <thead>
                  <tr className="text-left text-gray-500">
                    {[t('Month'), t('Sign-ins'), t('People'), t('Sent to inboxes'), t('Records written'), t('Records read'), t('Patients’ keys given')].map(h => <th key={h} scope="col" className="border-b border-gray-200 py-1.5 pr-3 font-medium">{h}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {usage.months.map(m => (
                    <tr key={m.month} className="text-gray-900">
                      <th scope="row" className="border-b border-gray-100 py-1.5 pr-3 text-left font-normal">{format.month(m.month)}</th>
                      <td className="border-b border-gray-100 py-1.5 pr-3 tabular-nums">{n(m.amounts.sign_ins)}</td>
                      <td className="border-b border-gray-100 py-1.5 pr-3 tabular-nums">{n(m.amounts.people)}</td>
                      <td className="border-b border-gray-100 py-1.5 pr-3 tabular-nums">{withBytes(m.amounts.deliveries, m.amounts.delivery_bytes)}</td>
                      <td className="border-b border-gray-100 py-1.5 pr-3 tabular-nums">{withBytes(m.amounts.records_written, m.amounts.bytes_written)}</td>
                      <td className="border-b border-gray-100 py-1.5 pr-3 tabular-nums">{withBytes(m.amounts.records_read, m.amounts.bytes_read)}</td>
                      <td className="border-b border-gray-100 py-1.5 pr-3 tabular-nums">{n(m.amounts.key_shares)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
