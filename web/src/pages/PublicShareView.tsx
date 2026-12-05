import PageImageOverlay, { type Highlight } from '../components/PageImageOverlay';
import PageStrip from '../components/PageStrip';
import DocumentViews, { type PhoneView } from '../components/DocumentViews';
import { episodeDates, episodeName } from '../components/episode';
import { Fragment, useState, useEffect } from 'react';
import { Link, useLocation, useParams, useSearchParams } from 'react-router-dom';
import { api, type SharedDocument, type SharedListDocument, type TranslatedDocument, type TrendName, type TrendSeries } from '../api';
import { SeriesBody, TestList } from '../components/TrendViews';
import DocumentCard, { DOC_TYPE_LABELS } from '../components/DocumentCard';
import { DoctorsList } from '../components/DoctorsPanel';
import { MeasurementsList } from '../components/MeasurementsPanel';
import SpineLog from '../components/SpineLog';
import SharedChat from '../components/SharedChat';
import KindFilter from '../components/KindFilter';
import { listedField, narrow, type Kind } from '../document-kinds';
import SharedConnections from '../components/SharedConnections';
import { useI18n } from '../i18n';
import { useSharedTerms } from '../useListTitles';
import { translatedOverview } from 'spine-core/share-overview';
import { LanguageSwitcher } from '../components/LanguageSwitcher';
import { ThemeSwitcher } from '../components/ThemeSwitcher';
import { Wordmark } from '../components/Logo';
import { useShareAccess } from '../core/share/access';
import { deviceFetch, deviceObjectUrl } from '../core/client';
import { pagesPdf, pdfName } from '../page-pdf';
import { paperFonts } from '../pdf-style';
import { isReaderLanguage } from 'spine-core/languages';
import { languageName, useTranslation } from '../i18n/useTranslation';
import AiLabel from '../components/AiLabel';
import ShareOverview from '../components/ShareOverview';
import { useFormat } from '../format';
import { documentByline, documentTitle, fieldName, isCriticalField, isSection, listTitle, tagName, valueLines } from '../titles';

/**
 * A link the owner wants to approve is not opened until this browser is let in (SECURITY.md M-19). The page asks the
 * server where the browser stands, offers to ask the owner, waits while they decide, and only then loads the documents.
 * Nothing is requested from the documents' routes before that: they would answer 403.
 */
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
const fold = (text: string): string => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

