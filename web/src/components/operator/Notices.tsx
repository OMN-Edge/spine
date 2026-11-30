import { useEffect, useState, type FormEvent } from 'react';
import { api, type StaffNotices } from '../../api';
import { useI18n } from '../../i18n';
import { Notice } from '../AuthCard';
import { OWN_LANGUAGE_NAMES } from 'spine-core/languages';

/** The languages offered for "I read these too": those Spine's screens and a share's reader are written in, and the ones most often written to support in. */
const OFFERED = ['en', 'ro', 'fr', 'de', 'it', 'es', 'pt', 'nl', 'pl', 'hu', 'bg', 'uk', 'ru'] as const;

const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const minutes = (v: string) => { const [h, m] = v.split(':').map(Number); return (h ?? 0) * 60 + (m ?? 0); };

/**
 * My notices: the days and hours this person answers, in their own time zone, and how they want to be told during the day (DESIGN-10 section 5). Outside
 * them nothing is sent, and the sentence a person who writes is shown is worked out from everyone's hours, so the two never disagree.
 */
export default function Notices() {
  const { t, lang } = useI18n();
  const [n, setN] = useState<StaffNotices | null>(null);
  const [zone, setZone] = useState<string | null>(null);
  const [state, setState] = useState<'idle' | 'saved' | 'error'>('idle');
  useEffect(() => { api.admin.notices().then(r => { setN(r.notices); setZone(r.time_zone); }).catch(() => setN(null)); }, []);
  const DAYS = [t('Monday'), t('Tuesday'), t('Wednesday'), t('Thursday'), t('Friday'), t('Saturday'), t('Sunday')];
  if (!n) return null;
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setState('idle');
    try { await api.admin.saveNotices(n); setState('saved'); } catch { setState('error'); }
  };
  const day = (i: number, on: boolean) => setN({ ...n, days: n.days.slice(0, i) + (on ? '1' : '0') + n.days.slice(i + 1) });
  return (
    <form onSubmit={e => void save(e)} className="max-w-xl">
      <h1 className="text-xl font-semibold text-gray-900">{t('My notices')}</h1>
      <p className="mt-1 text-sm text-gray-600">{t('When you answer. Mail about what waits comes only within these hours, in your time zone ({zone}).', { zone: zone ?? t('not set') })}</p>
      <fieldset className="mt-6">
        <legend className="text-sm font-medium text-gray-900">{t('Days')}</legend>
        <div className="mt-2 flex flex-wrap gap-2">
          {DAYS.map((d, i) => (
            <label key={d} className={`cursor-pointer rounded-full border px-3 py-1 text-sm ${n.days[i] === '1' ? 'border-brand-500 bg-brand-50 text-brand-800' : 'border-gray-300 text-gray-700'}`}>
              <input type="checkbox" className="sr-only" checked={n.days[i] === '1'} onChange={e => day(i, e.target.checked)} />{d}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="mt-5 flex flex-wrap gap-4">
        <label className="text-sm text-gray-900">{t('From')}<input type="time" value={hhmm(n.from)} onChange={e => setN({ ...n, from: minutes(e.target.value) })} className="ml-2 rounded border border-gray-300 px-2 py-1" /></label>
        <label className="text-sm text-gray-900">{t('To')}<input type="time" value={hhmm(n.to)} onChange={e => setN({ ...n, to: minutes(e.target.value) })} className="ml-2 rounded border border-gray-300 px-2 py-1" /></label>
      </div>
      <fieldset className="mt-6">
        <legend className="text-sm font-medium text-gray-900">{t('During the day')}</legend>
        {([['each', t('A mail for each new request, at most one in fifteen minutes')], ['hourly', t('One mail an hour while something waits')], ['morning', t('Only the morning mail')]] as const).map(([mode, label]) => (
          <label key={mode} className="mt-2 flex items-center gap-2 text-sm text-gray-800">
            <input type="radio" name="mode" checked={n.mode === mode} onChange={() => setN({ ...n, mode })} />{label}
          </label>
        ))}
      </fieldset>
      <p className="mt-4 text-sm text-gray-600">{t('At the start of your day, one mail if anything of your jobs waits. Nothing in the evening.')}</p>
      <fieldset className="mt-8">
        <legend className="text-sm font-medium text-gray-900">{t('Languages you read')}</legend>
        <p className="mt-1 text-sm text-gray-600">{t('What a person writes to support in one of these is shown to you as written, with no translation. The language of your screens is always one of them.')}</p>
        <div className="mt-2 flex flex-wrap gap-2">
          {OFFERED.map(code => {
            const on = code === lang || (n.languages ?? []).includes(code);
            return (
              <label key={code} className={`rounded-full border px-3 py-1 text-sm ${code === lang ? 'cursor-default opacity-70' : 'cursor-pointer'} ${on ? 'border-brand-500 bg-brand-50 text-brand-800' : 'border-gray-300 text-gray-700'}`}>
                <input type="checkbox" className="sr-only" disabled={code === lang} checked={on} onChange={e => setN({ ...n, languages: e.target.checked ? [...(n.languages ?? []), code] : (n.languages ?? []).filter(l => l !== code) })} />{OWN_LANGUAGE_NAMES[code]}
              </label>
            );
          })}
        </div>
      </fieldset>
      {state === 'error' && <Notice kind="error">{t('Could not save. The start must be before the end.')}</Notice>}
      <div className="mt-5 flex items-center gap-3">
        <button type="submit" className="rounded bg-brand-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-brand-700">{t('Save')}</button>
        {state === 'saved' && <span role="status" className="text-sm text-gray-600">{t('Saved.')}</span>}
      </div>
    </form>
  );
}
