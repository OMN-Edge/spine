import { useState, useCallback, useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import ListTranslationNote from '../components/ListTranslationNote';
import { api, type Document } from '../api';
import { documentByline, documentTitle, listTitle, pageRef, tagOptions } from '../titles';
import { useListTitles, useTerms } from '../useListTitles';
import SpineLog from '../components/SpineLog';
import { msg, useI18n } from '../i18n';
import { useFormat } from '../format';
import { useScreen } from '../components/ChatProvider';
import { Combobox } from '../components/Combobox';
import { DateInput } from '../components/DateInput';
import { DOC_TYPE_LABELS } from '../components/DocumentCard';
import DocumentFilters, { withFilter } from '../components/DocumentFilters';

/**
 * The line a word was found on, from at most four words before it, so on a phone the word itself is not cut off by a birth date and a
 * table's head. The server marks each match with \u0001 … \u0002.
 */
export function fromTheWord(text: string): string {
  const at = text.indexOf('\u0001');
  if (at < 0) return text;
  const starts = [...text.slice(0, at).matchAll(/\S+/g)].map(m => m.index!);
  return starts.length <= 4 ? text : `…${text.slice(starts[starts.length - 4])}`;
}

/** The server marks each match with \u0001 … \u0002; they become emphasis here, and everything else stays plain text. */
function Snippet({ text }: { text: string }) {
  const parts = fromTheWord(text).split(/[\u0001\u0002]/);
  return (
    <p className="text-xs text-gray-600 mt-1 line-clamp-2" data-testid="snippet">
      {parts.map((part, i) => (i % 2 === 1 ? <mark key={i} className="bg-yellow-100 text-gray-900 rounded px-0.5">{part}</mark> : part))}
    </p>
  );
}

/** Each word of six letters or more without its last `letters`, so a search finds the words that begin like it. */
export function endingCut(query: string, letters: number): string {
  return query.split(/\s+/).map(w => (w.length >= 6 ? w.slice(0, -letters) : w)).join(' ');
}

/** What a search that found nothing says: that nothing has the words, and what to try, or that the filters set may leave it out. */
export function NoAnswer({ query, filtered, onClear }: { query: string; filtered: boolean; onClear: () => void }) {
  const { t } = useI18n();
  return (
    <div className="text-gray-500 text-sm">
      <p>{query ? t('No document has “{q}”.', { q: query }) : t('No results')}</p>
      <p className="mt-1">{filtered
        ? <>{t('The filters may leave it out.')} <button type="button" onClick={onClear} className="text-brand-700 underline">{t('Clear the filters')}</button></>
        : t('Try one word, or the name of a test, a medicine or a doctor as the paper writes it.')}</p>
    </div>
  );
}

export default function Search() {
  const { t, tn, lang } = useI18n();
  const terms = useTerms();
  const format = useFormat();
  const [query, setQuery] = useState('');
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [dateDraft, setDateDraft] = useState<Record<string, string>>({});
  const [docs, setFound] = useState<Array<Document & { via?: Array<'words' | 'meaning'> }> | null>(null);
  // How the results were found when the words themselves found nothing: by the start of the words, or by meaning.
  const [fallback, setHow] = useState<{ kind: 'ending' | 'meaning' | 'none'; query: string } | null>(null);
  const [loading, setLoading] = useState(false);
  // The filters behind one button on every width, so the answers come right under the box; and the order the answers are in, said and changeable.
  const [filtersOpen, setFiltersOpen] = useState(false);
  const activeFilters = Object.values(filters).filter(Boolean).length;
  const [newestFirst, setNewestFirst] = useState(false);
  // An archive with nothing in it: the page says so and offers the one thing to do, instead of "No results".
  const [archiveEmpty, setArchiveEmpty] = useState(false);
  useEffect(() => { api.documents.listAll({}).then(all => setArchiveEmpty(all.length === 0)).catch(() => undefined); }, []);
  // Documents can be found by what they mean as well as by their words, where the server has that switched on.
  const [canMeaning, setCanMeaning] = useState(false);
  const [byMeaning, setByMeaning] = useState(false);
  const { titleOf, summaryOf, translating, stopped } = useListTitles((docs ?? []).slice(0, 60).map(d => d.id));
  const [tags, setTags] = useState<string[]>([]);
  useEffect(() => { api.tags.list().then(list => setTags(list.map(x => x.name))).catch(() => {}); }, []);
  useEffect(() => { api.sourceFiles.capabilities().then(c => setCanMeaning(!!c.similarity?.enabled)).catch(() => {}); }, []);

  useScreen({ page: 'search', query: query.trim().slice(0, 300) || undefined, documentIds: (docs ?? []).slice(0, 30).map(d => d.id), filters: Object.fromEntries(Object.entries(filters).filter(([, v]) => v)) as Record<string, string> });

  // Each search is a new asking: only the latest one's answer is shown, so a slow answer to the last Enter never replaces the next one's.
  const asked = useRef(0);
  const search = useCallback(async () => {
    const mine = ++asked.current;
    const latest = () => asked.current === mine;
    const setDocs = (found: Array<Document & { via?: Array<'words' | 'meaning'> }>) => { if (latest()) setFound(found); };
    const setFallback = (how: { kind: 'ending' | 'meaning' | 'none'; query: string } | null) => { if (latest()) setHow(how); };
    setLoading(true);
    setFallback(null);
    const q = query.trim();
    // By words and meaning together: the filters below are for the word search, so they are not offered with it.
    if (byMeaning && q) {
      api.documents.hybrid(q, lang).then(setDocs).catch(() => setDocs([])).finally(() => { if (latest()) setLoading(false); });
      return;
    }
    try {
      const params: Record<string, string> = { ...filters };
      // The paper's own words, and the words of the translations into the language the screens are in.
      if (q) { params.q = q; params.lang = lang; }
      const found = await api.documents.listAll(params);
      if (found.length > 0 || !q) { setDocs(found); return; }
      // Nothing has these words. An ending is not a miss ("pneumonie" for "pneumonic"): the long words are cut by a letter, then two.
      for (const cut of [1, 2]) {
        const shorter = endingCut(q, cut);
        if (shorter === q) break;
        const near = await api.documents.listAll({ ...params, q: shorter });
        if (near.length > 0) { setDocs(near); setFallback({ kind: 'ending', query: q }); return; }
      }
      // Then what is about something close, without being asked, where the server can tell.
      if (canMeaning) {
        const close = await api.documents.hybrid(q, lang).catch(() => []);
        setDocs(close); setFallback({ kind: close.length > 0 ? 'meaning' : 'none', query: q });
        return;
      }
      setDocs([]); setFallback({ kind: 'none', query: q });
    } finally {
      if (latest()) setLoading(false);
    }
  }, [query, filters, byMeaning, canMeaning, lang]);

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') search();
  };

  return (
    <div>
      <h1 className="font-display text-[1.75rem] leading-tight font-normal text-gray-900 mb-1">{t('Search')}</h1>
      <p className="text-sm text-gray-500 mb-6">{t('Finds documents by the words in them: titles, summaries, your notes, the text of the pages, values and doctors.')}</p>

      <div className="flex gap-2 mb-4">
        <input
          type="text"
          value={query}
          onChange={e => setQuery(e.target.value)}
          onKeyDown={onKey}
          placeholder={t('Search documents, doctors, medicines, values…')} aria-label={t('Search documents, doctors, medicines, values…')}
          className="flex-1 border border-gray-300 rounded-lg px-4 py-2 focus:outline-none focus:ring-2 focus:ring-brand-500"
          autoFocus
        />
        <button
          onClick={search}
          className="bg-brand-600 text-white rounded px-5 py-2 font-medium hover:bg-brand-700"
        >
          {t('Search')}
        </button>
      </div>

      {canMeaning && (
        <label className="flex items-center gap-2 text-sm text-gray-600 mb-4">
          <input type="checkbox" checked={byMeaning} onChange={e => setByMeaning(e.target.checked)} />
          {t('Also find documents that mean the same, not only the same words')}
        </label>
      )}

      {byMeaning && <p className="mb-4 text-xs text-gray-500">{t('The filters work with a search by words only.')}</p>}
      {!byMeaning && (
        <button type="button" onClick={() => setFiltersOpen(o => !o)} aria-expanded={filtersOpen} aria-controls="search-filters" className="mb-4 rounded border border-gray-300 bg-white px-4 py-1.5 text-sm text-gray-700 hover:bg-gray-50">
          {activeFilters > 0 ? t('Filter ({count})', { count: String(activeFilters) }) : t('Filter')}
        </button>
      )}
      {/* Closed is closed at every width: a `hidden` beside `sm:flex` loses to it on a laptop. */}
      <div id="search-filters" className={`${byMeaning || !filtersOpen ? 'hidden' : 'grid grid-cols-2 sm:flex sm:flex-wrap'} gap-x-3 gap-y-2 mb-6`}>
        {([['tag', msg('Tag')], ['doc_type', msg('Type')], ['date_from', msg('From')], ['date_to', msg('To')]] as const).map(([key, label]) => (
          <div key={key} className="flex flex-col sm:flex-row sm:items-center gap-1 min-w-0">
            <label className="text-xs text-gray-500">{t(label)}</label>
            {key === 'tag' || key === 'doc_type' ? (
              <Combobox
                ariaLabel={t(label)} wrapperClassName="relative w-full sm:w-44" value={filters[key] ?? ''}
                onChange={v => setFilters(f => withFilter(f, key, v))}
                className="w-full text-sm border border-gray-200 rounded-lg px-2 py-1 bg-white focus:outline-none focus:ring-2 focus:ring-brand-500"
                options={[
                  { value: '', label: key === 'tag' ? t('Any tag') : t('All types') },
                  ...(key === 'tag' ? tagOptions(tags, t, terms.tag) : Object.entries(DOC_TYPE_LABELS).map(([k, v]) => ({ value: k, label: t(v) }))),
                ]}
              />
            ) : (
              <DateInput
                value={dateDraft[key] ?? filters[key] ?? ''} aria-label={t(label)} placeholder="YYYY-MM-DD"
                // A filter takes a whole date, or none: what is half typed stays in the box until it is one.
                onChange={v => { setDateDraft(d => ({ ...d, [key]: v })); if (!v || /^\d{4}-\d{2}-\d{2}$/.test(v)) setFilters(f => withFilter(f, key, v)); }}
                className="w-full text-sm border border-gray-200 rounded-lg px-2 py-1 focus:outline-none focus:ring-2 focus:ring-brand-500"
              />
            )}
          </div>
        ))}
        <DocumentFilters value={filters} onChange={(key, v) => setFilters(f => withFilter(f, key, v))} wrapperClassName="relative w-full sm:w-44"
          className="w-full text-sm border border-gray-200 rounded-lg px-2 py-1 bg-white focus:outline-none focus:ring-2 focus:ring-brand-500" />
      </div>

      {loading && <p className="text-gray-500 text-sm">{t('Searching…')}</p>}

      {docs !== null && !loading && (
        docs.length === 0 ? (
          archiveEmpty ? (
            <p className="text-gray-500 text-sm">{t('There is nothing to search yet.')} <Link to="/upload" className="text-brand-700 underline">{t('Add a document')}</Link></p>
          ) : <NoAnswer query={fallback || query.trim() ? query.trim() : ''} filtered={activeFilters > 0} onClear={() => setFilters({})} />
        ) : (
          <div>
            {fallback?.kind === 'ending' && <p className="text-sm text-gray-700 mb-2">{t('Nothing has “{q}”. Showing words that begin like it.', { q: fallback.query })}</p>}
            {fallback?.kind === 'meaning' && <p className="text-sm text-gray-700 mb-2">{t('No document has these words. These are about something close:')}</p>}
            <p className="text-sm text-gray-600 mb-3 flex flex-wrap items-center gap-x-2">
              <span>{tn(docs.length, '{n} document', '{n} documents')} · {newestFirst ? t('newest first') : t('closest first')}</span>
              <button type="button" onClick={() => setNewestFirst(v => !v)} className="text-brand-700 underline">{newestFirst ? t('Closest first') : t('Newest first')}</button>
            </p>
            <ListTranslationNote translating={translating} stopped={stopped} className="mb-3" />
            {/* Loose vertebrae: results are taken out of the spine and are not in date order. */}
            <SpineLog
              loose
              items={(newestFirst ? [...docs].sort((a, b) => (b.doc_date ?? '').localeCompare(a.doc_date ?? '')) : docs).map(doc => ({
                id: doc.id,
                state: doc.reviewed ? 'done' : 'unreviewed',
                children: (
                  <Link
                    to={`/documents/${doc.id}`}
                    className="block bg-white border border-gray-200 rounded-lg p-4 hover:border-brand-300 transition-all"
                  >
                    <div className="flex items-start justify-between gap-4">
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-gray-900">{listTitle(documentTitle({ ...doc, title: titleOf(doc) }, t), lang)}</p>
                        {doc.via && !doc.via.includes('words') && <p className="text-xs text-brand-600 mt-0.5">{t('close in meaning')}</p>}
                        <p className="text-xs text-gray-500 mt-0.5">{documentByline(doc, t, format.date)}</p>
                        {doc.snippet && doc.snippet.includes('\u0001') && <Snippet text={doc.snippet} />}
                        {/* The line with the word says why it is here; the summary is shown only where there is none. */}
                        {doc.ai_summary && !(doc.snippet && doc.snippet.includes('\u0001')) && (
                          <p className="text-sm text-gray-500 mt-1 line-clamp-2">{summaryOf(doc)}</p>
                        )}
                      </div>
                      {pageRef(doc.page_start, doc.page_end, t) && <span className="text-xs text-gray-500 shrink-0">{pageRef(doc.page_start, doc.page_end, t)}</span>}
                    </div>
                  </Link>
                ),
              }))}
            />
          </div>
        )
      )}
    </div>
  );
}
