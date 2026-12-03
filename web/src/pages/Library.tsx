import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, type TrendName } from '../api';
import ManageList from '../components/ManageList';
import { useI18n } from '../i18n';
import { tagName } from '../titles';
import { startsWithCapital } from '../format';
import { useTerms } from '../useListTitles';
import { useReadingOnly } from '../profiles';

type Tab = 'tags' | 'providers' | 'tests';

/**
 * The names the app extracted from the documents and reuses: tags, the clinics and laboratories on them, and the
 * tests behind the trends. Extraction names things as it reads them, so the same thing can arrive spelled several ways;
 * this is where the person tidies that. Doctors have their own page.
 */
/**
 * The library's rows of tags: the tags in use first, by name, and a starter tag no document has yet below them. Each starts with a capital here, as the
 * starter tags' names do, so the list does not mix "Cardiology" with "kidney stones" (F-24); the tag itself is kept, and shown elsewhere, as written.
 */
export function tagRows(tags: Array<{ id: number; name: string; document_count: number }>, t: (english: string) => string, term: (text: string) => string, docs: (n: number) => string) {
  const capital = (name: string) => name.charAt(0).toLocaleUpperCase() + name.slice(1);
  return tags.map(x => ({ key: String(x.id), name: x.name, label: capital(tagName(x.name, t, term)), used: x.document_count > 0, count: docs(x.document_count) }))
    .sort((a, b) => (a.used === b.used ? a.label.localeCompare(b.label) : a.used ? -1 : 1))
    .map(({ used: _used, ...row }) => row);
}

export default function Library() {
  // Let in to read only: the lists are for finding, with nothing to rename or remove.
  const reading = useReadingOnly() !== null;
  const { t, tn, lang, screens } = useI18n();
  const wording = useTerms();
  const [params, setParams] = useSearchParams();
  const tab: Tab = params.get('tab') === 'providers' ? 'providers' : params.get('tab') === 'tests' ? 'tests' : 'tags';
  const [tags, setTags] = useState<Array<{ id: number; name: string; document_count: number }> | null>(null);
  const [providers, setProviders] = useState<Array<{ name: string; document_count: number }> | null>(null);
  const [tests, setTests] = useState<TrendName[] | null>(null);

  const load = useCallback(() => {
    if (tab === 'tags') api.tags.list().then(setTags).catch(() => setTags([]));
    if (tab === 'providers') api.providers.list().then(setProviders).catch(() => setProviders([]));
    if (tab === 'tests') api.trends.names().then(setTests).catch(() => setTests([]));
  }, [tab]);
  useEffect(load, [load]);

  const docs = (n: number) => tn(n, '{n} document', '{n} documents');
  const tabs: Array<[Tab, string]> = [['tags', t('Tags')], ['providers', t('Providers')], ['tests', t('Tests')]];

  return (
    <div className="max-w-2xl">
      <h1 className="font-display text-[1.75rem] leading-tight font-normal text-gray-900 mb-1">{t('Library')}</h1>
      <p className="text-sm text-gray-500 mb-4">
        {t('The names read from your documents and reused across them. Tidy duplicates here.')}{' '}
        <Link to="/doctors" className="text-brand-600 hover:underline">{t('Doctors')}</Link>
      </p>
      <nav className="flex gap-4 border-b border-gray-200 mb-5 text-sm" aria-label={t('Sections')}>
        {tabs.map(([key, name]) => (
          <button
            key={key} type="button" onClick={() => setParams(key === 'tags' ? {} : { tab: key })} aria-current={tab === key ? 'page' : undefined}
            className={`pb-2 -mb-px border-b-2 ${tab === key ? 'border-brand-600 text-brand-700 font-medium' : 'border-transparent text-gray-500 hover:text-gray-800'}`}
          >
            {name}
          </button>
        ))}
      </nav>

      {tab === 'tags' && (tags === null ? <p className="text-sm text-gray-500">{t('Loading…')}</p> : (
        <ManageList readOnly={reading}
          items={tagRows(tags, t, wording.tag, docs)}
          filterLabel={t('Filter tags…')} empty={t('No tags yet. They are added as documents are read.')} removeLabel={t('Remove tag')}
          removeWarning={item => t('Remove the tag "{name}" from every document? The documents stay. Share links that use this tag will share nothing.', { name: item.label ?? item.name })}
          onRename={async (item, name) => {
            const { result } = await api.tags.rename(Number(item.key), name);
            load();
            return result === 'merged' ? t('Merged into the tag that already had that name.') : t('Renamed.');
          }}
          onRemove={async item => { await api.tags.remove(Number(item.key)); load(); return t('Removed.'); }}
        />
      ))}

      {tab === 'providers' && (providers === null ? <p className="text-sm text-gray-500">{t('Loading…')}</p> : (
        <ManageList readOnly={reading}
          items={providers.map(x => ({ key: x.name, name: x.name, count: docs(x.document_count) }))}
          filterLabel={t('Filter providers…')} empty={t('No providers yet. They are read from documents.')} removeLabel={t('Clear provider')}
          removeWarning={item => t('Clear the provider "{name}" on every document that has it? The documents stay.', { name: item.name })}
          onRename={async (item, name) => { await api.providers.rename(item.key, name); load(); return t('Renamed.'); }}
          onRemove={async item => { await api.providers.rename(item.key, null); load(); return t('Cleared.'); }}
        />
      ))}

      {tab === 'tests' && (tests === null ? <p className="text-sm text-gray-500">{t('Loading…')}</p> : (
        <ManageList readOnly={reading}
          items={tests.map(x => ({ key: x.canonical, name: x.name, label: startsWithCapital(wording.test(x.name), screens), href: `/trends?name=${encodeURIComponent(x.canonical)}`, count: tn(x.count, '{n} value', '{n} values') })).sort((a, b) => a.label.localeCompare(b.label, lang, { sensitivity: 'base', numeric: true }))}
          filterLabel={t('Filter tests…')} empty={t('No measurements yet')} removeLabel={t('Delete values')}
          removeWarning={item => t('Delete every value of "{name}"? The documents stay, but the values leave the trends and shares.', { name: item.label ?? item.name })}
          onRename={async (item, name) => {
            const { result } = await api.trends.rename(item.key, name);
            load();
            return result === 'merged' ? t('Merged into the test that already had that name.') : t('Renamed.');
          }}
          onRemove={async item => { await api.trends.remove(item.key); load(); return t('Deleted.'); }}
        />
      ))}
    </div>
  );
}
