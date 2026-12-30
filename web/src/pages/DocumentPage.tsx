import { DocumentVersions } from '../components/DocumentVersions';
import ScanDocument from '../components/ScanDocument';
import { Fragment, useMemo, useRef, useState } from 'react';
import { pagesPdf, pdfName, withPaperFoot } from '../page-pdf';
import { paperFonts } from '../pdf-style';
import { saveBlob, useBusyAction } from '../save-blob';
import { useReadingOnly } from '../profiles';
import { listedField } from '../document-kinds';
import type { ReaderLanguage } from 'spine-core/languages';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, type ExtractedField, type Page } from '../api';
import DocumentViews, { type PhoneView } from '../components/DocumentViews';
import { useEpisodeName } from '../components/episode';
import { MeasurementsEditor, MeasurementsList } from '../components/MeasurementsPanel';
import { DoctorsEditor, DoctorsList } from '../components/DoctorsPanel';
import { AiReadingProvider, useAiReading } from '../components/AiReading';
import ReadAgainMenu from '../components/ReadAgainMenu';
import { UNREAD_REASON, unreadReason } from '../processing';
import { SOURCE_CHIP } from '../components/pageSource';
import RelatedDocuments from '../components/RelatedDocuments';
import ModelWaitNote from '../components/ModelWaitNote';
import CareChain from '../components/CareChain';
import GuideTip from '../components/GuideTip';
import { useGuide } from '../guide';
import { useScreen, useScreenLabel } from '../components/ChatProvider';
import { documentByline, documentTitle, fieldName, isCriticalField, tagName } from '../titles';
import { useTerms } from '../useListTitles';
import { useI18n, screensIn } from '../i18n';
import { useFormat } from '../format';
import { languageName, useTranslation } from '../i18n/useTranslation';
import { deviceFetch, downloadFromDevice } from '../core/client';
import { useAuth } from '../auth';
import { DocumentHead, TranslationLine } from '../components/DocumentHead';
import { DocumentReviewForm, DraftFieldsEditor } from '../components/DocumentReviewForm';
import { FieldRow, FieldsSection } from '../components/FieldRow';
import PagePanel from '../components/PagePanel';
import { Loading, Section, cardClass } from '../components/ui';
import { useDetailSelection } from '../components/useDetailSelection';
import { useDocument } from '../components/useDocument';
import { useDocumentDraft } from '../components/useDocumentDraft';
import { useSectionFlash } from '../components/useSectionFlash';
import { action } from '../components/buttons';

/**
 * A document, in two modes on the same page. Reading shows what was extracted next to the
 * scans. **Review** turns every part of it into something you can edit in place — the
 * details, the tags and each extracted field — and **Done** saves it all in one go, marks
 * the document reviewed, and goes back to reading. Review again to edit again.
 *
 * Opening a document from the review queue starts in edit mode (`?edit=1`); from anywhere
 * else it starts in reading mode.
 */

/** The Review button, held while a reading is running: it would be editing text that is about to change. */
function ReviewButton({ onClick }: { onClick: () => void }) {
  const { t } = useI18n();
  const { busy } = useAiReading();
  return (
    <button
      onClick={onClick}
      disabled={busy}
      title={busy ? t('Wait for the reading to finish') : undefined}
      className={`${action({ size: 'lg' })} flex-1`}
    >
      {t('Review')}
    </button>
  );
}

