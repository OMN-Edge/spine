import { useState, useEffect } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { api, type Document, type ShareLink, type ShareRequest } from '../api';
import { useOnDataChanged } from '../dataChanged';
import ShareLinkActions from '../components/ShareLinkActions';
import ShareRequestCard from '../components/ShareRequestCard';
import { useI18n } from '../i18n';
import { useFormat } from '../format';
import { Combobox, fold } from '../components/Combobox';
import PagePreview, { type PreviewPage } from '../components/PagePreview';
import ListTranslationNote from '../components/ListTranslationNote';
import { languageName } from '../i18n/useTranslation';
import { DOC_TYPE_LABELS } from '../components/DocumentCard';
import { documentByline, documentTitle, tagName } from '../titles';
import { useListTitles, useTerms } from '../useListTitles';
import type { MadeLink } from './NewShareLink';

const input = 'w-full text-sm border border-gray-200 rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-brand-500';

/** What a link shares, in words: read from the stored scope, which is JSON for everything but `all`. */
export function describeScope(link: ShareLink, t: ReturnType<typeof useI18n>['t'], tn: ReturnType<typeof useI18n>['tn'], tag?: (text: string) => string): string {
  try {
    const value = link.scope_value ? JSON.parse(link.scope_value) : null;
    if (link.scope === 'all') return t('All history');
    if (link.scope === 'tag') return t('Tag: {name}', { name: tagName(String(value), t, tag) });
    if (link.scope === 'document_ids') return tn(Array.isArray(value) ? value.length : 0, '{n} document', '{n} documents');
    if (link.scope === 'episode') return tn(Array.isArray(value) ? value.length : 0, '{n} episode', '{n} episodes');
    if (link.scope === 'date_range') return `${value?.from ?? ''} – ${value?.to ?? ''}`;
  } catch { /* an unreadable scope is shown as its kind */ }
  return link.scope;
}

/** Whether a document is found by what was typed: in its own words or in the translation shown for it, accents and case aside. */
export function pickerFinds(query: string, words: Array<string | null | undefined>): boolean {
  const q = fold(query.trim());
  return !q || words.some(w => !!w && fold(w).includes(q));
}

/** How many rows of a scrolled list have been reached, and a few past them: whose titles are worth translating. */
export const rowsReached = (box: { scrollTop: number; clientHeight: number; scrollHeight: number }, rows: number): number =>
  Math.min(rows, Math.ceil(((box.scrollTop + box.clientHeight) / Math.max(1, box.scrollHeight)) * rows) + 5);

/** A document's pages as the preview shows them: numbered within the document, not within the file it came in. The pages the owner hid are not among them. */
export const previewPages = (pages: Document['pages']): PreviewPage[] => (pages ?? []).map((p, i) => ({ id: p.id, page_number: i + 1, rotation: p.rotation }));

