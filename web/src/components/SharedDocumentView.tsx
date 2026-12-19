import { Fragment, useEffect, useState } from 'react';
import { api, type SharedDocument, type TranslatedDocument } from '../api';
import { deviceObjectUrl } from '../core/client';
import { listedField } from '../document-kinds';
import { useFormat } from '../format';
import { useI18n } from '../i18n';
import { languageName, useTranslation } from '../i18n/useTranslation';
import { documentByline, documentTitle, fieldName, isCriticalField, tagName } from '../titles';
import { useSharedTerms } from '../useListTitles';
import { DoctorsList } from './DoctorsPanel';
import { DocumentHead, TranslationLine } from './DocumentHead';
import DocumentViews, { type PhoneView } from './DocumentViews';
import { episodeDates, episodeName } from './episode';
import { FieldRow, FieldsSection } from './FieldRow';
import KeepACopy from './KeepACopy';
import { MeasurementsList } from './MeasurementsPanel';
import PageImageOverlay, { type Highlight } from './PageImageOverlay';
import PageTabs from './PageTabs';
import { shownFailure } from './share-failure';
import SharedConnections from './SharedConnections';
import { Loading, Section, cardClass } from './ui';
import { useDetailSelection } from './useDetailSelection';
import { useSectionFlash } from './useSectionFlash';

/** One shared document: the document page without the editing, the details beside the scans when the link allows them. */
export default function SharedDocumentView({ shareId, id, translating, original, download, by, titleOf, onBack }: { shareId: string; id: string; translating: boolean; original: boolean; download: boolean; by: string | null; titleOf: (id: string) => string | null | undefined; onBack: () => void }) {
  const { t, lang, screens } = useI18n();
  const format = useFormat();
  const words = useSharedTerms(shareId, translating && !original);
  const [data, setData] = useState<SharedDocument | null>(null);
  const [error, setError] = useState('');
  // On a phone the document is two views, what was read and the paper, as on the owner's own page. A link's reader came for what the
  // papers say, often translated: it opens on what was read, the paper a tab away.
  const [phoneView, setPhoneView] = useState<PhoneView>('read');
  const pages = data?.pages ?? [];
  // A detail chosen in the list, shown where it was read on its page: with the scans, as on the owner's document page.
  const { selected, setSelected, choose, band, pageIdx, setPageIdx } = useDetailSelection(pages, setPhoneView, page => `/api/share/${shareId}/pages/${page}/image`);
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
    // The setters are the selection's own and do not change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shareId, id, t]);

  useSectionFlash(!!data, () => setPhoneView('read'));

  // The pages beside the one shown are fetched meanwhile, so turning to the next does not wait for it to come from the server and be opened.
  useEffect(() => {
    if (!data?.scans) return;
    for (const p of [data.pages[pageIdx + 1], data.pages[pageIdx - 1]]) {
      if (p) void deviceObjectUrl(`/api/share/${shareId}/pages/${p.id}/image`).catch(() => undefined);
    }
  }, [data, pageIdx, shareId]);

  const back = <button type="button" onClick={onBack} className="text-sm text-gray-500 hover:text-gray-800 mb-4">← {t('All documents')}</button>;
  if (error) return <div>{back}<p className="text-sm text-red-600">{error}</p></div>;
  if (!data) return <div>{back}<Loading /></div>;

  const { document: doc, fields, measurements, doctors, tags } = data;
  const useIt = tr.showing && !original ? tr.translation : null;
  const title = useIt?.title ?? doc.title;
  const currentPage = pages[pageIdx];
  const paper = !!data.scans && pages.length > 0;
  /** What a detail is shown with on the scan, or null when there is nothing to show it on. */
  const placeOf = (r: { id: string; page_id?: string; bbox_x0?: number | null; bbox_y0?: number | null; bbox_x1?: number | null; bbox_y1?: number | null }): Highlight | null =>
    data.scans && r.page_id && r.bbox_x0 != null && pages.some(p => p.id === r.page_id)
      ? { id: r.id, page_id: r.page_id, bbox_x0: r.bbox_x0, bbox_y0: r.bbox_y0 ?? null, bbox_x1: r.bbox_x1 ?? null, bbox_y1: r.bbox_y1 ?? null }
      : null;

  const field = (f: SharedDocument['fields'][number]) => {
    const place = placeOf(f);
    const said = useIt?.fields[f.id];
    return (
      <Fragment key={f.id}>
        <FieldRow
          label={said?.label ?? fieldName(f.label, t)} stored={f.label} value={listedField(f, t) ?? said?.value ?? f.value}
          original={!listedField(f, t) && said && said.value !== f.value ? f.value : null}
          critical={!!useIt && isCriticalField(f.label)}
          onSelect={place ? () => choose(place) : undefined} selected={selected?.id === f.id}
        />
        {band(place)}
      </Fragment>
    );
  };
  const episode = data.episode && t('Episode: {name}', { name: data.episode.title && words.episode(data.episode.title) !== data.episode.title ? words.episode(data.episode.title) : doc.language && screens !== doc.language && !original ? episodeDates(data.episode, t, format.date) : episodeName(data.episode, t, format.date) });

  return (
    <div>
      {back}
      <DocumentViews
        view={phoneView} onView={setPhoneView} title={documentTitle({ ...doc, title }, t)} byline={documentByline(doc, t, format.date)}
        read={<>
          <div id="section-summary" className={`${cardClass} p-4 transition-shadow`}>
            <DocumentHead
              heading="h2" title={documentTitle({ ...doc, title }, t)} byline={documentByline(doc, t, format.date)} sentBy={doc.sent_by} summaryBy={doc.summary_by} episode={episode}
              translation={translating && <TranslationLine tr={tr} said={t('Machine translation from {language}. The original document prevails: check it before relying on a detail.', { language: languageName(tr.translation?.source_language ?? doc.language, lang) || t('the original language') })} />}
              tags={tags.map(tag => words.tag(tagName(tag, t)))}
              summary={useIt?.ai_summary ?? doc.ai_summary} notes={useIt?.user_notes ?? doc.user_notes}
              original={useIt ? { summary: doc.ai_summary, notes: doc.user_notes } : null}
            />
          </div>

          {doctors.length > 0 && (
            <Section id="section-doctors" title={t('Doctors')} heading="h3">
              <DoctorsList plain doctors={doctors.map(d => ({ ...d, specialty: useIt && d.id in useIt.doctors ? useIt.doctors[d.id] : d.specialty }))} />
            </Section>
          )}

          {measurements.length > 0 && (
            <Section id="section-results" title={t('Measurements')} heading="h3">
              <MeasurementsList
                plain items={measurements.map(m => ({ ...m, name: useIt?.measurements[m.id] ?? m.name }))}
                selectedId={selected?.id} onSelect={measurements.some(m => placeOf(m)) ? m => choose(placeOf(m)) : undefined}
                below={m => band(placeOf(m))}
              />
            </Section>
          )}

          <FieldsSection fields={fields} title={t('Details')} heading="h3" row={field} />

          <SharedConnections shareId={shareId} id={id} titleOf={titleOf} />
          <KeepACopy shareId={shareId} pages={data.scans ? pages.map(p => p.id) : []} title={documentTitle({ ...doc, title }, t)} allowed={download} by={by} />
        </>}
        paper={!paper ? null : <>
          <PageTabs pages={pages} current={pageIdx} onChoose={setPageIdx} className="mb-3" />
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
