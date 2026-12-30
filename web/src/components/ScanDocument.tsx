import { useEffect, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import type { Document } from '../api';
import { useI18n } from '../i18n';
import { useFormat } from '../format';
import { documentByline, documentTitle, tagName } from '../titles';
import { useTerms } from '../useListTitles';
import { useKeptFiles } from '../kept-files';
import { canOpen } from '../kept-scan';
import { DocumentHead } from './DocumentHead';
import { KeptRow } from './KeptFiles';
import { ScanView } from './KeptScan';
import CareChain from './CareChain';
import { Loading, cardClass } from './ui';

/**
 * The page of a scan a clinic sent (docs/integrations.md, "A large file in a visit"): its entry among the documents (`core/src/ingestion/kept-entry.ts`) is named by what the
 * visit said of it, and its page is the scan, not pages and what was read from them. Before it is taken in it is offered here as on Upload, and once saved it is shown, downloaded
 * or removed; removing it (or declining it) removes the entry, so the page goes back to the list.
 */
export default function ScanDocument({ doc, reading, episode }: { doc: Document & { scan: NonNullable<Document['scan']> }; reading: boolean; episode?: ReactNode }) {
  const { t } = useI18n();
  const format = useFormat();
  const terms = useTerms();
  const navigate = useNavigate();
  const { files, progress, failure } = useKeptFiles();
  const file = files?.find(f => f.id === doc.scan.id) ?? null;
  // Removed or declined, here or on Upload: its entry went with it.
  const gone = files !== null && files !== undefined && file === null;
  useEffect(() => { if (gone) navigate('/', { replace: true }); }, [gone, navigate]);
  return (
    <div className="flex max-w-4xl flex-col gap-4">
      <div className={`${cardClass} p-4`}>
        <button type="button" onClick={() => navigate(-1)} className="mb-3 text-xs text-gray-500 hover:text-gray-600">← {t('Back')}</button>
        <DocumentHead
          heading="h1" title={documentTitle(doc, t)} byline={documentByline(doc, t, format.date)} sentBy={doc.sent_by} episode={episode}
          tags={(doc.tags ?? []).map(tag => tagName(tag, t, terms.tag))} summary={null} notes={doc.user_notes}
        />
        {/* The scan first, once it is saved: it is what the page is for. What can be done with the file comes under it (before it is taken in, it is all there is). */}
        {file && canOpen(file) && <section aria-label={t('The scan')} className="mt-4"><ScanView file={file} /></section>}
        {file && file.state === 'ready' && !canOpen(file) && <p className="mt-4 text-sm text-gray-600">{t('This file cannot be shown here. You can download it.')}</p>}
        {file
          ? <ul className="mt-4"><KeptRow file={file} progress={progress(file.id)} failure={failure(file.id)} look={false} reading={reading} /></ul>
          : !gone && <Loading />}
      </div>
      <CareChain documentId={doc.id} />
    </div>
  );
}
