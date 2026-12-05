import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type RegroupJobState, type UploadDocument, type UploadLayout } from '../api';
import { useOnDataChanged } from '../dataChanged';
import { useI18n } from '../i18n';
import { documentTitle } from '../titles';
import { previewOf, suggestionsOf, type Preview, type PreviewItem, type Suggestion } from '../regroup-preview';
import DeviceImg from './DeviceImg';

/**
 * "Sort automatically", for an upload that holds many documents mixed together. Spine compares the pages (words, reference numbers, dates, "page k of n",
 * embeddings), asks the model about each group of pages that look alike (`regroup/`), and suggests documents. The suggestion is drawn in place of the
 * document list, as the grouping would be, and nothing changes until the owner applies it. It asks the reading service, so only a button starts it.
 */
const POLL_MS = 2000;

export function useRegroup(uploadId: string) {
  const { t } = useI18n();
  const [job, setJob] = useState<RegroupJobState | null>(null);
  const [suggestions, setSuggestions] = useState<Suggestion[] | null>(null);
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const timer = useRef<number | null>(null);
  const stop = () => { if (timer.current !== null) { window.clearInterval(timer.current); timer.current = null; } };
  const follow = useCallback(() => {
    stop();
    timer.current = window.setInterval(async () => {
      try {
        const { job: now, plan, current } = await api.sourceFiles.regroupState(uploadId);
        if (now.status === 'idle') { stop(); setJob(null); return; }
        setJob(now);
        if (now.status === 'running') return;
        stop();
        if (now.status !== 'done' || !plan) return;
        if (current) setSuggestions(suggestionsOf(plan));
        else { setJob(null); setError(t('The pages were moved while they were compared, so the suggestions no longer fit. Sort again when you are done moving them.')); }
      } catch {
        stop();
        setJob({ status: 'failed', step: 'failed', progress: 0, started_at: new Date().toISOString() });
      }
    }, POLL_MS);
  }, [uploadId, t]);
  /** One running (the chat starts it too) is followed, and what one found is shown until it is applied, cancelled, or the pages have moved. */
  const look = useCallback(async (): Promise<'running' | 'shown' | 'none'> => {
    try {
      const { job: now, plan, current } = await api.sourceFiles.regroupState(uploadId);
      if (now.status === 'running') {
        setError(''); setSuggestions(null); setJob(now);
        if (timer.current === null) follow();
        return 'running';
      }
      if (plan && current && plan.groups.length > 0) {
        // What the owner has ticked in the ones on show stays.
        setSuggestions(prev => (prev && prev.length > 0 ? prev : suggestionsOf(plan)));
        return 'shown';
      }
      setSuggestions(prev => (prev && prev.length > 0 ? null : prev));
    } catch { /* looked at again on the next change */ }
    return 'none';
  }, [uploadId, follow]);
  useEffect(() => { void look(); return stop; }, [look]);
  useOnDataChanged(() => void look());

  const start = async (fallback: string) => {
    setError(''); setSuggestions(null);
    try { setJob(await api.sourceFiles.regroupAnalyze(uploadId)); follow(); } catch (err) { setError(err instanceof Error ? err.message : fallback); }
  };
  const clear = () => { setSuggestions(null); setJob(null); setError(''); };
  const close = () => { clear(); void api.sourceFiles.regroupDismiss(uploadId).catch(() => undefined); };
  const apply = async (groups: string[][], fallback: string): Promise<string[] | null> => {
    setWorking(true); setError('');
    try { const made = await api.sourceFiles.regroupApply(uploadId, groups); clear(); return made.touched; } catch (err) { setError(err instanceof Error ? err.message : fallback); return null; } finally { setWorking(false); }
  };
  return { job, suggestions, setSuggestions, error, working, start, close, apply, look, running: job?.status === 'running' };
}
export type Regroup = ReturnType<typeof useRegroup>;

