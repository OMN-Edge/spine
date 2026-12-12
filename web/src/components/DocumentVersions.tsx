import { Link } from 'react-router-dom';
import { useI18n } from '../i18n';
import { useFormat } from '../format';
import { documentTitle } from '../titles';

/**
 * A visit a clinic's app corrected (docs/integrations.md, "Correcting a visit"): the document of the latest version stands in the lists, and keeps the earlier
 * versions beside it, each one openable; an earlier version opened by its address says a later one replaced it. Only the owner's page has this: a link's reader is shown
 * the latest version and nothing else of the visit.
 */
export interface DocumentVersion { id: string; title: string | null; doc_date: string | null; provider?: string | null; doc_type?: string | null }

export function DocumentVersions({ earlier, later }: { earlier?: DocumentVersion[]; later?: DocumentVersion | null }) {
  const { t } = useI18n();
  const format = useFormat();
  if (!later && !(earlier && earlier.length > 0)) return null;
  const name = (v: DocumentVersion) => [documentTitle(v, t), v.doc_date ? format.date(v.doc_date) : null].filter(Boolean).join(', ');
  return (
    <div className="mb-3 space-y-2 text-xs">
      {later && (
        <div role="status" className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-amber-900">
          {t('A later version of this document replaced this one.')}{' '}
          <Link to={`/documents/${later.id}`} className="font-medium text-brand-600 hover:underline">{t('Open the latest version')}</Link>
        </div>
      )}
      {earlier && earlier.length > 0 && (
        <div className="rounded-lg border border-gray-200 bg-white px-3 py-2 text-gray-700">
          <p className="font-medium text-gray-900">{t('Earlier versions')}</p>
          <p className="mt-0.5 text-gray-500">{t('The clinic corrected this document: the versions it replaced are kept here.')}</p>
          <ul className="mt-1 space-y-0.5">
            {earlier.map(v => <li key={v.id}><Link to={`/documents/${v.id}`} className="text-brand-600 hover:underline">{name(v)}</Link></li>)}
          </ul>
        </div>
      )}
    </div>
  );
}
