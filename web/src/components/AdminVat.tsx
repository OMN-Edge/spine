import { useEffect, useState } from 'react';
import { api, type InvoiceVat } from '../api';
import { Notice } from './AuthCard';
import { useI18n } from '../i18n';

/**
 * Whether the company is registered for VAT (the server's `billing/invoicing/vat.ts`, which says what each invoice carries because of it): the question, with neither answer marked until one is saved, the day invoices carry VAT from, and
 * whether the company has joined the One Stop Shop (only with Spine's own e-Factura link: an invoicing service takes only Romania's rates). An administrator changes it; the marketing role reads it.
 */
export default function AdminVat() {
  const { t } = useI18n();
  const [answered, setAnswered] = useState(false);
  const [loaded, setLoaded] = useState<{ vat: InvoiceVat; seller_has_vat_id: boolean; romania_rate: number; oss_available: boolean; can_edit: boolean } | null>(null);
  const [form, setForm] = useState<InvoiceVat>({ registered: false, from: null, oss: false });
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  useEffect(() => {
    api.admin.vat().then(r => { if (r.issuer) { setLoaded(r); setForm(r.vat); setAnswered(r.chosen); } }).catch(() => setLoaded(null));
  }, []);
  if (!loaded) return null;
  const { can_edit: canEdit } = loaded;
  const save = async () => {
    setMessage(null);
    try {
      const r = await api.admin.saveVat(form);
      setForm(r.vat);
      setMessage({ text: t('Saved.'), error: false });
    } catch (err) {
      setMessage({ text: err instanceof Error ? err.message : t('Could not save'), error: true });
    }
  };
  const box = 'mt-1 rounded border-gray-300 disabled:opacity-60';
  return (
    <section>
      <h2 className="text-lg font-semibold text-gray-900">{t('VAT on invoices')}</h2>
      <p className="mt-1 text-sm text-gray-600">{t('Whether the company is registered for VAT decides what each invoice carries. Not registered: no VAT, with the mention of art. 310 (and “not taxable in Romania” outside the EU). Registered: Romania’s VAT for people in Romania, and, once the company has joined the One Stop Shop, the VAT of their own country for people in other EU countries; none outside the EU.')}</p>
      {!canEdit && <p className="mt-2 text-sm text-gray-600">{t('You may read these. Changing them takes the Billing job, set to “may change”.')}</p>}
      <form className="mt-5 rounded-xl border border-gray-200 bg-surface p-5" onSubmit={e => { e.preventDefault(); if (canEdit && answered) void save(); }}>
        <VatQuestion answer={answered ? form.registered : null} canEdit={canEdit}
          onAnswer={registered => { setAnswered(true); setMessage(null); setForm(f => ({ ...f, registered, oss: registered && f.oss })); }} />
        {answered && form.registered && (
          <div className="mt-5 space-y-4">
            <label className="block text-sm">
              <span className="text-gray-700">{t('Invoices dated from this day carry VAT')}</span>
              <input type="date" value={form.from ?? ''} disabled={!canEdit} onChange={e => setForm(f => ({ ...f, from: e.target.value || null }))}
                className="mt-1 block rounded-lg border border-gray-300 bg-surface px-3 py-2 outline-none focus:border-brand-500 disabled:opacity-60" />
            </label>
            {loaded.oss_available ? (
              <label className="flex items-start gap-3 text-sm">
                <input type="checkbox" className={box} disabled={!canEdit} checked={form.oss} onChange={e => setForm(f => ({ ...f, oss: e.target.checked }))} />
                <span>{t('The company has joined the One Stop Shop (OSS): charge people in other EU countries the VAT of their own country')}</span>
              </label>
            ) : <p className="text-sm text-gray-600">{t('An invoicing service takes only Romania’s rates, so people in other EU countries are charged Romania’s. The One Stop Shop needs Spine’s own e-Factura link.')}</p>}
            <p className="text-sm text-gray-600">{t('Romania’s rate is {rate}%. The other countries’ rates are in the code, and an invoice keeps the rate it was made with.', { rate: loaded.romania_rate })}</p>
            {!loaded.seller_has_vat_id && <p className="text-sm text-amber-700">{t('Save the company’s VAT id with the seller first: an invoice with VAT carries it.')}</p>}
          </div>
        )}
        {canEdit && (
          <div className="mt-5 flex items-center gap-3">
            <button type="submit" disabled={!answered} className="rounded bg-brand-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-40">{t('Save')}</button>
            {message && <p role="status" className={`text-sm ${message.error ? 'text-red-700' : 'text-green-700'}`}>{message.text}</p>}
          </div>
        )}
        {!canEdit && message && <Notice kind="error">{message.text}</Notice>}
      </form>
    </section>
  );
}

/** The question and its two answers; `null` while nobody has said either way, with neither marked. */
export function VatQuestion({ answer, canEdit, onAnswer }: { answer: boolean | null; canEdit: boolean; onAnswer: (registered: boolean) => void }) {
  const { t } = useI18n();
  const choice = (registered: boolean, label: string, means: string) => (
    <label className={`flex items-start gap-3 rounded-lg border px-4 py-3 text-sm ${answer === registered ? 'border-brand-600 bg-brand-50' : 'border-gray-300'} ${canEdit ? 'cursor-pointer hover:border-brand-500' : ''}`}>
      <input type="radio" name="vat-registered" className="mt-0.5" checked={answer === registered} onChange={() => onAnswer(registered)} />
      <span><span className="font-medium text-gray-900">{label}</span><span className="mt-0.5 block text-gray-600">{means}</span></span>
    </label>
  );
  return (
    <fieldset disabled={!canEdit}>
      <legend className="text-sm font-medium text-gray-900">{t('Is the company registered for VAT?')}</legend>
      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        {choice(false, t('No'), t('Invoices carry no VAT.'))}
        {choice(true, t('Yes'), t('Invoices carry VAT from the day you name.'))}
      </div>
    </fieldset>
  );
}