/** The documents to pick from, searchable, with the ones already chosen ticked. */
export function DocumentPicker({ docs, chosen, onChange }: { docs: Document[]; chosen: string[]; onChange: (ids: string[]) => void }) {
  const { t } = useI18n();
  const format = useFormat();
  // What is kept, for every document, so the search finds the words shown; and the titles of the rows reached, translated as the timeline's are.
  const kept = useListTitles(docs.map(d => d.id), false);
  const [asked, setAsked] = useState('');
  const made = useListTitles(asked ? asked.split(',') : []);
  const titleOf = (d: Document) => made.titleOf({ id: d.id, title: kept.titleOf(d) });
  const summaryOf = (d: Document) => made.summaryOf({ id: d.id, ai_summary: kept.summaryOf(d) });
  const [query, setQuery] = useState('');
  const [type, setType] = useState('');
  const [reached, setReached] = useState(10);
  const shown = docs.filter(d => (!type || d.doc_type === type)
    && pickerFinds(query, [d.title, titleOf(d), d.provider, d.ai_summary, summaryOf(d), d.doc_date]));
  const next = shown.slice(0, reached).map(d => d.id).join(',');
  useEffect(() => { setAsked(next); }, [next]);
  // A look at a document's own pages from its row, without leaving the list: what is ticked, typed and scrolled to stays (the owner's request).
  const [looking, setLooking] = useState<{ doc: Document; pages: PreviewPage[]; index: number } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const look = async (doc: Document) => {
    setFailed(null);
    const pages = previewPages((await api.documents.get(doc.id).catch(() => null))?.pages);
    if (pages.length > 0) setLooking({ doc, pages, index: 0 }); else setFailed(doc.id);
  };
  const types = [...new Set(docs.map(d => d.doc_type).filter((x): x is NonNullable<typeof x> => !!x))];
  const picked = new Set(chosen);
  const toggle = (id: string) => onChange(picked.has(id) ? chosen.filter(x => x !== id) : [...chosen, id]);

  return (
    <div>
      <div className="flex gap-2 mb-2">
        <input
          type="search" value={query} onChange={e => setQuery(e.target.value)} aria-label={t('Search documents')}
          placeholder={t('Search documents…')} className={input}
        />
        {types.length > 1 && (
          <Combobox
            ariaLabel={t('All types')} wrapperClassName="relative w-40 shrink-0" value={type} onChange={setType}
            className="w-full text-sm border border-gray-200 rounded-lg px-2 py-2 bg-white"
            options={[{ value: '', label: t('All types') }, ...types.map(x => ({ value: x, label: t(DOC_TYPE_LABELS[x] ?? x) }))]}
          />
        )}
      </div>
      <div className="flex items-center justify-between text-xs text-gray-500 mb-1">
        <span>{t('{n} selected', { n: chosen.length })}</span>
        <span className="flex gap-3">
          <button type="button" className="text-brand-600 hover:underline" onClick={() => onChange([...new Set([...chosen, ...shown.map(d => d.id)])])}>{t('Select all shown')}</button>
          <button type="button" className="text-brand-600 hover:underline disabled:opacity-50 disabled:no-underline" disabled={chosen.length === 0} onClick={() => onChange([])}>{t('Clear')}</button>
        </span>
      </div>
      <ListTranslationNote translating={made.translating} stopped={made.stopped} className="mb-1" />
      <ul onScroll={e => { const n = rowsReached(e.currentTarget, shown.length); setReached(r => Math.max(r, n)); }} className="max-h-72 overflow-y-auto border border-gray-200 rounded-lg divide-y divide-gray-100 bg-white">
        {shown.length === 0 && <li className="p-3 text-sm text-gray-500">{t('No documents match.')}</li>}
        {shown.map(d => (
          <li key={d.id} className="flex items-stretch hover:bg-gray-50">
            <label className="flex min-w-0 flex-1 items-start gap-3 py-2 pl-3 cursor-pointer">
              <input type="checkbox" checked={picked.has(d.id)} onChange={() => toggle(d.id)} className="mt-1" />
              <span className="min-w-0 flex-1">
                <span className="block text-sm text-gray-900 truncate">{documentTitle({ ...d, title: titleOf(d) }, t)}</span>
                <span className="block text-xs text-gray-500 truncate">{documentByline(d, t, format.date)}</span>
                {failed === d.id && <span role="alert" className="block text-xs text-red-700">{t('Could not open this document.')}</span>}
              </span>
            </label>
            <button type="button" onClick={() => void look(d)} aria-label={t('View {title}', { title: documentTitle({ ...d, title: titleOf(d) }, t) })} className="shrink-0 px-4 text-sm text-brand-600 hover:underline">{t('View')}</button>
          </li>
        ))}
      </ul>
      {looking && (
        <PagePreview
          pages={looking.pages} index={looking.index} onIndex={index => setLooking(l => l && { ...l, index })} onClose={() => setLooking(null)}
          caption={() => [documentTitle({ ...looking.doc, title: titleOf(looking.doc) }, t), looking.doc.doc_date && format.date(looking.doc.doc_date)].filter(Boolean).join(' · ')}
          extras={() => (
            <label className="flex items-center justify-center gap-2 py-2 text-sm cursor-pointer">
              <input type="checkbox" checked={picked.has(looking.doc.id)} onChange={() => toggle(looking.doc.id)} />
              {t('Share this document')}
            </label>
          )}
        />
      )}
    </div>
  );
}

/**
 * Whether a link in a language is ready to send: being translated (so many of so many), ready, or ready except the documents that could not be
 * translated, whose reader sees the original, with "Try again" (T-66). The link just made says it in full; the others only while it matters.
 */
