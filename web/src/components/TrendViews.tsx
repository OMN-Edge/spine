import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import type { Flag, TrendName, TrendSeries } from '../api';
import TrendChart from './TrendChart';
import { useI18n } from '../i18n';
import { startsWithCapital, useFormat } from '../format';
import { groupOf, unitWords, valueWords, type TestGroup } from '../trend-words';

const FLAG_STYLE: Record<string, string> = {
  high: 'bg-red-100 text-red-700',
  low: 'bg-amber-100 text-amber-700',
  normal: 'bg-green-100 text-green-700',
};

export function FlagBadge({ flag }: { flag: Flag | null }) {
  const { t } = useI18n();
  if (!flag || flag === 'normal') return null;
  return <span className={`text-xs font-medium px-1.5 py-0.5 rounded-full ${FLAG_STYLE[flag]}`}>{flag === 'high' ? t('high') : t('low')}</span>;
}

const range = (low: number | null, high: number | null) =>
  low !== null && high !== null ? `${low}–${high}` : high !== null ? `≤ ${high}` : low !== null ? `≥ ${low}` : '';

/** Every test with a value, filterable. `hrefFor` is where a test's page is: the owner's trends or a share's. */
/** `label` is how a test's name is worded for the reader (the owner's pages give the translated one); the name as printed where it is not given. */
/**
 * `onJoin`, on the owner's list: two rows next to each other that are shown under one name get "The same test? Show as one" between them,
 * and so do two the archive asks about (`asked`: a synonym, a spelling), put next to each other, with "Different tests" (`onDifferent`); never two
 * printed on one paper (`apart`).
 */
export function TestList({ names, hrefFor, label = name => name, onJoin, asked = [], apart = [], onDifferent, showOriginal = false }: { names: TrendName[]; hrefFor: (canonical: string) => string; label?: (name: string) => string; onJoin?: (from: TrendName, into: TrendName) => void; asked?: Array<{ id: string; a: string; b: string }>; apart?: Array<[string, string]>; onDifferent?: (id: string) => void; showOriginal?: boolean }) {
  const { t, tn, lang, screens } = useI18n();
  const format = useFormat();
  const [query, setQuery] = useState('');
  // In the order of the names the reader sees, in their language (not the hidden canonical one), so one test's rows sit together.
  const shown = useMemo(() => {
    const collator = new Intl.Collator(lang, { sensitivity: 'base', numeric: true });
    return names
      .filter(n => [n.name, label(n.name)].some(v => v.toLowerCase().includes(query.trim().toLowerCase())))
      .sort((a, b) => collator.compare(label(a.name), label(b.name)) || b.count - a.count);
  }, [names, query, label, lang]);
  const questionOf = (a: TrendName, b: TrendName) => asked.find(q => (q.a === a.canonical && q.b === b.canonical) || (q.a === b.canonical && q.b === a.canonical));
  // A row the archive asks about is put under the row it may be, so the question stands between the two.
  const ordered = (list: TrendName[]) => {
    const out: TrendName[] = [];
    for (const n of list) {
      if (out.includes(n)) continue;
      out.push(n);
      for (const partner of list) if (!out.includes(partner) && questionOf(n, partner)) out.push(partner);
    }
    return out;
  };
  // Two tests printed on one paper (`apart`: systolic and diastolic pressure, both "TA") are never asked about, however alike they are named.
  const onOnePaper = (a: TrendName, b: TrendName) => apart.some(([x, y]) => (x === a.canonical && y === b.canonical) || (x === b.canonical && y === a.canonical));
  const same = (a: TrendName, b: TrendName) => label(a.name).trim().toLowerCase() === label(b.name).trim().toLowerCase() && !onOnePaper(a, b);
  // A trend needs two numbers. A single result and an antibiogram's words are not trends, so they are listed apart, below the ones that are.
  const groups: Array<[TestGroup, string | null]> = [['trends', null], ['susceptibility', t('Susceptibility tests')], ['single', t('Single results')]];
  const row = (n: TrendName) => (
    <li key={n.canonical}>
      <Link to={hrefFor(n.canonical)} className="flex items-center justify-between gap-3 px-4 py-3 hover:bg-gray-50">
        <span className="min-w-0">
          <span className="block text-sm font-medium text-gray-900 truncate">{startsWithCapital(label(n.name), screens)}{showOriginal && label(n.name) !== n.name && <span className="font-normal text-gray-500"> · {n.name}</span>}</span>
          <span className="block text-xs text-gray-500">{tn(n.count, '{n} value', '{n} values')}{n.latest_taken_on ? ` · ${t('latest {date}', { date: format.date(n.latest_taken_on) })}` : ''}</span>
        </span>
        <span className="text-right shrink-0 flex items-center gap-2">
          <FlagBadge flag={n.latest_flag} />
          <span className="text-sm text-gray-900">{valueWords(n.latest_value_text, t)}{n.unit && <span className="text-gray-500"> {unitWords(n.unit, t)}</span>}</span>
        </span>
      </Link>
    </li>
  );
  return (
    <>
      <input
        type="search" aria-label={t('Filter tests')} placeholder={t('Filter tests…')} value={query} onChange={e => setQuery(e.target.value)}
        className="w-full text-sm border border-gray-300 rounded-lg px-3 py-2 mb-4 focus:outline-none focus:ring-2 focus:ring-brand-500"
      />
      {shown.length === 0 ? <p className="text-sm text-gray-500">{t('No test matches.')}</p> : groups.map(([group, heading]) => {
        const inGroup = ordered(shown.filter(n => groupOf(n) === group));
        if (inGroup.length === 0) return null;
        return (
          <section key={group} className="mb-6">
            {heading && <h2 className="text-xs font-medium text-gray-500 uppercase tracking-[0.12em] mb-2">{heading}</h2>}
            <ul className="bg-white border border-gray-200 rounded-lg divide-y divide-gray-100">
              {inGroup.map((n, i) => {
                const before = inGroup[i - 1];
                const question = before && questionOf(before, n);
                return before && onJoin && (same(before, n) || question) ? [
                  <li key={`join-${n.canonical}`} className="px-4 py-2 bg-brand-50 text-sm text-gray-700 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                    <span>{t('The same test?')}</span>
                    <span className="flex gap-4">
                      <button type="button" onClick={() => onJoin(n, before)} className="text-brand-700 font-medium hover:underline">{t('Show as one')}</button>
                      {question && onDifferent && <button type="button" onClick={() => onDifferent(question.id)} className="text-gray-600 hover:underline">{t('Different tests')}</button>}
                    </span>
                  </li>,
                  row(n),
                ] : row(n);
              })}
            </ul>
          </section>
        );
      })}
    </>
  );
}


