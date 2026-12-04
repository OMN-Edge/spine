import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import { Notice } from './AuthCard';
import { useI18n } from '../i18n';
import { useFormat } from '../format';

type View = Awaited<ReturnType<typeof api.admin.efactura>>;

/**
 * Spine's own link to ANAF's e-Factura (docs/efactura.md), where the operator issues the invoices itself: whether it is authorised, until when, a button that goes to ANAF's sign-in (which asks
 * for the qualified certificate: the token plugged in, or its software running), and a test of it (what ANAF said of each invoice is on Invoices). ANAF sends the browser back to `/admin/billing/company?efactura=ok` or `=error`.
 * Nothing renders where the operator does not use it.
 */
export default function AdminEfactura() {
  const { t } = useI18n();
  const format = useFormat();
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState('');
  const [tested, setTested] = useState<{ ok: boolean; certificateSeen: boolean; message: string } | null>(null);
  const [testing, setTesting] = useState(false);
  const back = new URLSearchParams(window.location.search).get('efactura');
  const load = useCallback(() => { api.admin.efactura().then(setView).catch(() => setError(t('Could not load the e-Factura link.'))); }, [t]);
  useEffect(load, [load]);

  const authorise = async () => {
    setError('');
    try { window.location.assign((await api.admin.authoriseEfactura()).url); } catch (err) { setError(err instanceof Error ? err.message : t('Could not start the authorisation')); }
  };
  const test = async () => {
    setError(''); setTested(null); setTesting(true);
    try { setTested(await api.admin.testEfactura()); } catch (err) { setError(err instanceof Error ? err.message : t('Could not test the connection')); } finally { setTesting(false); }
  };
  if (!error && (!view || !view.enabled)) return null;
  const day = (iso: string | null) => (iso ? format.date(iso) : '');
  return (
    <section>
      <h2 className="text-lg font-semibold text-gray-900">{t('e-Factura')}</h2>
      <div className="mt-5 rounded-xl border border-gray-200 bg-surface p-5">
      {error && <Notice kind="error">{error}</Notice>}
      {back === 'ok' && <Notice kind="ok">{t('Authorised with ANAF.')}</Notice>}
      {back === 'error' && <Notice kind="error">{t('The authorisation with ANAF did not work. Try again.')}</Notice>}
      {view?.enabled && (
        <>
          {view.mode === 'test' && <p className="text-sm text-amber-700 mb-2">{t('ANAF’s test platform is in use: nothing sent is a real invoice.')}</p>}
          <p className="text-sm text-gray-800 mb-3">
            {view.authorised
              ? t('Authorised with ANAF. The access lasts until {access}, the authorisation until {refresh}.', { access: day(view.accessExpiresAt), refresh: day(view.refreshExpiresAt) })
              : t('Not authorised with ANAF yet. Plug in the certificate (or start its software) and sign in.')}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={() => void authorise()} className="rounded bg-brand-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-brand-700">{t('Sign in to ANAF with the certificate')}</button>
            {view.authorised && <button type="button" disabled={testing} onClick={() => void test()} className="rounded border border-gray-300 px-4 py-1.5 text-sm text-gray-800 hover:bg-gray-100 disabled:opacity-50">{t('Test the connection')}</button>}
          </div>
          {tested && <Notice kind={tested.ok ? 'ok' : 'error'}>{tested.ok ? (tested.certificateSeen ? t('ANAF accepted the token and saw the certificate. Nothing was sent to e-Factura.') : t('ANAF accepted the token. Nothing was sent to e-Factura.')) : tested.message}</Notice>}
          <p className="text-xs text-gray-600 mt-3">{view.seller ? t('Series {series}, seller {name} ({cif}).', { series: view.series, name: view.seller.name, cif: view.seller.cif }) : t('Series {series}. No seller is saved yet: invoices wait until one is saved above.', { series: view.series })}</p>
        </>
      )}
    </div>
    </section>
  );
}
