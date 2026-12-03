import { useEffect, useState } from 'react';
import { api, type FairUseSection } from '../api';
import { formatNumber, readNumber } from '../format';
import { screensIn, useI18n } from '../i18n';

/**
 * The hidden fair-use ceilings (docs/billing.md): what no use of an archive reaches and an abuse of an account does. Drawn only for an administrator (the
 * server refuses everyone else, the marketing role too, and nothing here is ever shown to a user). Folded away by default: they are not changed often, and
 * a wrong value costs money or blocks a person. A value left to the file or the built-in one says so; "Reset" gives it back.
 */
export default function AdminFairUse() {
  const { t, lang: chosen } = useI18n();
  const lang = screensIn(chosen);
  const [sections, setSections] = useState<FairUseSection[] | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<{ path: string; text: string; error: boolean } | null>(null);
  useEffect(() => { api.admin.fairUse().then(r => setSections(r.sections)).catch(() => setSections(null)); }, []);
  if (!sections) return null;

  const GB = 1024 ** 3;
  // Written and read as the screen's language writes numbers ("10.000.000", "0,5" in Romanian), never the browser's.
  const show = (unit: string, n: number) => formatNumber(unit === 'bytes' ? Math.round((n / GB) * 100) / 100 : n, lang);
  const read = (unit: string, text: string) => (unit === 'bytes' ? readNumber(text, lang) * GB : readNumber(text, lang));
  const SUFFIX: Record<string, string> = { count: '', bytes: 'GB', multiple: '×', fraction: '', euros: '€' };

  const save = async (path: string, value: number | null) => {
    setMessage(null);
    try {
      setSections((await api.admin.setFairUse(path, value)).sections);
      setDrafts(d => { const { [path]: _gone, ...rest } = d; return rest; });
      setMessage({ path, text: t('Saved.'), error: false });
    } catch (err) {
      setMessage({ path, text: err instanceof Error ? err.message : t('Could not save'), error: true });
    }
  };

  return (
    <section>
      <details className="group">
        <summary className="cursor-pointer list-none">
          <h2 className="inline text-lg font-semibold text-gray-900">{t('Hidden ceilings')}</h2>
          <span className="ml-3 text-sm text-brand-700 group-open:hidden">{t('Show')}</span>
        </summary>
        <p className="mt-1 text-sm text-gray-600">{t('What stops an abuse of one account and that no normal use reaches. Never shown to anyone else. A change applies within half a minute, and a value that is too low blocks real people.')}</p>
        <div className="mt-5 space-y-6">
          {sections.map(sec => (
            <div key={sec.title}>
              <h3 className="mb-2 font-medium">{sec.title}</h3>
              <ul className="divide-y divide-gray-200 rounded-xl border border-gray-200 bg-surface">
                {sec.rows.map(r => {
                  const draft = drafts[r.path];
                  // A value that is no ceiling (a links' 0, the trial's billion) leaves the box empty and says so, and the plan's own limit is said under the label.
                  const none = !!r.none;
                  const shown = draft ?? (none ? '' : show(r.unit, r.value));
                  const changed = draft !== undefined && Number.isFinite(read(r.unit, shown)) && read(r.unit, shown) !== r.value;
                  return (
                    <li key={r.path} className="grid gap-2 px-5 py-3 md:grid-cols-[1fr_auto] md:items-center">
                      <div>
                        <p className="text-sm">{r.label} <span className="ml-1 rounded-full bg-gray-100 px-2 py-0.5 text-xs text-gray-600">{r.source === 'admin' ? t('set here') : t('default')}</span></p>
                        {r.plan && <p className="text-sm text-gray-600">{r.plan.per === 'trial' ? t('The trial itself allows {n} in all.', { n: `${show(r.unit, r.plan.n)}${SUFFIX[r.unit] ? ` ${SUFFIX[r.unit]}` : ''}` }) : t('The plan itself allows {n} a month.', { n: `${show(r.unit, r.plan.n)}${SUFFIX[r.unit] ? ` ${SUFFIX[r.unit]}` : ''}` })}</p>}
                        {message?.path === r.path && <p role="status" className={`text-sm ${message.error ? 'text-red-700' : 'text-green-700'}`}>{message.text}</p>}
                      </div>
                      <form className="flex items-center gap-2" onSubmit={e => { e.preventDefault(); if (changed) void save(r.path, read(r.unit, shown)); }}>
                        <label className="sr-only" htmlFor={`fair-${r.path}`}>{r.label}</label>
                        <span className="inline-flex items-center overflow-hidden rounded-full border border-gray-300 bg-surface focus-within:border-brand-500">
                          <input id={`fair-${r.path}`} type="text" inputMode="decimal" value={shown} placeholder={none ? t('No extra limit') : undefined} onChange={e => setDrafts(d => ({ ...d, [r.path]: e.target.value }))} className={`${none ? 'w-36' : 'w-32'} bg-surface px-3 py-1.5 text-right outline-none placeholder:text-gray-500`} />
                          <span className="w-10 pr-3 text-right text-sm text-gray-600">{SUFFIX[r.unit]}</span>
                        </span>
                        <button type="submit" disabled={!changed} className="rounded bg-brand-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-40">{t('Save')}</button>
                        {r.source === 'admin' && <button type="button" onClick={() => void save(r.path, null)} className="rounded px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-100">{t('Reset')}</button>}
                      </form>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
      </details>
    </section>
  );
}