export default function PublicShareView() {
  const { id: shareId } = useParams<{ id: string }>();
  const { t } = useI18n();
  const { state, ask, error, code } = useShareAccess(shareId);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  if (!shareId) return null;
  if (state === 'open') return <SharedContent shareId={shareId} />;
  if (state === 'checking') return <div className="min-h-screen flex items-center justify-center text-gray-500">{t('Loading…')}</div>;
  if (state === 'gone' || state === 'unknown' || state === 'broken' || state === 'limit' || state === 'paused') {
    // A doctor sent a link that no longer opens reads what it was (Spine's name) and what to do, in the page's normal type, not two grey lines on an empty page (F-31).
    return (
      <div className="min-h-screen flex items-center justify-center px-4">
        <div className="text-center max-w-sm">
          <Wordmark className="mb-8" />
          <h1 className="text-lg text-gray-900 font-medium mb-2">{t('Link unavailable')}</h1>
          <p className="text-gray-700">{state === 'gone' ? t('This link has ended. Ask the person who sent it for a new one.') : state === 'unknown' ? t('This link does not open. It may have ended a while ago, or the address may not be whole. Ask the person who sent it.') : state === 'limit' ? t('This link has reached its limit for this month. It opens again next month.') : state === 'paused' ? t('This link is not available just now. Try again later.') : t('This address is incomplete or damaged. Ask the person who shared it for the whole link.')}</p>
          <div className="mt-8 flex items-center justify-center gap-2"><LanguageSwitcher list="all" /><ThemeSwitcher /></div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex items-center justify-center px-4">
      <div className="max-w-sm w-full text-center">
        <p className="text-gray-900 font-medium mb-2">{state === 'denied' ? t('Not approved') : t('Approval needed')}</p>
        {state === 'needed' && (
          <>
            <p className="text-gray-500 text-sm mb-4">{t('The person who shared this approves each browser before it opens. Send them a request.')}</p>
            <label htmlFor="req-note" className="block text-xs text-gray-500 text-left mb-1">{t('Who are you? (optional)')}</label>
            <input id="req-note" value={note} maxLength={120} onChange={e => setNote(e.target.value)} className="w-full text-sm border border-gray-200 rounded-lg px-3 py-2 mb-3" />
            <button disabled={busy} onClick={async () => { setBusy(true); try { await ask(note); } finally { setBusy(false); } }} className="w-full bg-brand-600 text-white rounded px-4 py-2 text-sm font-medium hover:bg-brand-700 disabled:opacity-50">{t('Ask for access')}</button>
            {error && <p className="text-xs text-red-600 mt-3" role="alert">{t('Could not send the request')}</p>}
          </>
        )}
        {state === 'pending' && (
          <>
            <p className="text-gray-500 text-sm" role="status">{t('Your request was sent, for this browser only. It opens here when they approve.')}</p>
            <p className="text-gray-500 text-sm mt-2">{t('This usually takes as long as it takes them to open their phone. You can leave this page open.')}</p>
            {code && (
              <div className="mt-4">
                <p className="text-xs text-gray-500">{t('Your code')}</p>
                <p className="font-mono text-lg tracking-widest text-gray-900" data-testid="visitor-code">{code}</p>
                <p className="text-xs text-gray-500 mt-1">{t('Read it to the person who shared this link, so they can check that the request is yours.')}</p>
              </div>
            )}
          </>
        )}
        {state === 'denied' && (
          <>
            <p className="text-gray-500 text-sm mb-4" role="alert">{t('The person who shared this did not approve this request. Ask them for a new link, or to approve again.')}</p>
            <button disabled={busy} onClick={async () => { setBusy(true); try { await ask(note); } finally { setBusy(false); } }} className="border border-gray-300 text-gray-800 rounded px-4 py-2 text-sm hover:bg-gray-50 disabled:opacity-50">{t('Ask again')}</button>
          </>
        )}
        <div className="mt-6 flex items-center justify-center gap-2"><LanguageSwitcher list="all" /><ThemeSwitcher /></div>
      </div>
    </div>
  );
}

/** What the reader is told when the list cannot be read, in their language and never in the server's words (T-62). */
export function readerFailure(err: unknown, t: (s: string) => string): string {
  const { status, message } = (err ?? {}) as { status?: number; message?: string };
  if (status === 410 && message === 'link is not usable') return t('There is nothing in this link to read. Ask the person who sent it.');
  if (status === 410 || status === 404) return t('This link has ended. Ask the person who sent it for a new one.');
  return t('This link is not available just now. Try again later.');
}

/** A part of the link that could not be read: the link's end said as the list says it, anything else in the page's own words. */
export function shownFailure(err: unknown, t: (s: string) => string, otherwise: string): string {
  return (err as { status?: number } | null)?.status === 410 ? readerFailure(err, t) : otherwise;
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

  if (loading) {
    return <div className="min-h-screen flex items-center justify-center text-gray-500">{t('Loading…')}</div>;
  }

  if (error) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="text-center max-w-sm">
          <p className="text-gray-900 font-medium mb-2">{t('Link unavailable')}</p>
          <p className="text-gray-500 text-sm">{error}</p>
        </div>
      </div>
    );
  }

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
                      const view = { ...doc, title: said?.title ?? doc.title, ai_summary: said?.ai_summary ?? doc.ai_summary };
                      return { id: doc.id, state: 'done' as const, children: <DocumentCard doc={view} to={`?d=${doc.id}`} owner={false} /> };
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

const label = 'block text-xs font-medium text-gray-500 mb-1';