/**
 * "Sort automatically", a quiet action beside "Delete this upload", on every upload of several documents: a person who knows the scan was mixed
 * can run it. No line suggests it: a look at the pages with no model said "mixed" of the review's sixty pages grouped rightly (removed since).
 */
export function SortButton({ regroup, locked }: { regroup: Regroup; locked: boolean }) {
  const { t } = useI18n();
  if (regroup.running || (regroup.suggestions && regroup.suggestions.length > 0)) return null;
  return (
    <button type="button" onClick={() => {
      void regroup.start(t('The search for groups did not finish. Try again in a moment.'));
      // The button is at the foot of the page and what it says is above the documents: that is brought into view.
      window.setTimeout(() => document.getElementById('regroup-status')?.scrollIntoView({ block: 'center', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }), 150);
    }} disabled={locked}
      title={t('Spine compares the pages and asks the reading service which belong together, then shows you the documents it would make. Nothing changes until you apply it.')}
      className="text-sm text-brand-700 hover:underline disabled:opacity-50">
      {t('Sort automatically')}
    </button>
  );
}

/** Above the documents, while sorting runs or once it found nothing: how far it is, or what it found. Nothing otherwise. */
export function RegroupToolbar({ regroup, pages }: { regroup: Regroup; pages: number }) {
  const { t } = useI18n();
  const { job, suggestions, error, running } = regroup;
  if (suggestions && suggestions.length > 0) return null;
  if (!running && !error && job?.status !== 'failed' && !(job?.status === 'done' && suggestions?.length === 0)) return null;
  return (
    <div id="regroup-status" className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm scroll-mt-24">
      {running && (
        <span role="status" className="inline-flex items-center gap-2 text-brand-700">
          <span aria-hidden="true" className="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-brand-500 border-t-transparent motion-reduce:animate-none" />
          {t('Comparing {n} pages. This can take a few minutes.', { n: pages })} {job?.progress ? `${job.progress}%` : ''}
        </span>
      )}
      {job?.status === 'done' && suggestions?.length === 0 && (
        <span role="status" className="text-gray-600">{t('Nothing to change: the pages are already grouped as they belong.')} <button type="button" onClick={regroup.close} className="underline">{t('OK')}</button></span>
      )}
      {job?.status === 'failed' && <span role="alert" className="text-red-600">{t('The search for groups did not finish. Try again in a moment.')}</span>}
      {error && <span role="alert" className="text-red-600">{error}</span>}
    </div>
  );
}

const thumb = 'h-auto w-16 sm:w-20 rounded border border-gray-200 bg-gray-50';

function Pages({ pages, onRemove, small }: { pages: UploadLayout['pages']; onRemove?: (id: string) => void; small?: boolean }) {
  const { t } = useI18n();
  return (
    <div className="flex flex-wrap gap-2">
      {pages.map(p => (
        <figure key={p.id} className="relative m-0">
          <DeviceImg src={`/api/pages/${p.id}/image?r=${p.rotation}`} alt={t('Page {n}', { n: p.page_number })} width={p.image_width} height={p.image_height} className={small ? 'h-auto w-10 rounded border border-gray-200 bg-gray-50' : thumb} />
          <figcaption className="text-center text-[11px] text-gray-500">{p.page_number}</figcaption>
          {onRemove && (
            <button type="button" aria-label={t('Leave page {n} where it is', { n: p.page_number })} title={t('Leave page {n} where it is', { n: p.page_number })} onClick={() => onRemove(p.id)}
              className="absolute right-0.5 top-0.5 rounded bg-white/90 px-1 text-xs leading-4 text-gray-500 shadow hover:text-red-600">×</button>
          )}
        </figure>
      ))}
    </div>
  );
}

function Sureness({ s }: { s: Suggestion }) {
  const { t } = useI18n();
  return s.status === 'validated'
    ? <span className="rounded bg-brand-100 px-1.5 text-xs text-brand-800">{t('likely')}</span>
    : s.status === 'uncertain'
      ? <span className="rounded bg-amber-100 px-1.5 text-xs text-amber-800">{t('unsure')}</span>
      : <span className="rounded bg-gray-100 px-1.5 text-xs text-gray-700">{t('not checked by the model')}</span>;
}

