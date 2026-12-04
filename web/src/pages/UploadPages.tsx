import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Combobox } from '../components/Combobox';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { api, type UploadDocument, type UploadLayout } from '../api';
import { couldNotBeRead, readingOutcome, UNREAD_REASON, unreadReason } from '../processing';
import { useOnDataChanged } from '../dataChanged';
import SpineLog from '../components/SpineLog';
import PagePreview from '../components/PagePreview';
import { sourceLabel } from '../components/pageSource';
import { documentByline, documentTitle, pageRange } from '../titles';
import DeleteUpload from '../components/DeleteUpload';
import ModelWaitNote, { MorePages } from '../components/ModelWaitNote';
import { useHelpOffer } from '../components/ChatProvider';
import { useFormat } from '../format';
import { assistantInPlan, useBilling } from '../billing';
import { readingEstimate } from '../reading-estimate';
import { useI18n } from '../i18n';
import DeviceImg from '../components/DeviceImg';
import { placeOn, useDragScroll } from '../drag-scroll';
import { RegroupPreview, RegroupToolbar, SortButton, useRegroup } from '../components/AutoRegroup';

/**
 * One upload's pages, grouped into the documents they were read as, for fixing the
 * grouping by hand. Between two pages of a document: split it there. Between two
 * documents: join them. Each change reads the documents it touched again (text only, as
 * at upload) and sends them back to review: not at each change but once, when the owner presses “Read them again”,
 * so a run of splits and joins costs one reading. The pages' own text is never read again.
 *
 * Page images are the full-size scans, loaded lazily as they scroll into view.
 */
/**
 * Whether the page offers the controls that regroup (join, split, move, hide, turn, sort): while the grouping is asked about, once the person
 * asked to change it, or while changed documents wait to be read again; never while the documents are being read, which the change would undo.
 */
export function regroupsNow(state: { unconfirmed: boolean; changing: boolean; changed: number; reading?: string }): boolean {
  return (state.unconfirmed || state.changing || state.changed > 0) && state.reading !== 'running';
}