/** One test over time: the chart and the table of its values. `documentHref` is where a value's document is; `after` is whatever the page adds below (the owner can merge two names). */
/** `documentTitle` names a value's document in the reader's language where the page has its translation; the title as read otherwise. */
export function SeriesBody({ series, documentHref, after, label = name => name, showOriginal = false, documentTitle }: { series: TrendSeries; documentHref: (documentId: string) => string; after?: React.ReactNode; label?: (name: string) => string; showOriginal?: boolean; documentTitle?: (documentId: string, title: string | null) => string | null }) {
  const { t, tn, screens } = useI18n();
  const format = useFormat();
  const notDrawn = series.points.filter(p => !p.charted).length;
  const drawn = series.points.length - notDrawn;
  return (
    <div className="max-w-3xl">
      <h1 className="font-display text-[1.75rem] leading-tight font-normal text-gray-900 mb-1">{startsWithCapital(label(series.name), screens)}</h1>
      {showOriginal && label(series.name) !== series.name && <p className="text-sm text-gray-500">{series.name}</p>}
      <p className="text-sm text-gray-500 mb-4">{tn(series.points.length, '{n} value', '{n} values')}{series.unit ? `, ${t('in {unit}', { unit: unitWords(series.unit, t) })}` : ''}</p>

      {drawn > 0 ? (
        <div className="bg-white border border-gray-200 rounded-lg p-3 sm:p-4 mb-3">
          <TrendChart points={series.points} unit={series.unit} documentHref={documentHref} />
          <p className="text-xs text-gray-500 mt-2">
            {t('The shaded band is the reference range printed on the newest value. Select a point to open its document.')}
          </p>
        </div>
      ) : (
        <p className="text-sm text-gray-500 mb-3">{t('Nothing here can be drawn: the values are not numbers, or have no date.')}</p>
      )}
      {notDrawn > 0 && drawn > 0 && (
        <p className="text-xs text-gray-500 mb-3">
          {tn(notDrawn, '{n} value is listed but not drawn: in another unit, not a number, without a date, or repeating a value that is drawn.', '{n} values are listed but not drawn: in another unit, not a number, without a date, or repeating a value that is drawn.')}
        </p>
      )}

      <div className="bg-white border border-gray-200 rounded-lg overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs text-gray-500">
              <th className="font-medium px-4 py-2">{t('Date')}</th>
              <th className="font-medium px-2 py-2">{t('Value')}</th>
              <th className="font-medium px-2 py-2">{t('Reference')}</th>
              <th className="hidden sm:table-cell font-medium px-4 py-2">{t('Document')}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {[...series.points].reverse().map(p => (
              <tr key={p.id}>
                <td className="px-4 py-2 whitespace-nowrap text-gray-700">{p.taken_on ? format.date(p.taken_on) : '—'}</td>
                <td className="px-2 py-2 whitespace-nowrap">
                  <span className="text-gray-900">{valueWords(p.value_text, t)}</span>{p.unit && <span className="text-gray-500"> {unitWords(p.unit, t)}</span>} <FlagBadge flag={p.flag as Flag | null} />
                  {/* On a phone the document is a second line, not a third column the table has no room for. */}
                  <Link to={documentHref(p.document_id)} className="sm:hidden block whitespace-normal text-xs text-brand-600 hover:underline mt-0.5">{(documentTitle ? documentTitle(p.document_id, p.document_title) : p.document_title) ?? t('Document')}</Link>
                </td>
                {/* A flag with no range beside it is the paper's own mark: said so, so it is not read as the product's verdict (T-70). */}
                <td className="px-2 py-2 whitespace-nowrap text-gray-500">{p.ref_low == null && p.ref_high == null && (p.flag === 'high' || p.flag === 'low') ? (p.flag === 'high' ? t('marked high on the paper') : t('marked low on the paper')) : range(p.ref_low, p.ref_high)}</td>
                <td className="hidden sm:table-cell px-4 py-2"><Link to={documentHref(p.document_id)} className="text-brand-600 hover:underline">{(documentTitle ? documentTitle(p.document_id, p.document_title) : p.document_title) ?? t('Document')}</Link></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {after}
    </div>
  );
}
