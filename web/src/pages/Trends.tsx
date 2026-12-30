import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api, type TrendName, type TrendSeries } from '../api';
import { SeriesBody, TestList } from '../components/TrendViews';
import { useListTitles, useTerms } from '../useListTitles';
import { listTitle } from '../titles';
import { useI18n } from '../i18n';
import { startsWithCapital } from '../format';
import { Combobox } from '../components/Combobox';
import { useScreen } from '../components/ChatProvider';
import { useReadingOnly } from '../profiles';
import GuideTip from '../components/GuideTip';
import { useLoad } from '../components/useLoad';
import { Loading } from '../components/ui';
import { action } from '../components/buttons';

/** For a test written two ways by two labs: count this one as another, and remember it for later documents. */
function MergeTest({ canonical, others, label }: { canonical: string; others: TrendName[]; label: (name: string) => string }) {
  const { t, lang } = useI18n();
  const navigate = useNavigate();
  const [into, setInto] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (others.length === 0) return null;

  const merge = async () => {
    setBusy(true); setError('');
    try {
      await api.trends.merge(canonical, into);
      navigate(`/trends?name=${encodeURIComponent(into)}`, { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : t('Could not merge'));
      setBusy(false);
    }
  };

  return (
    <div className="bg-white border border-gray-200 rounded-lg p-4 mt-4">
      <h2 className="font-medium text-gray-900 mb-1 text-sm">{t('Same test under another name?')}</h2>
      <p className="text-xs text-gray-500 mb-3">
        {t('Labs name a test differently. Choose the one this should be counted with: these values move there, and a later document that uses this name is filed there too. You can separate them again from that test.')}
      </p>
      <div className="flex gap-2">
        <Combobox
          ariaLabel={t('Count this test as')} className="w-full text-sm border border-gray-200 rounded-lg px-3 py-1.5 bg-white" value={into} onChange={setInto} placeholder={t('Choose a test…')}
          options={others.map(o => ({ value: o.canonical, label: label(o.name), hint: o.hidden ? `${o.count} · ${t('Hidden')}` : String(o.count) })).sort((a, b) => a.label.localeCompare(b.label, lang, { sensitivity: 'base', numeric: true }))}
        />
        <button onClick={merge} disabled={!into || busy} className={`${action({ kind: 'outlined' })} shrink-0`}>{t('Merge')}</button>
      </div>
      {error && <p className="text-sm text-red-600 mt-2" role="alert">{error}</p>}
    </div>
  );
}

/** The tests joined into this one, each with "Separate", which files its values under it again (a join is never final). */
function Joined({ canonical, joined, label, onSeparated }: { canonical: string; joined: NonNullable<TrendSeries['joined']>; label: (text: string) => string; onSeparated: () => void }) {
  const { t, tn } = useI18n();
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  if (joined.length === 0) return null;
  const separate = async (part: string) => {
    setBusy(part); setError('');
    try { await api.trends.separate(canonical, part); onSeparated(); }
    catch (err) { setError(err instanceof Error ? err.message : t('Could not separate')); }
    finally { setBusy(''); }
  };
  return (
    <div className="bg-white border border-gray-200 rounded-lg p-4 mt-4">
      <h2 className="font-medium text-gray-900 mb-1 text-sm">{t('Shown together')}</h2>
      <p className="text-xs text-gray-500 mb-3">{t('These were joined with this test. If one is a different test, separate it: its values go back to their own row.')}</p>
      <ul className="space-y-2">
        {joined.map(j => (
          <li key={j.canonical} className="flex items-center justify-between gap-3 text-sm">
            <span className="text-gray-800">{label(j.name)} <span className="text-gray-500">· {tn(j.count, '{n} value', '{n} values')}</span></span>
            <button type="button" onClick={() => void separate(j.canonical)} disabled={!!busy} className="shrink-0 text-sm text-brand-600 hover:underline disabled:opacity-50">{t('Separate')}</button>
          </li>
        ))}
      </ul>
      {error && <p className="text-sm text-red-600 mt-2" role="alert">{error}</p>}
    </div>
  );
}

/** A test not worth following (a temperature taken at one visit) kept off the list, with what later documents add to it, or put back. Its values stay on their documents. */
export function HideTest({ canonical, hidden, onShown }: { canonical: string; hidden: boolean; onShown: () => void }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = async (hide: boolean) => {
    setBusy(true); setError('');
    try {
      await api.trends.hide(canonical, hide);
      if (hide) navigate('/trends'); else onShown();
    } catch (err) { setError(err instanceof Error ? err.message : t('Could not save')); }
    finally { setBusy(false); }
  };
  return (
    <div className="bg-white border border-gray-200 rounded-lg p-4 mt-4">
      <h2 className="font-medium text-gray-900 mb-1 text-sm">{hidden ? t('Hidden from Trends') : t('Not worth following?')}</h2>
      <p className="text-xs text-gray-500 mb-3">
        {hidden
          ? t('This test is not on the list of trends, here or on your share links. Its values are still on their documents.')
          : t('Hide it from Trends, here and on your share links, with the values later documents add. They stay on their documents, and you can bring the test back from the end of the list.')}
      </p>
      <button type="button" onClick={() => void set(!hidden)} disabled={busy} className={action({ kind: 'outlined' })}>{hidden ? t('Show in Trends') : t('Hide from Trends')}</button>
      {error && <p className="text-sm text-red-600 mt-2" role="alert">{error}</p>}
    </div>
  );
}

/** The tests hidden from Trends, folded at the end of the list: each opens its page, where it can be put back, or is put back here. */
export function HiddenTests({ tests, label, onShow }: { tests: TrendName[]; label: (name: string) => string; onShow?: (canonical: string) => void }) {
  const { t, lang, screens } = useI18n();
  if (tests.length === 0) return null;
  const shown = tests.map(n => ({ ...n, label: startsWithCapital(label(n.name), screens) })).sort((a, b) => a.label.localeCompare(b.label, lang, { sensitivity: 'base', numeric: true }));
  return (
    <details className="mb-6 text-sm">
      <summary className="cursor-pointer text-gray-600 hover:text-gray-800">{t('Hidden tests ({n})', { n: tests.length })}</summary>
      <ul className="mt-2 bg-white border border-gray-200 rounded-lg divide-y divide-gray-100">
        {shown.map(n => (
          <li key={n.canonical} className="flex items-center justify-between gap-3 px-4 py-3">
            <Link to={`/trends?name=${encodeURIComponent(n.canonical)}`} className="min-w-0 truncate text-gray-900 hover:text-brand-600">{n.label}</Link>
            {onShow && <button type="button" aria-label={t('Show {name} in Trends', { name: n.label })} onClick={() => onShow(n.canonical)} className="shrink-0 text-brand-600 hover:underline">{t('Show')}</button>}
          </li>
        ))}
      </ul>
    </details>
  );
}

/** `listed` is this test's row on the list: its page is headed by the name the row shows. */
function Series({ canonical, others, listed, onShown }: { canonical: string; others: TrendName[]; listed?: TrendName; onShown: () => void }) {
  const { t, lang } = useI18n();
  const names = useTerms();
  const reading = useReadingOnly() !== null;
  // This test's values: another test's, slower to come, are not shown over them.
  const loaded = useLoad(() => api.trends.series(canonical), [canonical]);
  const series: TrendSeries | null = loaded.data ?? null;
  const error = loaded.error ? (loaded.error instanceof Error ? loaded.error.message : t('Could not load')) : '';
  // The values' documents named in the screen's language, as the lists name them.
  const titles = useListTitles(useMemo(() => [...new Set((series?.points ?? []).map(p => p.document_id))], [series]));

  if (error) return <p className="text-sm text-red-600" role="alert">{error}</p>;
  if (!series) return <Loading />;
  return <SeriesBody documentTitle={(id, title) => { const shown = titles.titleOf({ id, title }); return shown && listTitle(shown, lang); }} series={listed ? { ...series, name: listed.name } : series} documentHref={id => `/documents/${id}`} after={<><Joined canonical={canonical} joined={series.joined ?? []} label={names.test} onSeparated={loaded.reload} /><MergeTest canonical={canonical} others={others} label={names.test} />{listed && !reading && <HideTest canonical={canonical} hidden={listed.hidden} onShown={onShown} />}</>} label={names.test} />;
}

export default function Trends() {
  const { t } = useI18n();
  const wording = useTerms();
  const reading = useReadingOnly() !== null;
  const [params] = useSearchParams();
  const name = params.get('name');
  const [names, setNames] = useState<TrendName[] | null>(null);
  const [asked, setAsked] = useState<Array<{ id: string; a: string; b: string }>>([]);
  const [apart, setApart] = useState<Array<[string, string]>>([]);
  useScreen({ page: 'trends', test: name ?? undefined });

  // Again whenever the page changes: a merge leaves one name fewer, and an answered question is not asked again.
  const reload = () => {
    api.trends.names().then(setNames).catch(() => setNames([]));
    api.trends.questions().then(r => { setAsked(r.questions); setApart(r.apart ?? []); }).catch(() => setAsked([]));
  };
  useEffect(reload, [name]);

  return (
    <div>
      {name ? (
        <>
          <Link to="/trends" className="text-xs text-gray-500 hover:text-gray-600 block mb-3">← {t('All tests')}</Link>
          <Series canonical={name} others={(names ?? []).filter(n => n.canonical !== name)} listed={names?.find(n => n.canonical === name)} onShown={reload} />
        </>
      ) : (
        <>
          <h1 className="font-display text-[1.75rem] leading-tight font-normal text-gray-900 mb-1">{t('Trends')}</h1>
          <p className="text-sm text-gray-500 mb-4">{t('Lab values and vitals from your documents, over time.')}</p>
          {names === null ? <Loading />
            : names.length === 0 ? (
              <div className="text-center py-16 text-gray-500">
                <p className="text-lg mb-2">{t('No measurements yet')}</p>
                <p className="text-sm">{t('They appear when a lab result or a note with vitals is read.')}</p>
                <Link to="/upload" className="inline-block mt-4 text-sm text-brand-700 underline">{t('Add a document')}</Link>
              </div>
            ) : (
              <>
                {names.every(n => n.hidden) ? <p className="text-sm text-gray-500 mb-4">{t('Every test is hidden.')}</p> : <TestList
                  names={names.filter(n => !n.hidden)} hrefFor={canonical => `/trends?name=${encodeURIComponent(canonical)}`} label={wording.test}
                  onJoin={(from, into) => { void api.trends.merge(from.canonical, into.canonical).then(reload).catch(() => undefined); }}
                  asked={asked} apart={apart} onDifferent={id => { void api.matches.decide(id, 'different').then(reload).catch(() => undefined); }}
                />}
                <HiddenTests tests={names.filter(n => n.hidden)} label={wording.test} onShow={reading ? undefined : canonical => { void api.trends.hide(canonical, false).then(reload).catch(() => undefined); }} />
                {/* How the list works, under it rather than above the first test. */}
                <GuideTip tip="tip.results" topic="results">
                  {t('Each test here is drawn from every document that has it. Labs sometimes name the same test differently: open it and choose the name it should be counted with.')}
                </GuideTip>
              </>
            )}
        </>
      )}
    </div>
  );
}
