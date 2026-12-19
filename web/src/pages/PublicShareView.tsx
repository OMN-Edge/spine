import { useState, useEffect } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { api, type SharedListDocument, type TrendName } from '../api';
import { fold } from 'spine-core/text-fold';
import DocumentCard, { DOC_TYPE_LABELS } from '../components/DocumentCard';
import SpineLog from '../components/SpineLog';
import SharedChat from '../components/SharedChat';
import KindFilter from '../components/KindFilter';
import { narrow, type Kind } from '../document-kinds';
import { useI18n } from '../i18n';
import { useSharedTerms } from '../useListTitles';
import { translatedOverview } from 'spine-core/share-overview';
import { LanguageSwitcher } from '../components/LanguageSwitcher';
import { ThemeSwitcher } from '../components/ThemeSwitcher';
import { useShareAccess } from '../core/share/access';
import { languageName } from '../i18n/useTranslation';
import ShareOverview from '../components/ShareOverview';
import { useFormat } from '../format';
import LinkUnavailable from '../components/LinkUnavailable';
import ShareApproval from '../components/ShareApproval';
import SharedDocumentView from '../components/SharedDocumentView';
import SharedTrends from '../components/SharedTrends';
import { readerFailure } from '../components/share-failure';
import { Loading } from '../components/ui';
import AskToConnect from '../components/practice/AskToConnect';

/** The front page, with a note of where the visit came from, so the sign-ups a shared page brings can be counted (a count a day, never who). */
function fromShare(url: string): string {
  try {
    const u = new URL(url, window.location.origin);
    u.searchParams.set('ref', 'share');
    return u.origin === window.location.origin ? `${u.pathname}${u.search}${u.hash}` : u.toString();
  } catch {
    return url;
  }
}

/**
 * Whether a shared document matches what the reader typed, on their own device (nothing is sent anywhere): in its title, summary, notes, provider and type, as written and as translated,
 * every word of the query needing to be in one of them, without regard to case or accents.
 */
export function matchesSearch(doc: SharedListDocument, query: string, original: boolean, t: (s: string) => string): boolean {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const said = doc.translation && !original ? doc.translation : null;
  const hay = fold([doc.title, doc.ai_summary, doc.user_notes, doc.provider, doc.doc_type ? t(DOC_TYPE_LABELS[doc.doc_type] ?? doc.doc_type) : null, doc.doc_date, said?.title, said?.ai_summary, said?.user_notes].filter(Boolean).join(' '));
  return words.every(w => hay.includes(w));
}

/**
 * A link the owner wants to approve is not opened until this browser is let in (SECURITY.md M-19). The page asks the
 * server where the browser stands, offers to ask the owner, waits while they decide, and only then loads the documents.
 * Nothing is requested from the documents' routes before that: they would answer 403.
 */
export default function PublicShareView() {
  const { id: shareId } = useParams<{ id: string }>();
  const { t } = useI18n();
  const format = useFormat();
  const { state, ask, error, code, opensAt } = useShareAccess(shareId);

  if (!shareId) return null;
  if (state === 'open') return <SharedContent shareId={shareId} />;
  if (state === 'checking') return <Loading className="min-h-screen flex items-center justify-center text-gray-500" />;
  if (state === 'later') return <LinkUnavailable message={t('This link opens on {when}. Open it again from then.', { when: opensAt ? format.dateTime(opensAt) : '' })} />;
  if (state === 'gone' || state === 'unknown' || state === 'broken' || state === 'keyless' || state === 'limit' || state === 'paused') {
    return <LinkUnavailable message={state === 'gone' ? t('This link has ended. Ask the person who sent it for a new one.') : state === 'unknown' ? t('This link does not open. It may have ended a while ago, or the address may not be whole. Ask the person who sent it.') : state === 'limit' ? t('This link has reached its limit for this month. It opens again next month.') : state === 'paused' ? t('This link is not available just now. Try again later.') : state === 'keyless' ? t('For safety, this page does not keep the link once its tab has been closed, and a copy of its address leaves the link out. Open the link again from the message you received it in.') : t('This address is incomplete or damaged. Ask the person who shared it for the whole link.')} />;
  }
  return <ShareApproval state={state} ask={ask} error={error} code={code} />;
}