/** The suggestion, drawn as the document list would be after it: new documents, documents that lose pages, documents left as they are. */
export function RegroupPreview({ regroup, layout, onApplied }: { regroup: Regroup; layout: UploadLayout; onApplied: (touched: string[]) => void }) {
  const { t, tn } = useI18n();
  const [showing, setShowing] = useState<'suggested' | 'current'>('suggested');
  const suggestions = regroup.suggestions ?? [];
  const preview: Preview = previewOf(layout, suggestions);
  const title = (d: UploadDocument) => (d.needs_reading && !d.title && d.title_guess ? d.title_guess : documentTitle(d, t));
  const edit = (key: string, change: (s: Suggestion) => Suggestion) => regroup.setSuggestions(prev => (prev ?? []).map(s => (s.key === key ? change(s) : s)));
  // A new document is named after the document its first page is in now (its first line, until it is read), or by its pages.
  const nameOf = (item: Extract<PreviewItem, { kind: 'new' }>) => {
    const first = item.pages[0];
    const holder = first && layout.documents.find(d => first.page_number >= d.page_start && first.page_number <= d.page_end);
    return holder ? title(holder) : t('A document of pages {pages}', { pages: item.pages.map(p => p.page_number).join(', ') });
  };
  const changes = preview.groups.length;
  const apply = async () => {
    const touched = await regroup.apply(preview.groups, t('Could not make this change.'));
    if (touched) onApplied(touched);
  };
  const current = layout.documents.map(doc => ({ kind: 'unchanged', doc, pages: layout.pages.filter(p => p.page_number >= doc.page_start && p.page_number <= doc.page_end) }) as PreviewItem);

  return (
    <section id="suggestions" aria-labelledby="suggestion" className="mb-6 scroll-mt-20">
      <div className="sticky top-0 z-10 mb-4 rounded-lg border border-brand-300 bg-brand-50 p-3 text-sm shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p id="suggestion" className="font-medium text-brand-900" role="status">
            {changes === 0
              ? t('Nothing included: tick a suggested document to apply it.')
              : tn(changes, '{n} new document: {before} documents become {after}.', '{n} new documents: {before} documents become {after}.', { before: preview.before, after: preview.after })}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <div role="radiogroup" aria-label={t('Show')} className="inline-flex overflow-hidden rounded-lg border border-brand-200 text-xs">
              {(['suggested', 'current'] as const).map(v => (
                <button key={v} type="button" role="radio" aria-checked={showing === v} onClick={() => setShowing(v)}
                  className={`px-2.5 py-1 ${showing === v ? 'bg-brand-600 text-white' : 'bg-white text-brand-700 hover:bg-brand-100'}`}>
                  {v === 'suggested' ? t('Suggested') : t('As it is now')}
                </button>
              ))}
            </div>
            <button type="button" disabled={regroup.working || changes === 0} onClick={() => void apply()} className="rounded-lg bg-brand-600 px-3 py-1.5 text-white hover:bg-brand-700 disabled:opacity-50">
              {regroup.working ? t('Working…') : t('Apply the changes')}
            </button>
            <button type="button" disabled={regroup.working} onClick={regroup.close} className="rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-gray-700 hover:bg-gray-50">{t('Cancel')}</button>
          </div>
        </div>
        <p className="mt-1 text-xs text-brand-800">{t('Spine compared the pages and asked the reading service which belong together. Untick a document, or press × on a page to leave it where it is. Nothing changes until you apply.')}</p>
        {regroup.error && <p className="mt-1 text-red-600" role="alert">{regroup.error}</p>}
      </div>

      <ol className="space-y-3">
        {/* The suggestion lists what changes; what stays is one line under it, not a card for each document. */}
        {(showing === 'suggested' ? preview.items.filter(item => item.kind !== 'unchanged') : current).map(item => (
          <li key={item.kind === 'new' ? item.suggestion.key : item.doc.id}>
            {item.kind === 'new' ? (
              <div className="rounded-lg border-2 border-brand-300 bg-white p-3">
                <div className="mb-2 flex flex-wrap items-center gap-2 text-sm">
                  <span className="rounded bg-brand-600 px-1.5 text-xs font-medium text-white">{t('New')}</span>
                  <span className="font-medium text-gray-900">{item.suggestion.title ?? nameOf(item)}</span>
                  <Sureness s={item.suggestion} />
                  <label className="ml-auto inline-flex items-center gap-1.5 text-xs text-gray-700">
                    <input type="checkbox" checked disabled={regroup.working} onChange={() => edit(item.suggestion.key, s => ({ ...s, on: false }))} />
                    {t('Include')}
                  </label>
                </div>
                <Pages pages={item.pages} onRemove={regroup.working ? undefined : id => edit(item.suggestion.key, s => ({ ...s, pages: s.pages.filter(p => p !== id) }))} />
                <p className="mt-2 text-xs text-gray-500">
                  {tn(item.from.length, 'Its pages are now in one document.', 'Its pages are now in {n} separate documents.')}
                  {item.suggestion.reason && <> {item.suggestion.reason}</>}
                </p>
              </div>
            ) : item.kind === 'changed' ? (
              <div className="rounded-lg border border-gray-200 bg-white p-3">
                <div className="mb-2 flex flex-wrap items-center gap-2 text-sm">
                  <span className="rounded bg-amber-100 px-1.5 text-xs text-amber-900">{t('Changed')}</span>
                  <span className="font-medium text-gray-900">{title(item.doc)}</span>
                  <span className="text-xs text-gray-500">{tn(item.lost.length, 'gives page {pages} to a new document', 'gives pages {pages} to new documents', { pages: item.lost.map(p => p.page_number).join(', ') })}</span>
                </div>
                <Pages pages={item.pages} />
              </div>
            ) : (
              <div className={`flex flex-wrap items-center gap-3 rounded-lg border border-gray-200 px-3 py-2 ${showing === 'suggested' ? 'bg-gray-50 text-gray-500' : 'bg-white'}`}>
                <Pages pages={item.pages} small />
                <span className="text-sm">{title(item.doc)}</span>
              </div>
            )}
          </li>
        ))}
      </ol>
      {showing === 'suggested' && preview.items.some(item => item.kind === 'unchanged') && (
        <p className="mt-3 text-sm text-gray-600">{tn(preview.items.filter(item => item.kind === 'unchanged').length, '{n} document stays as it is.', '{n} documents stay as they are.')}</p>
      )}

      {showing === 'suggested' && preview.left.length > 0 && (
        <div className="mt-5">
          <h3 className="mb-2 text-sm font-medium text-gray-700">{tn(preview.left.length, '{n} suggestion left out', '{n} suggestions left out')}</h3>
          <ul className="space-y-2">
            {preview.left.map(s => {
              const pages = s.pages.map(id => layout.pages.find(p => p.id === id)).filter((p): p is UploadLayout['pages'][number] => !!p);
              return (
                <li key={s.key} className="flex flex-wrap items-center gap-3 rounded-lg border border-dashed border-gray-300 px-3 py-2 text-sm text-gray-600">
                  <Pages pages={pages} small />
                  <span>{s.title ?? t('A document of pages {pages}', { pages: pages.map(p => p.page_number).join(', ') })}</span>
                  <Sureness s={s} />
                  {pages.length > 0 && (
                    <button type="button" disabled={regroup.working} onClick={() => edit(s.key, x => ({ ...x, on: true }))} className="ml-auto rounded-lg border border-brand-200 px-2.5 py-0.5 text-xs text-brand-700 hover:bg-brand-50">{t('Include')}</button>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </section>
  );
}