export default function DocumentPage() {
  const { t, lang } = useI18n();
  const terms = useTerms();
  const format = useFormat();
  // The demo has no model to read a page with.
  const { demo } = useAuth();
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  // Let in to read only: nothing here that would change the document is offered.
  const reading = useReadingOnly() !== null;
  const guide = useGuide();
  // On a phone the page has two views of one document: the paper, and what was read from it. It opens on the paper, except where the person
  // came to check (the Review queue opens it to edit, a link points at a part of what was read). From the medium width up both are side by side.
  const opensOn = (): PhoneView => (params.get('edit') || params.get('section') ? 'read' : 'paper');
  const [phoneView, setPhoneView] = useState<PhoneView>(opensOn);
  const edit = useDocumentDraft();
  const draft = edit.draft;
  const { doc, loading, load, beingRead, unread, readAgain } = useDocument(id, {
    editing: draft !== null,
    // A different document: nothing of the last one (its draft, notice, page, chosen detail, the phone's tab) carries over.
    onOpen: () => { edit.reset(); selection.setSelected(null); selection.setPageIdx(0); setPhoneView(opensOn()); },
    onFirst: loaded => {
      if (params.get('edit') === '1') edit.start(loaded);
      // ?page=N opens at that page, as from the grouping screen's preview.
      const at = loaded.pages?.findIndex(p => p.page_number === Number(params.get('page'))) ?? -1;
      if (at >= 0) selection.setPageIdx(at);
    },
  });
  const pages: Page[] = doc?.pages ?? [];
  // A detail or a result chosen: its page comes up with where it was read marked, and on a phone the band of that page under it.
  const selection = useDetailSelection(pages, setPhoneView);
  const { selected, choose, band, pageIdx: currentPageIdx, setPageIdx: setCurrentPageIdx } = selection;
  const episodeNameOf = useEpisodeName(useMemo(() => (doc?.episode ? [doc.episode] : []), [doc?.episode]));

  // The chat knows what is on this page: the document, whether it is being edited, and the field or result picked.
  useScreen(doc ? { page: 'document', documentId: doc.id, editing: draft !== null, selectedId: selected?.id, pageNumber: doc.pages?.[currentPageIdx]?.page_number } : null);
  useSectionFlash(!loading && !!doc, () => setPhoneView('read'));

  // The document in the reader's language, once the model has had it; until then (and when it is already in that
  // language) the original shows. Not while editing: an edit is made to what was read, not to a translation of it. The translation is
  // still kept while the form is open, so closing it shows the page as it was at once: fetched again, it replaced the original a moment
  // later and moved everything under it, the Review button too, under a press already on its way.
  // A scan's page has no text to translate.
  const translates = !!doc && !doc.scan && doc.language !== lang;
  const needsTranslation = translates && !draft;
  const tr = useTranslation(
    translates && doc ? `${doc.id}|${doc.title}|${doc.ai_summary}|${doc.user_notes}|${(doc.fields ?? []).map(f => f.id + f.value).join()}` : null,
    (l, part) => api.documents.translation(doc!.id, l, part),
    l => api.documents.translationKept(doc!.id, l),
  );
  const drawnFor = useRef<string | null>(null);
  // The assistant's "Looking at" line names the document as this page does: its title in the reader's language, and its date.
  const lookedAt = doc ? [documentTitle({ ...doc, title: (needsTranslation && tr.showing ? tr.translation?.title : null) ?? doc.title }, t), doc.doc_date ? format.date(doc.doc_date) : null].filter(Boolean).join(', ') : null;
  useScreenLabel(lookedAt);
  // "Download the PDF" and "Export for Spine (ZIP)" take a while: busy meanwhile, and said when they fail, as a link's reader's copy is.
  const pdf = useBusyAction(() => documentPdf(doc!.id, doc!.title ?? '', pages.map(p => p.id), screensIn(lang)));
  const zip = useBusyAction(() => downloadFromDevice(`/api/documents/${doc!.id}/export`, 'spine-document.zip'));

  // A document in another language is first drawn once its kept translation has been looked for (a fraction of a second, on the
  // device): drawn at once, the original showed and the translation replaced it a moment later, moving everything under it.
  // Only the first time for this document: later changes (an edit closed with Done) do not take the page away.
  const waitForKept = needsTranslation && !tr.ready && drawnFor.current !== doc?.id;
  if (doc && !waitForKept) drawnFor.current = doc.id;
  if (loading || waitForKept) return <Loading />;
  if (!doc) return <p className="text-red-500 text-sm">{t('Document not found')}</p>;
  // Opened by its address while it is being read: there is nothing to show yet, so it says so and opens itself when the reading ends (the page asks again every few seconds).
  if (beingRead && draft === null && !doc.title) {
    return (
      <div className="max-w-md" role="status">
        <p className="text-gray-900 font-medium">{t('This document is being read.')}</p>
        <p className="text-sm text-gray-500 mt-1">{t('It opens here as soon as it is ready.')}</p>
        <Link to="/upload" className="mt-3 inline-block text-sm text-brand-600 hover:underline">{t('Back to upload')}</Link>
      </div>
    );
  }
  // Opened by its address after the reading gave nothing: there is nothing to show, so it says why and what to do.
  if (unread && draft === null && !doc.title) {
    return (
      <div className="max-w-md" role="status">
        <p className="text-gray-900 font-medium">{t('This document could not be read.')}</p>
        <p className="text-sm text-gray-500 mt-1">{t(UNREAD_REASON[unreadReason([doc])])}</p>
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
          {!reading && <button type="button" onClick={readAgain} className={action({ size: 'sm' })}>{t('Read again')}</button>}
          <Link to={`/uploads/${doc.source_file_id}`} className="text-brand-600 hover:underline">{t('Pages and grouping')}</Link>
        </div>
      </div>
    );
  }
  const episodeLink = doc.episode && (
    <Link to={doc.episode.state === 'confirmed' ? `/?episode=${doc.episode.id}` : '/episodes'} className="text-brand-600 hover:underline">
      {doc.episode.state === 'confirmed' ? t('Episode: {name}', { name: episodeNameOf(doc.episode) }) : t('May belong to an episode: {name}', { name: episodeNameOf(doc.episode) })}
    </Link>
  );
  // A scan a clinic sent: its page is the scan.
  if (doc.scan) return <ScanDocument doc={{ ...doc, scan: doc.scan }} reading={reading} episode={episodeLink} />;
  const shown = needsTranslation && tr.showing ? tr.translation : null;
  const title = shown?.title ?? doc.title;
  // A section pulses until its own part has arrived: the title, summary, notes and specialties come first, the fields and results after.
  const waitingHead = needsTranslation && tr.translating && !tr.translation;
  const waitingBody = needsTranslation && tr.translating && tr.translation?.part !== 'full';
  const pulse = (waiting: boolean) => (waiting ? 'animate-pulse motion-reduce:animate-none' : '');

  const fields: ExtractedField[] = doc.fields ?? [];
  const currentPage = pages[currentPageIdx];
  const reviewed = !!doc.reviewed;
  // One tip at a time on a document, the first that applies: its results, then its doctors, then (in CareChain) a suggested connection.
  const tip = draft !== null || beingRead || !guide?.state ? null
    : (doc.measurements ?? []).length > 0 && !guide.isDone('tip.results') ? 'results'
    : (doc.doctors ?? []).length > 0 && !guide.isDone('tip.doctors') ? 'doctors'
    : null;
  // A row added while editing is put on the page shown.
  const here = currentPage?.id ?? pages[0]?.id ?? '';

  const renderField = (field: ExtractedField) => {
    // The page's place in this document (the first is 1); its place in the file is the tooltip.
    const sourceAt = pages.length > 1 ? pages.findIndex(p => p.id === field.page_id) : -1;
    const marker = sourceAt >= 0 && (
      <span className="text-[11px] text-gray-500 shrink-0" title={`${t('The page it was found on')} · ${t('Page {n} of the file', { n: pages[sourceAt].page_number })}`}>{t('p. {n}', { n: sourceAt + 1 })}</span>
    );
    const said = shown?.fields[field.id];
    const listed = listedField(field, t);
    return (
      <Fragment key={field.id}>
        <FieldRow
          label={said?.label ?? fieldName(field.label, t)} stored={field.label} value={listed ?? said?.value ?? field.value}
          original={!listed && said && said.value !== field.value ? field.value : null}
          critical={!!shown && isCriticalField(field.label)}
          check={!reviewed && !!field.needs_check} pageMarker={marker}
          onSelect={() => choose(field)} selected={selected?.id === field.id}
        />
        {band(field)}
      </Fragment>
    );
  };

  return (
    <AiReadingProvider sourceFileId={doc.source_file_id} onFinished={() => { load(); }}>
    <DocumentViews
      view={phoneView} onView={setPhoneView} heading="h1" scrolls className="md:h-[calc(100vh-8rem)]"
      title={documentTitle({ ...doc, title }, t)} byline={documentByline(doc, t, format.date)}
      read={<>
        <div id="section-summary" className={`${cardClass} p-4 transition-shadow`}>
          <button onClick={() => navigate(-1)} className="text-xs text-gray-500 hover:text-gray-600 mb-3">← {t('Back')}</button>

          {doc.grouping_confirmed === false && (
            <div role="status" className="mb-3 rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-900">
              {t('How this upload’s pages were grouped has not been confirmed yet, so this document is not in your timeline and cannot be marked reviewed.')}{' '}
              <Link to={`/uploads/${doc.source_file_id}`} className="font-medium text-brand-600 hover:underline">{t('Check the grouping')}</Link>
            </div>
          )}

          <DocumentVersions earlier={doc.earlier_versions} later={doc.later_version} />

          {draft === null ? (
            <>
              <DocumentHead
                heading="h1" title={documentTitle({ ...doc, title }, t)} byline={documentByline(doc, t, format.date)} sentBy={doc.sent_by} summaryBy={doc.summary_by} waiting={waitingHead}
                badge={(
                  <span className={`text-xs font-medium px-2 py-0.5 rounded-full ${reviewed ? 'bg-green-100 text-green-700' : 'bg-amber-100 text-amber-700'}`}>
                    {reviewed ? t('Reviewed') : t('Unreviewed')}
                  </span>
                )}
                episode={episodeLink}
                translation={needsTranslation && (
                  <TranslationLine
                    tr={tr}
                    said={tr.showOriginal
                      // The original on screen: it is not "translated from" anything.
                      ? t('Written in {language}.', { language: languageName(tr.translation?.source_language ?? doc.language, screensIn(lang)) || t('the original language') })
                      : t('Translated from {language}.', { language: languageName(tr.translation?.source_language ?? doc.language, screensIn(lang)) || t('the original language') })}
                  />
                )}
                tags={(doc.tags ?? []).map(tag => tagName(tag, t, terms.tag))}
                summary={shown?.ai_summary ?? doc.ai_summary} notes={shown?.user_notes ?? doc.user_notes}
                original={shown ? { summary: doc.ai_summary, notes: doc.user_notes } : null}
              />
              {edit.notice && <p className="text-sm text-green-700 mt-4" role="status">{edit.notice}</p>}
              {beingRead && doc.waiting && <ModelWaitNote waiting={doc.waiting} className="mt-4" />}
              {beingRead && !doc.waiting && <p className="mt-4 rounded-lg bg-brand-50 px-3 py-2 text-sm text-brand-800" role="status">{t('This document is being read. Its details appear here when it is done.')}</p>}
              {unread && (
                <p className="mt-4 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900" role="status">
                  {t('It could not be read after its pages changed, so its details are from before.')} {t(UNREAD_REASON[unreadReason([doc])])}{' '}
                  {!reading && <button type="button" onClick={readAgain} className="font-medium text-brand-600 hover:underline">{t('Read again')}</button>}
                </p>
              )}
              {!beingRead && !!doc.needs_reading && doc.grouping_confirmed === false && (
                <p className="mt-4 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900" role="status">
                  {t('Its details are read once you confirm how the pages of its upload were grouped.')} <Link to={`/uploads/${doc.source_file_id}`} className="font-medium text-brand-600 hover:underline">{t('Check the grouping')}</Link>
                </p>
              )}
              {/* How the page was read, where it bears on trusting it: a PDF's own text is exact and needs no line. */}
              {currentPage && currentPage.extraction_source !== 'native_text' && SOURCE_CHIP[currentPage.extraction_source ?? ''] && (
                <p className="mt-4 text-xs text-gray-500">
                  {t('Extraction:')}
                  <span
                    title={t(SOURCE_CHIP[currentPage.extraction_source ?? ''].hint)}
                    className={`ml-1.5 rounded px-2 py-0.5 font-medium ${SOURCE_CHIP[currentPage.extraction_source ?? ''].style}`}
                  >
                    {t(SOURCE_CHIP[currentPage.extraction_source ?? ''].text)}
                  </span>
                </p>
              )}
              <div className="mt-2 flex flex-wrap items-stretch gap-2">
                {!reading && <ReviewButton onClick={() => edit.start(doc)} />}
                {!demo && !reading && <ReadAgainMenu page={currentPage} pages={pages} />}
              </div>
            </>
          ) : (
            <DocumentReviewForm doc={doc} draft={draft} set={edit.set} knownProviders={edit.known.providers} knownTags={edit.known.tags} />
          )}
        </div>

        {/* Who the document names */}
        {(draft !== null || (doc.doctors ?? []).length > 0) && (
          <Section id="section-doctors" title={t('Doctors')}>
            {draft === null ? <div className={pulse(waitingHead)}><DoctorsList doctors={(doc.doctors ?? []).map(d => ({ ...d, specialty: d.specialty && terms.specialty(d.specialty) }))} /></div> : (
              <DoctorsEditor
                rows={draft.doctors} known={edit.known.doctors}
                onChange={edit.setDoctor} onAdd={edit.addDoctor} onRemove={edit.removeDoctor}
              />
            )}
          </Section>
        )}

        {tip === 'doctors' && (
          <GuideTip tip="tip.doctors" topic="doctors">
            {t('The doctors this document names are kept on the Doctors page, each with every document that names them. When a new name might be someone already there, written another way, Spine asks you before merging them.')}{' '}
            <Link to="/doctors" className="font-medium underline">{t('Open Doctors')}</Link>
          </GuideTip>
        )}

        {/* Lab values and vitals: these are what the trends are drawn from */}
        {(draft !== null || (doc.measurements ?? []).length > 0) && (
          <Section id="section-results" title={t('Measurements')}>
            {draft === null ? (
              <div className={pulse(waitingBody)}>
                <MeasurementsList
                  markCheck={!reviewed} items={(doc.measurements ?? []).map(m => ({ ...m, name: shown?.measurements[m.id] ?? m.name }))}
                  selectedId={selected?.id} onSelect={choose} below={band}
                />
              </div>
            ) : (
              <MeasurementsEditor
                rows={draft.measurements} pages={pages} currentPageId={currentPage?.id ?? ''} knownNames={[...new Set((doc.measurements ?? []).map(m => m.name))]}
                onChange={edit.setMeasurement} onAdd={() => edit.addMeasurement(here)}
              />
            )}
          </Section>
        )}

        {tip === 'results' && (
          <GuideTip tip="tip.results" topic="results">
            {t('These results are also on the Trends page, where each test is drawn over time from all your documents. A value marked “check” is one the AI was not sure of: compare it with the page.')}{' '}
            <Link to="/trends" className="font-medium underline">{t('Open Trends')}</Link>
          </GuideTip>
        )}

        {draft === null && <div id="section-chain" className="rounded-lg transition-shadow"><CareChain documentId={doc.id} quiet={tip !== null} /></div>}
        {draft === null && <RelatedDocuments documentId={doc.id} />}

        <FieldsSection fields={fields} title={t('Extracted fields')} heading="h2" empty={t('No fields extracted')} className={pulse(waitingBody)} row={renderField}>
          {draft !== null && (
            <DraftFieldsEditor
              draft={draft} fields={fields} pages={pages} selectedId={selected?.id} onFocus={selection.show}
              labels={[...new Set(edit.known.guides.filter(g => g.type === draft.doc_type).flatMap(g => [...g.fields, ...g.grouped]))]}
              setField={edit.setField} onAdd={() => edit.addField(here)} onRestore={edit.restoreFields}
            />
          )}
        </FieldsSection>

        {/* Reading again replaces what is extracted, so not while there are unsaved edits. */}
        {draft !== null && (
          <div className="sticky bottom-0 -mx-4 sm:mx-0 bg-gray-50/95 backdrop-blur px-4 sm:px-0 py-3 border-t border-gray-200 sm:border-0 flex flex-col gap-2">
            {edit.error && <p role="alert" className="text-sm text-red-600">{edit.error}</p>}
            <div className="flex gap-2">
              <button
                onClick={() => void edit.done(doc, load)} disabled={edit.saving}
                className={`${action({ size: 'lg' })} flex-1`}
              >
                {edit.saving ? t('Saving…') : t('Done')}
              </button>
              <button
                onClick={edit.discard} disabled={edit.saving}
                className={action({ kind: 'outlined', size: 'lg' })}
              >
                {t('Discard changes')}
              </button>
            </div>
            <p className="text-xs text-gray-500">{t('Done saves everything here and marks the document reviewed.')}</p>
          </div>
        )}

        {draft === null && (
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <Link to="/review" className="text-xs text-gray-500 hover:text-gray-600">{t('Review queue')}</Link>
            {/* The paper itself, as it was given, to send or print (T-68); the ZIP is for Spine to read back. */}
            <button type="button" disabled={pdf.busy} onClick={pdf.run} className="text-xs text-gray-500 hover:text-gray-600 disabled:opacity-50">{pdf.busy ? t('Making the PDF…') : t('Download the PDF')}</button>
            <button type="button" disabled={zip.busy} onClick={zip.run} className="text-xs text-gray-500 hover:text-gray-600 disabled:opacity-50" title={t('This document and what was read from it, as a ZIP')}>{t('Export for Spine (ZIP)')}</button>
            {pdf.failed && <p role="alert" className="w-full text-xs text-red-600">{t('The PDF could not be made.')}</p>}
            {zip.failed && <p role="alert" className="w-full text-xs text-red-600">{t('Something went wrong. Try again.')}</p>}
          </div>
        )}
      </>}
      paper={<PagePanel key={doc.id} pages={pages} current={currentPageIdx} onChoose={setCurrentPageIdx} highlight={selected} editing={draft !== null} />}
    />
    </AiReadingProvider>
  );
}

/**
 * One document as a PDF to send or print (T-68): its own pages from the original PDF, or, for one that was not a PDF (a photo, a scan), its page
 * images joined, made on the device.
 */
async function documentPdf(id: string, title: string, pageIds: string[], language: ReaderLanguage): Promise<void> {
  const res = await deviceFetch(`/api/documents/${id}/pdf`);
  const fonts = await paperFonts();
  let bytes: Uint8Array;
  // Its pages as they are, with "page N of N" under each, as every paper Spine makes.
  if (res.ok) bytes = await withPaperFoot(new Uint8Array(await res.arrayBuffer()), title, language, fonts);
  else if (res.status === 415) bytes = await pagesPdf(await Promise.all(pageIds.map(async p => new Uint8Array(await (await deviceFetch(`/api/pages/${p}/image`)).arrayBuffer()))), title, { language, fonts });
  else throw new Error(`could not make the PDF (${res.status})`);
  saveBlob(bytes, pdfName(title), 'application/pdf');
}