/**
 * Keeping a copy of a shared document (T-68): where the owner let the reader keep the pages, "Download the PDF", made in this browser from the
 * page images the copy holds; otherwise a line saying whom to ask for the files. A copy outlives the link, so it is the owner's choice.
 */
function KeepACopy({ shareId, pages, title, allowed, by }: { shareId: string; pages: string[]; title: string; allowed: boolean; by: string | null }) {
  const { t, lang } = useI18n();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  if (!allowed || pages.length === 0) return <p className="text-xs text-gray-500">{by ? t('To keep a copy, ask {name} for the files.', { name: by }) : t('To keep a copy, ask the person who shared this for the files.')}</p>;
  const save = async () => {
    setBusy(true); setFailed(false);
    try {
      const images = await Promise.all(pages.map(async id => new Uint8Array(await (await deviceFetch(`/api/share/${shareId}/pages/${id}/image`)).arrayBuffer())));
      const pdf = await pagesPdf(images, title, { language: isReaderLanguage(lang) ? lang : 'en', fonts: await paperFonts() });
      const href = URL.createObjectURL(new Blob([pdf as BlobPart], { type: 'application/pdf' }));
      Object.assign(document.createElement('a'), { href, download: pdfName(title) }).click();
      setTimeout(() => URL.revokeObjectURL(href), 60_000);
    } catch { setFailed(true); } finally { setBusy(false); }
  };
  return (
    <div>
      <button type="button" disabled={busy} onClick={() => void save()} className="rounded border border-gray-300 px-4 py-1.5 text-sm text-gray-800 hover:bg-gray-50 disabled:opacity-50">{busy ? t('Making the PDF…') : t('Download the PDF')}</button>
      {failed && <p role="alert" className="mt-1 text-xs text-red-600">{t('The PDF could not be made.')}</p>}
    </div>
  );
}