export default function UploadPages() {
  const { t, tn, tx } = useI18n();
  const billing = useBilling();
  const format = useFormat();
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [layout, setLayout] = useState<UploadLayout | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState<React.ReactNode>('');
  // Which page is open in the big preview, by its position in the upload.
  const [preview, setPreview] = useState<number | null>(null);
  // Documents changed by a split or join and not yet read again. Kept for the tab, so a reload does not forget them.
  const pendingKey = `spine.regroup.${id}`;
  const [pending, setPending] = useState<string[]>(() => {
    try { return JSON.parse(sessionStorage.getItem(pendingKey) ?? '[]') as string[]; } catch { return []; }
  });
  // Before the grouping is confirmed nothing is read, so there is no “Read them again” to press: the server marks the documents it changes.
  const unconfirmed = layout?.grouping_confirmed === false;
  // While the grouping waits, the assistant offers to say what this page is, where to look first and whether anything is mixed up: where the plan has the assistant.
  useHelpOffer(unconfirmed && assistantInPlan(billing) && layout ? layout.id : null);
  const track = (update: (prev: string[]) => string[]) => { if (!unconfirmed) setPending(update); };
  useEffect(() => {
    try { sessionStorage.setItem(pendingKey, JSON.stringify(pending)); } catch { /* the list still works without it */ }
  }, [pendingKey, pending]);
  // A change that would replace what the owner already reviewed waits here for a yes.
  const [confirm, setConfirm] = useState<{ verb: string; button: string; run: () => void; titles: string[] } | null>(null);
  // Dragging a page: which one, and which place it is over.
  const [dragging, setDragging] = useState<string | null>(null);
  useDragScroll(dragging !== null);
  // After the grouping is confirmed the page only shows it; "Change the grouping" brings the controls back.
  const [changing, setChanging] = useState(false);
  // "Sort automatically": while its suggestion is open it is drawn in place of the documents, and nothing else can be changed.
  const sorting = useRegroup(id ?? '');
  // From the chat's "See them on the page": the suggestions are brought into view, or it is said why there are none.
  const location = useLocation();
  const asked = new URLSearchParams(location.search).has('suggestions');
  const look = sorting.look;
  useEffect(() => {
    if (!asked) return;
    navigate(location.pathname, { replace: true });
    void look().then(found => {
      if (found === 'none') setNotice(t('Those suggestions are no longer here: they were applied or cancelled, or the pages have been moved since. “Sort automatically” looks again.'));
      else window.setTimeout(() => document.getElementById(found === 'shown' ? 'suggestions' : 'regroup-status')?.scrollIntoView({ block: 'start' }), 150);
    });
  }, [asked]); // eslint-disable-line react-hooks/exhaustive-deps
  const [over, setOver] = useState<string | null>(null);
  // From a card of the chat: the document it changed is brought into view and marked for a moment.
  const target = new URLSearchParams(location.search).get('document');
  const [pointed, setPointed] = useState<string | null>(null);
  useEffect(() => {
    if (!target || !layout) return;
    navigate(location.pathname, { replace: true });
    setPointed(target);
    window.setTimeout(() => document.getElementById(`document-${target}`)?.scrollIntoView({ block: 'center' }), 200);
  }, [target, !layout]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!pointed) return;
    const timer = window.setTimeout(() => setPointed(null), 5000);
    return () => window.clearTimeout(timer);
  }, [pointed]);

  const load = useCallback(() => {
    if (!id) return;
    api.sourceFiles.get(id).then(next => {
      setLayout(next);
      // A document that a join absorbed, or that was deleted, is no longer waiting for anything, and neither
      // is one whose every page is now hidden: there is nothing left to read.
      const present = new Set(next.documents.filter(d => !d.hidden).map(d => d.id));
      setPending(prev => (prev.every(docId => present.has(docId)) ? prev : prev.filter(docId => present.has(docId))));
    }).catch(() => setError(t('Upload not found')));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  useEffect(load, [load]);
  // A change made from the chat (a page moved, documents combined, a grouping confirmed): read the layout again.
  useOnDataChanged(load);

  /** Splits or joins. If a document that was reviewed is affected, ask first: it is read again, which replaces its details. */
  const ask = (label: string, docId: string, body: Parameters<typeof api.documents.boundary>[1], affected: UploadDocument[]) => {
    const reviewed = affected.filter(d => d.reviewed);
    if (reviewed.length === 0) { regroup(label, docId, body); return; }
    setNotice('');
    setConfirm({ verb: label === 'Joining' ? t('Joining') : t('Splitting'), button: label === 'Joining' ? t('Join anyway') : t('Split anyway'), run: () => regroup(label, docId, body), titles: reviewed.map(d => documentTitle(d, t)) });
  };

  type MoveBody = Parameters<typeof api.sourceFiles.movePage>[1];

  /** Dropping a page. Moving it sends the documents it leaves and joins back to review, so a reviewed one is asked about first. */
  const dropPage = (target: MoveBody, chosen?: string) => {
    const pageId = chosen ?? dragging;
    setDragging(null);
    setOver(null);
    // Let go where it was.
    if (!pageId || !layout || ('before_page_id' in target && target.before_page_id === pageId)) return;
    const page = layout.pages.find(p => p.id === pageId);
    const origin = layout.documents.find(d => page && page.page_number >= d.page_start && page.page_number <= d.page_end);
    const destination = 'document_id' in target ? layout.documents.find(d => d.id === target.document_id) : undefined;
    const reviewed = [...new Set([origin, destination])].filter((d): d is UploadDocument => !!d && !!d.reviewed);
    if (reviewed.length === 0) { movePage(pageId, target); return; }
    setNotice('');
    setConfirm({ verb: t('Moving this page'), button: t('Move anyway'), run: () => movePage(pageId, target), titles: reviewed.map(d => documentTitle(d, t)) });
  };

  const movePage = async (pageId: string, target: MoveBody) => {
    setConfirm(null);
    setBusy(t('Moving the page'));
    setNotice('');
    try {
      const result = await api.sourceFiles.movePage(pageId, target);
      if (!result.moved) {
        setNotice(t('The page is already there.'));
      } else {
        track(prev => [...new Set([...prev, ...result.touched])].filter(docId => !result.deleted.includes(docId)));
        setNotice(
          result.deleted.length > 0
            ? (unconfirmed ? t('Page moved. Its document had no other pages, so it was folded into where the page went. Keep going, then confirm the grouping when it is right.') : t('Page moved. Its document had no other pages, so it was folded into where the page went. Press “Read them again” to read the changed documents.'))
            : (unconfirmed ? t('Saved. Keep grouping, then confirm the grouping when it is right.') : t('Page moved. Keep going, then press “Read them again” to read the changed documents.')),
        );
      }
    } catch (err) {
      setNotice(err instanceof Error ? err.message : t('Could not move the page'));
    } finally {
      setBusy('');
      load();
    }
  };

  const regroup = async (label: string, docId: string, body: Parameters<typeof api.documents.boundary>[1]) => {
    setConfirm(null);
    setBusy(label === 'Joining' ? t('Joining') : t('Splitting'));
    setNotice('');
    try {
      const result = (await api.documents.boundary(docId, { ...body, defer: true })) as { split_into?: string[]; merged?: string };
      const touched = result.split_into ?? (result.merged ? [result.merged] : []);
      const absorbed = body.action === 'merge' ? body.with_document_id : null;
      track(prev => [...new Set([...prev, ...touched])].filter(docId => docId !== absorbed));
      setNotice(unconfirmed ? t('Saved. Keep grouping, then confirm the grouping when it is right.') : t('Saved. Keep grouping, then press “Read them again” to read the changed documents.'));
    } catch (err) {
      setNotice(err instanceof Error ? err.message : t('Could not change the grouping'));
    } finally {
      setBusy('');
      load();
    }
  };

  /** Set a page aside, or bring it back. Either way the documents that hold it need reading again. */
  const setHidden = async (pageId: string, hidden: boolean) => {
    setNotice('');
    try {
      const result = await api.sourceFiles.setPageHidden(pageId, hidden);
      track(prev => [...new Set([...prev, ...result.document_ids])]);
      setNotice(unconfirmed ? t('Saved. Keep grouping, then confirm the grouping when it is right.') : hidden ? t('Page set aside. Press “Read them again” to read the document again without it.') : t('Page brought back. Press “Read them again” to read the document again with it.'));
    } catch (err) {
      setNotice(err instanceof Error ? err.message : t('Could not change the page'));
    } finally {
      load();
    }
  };

  /** Turn a page a quarter clockwise or anticlockwise, for a scan fed in sideways. Nothing is read again; the next reading sees it upright. */
  const [turning, setTurning] = useState(false);
  const turnPage = async (pageId: string, degrees: 90 | 270) => {
    setNotice('');
    setTurning(true);
    try {
      await api.sourceFiles.rotatePage(pageId, degrees);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : t('Could not turn the page'));
    } finally {
      setTurning(false);
      load();
    }
  };

  /** Set a whole document aside, however many pages it has, or bring all of them back. */
  const setDocumentHidden = async (doc: UploadDocument, hidden: boolean) => {
    setBusy(hidden ? t('Hiding the document') : t('Showing the pages'));
    setNotice('');
    try {
      await api.documents.setHidden(doc.id, hidden);
      // Hidden, there is nothing left to read. Shown again, its pages may differ from what its details were read from.
      track(prev => hidden ? prev.filter(docId => docId !== doc.id) : [...new Set([...prev, doc.id])]);
      setNotice(hidden
        ? t('Document hidden. It is left out of the timeline, search and shares. Use Show all pages to bring it back.')
        : unconfirmed ? t('Saved. Keep grouping, then confirm the grouping when it is right.') : t('Pages shown. Press “Read them again” to read the document again with them.'));
    } catch (err) {
      setNotice(err instanceof Error ? err.message : t('Could not change the document'));
    } finally {
      setBusy('');
      load();
    }
  };

  /** Where a dragged page can land. It lights up while a page is over it and takes the drop. Inner places win over outer ones. */
  type Place = { key: string; target: MoveBody };
  // The place marked on the screen: where the page goes if it is let go between two places.
  const aim = useRef<Place | null>(null);
  /** A place a dragged page can be dropped on; `pick` says which, or null for one that leaves the page where it is. */
  const zoneAt = (pick: (e: React.DragEvent) => Place | null) => ({
    onDragOver: (e: React.DragEvent) => {
      if (!dragging) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = 'move';
      aim.current = pick(e);
      const key = aim.current?.key ?? null;
      if (over !== key) setOver(key);
    },
    onDrop: (e: React.DragEvent) => {
      if (!dragging) return;
      e.preventDefault();
      e.stopPropagation();
      const place = pick(e);
      aim.current = null;
      if (place) dropPage(place.target); else { setDragging(null); setOver(null); }
    },
  });
  const zone = (key: string, target: MoveBody) => zoneAt(() => ({ key, target }));
  const atEnd = (doc: UploadDocument): Place => ({ key: `end:${doc.id}`, target: { document_id: doc.id, before_page_id: null } });
  const onPage = (doc: UploadDocument, pages: string[], i: number) => zoneAt(e => {
    const box = e.currentTarget.getBoundingClientRect();
    const before = placeOn(pages, i, dragging!, e.clientX > box.left + box.width / 2);
    return before === null ? { ...atEnd(doc), key: `last:${doc.id}` } : { key: `${doc.id}:${before}`, target: { document_id: doc.id, before_page_id: before } };
  });
  // The places that appear when a drag starts move the page under the finger: the screen moves with it.
  const lifted = useRef<{ figure: HTMLElement; top: number } | null>(null);
  useLayoutEffect(() => {
    const held = lifted.current;
    if (dragging && held) window.scrollBy({ top: held.figure.getBoundingClientRect().top - held.top, behavior: 'instant' });
    lifted.current = null;
  }, [dragging]);

  // After "Grouping is right" the documents are read, which takes a while; the screen asks again until it is over.
  const reading = layout?.reading ?? null;
  const started = useRef(false);
  useEffect(() => {
    // Waiting for the reading service is longer: asked less often, so the screen still changes when the documents are read.
    if (reading?.status !== 'running' && reading?.status !== 'waiting') return;
    const timer = window.setTimeout(load, reading.status === 'waiting' ? 30_000 : 2500);
    return () => window.clearTimeout(timer);
  }, [reading?.status, reading?.read, layout, load]);
  useEffect(() => {
    if (started.current && reading?.status === 'done' && layout?.grouping_confirmed) {
      started.current = false;
      const review = <Link to="/review" className="text-brand-600 hover:underline">{t('Review')}</Link>;
      // The sentence says what happened: a document that could not be read is not in the timeline, and says so on its card below.
      const outcome = readingOutcome(layout.documents);
      setNotice(outcome === 'read'
        ? <>{tx('Grouping confirmed. The documents were read and are in your timeline and waiting in {review}.', { review })}</>
        : outcome === 'partly'
        ? <>{tx('Grouping confirmed. The documents that were read are in your timeline and waiting in {review}. Those that could not be read say so below.', { review })}</>
        : t('Grouping confirmed, but none of the documents could be read. Each says so below.'));
    }
  }, [reading?.status, layout, tx, t]);

  const confirmGrouping = async () => {
    if (!id) return;
    setBusy(t('Confirming the grouping'));
    setNotice('');
    setChanging(false);
    try {
      const result = await api.sourceFiles.confirmGrouping(id);
      if (result.reading) {
        // The decision is recorded; the documents are read in the background and appear in the timeline as each is read.
        started.current = true;
        setNotice(t('Grouping confirmed. The documents appear in your timeline as they are read.'));
      } else {
        setNotice(<>{tx('Grouping confirmed. The documents are in your timeline and waiting in {review}.', { review: <Link to="/review" className="text-brand-600 hover:underline">{t('Review')}</Link> })}</>);
      }
    } catch (err) {
      setNotice(err instanceof Error ? err.message : t('Could not confirm the grouping'));
    } finally {
      setBusy('');
      load();
    }
  };

  // The documents of this upload that could not be read are read again, in the background; the page follows it as after a confirmation.
  const readAgain = async () => {
    if (!id) return;
    try { await api.sourceFiles.readAgain(id); } catch { /* being read already: the page shows it */ }
    load();
  };

  const finish = async () => {
    if (!id || pending.length === 0) return;
    setBusy(t('Reading the changed documents'));
    setNotice('');
    setChanging(false);
    try {
      const { results } = await api.sourceFiles.extract(id, pending);
      const failed = results.filter(r => r.reread === 'failed').map(r => r.id);
      // A document with every page hidden has nothing to read: it is not waiting for anything.
      const skipped = results.filter(r => r.reread === 'skipped').length;
      // One the reading service could not be asked about is read by itself later; the note on this screen says when.
      const waiting = results.filter(r => r.reread === 'waiting').length;
      const read = results.length - failed.length - skipped - waiting;
      setPending(failed);
      const hidden = <>{skipped > 0 && <> {tn(skipped, '{n} document has every page hidden, so nothing was read for it.', '{n} documents have every page hidden, so nothing was read for them.')}</>}{waiting > 0 && <> {tn(waiting, '{n} document waits for the reading service and is read by itself later.', '{n} documents wait for the reading service and are read by themselves later.')}</>}</>;
      setNotice(
        failed.length === 0
          ? <>{t('Done.')}{read > 0 && (layout?.grouping_confirmed === false
              ? <> {t('The changed documents were read again. Confirm the grouping when it is right.')}</>
              : <> {tx('The changed documents were read again and are waiting in {review}.', { review: <Link to="/review" className="text-brand-600 hover:underline">{t('Review')}</Link> })}</>)}{hidden}</>
          : <>{tn(failed.length, '{read} read again; {n} could not be, so its details are from before. Press “Read them again” to try again.', '{read} read again; {n} could not be, so their details are from before. Press “Read them again” to try again.', { read })}{hidden}</>,
      );
    } catch (err) {
      setNotice(err instanceof Error ? err.message : t('Could not read the changed documents'));
    } finally {
      setBusy('');
      load();
    }
  };

  if (error) return <p className="text-red-500 text-sm">{error}</p>;
  if (!layout) return <p className="text-gray-500 text-sm">{t('Loading…')}</p>;
  // How many pages reading this uses of what is left (U-10): in the bar when more than is left, under "What this means" otherwise.
  const estimate = readingEstimate(billing, layout.pages.filter(p => !p.hidden).length);

  // A suggestion open, or something running: the documents wait.
  const previewing = !!sorting.suggestions && sorting.suggestions.length > 0 && reading?.status !== 'running';
  const blocked = !!busy || previewing;
  // The controls that regroup: while the grouping is asked about, or once the person asked to change it; never while its documents are being read.
  const editing = regroupsNow({ unconfirmed, changing, changed: pending.length, reading: reading?.status });

  const pagesOf = (doc: UploadDocument) =>
    layout.pages.filter(p => p.page_number >= doc.page_start && p.page_number <= doc.page_end);

  return (
        <div className="max-w-4xl mx-auto">
      <Link to="/upload" className="text-sm text-gray-500 hover:text-gray-700">← {t('Uploads')}</Link>
      <div className="mt-2 flex flex-wrap items-end justify-between gap-x-4 gap-y-1">
        <h1 className="font-display text-[1.75rem] leading-tight font-normal text-gray-900 break-words min-w-0">{unconfirmed && layout.original_filename ? layout.original_filename : t('Pages and grouping')}</h1>
        {!unconfirmed && !editing && reading?.status !== 'running' && layout.documents.length > 0 && (
          <button type="button" onClick={() => setChanging(true)} className="text-sm text-brand-700 hover:underline">{t('Change the grouping')}</button>
        )}
      </div>
      {!unconfirmed && (
        <p className="text-sm text-gray-500 mt-1 mb-4">
          {[layout.original_filename, t('Uploaded {date}', { date: format.date(layout.uploaded_at) }), tn(layout.pages.length, '{n} page', '{n} pages'), tn(layout.documents.length, '{n} document', '{n} documents')].filter(Boolean).join(' · ')}
        </p>
      )}
      {unconfirmed && <div className="mb-4" />}

      {/* One bar, the one thing to do next: confirm the grouping, read the changed documents again, or wait for the reading. */}
      {/* Reading this needs more pages than are left: said in the bar, where the button that starts the reading is, not folded under "What this means". */}
      {layout.status === 'done' && (unconfirmed || pending.length > 0 || reading?.status === 'running') && (
        <div className={`mb-4 rounded-lg border p-3 text-sm ${unconfirmed ? 'border-amber-300 bg-amber-50' : 'border-brand-200 bg-brand-50'}`}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className={unconfirmed ? 'text-amber-950' : 'text-brand-900'} role="status">
              {reading?.status === 'running'
                ? t('Reading the documents… {read} of {total}', { read: reading.read, total: reading.documents })
                : pending.length > 0
                  ? tn(pending.length, '{n} document changed. Read it again when you have finished grouping.', '{n} documents changed. Read them again when you have finished grouping.')
                  : tn(layout.documents.length, 'Spine cut these {pages} pages into {n} document. Look through them, then confirm.', 'Spine cut these {pages} pages into {n} documents. Look through them, then confirm.', { pages: layout.pages.length })}
              {unconfirmed && pending.length === 0 && reading?.status !== 'running' && estimate && estimate.short > 0 && (
                <span id="reading-estimate" className="block mt-1">
                  {tn(estimate.pages, 'Reading this takes about {n} page and you can add {left} now. The rest is kept and read when you have more pages.', 'Reading this takes about {n} pages and you can add {left} now. The rest is kept and read when you have more pages.', { left: estimate.left })}{' '}
                  <MorePages billing={billing} className="font-medium underline" />
                </span>
              )}
            </p>
            {reading?.status !== 'running' && (pending.length > 0
              ? <button type="button" disabled={blocked} onClick={finish} className="shrink-0 rounded-lg bg-brand-600 px-4 py-1.5 text-white hover:bg-brand-700 disabled:opacity-50">{t('Read them again')}</button>
              : <button type="button" onClick={confirmGrouping} disabled={blocked || layout.documents.length === 0} className="shrink-0 rounded-lg bg-brand-600 px-4 py-1.5 text-white hover:bg-brand-700 disabled:opacity-50">{estimate && estimate.short > 0 ? t('Grouping is right, read what fits') : t('Grouping is right')}</button>)}
          </div>
          {reading?.status === 'failed' && <p className="mt-1 text-red-600" role="alert">{t('The documents could not be read. Press “Grouping is right” to try again.')}</p>}
          {sorting.suggestions && sorting.suggestions.length > 0 && <p className="mt-1 text-xs text-gray-600">{t('Apply or cancel the suggestion below first.')}</p>}
        </div>
      )}

      {confirm && (
        <div role="alertdialog" aria-label={t('Replace reviewed details?')} className="mb-4 bg-amber-50 border border-amber-200 rounded-lg p-4 text-sm">
          <p className="text-amber-900">
            {tx('{verb} sends the changed documents back to Review, and reading them again when you press “Read them again” {replaces} in {titles}.', {
              verb: confirm.verb,
              replaces: <strong>{t('replaces the details you reviewed and did not edit by hand')}</strong>,
              titles: confirm.titles.map((title, i) => <span key={i}>{i > 0 && ', '}“{title}”</span>),
            })}
          </p>
          <div className="flex gap-2 mt-3">
            <button type="button" onClick={confirm.run} className="bg-brand-600 text-white rounded px-3 py-1.5 text-sm hover:bg-brand-700">
              {confirm.button}
            </button>
            <button type="button" onClick={() => setConfirm(null)} className="px-3 py-1.5 rounded-lg text-sm text-gray-600 border border-gray-300 hover:bg-white">{t('Cancel')}</button>
          </div>
        </div>
      )}

      {reading?.status === 'waiting' && reading.waiting && <ModelWaitNote waiting={reading.waiting} className="mb-4" />}

      {layout.status === 'done' && layout.documents.length > 1 && (
        <RegroupToolbar regroup={sorting} pages={layout.pages.filter(p => !p.hidden).length} />
      )}

      <div aria-live="polite" className={`text-sm space-y-2 ${busy || notice ? 'mb-4' : ''}`}>
        {busy ? <span className="text-brand-700">{busy}…</span> : notice && <span className="text-gray-700">{notice}</span>}
      </div>

      {previewing ? (
        <RegroupPreview
          regroup={sorting} layout={layout}
          onApplied={touched => {
            // After a confirmed grouping the documents it touched are read again when the owner asks; before, the server has marked them already.
            track(prev => [...new Set([...prev, ...touched])]);
            setNotice(t('The pages were regrouped.'));
            load();
          }}
        />
      ) : layout.documents.length === 0 ? (
        <p className="text-gray-500 text-sm">{t('This upload produced no documents.')}</p>
      ) : (
        <div
          onDragOver={e => { if (dragging && aim.current) e.preventDefault(); }}
          onDrop={e => { if (dragging && aim.current) { e.preventDefault(); const { target: place } = aim.current; aim.current = null; dropPage(place); } }}
        >
        <SpineLog
          items={layout.documents.map((doc, index) => ({
            id: doc.id,
            state: doc.reviewed ? 'done' : 'unreviewed',
            children: (
              <>
              {/* Between two documents, one control: join this one to the one above. */}
              {editing && index > 0 && !dragging && (
                <div className="-mt-1 mb-2 flex items-center gap-3 text-xs text-gray-500">
                  <span className="h-px flex-1 bg-gray-200" aria-hidden="true" />
                  <button type="button" disabled={blocked}
                    onClick={() => ask('Joining', layout.documents[index - 1].id, { action: 'merge', with_document_id: doc.id }, [layout.documents[index - 1], doc])}
                    className="rounded-full border border-gray-300 bg-white px-3 py-1 text-gray-700 hover:border-brand-300 hover:text-brand-700 disabled:opacity-50">
                    {t('Join with the one above')}
                  </button>
                  <span className="h-px flex-1 bg-gray-200" aria-hidden="true" />
                </div>
              )}
              {dragging && (
                <div
                  {...zone(`new:${doc.id}`, { new_document: true, before_document_id: doc.id })}
                  className={`mb-2 rounded-lg border-2 border-dashed px-3 py-2 text-center text-xs transition-colors ${over === `new:${doc.id}` ? 'border-brand-400 bg-brand-50 text-brand-700' : 'border-gray-300 text-gray-500'}`}
                >
                  {t('Drop here to make it a document of its own')}
                </div>
              )}
              {/* Anywhere on another document's card is its end; on its own, the page stays where it is. */}
              <div id={`document-${doc.id}`} {...(editing ? zoneAt(() => (pagesOf(doc).some(p => p.id === dragging) ? null : atEnd(doc))) : {})} className={`rounded-lg border overflow-hidden transition-shadow ${pointed === doc.id ? 'ring-2 ring-brand-500' : ''} ${doc.hidden ? 'border-dashed border-gray-400 bg-gray-100' : 'border-gray-200 bg-white'}`}>
                {doc.hidden && (
                  <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 bg-gray-200 px-4 py-2.5 text-xs text-gray-700">
                    <p className="flex items-start gap-2 min-w-0">
                      <svg viewBox="0 0 24 24" className="h-4 w-4 mt-px shrink-0" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M3 3l18 18M10.6 10.6a2 2 0 002.8 2.8M9.9 5.1A9.8 9.8 0 0112 5c5 0 9 4 10 7a11 11 0 01-3 4.2M6.6 6.6A11 11 0 002 12c1 3 5 7 10 7a9.7 9.7 0 004.1-.9" />
                      </svg>
                      <span><strong className="font-semibold">{t('Hidden.')}</strong> {t('Every page is hidden, so this document is left out of the timeline, search and shares.')}</span>
                    </p>
                    <button
                      type="button" disabled={blocked} onClick={() => setDocumentHidden(doc, false)}
                      className="shrink-0 rounded-lg border border-gray-400 bg-white px-2.5 py-1 text-gray-800 hover:bg-gray-50 disabled:opacity-50"
                    >
                      {t('Show all pages')}
                    </button>
                  </div>
                )}
                <div className={`p-4 ${doc.hidden ? 'text-gray-500' : ''}`}>
                {/* On a phone the button sits under the line, on the left: the chat's button floats over the right edge. */}
                <div className="flex flex-col items-start gap-2 mb-3 sm:flex-row sm:flex-wrap sm:justify-between">
                  {/* Before it is read a document has no title: it is named by its place and its pages, not by a guess shown as if it were known. */}
                  <div className="min-w-0">
                    {doc.needs_reading
                      ? <p className={`text-sm font-medium ${doc.hidden ? 'text-gray-600' : 'text-gray-900'}`}>{t('Document {n}', { n: index + 1 })} · <span className="font-normal text-gray-600">{pageRange(doc.page_start, doc.page_end, t)}</span></p>
                      : (
                        <>
                          <Link to={`/documents/${doc.id}`} className={`text-sm font-medium hover:text-brand-700 ${doc.hidden ? 'text-gray-600' : 'text-gray-900'}`}>{documentTitle(doc, t)}</Link>
                          <p className="text-xs text-gray-500 mt-0.5">{[documentByline(doc, t, format.date), pageRange(doc.page_start, doc.page_end, t)].filter(Boolean).join(' · ')}</p>
                        </>
                      )}
                  </div>
                  {editing && !doc.hidden && (
                    <button type="button" disabled={blocked} onClick={() => setDocumentHidden(doc, true)} className="shrink-0 rounded-lg border border-gray-200 px-2.5 py-1 text-xs text-gray-700 hover:bg-gray-50 disabled:opacity-50">{t('Hide document')}</button>
                  )}
                </div>

                <div
                  className={`flex flex-wrap items-stretch gap-y-3 rounded-lg ${over === `end:${doc.id}` ? 'bg-brand-50 ring-2 ring-brand-300' : ''}`}
                  {...(editing ? zone(`end:${doc.id}`, { document_id: doc.id, before_page_id: null }) : {})}
                >
                  {pagesOf(doc).map((page, i, all) => {
                    const here = `${doc.id}:${page.id}`;
                    // On a phone two pages sit side by side, all of one size: each has room for the scissors before it, the first too where rows follow under it.
                    const room = editing && (i > 0 || all.length > 2);
                    return (
                      <div key={page.id} className={`flex items-stretch ${!editing ? 'max-sm:w-1/2 max-sm:pr-2' : room ? 'max-sm:w-1/2' : 'max-sm:w-[calc(50%-1.75rem)]'}`}>
                        {room && i === 0 && !dragging && <span aria-hidden="true" className="w-7 shrink-0 sm:hidden" />}
                        {/* The place before this page: where a split goes, and where a dragged page can be dropped. */}
                        <div
                          {...zone(here, { document_id: doc.id, before_page_id: page.id })}
                          className={`flex items-stretch rounded transition-all ${dragging ? (over === here ? 'w-8 bg-brand-200' : 'w-4 bg-gray-100') : ''}`}
                        >
                          {editing && i > 0 && !dragging && (
                            <button
                              type="button"
                              disabled={blocked}
                              onClick={() => ask('Splitting', doc.id, { action: 'split', at_page: page.page_number }, [doc])}
                              aria-label={t('Split here, before page {n}', { n: page.page_number })}
                              title={t('Split here')}
                              className="group w-7 sm:mx-1 sm:w-6 flex flex-col items-center justify-center text-gray-500 hover:text-brand-600 focus:text-brand-600 disabled:opacity-40"
                            >
                              <span className="flex-1 border-l-2 border-dashed border-current" aria-hidden="true" />
                              <svg viewBox="0 0 24 24" className="h-4 w-4 my-1" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden="true">
                                <circle cx="6" cy="6" r="3" /><circle cx="6" cy="18" r="3" /><path d="M8.1 8.1 20 20M8.1 15.9 20 4" />
                              </svg>
                              <span className="flex-1 border-l-2 border-dashed border-current" aria-hidden="true" />
                            </button>
                          )}
                        </div>
                        <figure
                          draggable={editing && !blocked}
                          onDragStart={e => {
                            const figure = e.currentTarget;
                            e.dataTransfer.setData('text/plain', page.id);
                            e.dataTransfer.effectAllowed = 'move';
                            // After the drag has started: changing the page while it starts can cancel it in some browsers.
                            window.setTimeout(() => { lifted.current = { figure, top: figure.getBoundingClientRect().top }; setDragging(page.id); }, 0);
                          }}
                          onDragEnd={() => { aim.current = null; setDragging(null); setOver(null); }}
                          {...(editing ? onPage(doc, all.map(p => p.id), i) : {})}
                          className={`min-w-0 flex-1 sm:w-24 sm:flex-none ${!editing || blocked ? '' : 'cursor-grab active:cursor-grabbing'} ${page.hidden ? 'opacity-50' : ''} ${dragging === page.id ? 'opacity-30' : ''}`}
                        >
                          {/* A div, not a button: a button swallows the drag in some browsers. */}
                          <div
                            role="button" tabIndex={0}
                            onClick={() => setPreview(layout.pages.findIndex(p => p.id === page.id))}
                            onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setPreview(layout.pages.findIndex(p => p.id === page.id)); } }}
                            aria-label={t('Open page {n} larger', { n: page.page_number })}
                            className="relative block w-full rounded focus:outline-none focus:ring-2 focus:ring-brand-500 hover:ring-2 hover:ring-brand-200"
                          >
                            {/* A mark a phone shows, where a hover ring is not: a press opens the page large. */}
                            <span aria-hidden="true" className="pointer-events-none absolute right-1 top-1 rounded-full bg-white/90 p-1 text-gray-700 shadow-sm">
                              <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round"><circle cx="11" cy="11" r="6" /><path d="M20 20l-4.5-4.5M11 8.5v5M8.5 11h5" /></svg>
                            </span>
                            <DeviceImg
                              src={`/api/pages/${page.id}/image?r=${page.rotation}`}
                              alt=""
                              loading="lazy"
                              draggable={false}
                              width={page.image_width}
                              height={page.image_height}
                              className="w-full h-auto rounded border border-gray-200 bg-gray-50"
                            />
                          </div>
                          <figcaption
                            className="text-[11px] text-gray-500 text-center mt-1"
                            title={page.source_page !== page.page_number ? t('Page {n} of the file, moved here', { n: page.source_page }) : undefined}
                          >
                            {page.page_number}
                            {page.source_page !== page.page_number && <span className="text-brand-500">*</span>}
                            {page.extraction_source && page.extraction_source !== 'native_text' && (
                              <span className={`ml-1 ${page.extraction_source === 'multimodal' ? 'text-purple-600' : 'text-amber-600'}`}>
                                · {t(sourceLabel(page.extraction_source))}
                              </span>
                            )}
                          </figcaption>
                          {page.hidden && <p className="text-center text-[11px] text-gray-500">{t('Hidden')}</p>}
                        </figure>
                      </div>
                    );
                  })}
                  {/* After the last page of the document. */}
                  {dragging && (
                    <div
                      {...zone(`last:${doc.id}`, { document_id: doc.id, before_page_id: null })}
                      className={`ml-1 rounded transition-all ${over === `last:${doc.id}` ? 'w-8 bg-brand-200' : 'w-4 bg-gray-100'}`}
                    />
                  )}
                </div>

                <div className="mt-3 pt-3 border-t border-gray-100 flex flex-wrap items-start gap-x-6 gap-y-2">
                  {couldNotBeRead(doc) && layout.grouping_confirmed !== false && reading?.status !== 'running'
                    ? (
                      <span className="text-xs text-amber-700" title={t(UNREAD_REASON[unreadReason([doc])])}>
                        {t('Could not be read')}{' '}
                        <button type="button" disabled={blocked} onClick={readAgain} className="ml-2 text-brand-600 hover:underline disabled:opacity-50">{t('Read again')}</button>
                      </span>
                    )
                    : doc.needs_reading
                    ? <span className="text-xs text-gray-500" aria-disabled="true">{reading?.status === 'running' ? t('Being read…') : t('Not read yet')}</span>
                    : <Link to={`/documents/${doc.id}`} className="text-xs text-brand-600 hover:underline">{t('View document')}</Link>}
                  {pending.includes(doc.id) && <span className="text-xs text-amber-700">{t('Changed: read again when you finish')}</span>}
                </div>
                </div>
              </div>
              </>
            ),
          }))}
        />
        </div>
      )}
      {dragging && (
        <div
          {...zone('new:end', { new_document: true, before_document_id: null })}
          className={`mt-2 rounded-lg border-2 border-dashed px-3 py-2 text-center text-xs transition-colors ${over === 'new:end' ? 'border-brand-400 bg-brand-50 text-brand-700' : 'border-gray-300 text-gray-500'}`}
        >
          {t('Drop here to make it the last document')}
        </div>
      )}

      {/* What is done to the whole upload, out of the way of the one question: sorting a mixed scan, and deleting it. */}
      <div className="mt-8 flex flex-wrap items-baseline justify-end gap-x-5 gap-y-2 border-t border-gray-200 pt-4">
        {editing && layout.status === 'done' && layout.documents.length > 1 && <SortButton regroup={sorting} locked={blocked} />}
        <DeleteUpload fileId={layout.id} documents={layout.documents.length} label={t('Delete this upload')} onDeleted={() => navigate('/upload')} />
      </div>

      {preview !== null && (
        <PagePreview
          pages={layout.pages}
          index={preview}
          onIndex={setPreview}
          onClose={() => setPreview(null)}
          extras={page => {
            const doc = layout.documents.find(d => page.page_number >= d.page_start && page.page_number <= d.page_end);
            // The preview only shows. What was extracted from the page, and reading it again, are on the document.
            return (
              <div className="mx-auto flex flex-col items-stretch gap-3 w-full max-w-sm">
                {doc && !doc.needs_reading && (
                  <Link to={`/documents/${doc.id}?page=${page.page_number}`} className="text-center text-sm text-snow underline hover:text-snow/80">
                    {t('Open this page in its document')}
                  </Link>
                )}
                {/* What is done to one page: turned, for a scan fed in sideways, or hidden, for a blank or a cover. */}
                {editing && !blocked && (
                  <div className="grid grid-cols-3 gap-2 text-sm">
                    <button type="button" disabled={turning} onClick={() => turnPage(page.id, 270)} aria-label={t('Turn page {n} anticlockwise', { n: page.page_number })} className="rounded-lg border border-white/30 px-3 py-1 hover:bg-white/10 disabled:animate-pulse disabled:opacity-50">↺ {t('Turn left')}</button>
                    <button type="button" disabled={turning} onClick={() => turnPage(page.id, 90)} aria-label={t('Turn page {n} clockwise', { n: page.page_number })} className="rounded-lg border border-white/30 px-3 py-1 hover:bg-white/10 disabled:animate-pulse disabled:opacity-50">↻ {t('Turn right')}</button>
                    {(() => { const hidden = !!layout.pages.find(p => p.id === page.id)?.hidden; return <button type="button" onClick={() => setHidden(page.id, !hidden)} className="rounded-lg border border-white/30 px-3 py-1 hover:bg-white/10">{hidden ? t('Show this page') : t('Hide this page')}</button>; })()}
                  </div>
                )}
                {/* Dragging does not work on a touch screen: this is the same move, chosen from a list. */}
                {editing && !blocked && (
                  <Combobox
                    className="w-full border border-gray-300 rounded-lg px-3 py-1.5 text-sm bg-white text-gray-900" ariaLabel={t('Move this page to…')} placeholder={t('Move this page to…')} value=""
                    options={[
                      ...layout.documents.filter(d => d.id !== doc?.id).map(d => ({ value: d.id, label: documentTitle(d, t), hint: `${d.page_start}–${d.page_end}` })),
                      { value: '__own__', label: t('A document of its own') },
                    ]}
                    onChange={v => {
                      setPreview(null);
                      dropPage(v === '__own__' ? { new_document: true, before_document_id: null } : { document_id: v, before_page_id: null }, page.id);
                    }}
                  />
                )}
              </div>
            );
          }}
          caption={page => {
            const doc = layout.documents.find(d => page.page_number >= d.page_start && page.page_number <= d.page_end);
            // Before it is read a document has no title: named as its card names it.
            return doc ? (doc.needs_reading ? `${t('Document {n}', { n: layout.documents.indexOf(doc) + 1 })} · ${pageRange(doc.page_start, doc.page_end, t)}` : documentTitle(doc, t)) : t('Not part of a document');
          }}
        />
      )}
    </div>
  );
}