export function LinkReadiness({ link, open, onRetry }: { link: Pick<ShareLink, 'language' | 'preparing' | 'untranslated'>; open: boolean; onRetry: () => void }) {
  const { t, tn, lang } = useI18n();
  const size = open ? 'text-sm mt-2' : 'text-xs mt-1';
  if (link.preparing) return <p role="status" className={`${size} text-amber-800`}>{t('Being translated into {language}, {done} of {n}. You can send it now: the rest appears as it is translated.', { language: languageName(link.language, lang), done: link.preparing.done, n: link.preparing.total })}</p>;
  if (link.untranslated) return (
    <p role="status" className={`${size} text-amber-800`}>
      {tn(link.untranslated, 'Ready, except {n} document that could not be translated; its reader will see the original.', 'Ready, except {n} documents that could not be translated; their reader will see the originals.')}{' '}
      <button type="button" onClick={onRetry} className="underline">{t('Try again')}</button>
    </p>
  );
  return open ? <p role="status" className="text-sm text-gray-800 mt-2">{t('Ready to send.')}</p> : null;
}

/** Whether the open Share page asks again who is waiting: while a live link needs approval, someone may be asking right now (T-61). */
export const asksAgain = (links: Array<Pick<ShareLink, 'require_approval' | 'revoked' | 'expires_at'>>, now = new Date()): boolean =>
  links.some(l => l.require_approval && !l.revoked && new Date(l.expires_at) >= now);

/** How often it asks, while the page is in front. */
export const ASK_AGAIN_MS = 5000;

/**
 * The Share page: whoever is waiting to be let in, above everything; the one filled button, "New link" (three steps, `NewShareLink.tsx`);
 * the links, each with its address at hand (`ShareLinkActions`), the one just made open at the top; the ended ones folded; and at the foot,
 * the documents as files and the emergency card (DESIGN-6 section 1).
 */
