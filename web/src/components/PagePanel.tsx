import { useState } from 'react';
import type { Page } from '../api';
import { useI18n } from '../i18n';
import { AiReadingBanner, useAiReading } from './AiReading';
import PageImageOverlay, { type Highlight } from './PageImageOverlay';
import PageTabs from './PageTabs';
import PageTextPanel from './PageTextPanel';

/** What to say when nothing was read from a page, which depends on whether the model may be used for it. */
function EmptyPage({ canRead }: { canRead: boolean }) {
  const { t } = useI18n();
  const { target } = useAiReading();
  return (
    <>
      <p className="font-medium text-gray-800">{t('Nothing was read from this page.')}</p>
      {target ? (
        <p>
          {t('The model did not read this page when the file was uploaded: it was not sent to it, or that reading failed.')} {canRead ? t('Use Read again, then Read page with AI, to have the model read it now.') : t('Finish reviewing, then you can have the model read it.')}
        </p>
      ) : (
        <p>
          {t('This server does not send page images to the model, so a scan with no text layer stays empty. The operator can turn that on (see the setup guide); until then the scan itself is the only record of the page.')}
        </p>
      )}
    </>
  );
}

/**
 * The paper side of the owner's document page: the pages to turn, the scan with the chosen detail marked or the text read from it, and how a reading of it
 * is going. `editing` says the person is reviewing, when a page with nothing read cannot be read again yet.
 */
export default function PagePanel({ pages, current, onChoose, highlight, editing }: { pages: Page[]; current: number; onChoose: (index: number) => void; highlight: Highlight | null; editing: boolean }) {
  const { t } = useI18n();
  // What the panel shows for the page: the scan, or the text read from it. A new document opens on its scan (the page keys this on the document).
  const [view, setView] = useState<'scan' | 'text'>('scan');
  const page = pages[current];
  if (pages.length === 0) {
    return (
      <div className="flex items-center justify-center h-full text-gray-500">
        <p>{t('No page images available yet')}</p>
      </div>
    );
  }
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 mb-3">
        <PageTabs pages={pages} current={current} onChoose={onChoose} />
        <div role="group" aria-label={t('Show')} className="ml-auto flex rounded-lg border border-gray-200 bg-white overflow-hidden text-xs">
          {(['scan', 'text'] as const).map(v => (
            <button
              key={v}
              type="button" aria-pressed={view === v} onClick={() => setView(v)}
              className={`px-3 py-1 ${view === v ? 'bg-gray-900 text-white' : 'text-gray-600 hover:bg-gray-50'}`}
            >
              {v === 'scan' ? t('Scan') : t('Text')}
            </button>
          ))}
        </div>
      </div>

      {page && (
        <div className="mb-3 space-y-2">
          <AiReadingBanner />
        </div>
      )}

      {page && view === 'scan' && <PageImageOverlay page={page} number={current + 1} highlightField={highlight} />}
      {page && view === 'text' && <PageTextPanel text={page.raw_text} empty={<EmptyPage canRead={!editing} />} />}
    </>
  );
}