/**
 * What a recipient sees: the timeline and the document page of the archive, read-only. The list groups what was
 * shared by year, and opening a document (`?d=<id>`, so Back works) shows its details beside its scans when the owner
 * allowed them. No review, no reading again, no links into the owner's own pages.
 */
function SharedContent({ shareId }: { shareId: string }) {
  const [params, setParams] = useSearchParams();
  const { t, tn, lang, preferLang } = useI18n();
  const [docs, setDocs] = useState<SharedListDocument[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [translating, setTranslating] = useState(true);
  const [original, setOriginal] = useState(false);
  const [metaReady, setMetaReady] = useState(false);
  const forSupport = new URLSearchParams(window.location.search).get('for') === 'support';
  const [landingUrl, setLandingUrl] = useState<string | null>(null);
  const [chatOn, setChatOn] = useState(false);
  const [about, setAbout] = useState<{ overview: Awaited<ReturnType<typeof api.publicShare.meta>>['overview']; created_at: string | null; expires_at: string | null; download: boolean } | null>(null);
  const [chosen, setChosen] = useState<Kind>({});
  const [query, setQuery] = useState('');
  const format = useFormat();
  const openId = params.get('d');
  const view = params.get('view') === 'trends' ? 'trends' : 'documents';
  // What the patient wrote for the reader, in the reader's language where it was kept so (T-65).
  const aboutWords = useSharedTerms(shareId, translating && !original);
  // Values over time, when any of the shared documents has some.
  const [trendNames, setTrendNames] = useState<TrendName[]>([]);
  useEffect(() => {
    if (shareId) api.publicShare.trends(shareId).then(setTrendNames).catch(() => setTrendNames([]));
  }, [shareId]);

  // The page starts in the language the owner chose for this link, unless the reader has picked one here before.
  useEffect(() => {
    if (!shareId) return;
    api.publicShare.meta(shareId).then(m => { setTranslating(m.translation); setChatOn(m.chat); setLandingUrl(m.landing_url); setAbout({ overview: m.overview ?? null, created_at: m.created_at ?? null, expires_at: m.expires_at ?? null, download: !!m.download }); preferLang(m.language); }).catch(() => {}).finally(() => setMetaReady(true));
  }, [shareId, preferLang]);

  // The list in the reader's language. Documents not yet translated come back as pending: ask again while any is, less often as it
  // goes on. A list of many documents takes longer than a minute, and stopping earlier left it saying "translating" for good; one that
  // could not be translated comes back in its original (`unavailable`), not as pending, so this ends.
  useEffect(() => {
    if (!shareId || !metaReady) return;
    let live = true;
    let timer: number | undefined;
    let tries = 0;
    const load = () => {
      api.publicShare.documents(shareId, translating ? lang : undefined)
        .then(list => {
          if (!live) return;
          setDocs(list);
          setLoading(false);
          if (translating && list.some(d => d.translation_pending)) timer = window.setTimeout(load, Math.min(2500 * 1.25 ** tries++, 20_000));
        })
        .catch(err => { if (live) { setError(readerFailure(err, t)); setLoading(false); } });
    };
    load();
    return () => { live = false; window.clearTimeout(timer); };
  }, [shareId, lang, translating, metaReady, t]);

  if (loading) return <Loading className="min-h-screen flex items-center justify-center text-gray-500" />;
  // The list could not be read: said as a link that does not open on the way in is, with Spine's name and the choice of language.
  if (error) return <LinkUnavailable message={error} />;

  const pending = docs.some(d => d.translation_pending);
  const translated = docs.some(d => d.translation && d.translation.status !== 'same' && d.translation.status !== 'off' && d.translation.status !== 'unavailable');
  const found = docs.filter(d => matchesSearch(d, query, original, t));
  // The languages the shared documents were written in, marked in the language list.
  const writtenIn = [...new Set(docs.map(d => d.language).filter((l): l is string => !!l))].sort().join(' ');
  const { types, subs, kind, shown } = narrow(found, chosen, t, aboutWords.specialty);
  const dated = docs.map(d => d.doc_date?.slice(0, 4)).filter((y): y is string => !!y).sort();
  const written = about?.overview ?? null;
  const shownOverview = written && Object.keys(aboutWords.overview).length > 0 ? translatedOverview(written, aboutWords.overview) : written;
  const byYear = shown.reduce<Record<string, SharedListDocument[]>>((acc, doc) => {
    (acc[doc.doc_date ? doc.doc_date.slice(0, 4) : ''] ??= []).push(doc);
    return acc;
  }, {});
  const years = Object.keys(byYear).sort((a, b) => b.localeCompare(a));

  return (
    <div className="min-h-screen bg-gray-50">
      {!forSupport && <AskToConnect shareId={shareId} />}
      {/* Room at the foot for the floating "Ask", so it never covers the last lines (T-70). */}
      {/* Opened from the support desk (T-174): whose records, that they are read only, until when, and that the person sees each opening. */}
      {forSupport && (
        <div role="note" className="border-b border-brand-200 bg-brand-50 px-4 py-2.5 text-sm text-brand-900 sm:px-6">
          <p className="mx-auto max-w-3xl">{about?.overview?.by
            ? t('Opened for Spine’s support: {person}’s records, read only, until {date}. {person} sees each time you open them.', { person: about.overview.by, date: about.expires_at ? format.dateTime(about.expires_at) : '' })
            : t('Opened for Spine’s support: read only, until {date}. The person sees each time you open these records.', { date: about?.expires_at ? format.dateTime(about.expires_at) : '' })}</p>
        </div>
      )}
      <div className={`mx-auto px-4 sm:px-6 pt-8 ${chatOn ? 'pb-24' : 'pb-8'} ${openId ? 'max-w-6xl' : 'max-w-3xl'}`}>
        {/* The language and the theme stand at the end of the title's line at every width and in every language: beside the title and the line under it together they fitted in
            some languages and not in others, and went under them where they did not. A long title breaks before they move. */}
        <div className="mb-6">
          <div className="flex items-start justify-between gap-x-4">
            <h1 className="min-w-0 font-display text-[1.75rem] leading-tight font-normal text-gray-900 break-words [hyphens:auto]">{t('Medical history')}</h1>
            <div data-share-controls className="flex shrink-0 items-center gap-2"><LanguageSwitcher list="all" documents={writtenIn ? writtenIn.split(' ') : undefined} /><ThemeSwitcher /></div>
          </div>
          <p className="text-sm text-gray-500 mt-1">{t('Read-only shared view')} · {tn(docs.length, '{n} document', '{n} documents')}</p>
        </div>

        {!openId && view === 'documents' && <ShareOverview overview={shownOverview} translated={shownOverview !== (about?.overview ?? null)} createdAt={about?.created_at} expiresAt={about?.expires_at} count={docs.length} years={dated.length > 0 ? [dated[0]!, dated[dated.length - 1]!] : null} />}

        {trendNames.length > 0 && !openId && (
          <nav className="flex gap-4 border-b border-gray-200 mb-6 text-sm" aria-label={t('Sections')}>
            {([['documents', t('Documents'), '?'], ['trends', t('Trends'), '?view=trends']] as const).map(([key, name, to]) => (
              <Link key={key} to={to} aria-current={view === key ? 'page' : undefined}
                className={`pb-2 -mb-px border-b-2 ${view === key ? 'border-brand-600 text-brand-700 font-medium' : 'border-transparent text-gray-500 hover:text-gray-800'}`}>
                {name}
              </Link>
            ))}
          </nav>
        )}

        {translating && (pending || translated) && !openId && view === 'documents' && (
          <p className="text-xs text-gray-500 mb-4" role="status">
            {pending ? t('Translating into your language…') : t('Translated into {language}.', { language: languageName(lang, lang) })}{' '}
            {translated && (
              <button type="button" onClick={() => setOriginal(o => !o)} className="text-brand-600 hover:underline">
                {original ? t('Show translation') : t('Show original')}
              </button>
            )}
          </p>
        )}

        {chatOn && <SharedChat shareId={shareId} openId={openId} titleOf={source => (original ? null : docs.find(d => d.id === source.id)?.translation?.title)} />}

        {!openId && view === 'trends' && shareId ? (
          <SharedTrends shareId={shareId} names={trendNames} name={params.get('name')} translate={translating && !original} titleOf={docId => (original ? null : docs.find(d => d.id === docId)?.translation?.title)} />
        ) : openId && shareId ? (
          <SharedDocumentView shareId={shareId} id={openId} translating={translating} original={original} download={!!about?.download} by={about?.overview?.by ?? null} titleOf={docId => (original ? null : docs.find(d => d.id === docId)?.translation?.title)} onBack={() => setParams({}, { replace: false })} />
        ) : docs.length === 0 ? (
          <p className="text-gray-500">{t('No documents in this share.')}</p>
        ) : (
          <>
            <div className="mb-6 space-y-3">
              <input
                type="search" value={query} onChange={e => setQuery(e.target.value)} aria-label={t('Search these documents')} placeholder={t('Search')}
                className="w-full text-sm border border-gray-200 rounded-lg px-3 py-2 bg-white focus:outline-none focus:ring-2 focus:ring-brand-500"
              />
              <KindFilter types={types} subs={subs} kind={kind} total={found.length} showing={shown.length} onChange={setChosen} />
            </div>
            {shown.length === 0 && <p className="text-sm text-gray-500 mb-4">{t('No document matches.')}</p>}
            <div className="space-y-8">
              {years.map(year => (
                <div key={year}>
                  <h2 className="text-xs font-medium text-gray-500 uppercase tracking-[0.12em] mb-3">{year || t('Unknown date')}</h2>
                  <SpineLog
                    items={byYear[year].map(doc => {
                      const said = doc.translation && !original ? doc.translation : null;
                      const shownDoc = { ...doc, title: said?.title ?? doc.title, ai_summary: said?.ai_summary ?? doc.ai_summary };
                      return { id: doc.id, state: 'done' as const, children: <DocumentCard doc={shownDoc} to={`?d=${doc.id}`} owner={false} /> };
                    })}
                  />
                </div>
              ))}
            </div>
          </>
        )}

        <p className="text-xs text-gray-500 text-center mt-10">
          {about?.expires_at ? t('This link is open until {date}.', { date: format.date(about.expires_at) }) : t('This link was shared for a specific consultation and expires automatically.')}
        </p>
        <p className="text-xs text-gray-500 text-center mt-2">
          {t('Opening this link is recorded for the person who shared it: the time, the country it was opened from and which document you open. Your address is not shown to them and is not recorded with it.')}
        </p>
        <p className="text-xs text-gray-500 text-center mt-2">
          {landingUrl
            ? <a href={fromShare(landingUrl)} target="_blank" rel="noopener noreferrer" className="hover:underline">{t('Shared securely via Spine')}</a>
            : t('Shared securely via Spine')}
          {landingUrl && <> · <a href="/for-doctors?ref=share" target="_blank" rel="noopener noreferrer" className="hover:underline">{t('Recommend Spine to your patients')}</a></>}
        </p>
      </div>
    </div>
  );
}