/** One shared document: the document page without the editing, the details beside the scans when the link allows them. */
function SharedDocumentView({ shareId, id, translating, original, download, by, titleOf, onBack }: { shareId: string; id: string; translating: boolean; original: boolean; download: boolean; by: string | null; titleOf: (id: string) => string | null | undefined; onBack: () => void }) {
  const { t, lang, screens } = useI18n();
  const format = useFormat();
  const words = useSharedTerms(shareId, translating && !original);
  const [data, setData] = useState<SharedDocument | null>(null);
  const [error, setError] = useState('');
  const [pageIdx, setPageIdx] = useState(0);
  const [showOriginal, setShowOriginal] = useState(false);
  // A detail chosen in the list, shown where it was read on its page: with the scans, as on the owner's document page.
  const [selected, setSelected] = useState<Highlight | null>(null);
  // On a phone the document is two views, what was read and the paper, as on the owner's own page. A link's reader came for what the
  // papers say, often translated: it opens on what was read, the paper a tab away.
  const [phoneView, setPhoneView] = useState<PhoneView>('read');
  const tr = useTranslation(translating ? id : null, (lang: string, part: 'head' | 'full'): Promise<TranslatedDocument> => api.publicShare.translation(shareId, id, lang, part));

  useEffect(() => {
    setData(null);
    setError('');
    setPageIdx(0);
    setSelected(null);
    // An answer for a document left since is not shown over the next one; a failure is said in the reader's words, never the server's (T-62).
    let live = true;
    api.publicShare.document(shareId, id).then(d => { if (live) setData(d); }).catch(err => { if (live) setError(shownFailure(err, t, t('Could not open this document.'))); });
    return () => { live = false; };
  }, [shareId, id, t]);

  // A link from the assistant's answer can point at a part of the page: ?section=results scrolls there and lights it briefly.
  // Again for the same part when the link is followed again, which is why the location's key is a dependency.
  const location = useLocation();
  useEffect(() => {
    const section = new URLSearchParams(location.search).get('section');
    if (!section || !data) return;
    const el = document.getElementById(`section-${section}`);
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    el.classList.add('ring-2', 'ring-brand-400');
    const timer = window.setTimeout(() => el.classList.remove('ring-2', 'ring-brand-400'), 2200);
    return () => { window.clearTimeout(timer); el.classList.remove('ring-2', 'ring-brand-400'); };
  }, [location.key, location.search, data]);

  // The pages beside the one shown are fetched meanwhile, so turning to the next does not wait for it to come from the server and be opened.
  useEffect(() => {
    if (!data?.scans) return;
    for (const p of [data.pages[pageIdx + 1], data.pages[pageIdx - 1]]) {
      if (p) void deviceObjectUrl(`/api/share/${shareId}/pages/${p.id}/image`).catch(() => undefined);
    }
  }, [data, pageIdx, shareId]);

  const back = <button type="button" onClick={onBack} className="text-sm text-gray-500 hover:text-gray-800 mb-4">← {t('All documents')}</button>;
  if (error) return <div>{back}<p className="text-sm text-red-600">{error}</p></div>;
  if (!data) return <div>{back}<p className="text-sm text-gray-500">{t('Loading…')}</p></div>;

  const { document: doc, fields, measurements, doctors, pages, tags } = data;
  const useIt = tr.showing && !original && !showOriginal ? tr.translation : null;
  const title = useIt?.title ?? doc.title;
  const summary = useIt?.ai_summary ?? doc.ai_summary;
  const notes = useIt?.user_notes ?? doc.user_notes;
  const single = fields.filter(f => f.group_no === null);
  const groups = [...new Set(fields.filter(f => f.group_no !== null).map(f => f.group_no as number))];
  const currentPage = pages[pageIdx];
  const paper = !!data.scans && pages.length > 0;
  /** What a detail is shown with on the scan, or null when there is nothing to show it on. */
  const placeOf = (r: { id: string; page_id?: string; bbox_x0?: number | null; bbox_y0?: number | null; bbox_x1?: number | null; bbox_y1?: number | null }): Highlight | null =>
    data.scans && r.page_id && r.bbox_x0 != null && pages.some(p => p.id === r.page_id)
      ? { id: r.id, page_id: r.page_id, bbox_x0: r.bbox_x0, bbox_y0: r.bbox_y0 ?? null, bbox_x1: r.bbox_x1 ?? null, bbox_y1: r.bbox_y1 ?? null }
      : null;
  const choose = (place: Highlight | null) => {
    if (!place) return;
    if (selected?.id === place.id) { setSelected(null); return; }
    setSelected(place);
    setPageIdx(pages.findIndex(p => p.id === place.page_id));
  };

  /** On a phone the paper is the other view: a pressed detail shows the band of the page it was read from, under it. */
  const band = (place: Highlight | null) => {
    const onPage = place && selected?.id === place.id ? pages.find(p => p.id === place.page_id) : undefined;
    return onPage ? <div className="md:hidden px-2 pb-2"><PageStrip page={onPage} highlight={place!} onSeePage={() => setPhoneView('paper')} src={`/api/share/${shareId}/pages/${onPage.id}/image`} /></div> : null;
  };

  const field = (f: SharedDocument['fields'][number]) => {
    const place = placeOf(f);
    return (
      <Fragment key={f.id}>
      <FieldRow
        label={useIt?.fields[f.id]?.label ?? fieldName(f.label, t)} stored={f.label} value={listedField(f, t) ?? useIt?.fields[f.id]?.value ?? f.value}
        original={!listedField(f, t) && useIt && useIt.fields[f.id] && useIt.fields[f.id].value !== f.value ? f.value : null}
        critical={!!useIt && isCriticalField(f.label)}
        onSelect={place ? () => choose(place) : undefined} selected={selected?.id === f.id}
      />
      {band(place)}
      </Fragment>
    );
  };

  return (
    <div>
      {back}
      <DocumentViews
        view={phoneView} onView={setPhoneView} title={documentTitle({ ...doc, title }, t)} byline={documentByline(doc, t, format.date)}
        read={<>
          <div id="section-summary" className="bg-white border border-gray-200 rounded-lg p-4 transition-shadow">
            <h2 className="text-lg font-semibold text-gray-900 break-words">{documentTitle({ ...doc, title }, t)}</h2>
            <p className="text-sm text-gray-500">{documentByline(doc, t, format.date)}</p>
            {data.episode && <p className="text-sm text-gray-500 mt-1">{t('Episode: {name}', { name: data.episode.title && words.episode(data.episode.title) !== data.episode.title ? words.episode(data.episode.title) : doc.language && screens !== doc.language && !original ? episodeDates(data.episode, t, format.date) : episodeName(data.episode, t, format.date) })}</p>}
            {tags.length > 0 && (
              <div className="flex flex-wrap gap-1 mt-2">
                {tags.map(tag => <span key={tag} className="text-xs bg-gray-100 text-gray-600 px-2 py-0.5 rounded-full">{words.tag(tagName(tag, t))}</span>)}
              </div>
            )}
            {translating && (tr.translating || tr.active) && (
              <p className="text-xs text-gray-500 mt-2" role="status">
                {tr.translating ? t('Translating…') : t('Machine translation from {language}. The original document prevails: check it before relying on a detail.', { language: languageName(tr.translation?.source_language ?? doc.language, lang) || t('the original language') })}{' '}
                {tr.active && (
                  <button type="button" onClick={() => setShowOriginal(o => !o)} className="text-brand-600 hover:underline">
                    {showOriginal ? t('Show translation') : t('Show original')}
                  </button>
                )}
              </p>
            )}
            {summary && <p className="text-sm text-gray-700 leading-relaxed mt-4"><AiLabel className="mr-1.5" />{summary}</p>}
            {useIt && doc.ai_summary && summary !== doc.ai_summary && <Original text={doc.ai_summary} />}
            {notes && (
              <div id="section-notes" className="mt-4 rounded-lg transition-shadow">
                <p className={label}>{t('Notes')}</p>
                <p className="text-sm text-gray-700 whitespace-pre-wrap">{notes}</p>
                {useIt && doc.user_notes && notes !== doc.user_notes && <Original text={doc.user_notes} />}
              </div>
            )}
          </div>

          {doctors.length > 0 && (
            <div id="section-doctors" className="bg-white border border-gray-200 rounded-lg p-4 transition-shadow">
              <h3 className="font-medium text-gray-900 mb-3 text-sm">{t('Doctors')}</h3>
              <DoctorsList plain doctors={doctors.map(d => ({ ...d, role: d.role as 'author', specialty: useIt && d.id in useIt.doctors ? useIt.doctors[d.id] : d.specialty }))} />
            </div>
          )}

          {measurements.length > 0 && (
            <div id="section-results" className="bg-white border border-gray-200 rounded-lg p-4 transition-shadow">
              <h3 className="font-medium text-gray-900 mb-3 text-sm">{t('Measurements')}</h3>
              <MeasurementsList
                plain items={measurements.map(m => ({ ...m, flag: m.flag as 'low' | 'high' | 'normal' | null, name: useIt?.measurements[m.id] ?? m.name }))}
                selectedId={selected?.id} onSelect={measurements.some(m => placeOf(m)) ? m => choose(placeOf(m)) : undefined}
                below={m => band(placeOf(m))}
              />
            </div>
          )}

          {fields.length > 0 && (
            <div id="section-fields" className="bg-white border border-gray-200 rounded-lg p-4 transition-shadow">
              <h3 className="font-medium text-gray-900 mb-3 text-sm">{t('Details')}</h3>
              <div className="space-y-1">
                {single.map(field)}
                {groups.map(no => (
                  <div key={no} className="border border-gray-100 rounded-lg p-1 my-2">
                    {fields.filter(f => f.group_no === no).map(field)}
                  </div>
                ))}
              </div>
            </div>
          )}

          <SharedConnections shareId={shareId} id={id} titleOf={titleOf} />
          <KeepACopy shareId={shareId} pages={data.scans ? pages.map(p => p.id) : []} title={documentTitle({ ...doc, title }, t)} allowed={download} by={by} />
        </>}
        paper={!paper ? null : <>
            {pages.length > 1 && (
              <div className="flex flex-wrap gap-1 mb-3">
                {pages.map((p, i) => (
                  <button
                    key={p.id} type="button" onClick={() => setPageIdx(i)}
                    className={`text-xs px-2 py-1 rounded ${i === pageIdx ? 'bg-brand-600 text-white' : 'bg-white border border-gray-200 text-gray-600 hover:border-gray-300'}`}
                  >
                    {i + 1}
                  </button>
                ))}
              </div>
            )}
            {currentPage && (
              <PageImageOverlay
                key={currentPage.id} page={currentPage} number={pageIdx + 1} highlightField={selected}
                src={`/api/share/${shareId}/pages/${currentPage.id}/image`}
              />
            )}
        </>}
      />
    </div>
  );
}

