import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, type TrendName, type TrendSeries } from '../api';
import { useI18n } from '../i18n';
import { listTitle } from '../titles';
import { useSharedTerms } from '../useListTitles';
import { shownFailure } from './share-failure';
import { SeriesBody, TestList } from './TrendViews';
import { Loading } from './ui';

/** The shared documents' values over time: the list of tests, and one test's chart. */
export default function SharedTrends({ shareId, names, name, translate, titleOf }: { shareId: string; names: TrendName[]; name: string | null; translate: boolean; titleOf: (id: string) => string | null | undefined }) {
  const { t, lang } = useI18n();
  // The tests named in the reader's language, the name as printed beside it (T-64).
  const words = useSharedTerms(shareId, translate);
  const [series, setSeries] = useState<TrendSeries | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    setSeries(null);
    setError('');
    let live = true;
    if (name) api.publicShare.trendSeries(shareId, name).then(s => { if (live) setSeries(s); }).catch(err => { if (live) setError(shownFailure(err, t, t('Could not load'))); });
    return () => { live = false; };
  }, [shareId, name, t]);

  if (!name) return <TestList names={names} hrefFor={canonical => `?view=trends&name=${encodeURIComponent(canonical)}`} label={words.test} showOriginal />;
  return (
    <div>
      <Link to="?view=trends" className="text-xs text-gray-500 hover:text-gray-600 block mb-3">← {t('All tests')}</Link>
      {error ? <p className="text-sm text-red-600" role="alert">{error}</p>
        : !series ? <Loading />
        : <SeriesBody series={series} documentHref={id => `?d=${id}`} label={words.test} showOriginal documentTitle={(id, title) => { const shown = titleOf(id) ?? title; return shown && listTitle(shown, lang); }} />}
    </div>
  );
}
