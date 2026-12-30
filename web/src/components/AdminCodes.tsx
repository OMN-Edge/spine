import { Fragment, useEffect, useState, type FormEvent } from 'react';
import { api, type AdminCode } from '../api';
import { useI18n } from '../i18n';
import { useFormat } from '../format';
import { action } from './buttons';
import { DateInput } from './DateInput';

/**
 * The discount codes of the operator (`server/src/routes/admin-codes.ts`): a code is made here and kept at the payment provider, which applies it to what it charges; the checkout
 * checks one before it is used. A code is turned off, never deleted, so the payments and invoices that used one still name it. For an administrator only.
 */
type Product = 'essential' | 'premium' | 'family' | 'page_topup';
type Duration = 'once' | 'repeating' | 'forever';

export default function AdminCodes() {
  const { t } = useI18n();
  const [codes, setCodes] = useState<AdminCode[] | null>(null);
  const [products, setProducts] = useState<Product[]>([]);
  const [failed, setFailed] = useState('');
  // Made and turned off by an administrator only; the marketing job sees them.
  const [canChange, setCanChange] = useState(false);
  useEffect(() => { api.admin.role().then(r => setCanChange(r.jobs.admin)).catch(() => setCanChange(false)); }, []);
  const load = () => api.admin.codes().then(r => { setCodes(r.codes); setProducts(r.products); setFailed(''); }).catch(err => setFailed(err instanceof Error ? err.message : t('Could not load the codes.')));
  useEffect(() => { void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return <CodesPanel codes={codes} products={products} failed={failed} canChange={canChange} onMade={() => void load()} onOff={async id => { await api.admin.codeOff(id); await load(); }} onEnd={async id => { const { ended } = await api.admin.codeEnd(id); await load(); return ended; }} />;
}

export function CodesPanel({ codes, products, failed, canChange = true, onMade, onOff, onEnd }: { codes: AdminCode[] | null; products: Product[]; failed: string; canChange?: boolean; onMade: () => void; onOff: (id: string) => Promise<void>; onEnd: (id: string) => Promise<number> }) {
  const { t, tn } = useI18n();
  const format = useFormat();
  // Ending a free code for the people using it: which one is asked about, and what came of it.
  const [ending, setEnding] = useState<string | null>(null);
  const [ended, setEnded] = useState<{ id: string; text: string; error: boolean } | null>(null);
  const end = async (id: string) => {
    setBusy(true);
    try { const n = await onEnd(id); setEnded({ id, text: tn(n, 'Ended for {n} person.', 'Ended for {n} people.'), error: false }); } catch (err) {
      setEnded({ id, text: err instanceof Error ? err.message : t('Could not save'), error: true });
    } finally { setBusy(false); setEnding(null); }
  };
  const [code, setCode] = useState('');
  const [pct, setPct] = useState('');
  const [duration, setDuration] = useState<Duration>('once');
  const [months, setMonths] = useState('3');
  const [chosen, setChosen] = useState<Product[]>([]);
  const [until, setUntil] = useState('');
  const [max, setMax] = useState('');
  const [firstOnly, setFirstOnly] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const NAME: Record<Product, string> = { essential: t('Essential'), premium: t('Premium'), family: t('Family'), page_topup: t('100 more pages') };
  const FOR: Record<Duration, string> = { once: t('The first payment'), repeating: t('A number of months'), forever: t('As long as the plan runs') };

  const make = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setMessage(null);
    try {
      await api.admin.makeCode({ code: code.trim(), percent_off: Number(pct), duration, months: duration === 'repeating' ? Number(months) : null, products: chosen, first_time_only: firstOnly, max_redemptions: max.trim() ? Number(max) : null, expires_on: until || null });
      setMessage({ text: t('Made: {code}.', { code: code.trim().toUpperCase() }), error: false });
      setCode(''); setPct(''); setMax(''); setUntil('');
      onMade();
    } catch (err) {
      setMessage({ text: err instanceof Error ? err.message : t('Could not save'), error: true });
    } finally { setBusy(false); }
  };
  const what = (c: AdminCode) => {
    const length = c.duration === 'once' ? t('First payment') : c.duration === 'forever' ? t('As long as the plan runs') : t('{n} months', { n: c.months ?? 0 });
    return c.products ? `${length}, ${c.products.map(p => NAME[p]).join(', ')}` : length;
  };
  const field = 'w-full rounded border border-gray-300 bg-surface px-3 py-1.5 text-sm focus:border-brand-500';

  return (
    <section className="space-y-6">
      <div>
        <h2 className="text-lg font-semibold text-gray-900">{t('Codes')}</h2>
        <p className="mt-1 text-sm text-gray-600">{t('Discounts a person types at checkout. Made at Stripe, which applies them to the payment and the renewals they cover.')}</p>
      </div>

      {canChange && <form onSubmit={make} className="space-y-4 rounded-xl border border-gray-200 bg-surface p-5">
        <h3 className="font-medium">{t('New code')}</h3>
        <div className="grid gap-4 sm:grid-cols-2">
          <label htmlFor="code-text" className="grid gap-1.5 text-sm">{t('Code')}<input id="code-text" value={code} onChange={e => setCode(e.target.value)} required placeholder="SPRING30" autoCapitalize="characters" spellCheck={false} className={field} /></label>
          <label htmlFor="code-pct" className="grid gap-1.5 text-sm">{t('Discount')}<span className="flex items-center gap-2"><input id="code-pct" value={pct} onChange={e => setPct(e.target.value)} required inputMode="decimal" className={`${field} max-w-[7rem] tabular-nums`} /><span>{t('% off')}</span></span></label>
          <label htmlFor="code-for" className="grid gap-1.5 text-sm">{t('For how long')}
            <select id="code-for" value={duration} onChange={e => setDuration(e.target.value as Duration)} className={field}>{(['once', 'repeating', 'forever'] as const).map(d => <option key={d} value={d}>{FOR[d]}</option>)}</select>
          </label>
          {duration === 'repeating' && <label htmlFor="code-months" className="grid gap-1.5 text-sm">{t('Months')}<input id="code-months" value={months} onChange={e => setMonths(e.target.value)} inputMode="numeric" className={`${field} max-w-[7rem] tabular-nums`} /></label>}
          <div className="grid gap-1.5 text-sm"><label htmlFor="code-until">{t('Usable until')}</label><DateInput id="code-until" value={until} onChange={setUntil} placeholder={t('no end')} className={field} /></div>
          <label htmlFor="code-max" className="grid gap-1.5 text-sm">{t('At most')}<span className="flex items-center gap-2"><input id="code-max" value={max} onChange={e => setMax(e.target.value)} inputMode="numeric" placeholder={t('no limit')} className={`${field} max-w-[7rem] tabular-nums`} /><span>{t('uses')}</span></span></label>
          <p className="text-xs text-gray-600 sm:col-span-2">{t('The last day and the number of uses are optional: left empty, the code has no limit.')}</p>
        </div>
        <fieldset className="space-y-1.5 text-sm">
          <legend className="mb-1">{t('For')}</legend>
          <div className="flex flex-wrap gap-x-5 gap-y-1.5">
            {products.map(p => (
              <label key={p} htmlFor={`code-p-${p}`} className="flex items-center gap-2"><input id={`code-p-${p}`} type="checkbox" checked={chosen.includes(p)} onChange={e => setChosen(c => (e.target.checked ? [...c, p] : c.filter(x => x !== p)))} />{NAME[p]}</label>
            ))}
          </div>
          <p className="text-xs text-gray-600">{t('None ticked: everything sold.')}</p>
        </fieldset>
        <label htmlFor="code-first" className="flex items-center gap-2 text-sm"><input id="code-first" type="checkbox" checked={firstOnly} onChange={e => setFirstOnly(e.target.checked)} />{t('Only for an account’s first purchase')}</label>
        <p className="text-xs text-gray-600">{t('100% off for the first payment gives a free year on a yearly plan: a card is still asked for, and the plan renews at its price.')} {t('100% for as long as the plan runs asks for no card, and can be ended for the people using it.')}</p>
        <div className="flex flex-wrap items-center gap-3">
          <button type="submit" disabled={busy} className={action()}>{busy ? t('Making…') : t('Make the code')}</button>
          {message && <p role="status" className={`text-sm ${message.error ? 'text-red-700' : 'text-green-700'}`}>{message.text}</p>}
        </div>
      </form>}

      {failed && <p role="alert" className="text-sm text-red-700">{failed}</p>}
      {codes && codes.length === 0 && <p className="text-sm text-gray-600">{t('No codes yet. The first one you make shows here, with how often it was used.')}</p>}
      {codes && codes.length > 0 && (
        // Relative, so the hidden "State" heading (absolutely placed, as sr-only is) stays inside the box that scrolls instead of widening the page on a phone.
        <div className="relative overflow-x-auto rounded-xl border border-gray-200 bg-surface">
          <table className="w-full min-w-[40rem] text-sm">
            <thead><tr className="border-b border-gray-200 text-left text-xs text-gray-600"><th className="px-4 py-2.5 font-medium">{t('Code')}</th><th className="px-4 py-2.5 font-medium">{t('Discount')}</th><th className="px-4 py-2.5 font-medium">{t('For')}</th><th className="px-4 py-2.5 font-medium">{t('Used')}</th><th className="px-4 py-2.5 font-medium">{t('Until')}</th><th className="px-4 py-2.5 font-medium">{t('First purchase only')}</th><th className="px-4 py-2.5"><span className="sr-only">{t('State')}</span></th></tr></thead>
            <tbody className="tabular-nums">
              {codes.map(c => {
                const usedUp = c.maxRedemptions !== null && c.timesRedeemed >= c.maxRedemptions;
                const past = !!c.expiresAt && Date.parse(c.expiresAt) <= Date.now();
                const free = c.percentOff === 100 && c.duration === 'forever' && c.timesRedeemed > 0;
                return (
                  <Fragment key={c.id}>
                  <tr className={free && canChange ? '' : 'border-b border-gray-200 last:border-0'}>
                    <td className="whitespace-nowrap px-4 py-2.5"><code className="rounded bg-gray-100 px-1.5 py-0.5">{c.code}</code></td>
                    <td className="px-4 py-2.5">{c.percentOff}%</td>
                    <td className="px-4 py-2.5">{what(c)}</td>
                    <td className="whitespace-nowrap px-4 py-2.5">{c.maxRedemptions !== null ? t('{used} of {max}', { used: c.timesRedeemed, max: c.maxRedemptions }) : c.timesRedeemed}</td>
                    <td className="whitespace-nowrap px-4 py-2.5">{c.expiresAt ? format.date(c.expiresAt) : t('no end')}</td>
                    <td className="px-4 py-2.5">{c.firstTimeOnly ? t('Yes') : t('No')}</td>
                    <td className="whitespace-nowrap px-4 py-2.5 text-right">
                      {!c.active ? <span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs text-gray-600">{t('Off')}</span>
                        : usedUp ? <span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs text-gray-600">{t('Used up')}</span>
                        : past ? <span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs text-gray-600">{t('Ended')}</span>
                        : <span className="inline-flex items-center gap-3"><span className="rounded-full bg-brand-50 px-2 py-0.5 text-xs text-brand-700">{t('On')}</span>{canChange && <button type="button" onClick={() => void onOff(c.id)} className="text-brand-700 underline underline-offset-2">{t('Turn off')}</button>}</span>}
                    </td>
                  </tr>
                  {free && canChange && (
                    <tr className="border-b border-gray-200 last:border-0">
                      <td colSpan={7} className="px-4 pb-3 text-sm">
                        {ending === c.id ? (
                          <div role="alertdialog" aria-label={t('End {code} for everyone using it?', { code: c.code })} className="rounded-lg bg-red-50 px-3 py-2 text-red-900">
                            <p>{t('The plan of everyone who has it free with {code} stops now, and the code is turned off. They go to the free plan and keep their records.', { code: c.code })}</p>
                            <div className="mt-2 flex gap-4">
                              <button type="button" disabled={busy} onClick={() => void end(c.id)} className="font-medium underline disabled:opacity-50">{busy ? t('Working…') : t('End it')}</button>
                              <button type="button" disabled={busy} onClick={() => setEnding(null)} className="underline disabled:opacity-50">{t('Cancel')}</button>
                            </div>
                          </div>
                        ) : <button type="button" onClick={() => { setEnded(null); setEnding(c.id); }} className="text-red-700 underline underline-offset-2">{t('End it for everyone using it')}</button>}
                        {ended?.id === c.id && <p role="status" className={`mt-1 ${ended.error ? 'text-red-700' : 'text-green-700'}`}>{ended.text}</p>}
                      </td>
                    </tr>
                  )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
