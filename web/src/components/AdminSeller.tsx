import { useEffect, useState } from 'react';
import { api, type InvoiceSeller } from '../api';
import { useI18n } from '../i18n';

/**
 * Who the invoices are made out by, on the admin page (the server's `billing/invoicing/seller.ts` checks it): what Spine's own PDF of an invoice a service issued shows, as it was when the invoice was made.
 * An administrator edits it, the marketing role reads it. It is the one place the company is written for invoices, whoever numbers them (Spine, or a service).
 */
const EMPTY: InvoiceSeller = { name: '', cif: '', street: '', city: '', county: '', postalCode: '' };
const EMPTY_ACCOUNT = { iban: '', bank: '', bic: '', currency: '' };

export default function AdminSeller() {
  const { t } = useI18n();
  const [loaded, setLoaded] = useState<{ seller: InvoiceSeller | null; issuer: string | null; series: string | null; can_edit: boolean } | null>(null);
  const [form, setForm] = useState<InvoiceSeller>(EMPTY);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  useEffect(() => {
    api.admin.seller().then(r => { setLoaded(r); setForm(r.seller ?? EMPTY); }).catch(() => setLoaded(null));
  }, []);
  if (!loaded) return null;
  const { can_edit: canEdit } = loaded;
  const accounts = form.accounts && form.accounts.length > 0 ? form.accounts : [EMPTY_ACCOUNT];
  const set = (key: keyof InvoiceSeller, value: string) => setForm(f => ({ ...f, [key]: value }));
  const setAccount = (i: number, key: keyof typeof EMPTY_ACCOUNT, value: string) => setForm(f => ({ ...f, accounts: accounts.map((a, n) => (n === i ? { ...a, [key]: value } : a)) }));
  const save = async () => {
    setMessage(null);
    try {
      const r = await api.admin.saveSeller({ ...form, accounts: accounts.filter(a => a.iban.trim() !== '') });
      setForm(r.seller ?? EMPTY);
      setLoaded({ ...loaded, seller: r.seller });
      setMessage({ text: t('Saved.'), error: false });
    } catch (err) {
      setMessage({ text: err instanceof Error ? err.message : t('Could not save'), error: true });
    }
  };
  const field = (key: keyof InvoiceSeller, label: string, opts: { wide?: boolean } = {}) => (
    <label className={`block text-sm ${opts.wide ? 'md:col-span-2' : ''}`}>
      <span className="text-gray-700">{label}</span>
      <input value={(form[key] as string | undefined) ?? ''} onChange={e => set(key, e.target.value)} disabled={!canEdit}
        className="mt-1 w-full rounded-lg border border-gray-300 bg-surface px-3 py-2 outline-none focus:border-brand-500 disabled:opacity-60" />
    </label>
  );
  return (
    <section>
      <h2 className="text-lg font-semibold text-gray-900">{t('Seller on invoices')}</h2>
      <p className="mt-1 text-sm text-gray-600">{t('Who the invoices are made out by. Spine’s own PDF of an invoice shows this, as it was when the invoice was made.')}</p>
      {loaded.issuer && <p className="mt-2 text-sm text-gray-700">{loaded.issuer === 'billyou' ? t('Invoice numbers are managed by Billyou: its series, not set here.') : t('Invoices are numbered in Spine’s own series {series}.', { series: loaded.series ?? '' })}</p>}
      {!loaded.seller && <p className="mt-2 text-sm text-amber-700">{loaded.issuer === 'billyou' ? t('No seller saved yet: until there is one, an invoice waits and is not made at the service.') : t('No seller saved yet: until there is one, an invoice is numbered and waits.')}</p>}
      {!canEdit && <p className="mt-2 text-sm text-gray-600">{t('You may read these. Changing them takes the Billing job, set to “may change”.')}</p>}
      <form className="mt-5 rounded-xl border border-gray-200 bg-surface p-5" onSubmit={e => { e.preventDefault(); if (canEdit) void save(); }}>
        <div className="grid gap-3 md:grid-cols-2">
          {field('name', t('Company name'), { wide: true })}
          {field('tradeName', t('Trade name, if it differs'), { wide: true })}
          {field('cif', t('Tax number (CIF)'))}
          {field('registerNo', t('Trade register no.'))}
          {field('vatId', t('VAT id, if a VAT payer'))}
          {field('email', t('Email'))}
          {field('street', t('Street'), { wide: true })}
          {field('city', t('City'))}
          {field('county', t('County code'))}
          {field('sector', t('Sector (Bucharest)'))}
          {field('postalCode', t('Postal code'))}
          {field('phone', t('Phone'))}
        </div>
        <h3 className="mt-6 text-sm font-medium">{t('Bank accounts')}</h3>
        <ul className="mt-2 space-y-3">
          {accounts.map((a, i) => (
            <li key={i} className="grid gap-3 md:grid-cols-[2fr_1.5fr_1fr_5rem]">
              {(['iban', 'bank', 'bic', 'currency'] as const).map(key => (
                <label key={key} className="block text-sm">
                  <span className="text-gray-700">{key === 'iban' ? 'IBAN' : key === 'bank' ? t('Bank') : key === 'bic' ? 'BIC' : t('Currency')}</span>
                  <input value={a[key] ?? ''} onChange={e => setAccount(i, key, e.target.value)} disabled={!canEdit}
                    className="mt-1 w-full rounded-lg border border-gray-300 bg-surface px-3 py-2 outline-none focus:border-brand-500 disabled:opacity-60" />
                </label>
              ))}
            </li>
          ))}
        </ul>
        {canEdit && accounts.length < 6 && <button type="button" onClick={() => setForm(f => ({ ...f, accounts: [...accounts, EMPTY_ACCOUNT] }))} className="mt-3 text-sm text-brand-700 hover:underline">{t('Add an account')}</button>}
        {canEdit && (
          <div className="mt-5 flex items-center gap-3">
            <button type="submit" className="rounded bg-brand-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-brand-700">{t('Save')}</button>
            {message && <p role="status" className={`text-sm ${message.error ? 'text-red-700' : 'text-green-700'}`}>{message.text}</p>}
          </div>
        )}
      </form>
    </section>
  );
}
