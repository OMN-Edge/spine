import { Link } from 'react-router-dom';
import { useI18n } from '../i18n';
import { useFormat } from '../format';
import { documentTitle } from '../titles';
import { Notice } from './AuthCard';

/**
 * A visit a clinic's app corrected (docs/integrations.md, "Correcting a visit"): the documents of the latest version stand in the lists, and keep the documents of the earlier
 * visit beside them, each one openable (by visit, not by document: a visit of several files is one version); an earlier version opened by its address says a later one replaced it,
 * and names the first document of that visit that is shown. Only the owner's page has this: a link's reader is shown
 * the latest version and nothing else of the visit.
 */
export interface DocumentVersion { id: string; title: string | null; doc_date: string | null; provider?: string | null; doc_type?: string | null }

export function DocumentVersions({ earlier, later }: { earlier?: DocumentVersion[]; later?: DocumentVersion | null }) {
  const { t } = useI18n();
  const format = useFormat();
  if (!later && !(earlier && earlier.length > 0)) return null;
  const name = (v: DocumentVersion) => [documentTitle(v, t), v.doc_date ? format.date(v.doc_date) : null].filter(Boolean).join(', ');
  return (
    <div className="mb-3 text-xs">
      {later && (
        <Notice kind="notice">
          {t('Replaced by a later version of this visit.')}{' '}
          <Link to={`/documents/${later.id}`} className="font-medium text-brand-600 hover:underline">{t('Open the latest version')}</Link>
          {' '}{t('A link made before it was replaced no longer shows it; a link made now holds the latest version.')}
        </Notice>
      )}
      {earlier && earlier.length > 0 && (
        <div className="rounded-lg border border-gray-200 bg-white px-3 py-2 text-gray-700">
          <p className="font-medium text-gray-900">{t('Earlier versions of this visit')}</p>
          <p className="mt-0.5 text-gray-500">{t('The clinic corrected this visit: the versions it replaced are kept here.')}</p>
          <ul className="mt-1 space-y-0.5">
            {earlier.map(v => <li key={v.id}><Link to={`/documents/${v.id}`} className="text-brand-600 hover:underline">{name(v)}</Link></li>)}
          </ul>
        </div>
      )}
    </div>
  );
}