/** The same rows as the document page: a short value beside its name, a long one under it. */
export function FieldRow({ label: name, stored, value: read, original = null, critical = false, onSelect, selected = false }: { label: string; stored: string; value: string; original?: string | null; critical?: boolean; onSelect?: () => void; selected?: boolean }) {
  const { t } = useI18n();
  const format = useFormat();
  // A date the reading wrote as 2025-09-16 is shown as the reader's page writes dates, as the owner's document page does.
  const value = /^\d{4}-\d{2}-\d{2}$/.test(read.trim()) ? format.date(read.trim()) : read;
  // In a translation: the original under the translated value, and allergies, medicines and doses marked to be checked against it.
  // One that can be shown on the scan is chosen like a row of the owner's document page.
  const mark = `${critical ? 'bg-amber-50 border border-amber-300 rounded-lg' : ''} ${onSelect ? `cursor-pointer rounded-lg ${selected ? 'bg-yellow-50' : 'hover:bg-gray-50'}` : ''}`;
  const choose = onSelect ? {
    role: 'button', tabIndex: 0, 'aria-pressed': selected, onClick: onSelect,
    onKeyDown: (e: React.KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(); } },
  } : {};
  const was = original && (
    <p className="mt-1 text-gray-500 break-words">{critical && <span className="font-medium text-amber-800">{t('Check against the original')}: </span>}{t('Original')}: {original}</p>
  );
  if (isSection(value)) {
    return (
      <div {...choose} className={`p-2 text-xs ${mark}`}>
        <span className="font-medium text-gray-500">{name}</span>
        <div className="mt-1 space-y-1 text-gray-900 leading-relaxed break-words">
          {valueLines(stored, value).map((line, i) => <p key={i}>{line}</p>)}
        </div>
        {was}
      </div>
    );
  }
  return (
    <div {...choose} className={`p-2 text-xs ${mark}`}>
      <div className="flex items-start justify-between gap-3">
        <span className="font-medium text-gray-500 shrink-0">{name}</span>
        <span className="text-gray-900 text-right break-words min-w-0">{value}</span>
      </div>
      {was}
    </div>
  );
}

/** The document's own words under their translation. */
function Original({ text }: { text: string }) {
  const { t } = useI18n();
  return (
    <details className="mt-2 text-xs text-gray-500">
      <summary className="cursor-pointer">{t('Original text')}</summary>
      <p className="mt-1 whitespace-pre-wrap">{text}</p>
    </details>
  );
}

/** The shared documents' values over time: the list of tests, and one test's chart. */
function SharedTrends({ shareId, names, name, translate, titleOf }: { shareId: string; names: TrendName[]; name: string | null; translate: boolean; titleOf: (id: string) => string | null | undefined }) {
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
        : !series ? <p className="text-sm text-gray-500">{t('Loading…')}</p>
        : <SeriesBody series={series} documentHref={id => `?d=${id}`} label={words.test} showOriginal documentTitle={(id, title) => { const shown = titleOf(id) ?? title; return shown && listTitle(shown, lang); }} />}
    </div>
  );
}