export default function ShareLinks() {
  const { t, tn } = useI18n();
  const terms = useTerms();
  const format = useFormat();
  const made = useLocation().state as MadeLink | null;
  const [links, setLinks] = useState<ShareLink[]>([]);
  const [loading, setLoading] = useState(true);
  const [requests, setRequests] = useState<ShareRequest[]>([]);
  const [ending, setEnding] = useState('');

  // While a link made in a language is being prepared, the list is asked again, so "Being prepared" goes when it is ready.
  const anyPreparing = links.some(l => l.preparing);
  useEffect(() => {
    if (!anyPreparing) return;
    const timer = window.setInterval(() => { api.share.list().then(setLinks).catch(() => undefined); }, 4000);
    return () => window.clearInterval(timer);
  }, [anyPreparing]);

  useEffect(() => {
    api.share.list().then(setLinks).finally(() => setLoading(false));
    api.share.requests().then(setRequests).catch(() => {});
  }, []);
  // A link made or revoked from the chat.
  useOnDataChanged(() => { void api.share.list().then(setLinks).catch(() => undefined); });

  // Someone asking to open a link is shown the moment they ask: the page asks again while it is in front, and when it comes back to it.
  const asking = asksAgain(links);
  useEffect(() => {
    if (!asking) return;
    const look = () => { if (document.visibilityState === 'visible') api.share.requests().then(setRequests).catch(() => undefined); };
    const timer = window.setInterval(look, ASK_AGAIN_MS);
    document.addEventListener('visibilitychange', look);
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', look); };
  }, [asking]);

  const [failed, setFailed] = useState('');
  const revoke = async (id: string) => {
    setFailed('');
    try { await api.share.revoke(id); } catch { setFailed(id); return; }
    setEnding('');
    setLinks(prev => prev.map(l => l.id === id ? { ...l, revoked: true } : l));
  };

  const now = new Date();
  const live = links.filter(l => !l.revoked && new Date(l.expires_at) >= now);
  const ended = links.filter(l => l.revoked || new Date(l.expires_at) < now);
  const waiting = requests.filter(r => r.status === 'pending');

  return (
    <div className="max-w-2xl mx-auto">
      {/* Once there are links, theirs is the filled button (Send): this one is outlined, beside the title. */}
      <div className="mb-5 flex items-center justify-between gap-4">
        <h1 className="font-display text-[1.75rem] leading-tight font-normal text-gray-900">{t('Share')}</h1>
        <Link to="/share-links/new" className={`shrink-0 rounded border px-4 py-2 text-sm font-medium ${!loading && live.length === 0 ? 'border-transparent bg-brand-600 text-white hover:bg-brand-700' : 'border-gray-300 text-gray-800 hover:bg-gray-50'}`}>{t('New link')}</Link>
      </div>

      {waiting.length > 0 && (
        <div className="mb-6 space-y-2" aria-live="polite">
          {waiting.map(r => (
            <ShareRequestCard key={r.id} request={r} onDecided={d => { setRequests(prev => prev.map(x => x.id === d.id ? d : x)); api.share.list().then(setLinks).catch(() => {}); }} />
          ))}
        </div>
      )}

      {!loading && live.length > 0 && (
        <section aria-label={t('Links')}>
          <ul className="space-y-2">
            {live.map(link => {
              const open = link.id === made?.made;
              return (
                <li key={link.id} className={`bg-white border rounded-lg p-4 ${open ? 'border-brand-500 border-l-4' : 'border-gray-200'}`}>
                  <p className="text-sm font-medium text-gray-900">{link.label ?? describeScope(link, t, tn, terms.tag)}</p>
                  <p className="text-xs text-gray-500 mt-0.5">
                    {t('until {date}', { date: format.date(link.expires_at) })}
                    {' · '}{link.view_count === 0 ? t('not opened yet') : tn(link.view_count, 'opened {n} time', 'opened {n} times')}
                    {link.language && <>{' · '}{languageName(link.language)}</>}
                    {link.require_approval && <>{' · '}{t('needs your approval')}</>}
                    {link.pending_requests > 0 && <>{' · '}{t('{n} waiting', { n: link.pending_requests })}</>}
                  </p>
                  <LinkReadiness link={link} open={open} onRetry={() => void api.share.prepare(link.id).then(() => api.share.list()).then(setLinks).catch(() => undefined)} />
                  <ShareLinkActions link={link} className="mt-3" />
                  {open && <p className="text-xs text-gray-500 mt-3">{link.require_approval
                    ? tn(made.count, 'Whoever has the address can ask to read this document until {date}, and reads it once you approve their browser.', 'Whoever has the address can ask to read these {n} documents until {date}, and reads them once you approve their browser.', { date: format.date(link.expires_at) })
                    : tn(made.count, 'Whoever has the address can read this document until {date}.', 'Whoever has the address can read these {n} documents until {date}.', { date: format.date(link.expires_at) })}</p>}
                  {open && made.mail === false && <p className="text-xs text-amber-700 mt-2">{t('No email is set up on this server, so requests are not emailed. They wait on this page.')}</p>}
                  <div className="mt-3 flex items-center gap-4 text-xs">
                    <Link to={`/share-links/${link.id}`} className="text-brand-600 hover:underline">{t('Manage')}</Link>
                    {ending === link.id ? (
                      <span className="flex items-center gap-3">
                        <span className="text-gray-700">{t('End this link? Whoever has it can no longer open it.')}</span>
                        <button type="button" onClick={() => void revoke(link.id)} className="text-red-600 hover:text-red-800 font-medium">{t('End it')}</button>
                        <button type="button" onClick={() => setEnding('')} className="text-gray-600">{t('Keep it')}</button>
                        {failed === link.id && <span className="text-red-600" role="alert">{t('Could not save')}</span>}
                      </span>
                    ) : <button type="button" onClick={() => setEnding(link.id)} className="text-red-500 hover:text-red-700">{t('End this link')}</button>}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {!loading && ended.length > 0 && (
        <details className="mt-6">
          <summary className="cursor-pointer text-sm text-gray-700">{t('Ended links ({n})', { n: ended.length })}</summary>
          <ul className="mt-2 space-y-1">
            {ended.map(link => (
              <li key={link.id} className="text-sm text-gray-500">
                <Link to={`/share-links/${link.id}`} className="hover:text-brand-700">{link.label ?? describeScope(link, t, tn, terms.tag)}</Link>
                {' · '}{link.revoked ? t('Revoked') : t('Expired')}{' · '}{tn(link.view_count, 'opened {n} time', 'opened {n} times')}
              </li>
            ))}
          </ul>
        </details>
      )}

      <div className="mt-10 flex flex-col gap-2 text-sm">
        <Link to="/share-links/new" state={{ files: true }} className="text-brand-600 hover:underline">{t('Download documents as files')}</Link>
        <Link to="/emergency" className="text-brand-600 hover:underline">{t('Your emergency card')}</Link>
      </div>
    </div>
  );
}
