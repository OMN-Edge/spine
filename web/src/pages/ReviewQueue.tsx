import { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { api, type Document, type UploadSummary } from '../api';
import { groupForReview, reviewRow } from '../review-queue';
import { useListTitles } from '../useListTitles';
import SpineLog from '../components/SpineLog';
import ListTranslationNote from '../components/ListTranslationNote';
import { useI18n } from '../i18n';
import { useFormat } from '../format';
import { useScreen } from '../components/ChatProvider';

/** How many documents of an upload the queue lists before "Show the other …". */
const LISTED = 5;

export default function ReviewQueue() {
  const { t, tn } = useI18n();
  const format = useFormat();
  const [docs, setDocs] = useState<Document[]>([]);
  const [uploads, setUploads] = useState<UploadSummary[]>([]);
  const [loading, setLoading] = useState(true);
  // The queue is the first list a person reads after adding, and what they came to: its titles are translated into the screen's language as it is shown (F-19).
  const { titleOf, translating, stopped } = useListTitles(docs.map(d => d.id));
  // The groups whose every document is listed; the others show their first few and how many more.
  const [whole, setWhole] = useState<string[]>([]);

  useScreen({ page: 'review', documentIds: docs.slice(0, 30).map(d => d.id) });

  useEffect(() => {
    Promise.all([api.documents.listAll({ reviewed: 'false' }), api.sourceFiles.list().catch(() => [] as UploadSummary[])])
      .then(([waiting, files]) => { setDocs(waiting); setUploads(files); })
      .finally(() => setLoading(false));
  }, []);

  if (loading) return <p className="text-gray-500 text-sm">{t('Loading…')}</p>;
  const groups = groupForReview(docs, uploads);
  // With many groups only the newest is open: the rest are one line each until opened.
  const folded = groups.length > 3;

  return (
    <div>
      <h1 className="font-display text-[1.75rem] leading-tight font-normal text-gray-900 mb-2">{t('Review queue')}</h1>
      {docs.length > 0 && <p className="text-sm text-gray-700 mb-1">{tn(docs.length, '{n} document to review', '{n} documents to review')}</p>}
      <p className="text-sm text-gray-500 mb-6">
        {docs.length > 10
          ? t('Compare each with its pages, correct what is wrong, mark it reviewed.')
          : t('Documents you have not marked reviewed yet. Open one, compare what was read with its pages, correct what is wrong, and mark it reviewed.')}
      </p>
      {/* Titles still in the papers' language say they are being translated, as the timeline's do (seen re-rendering F-19: Romanian titles on an English screen for some seconds, with no word why). */}
      <ListTranslationNote translating={translating} stopped={stopped} className="-mt-3 mb-4" />

      {docs.some(d => (d.to_check ?? 0) > 0) && (
        <p className="mb-6"><Link to="/review/fields" className="inline-block rounded border border-gray-300 bg-white px-4 py-1.5 text-sm text-gray-800 hover:bg-gray-50">{t('Check the {n} values read with low confidence', { n: docs.reduce((n, d) => n + (d.to_check ?? 0), 0) })}</Link></p>
      )}

      {docs.length === 0 ? (
        <div className="text-center py-16 text-gray-500">
          <p>{t('All caught up. No documents need review.')}</p>
        </div>
      ) : (
        <div className="space-y-6">
          {groups.map((group, g) => (
            <details key={group.uploadId} open={!folded || g === 0} className="group/upload">
              <summary className="mb-3 flex cursor-pointer list-none items-baseline gap-2 text-sm">
                <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4 shrink-0 self-center text-gray-600 transition-transform group-open/upload:rotate-90" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round"><path d="M9 6l6 6-6 6" /></svg>
                <span className="min-w-0 truncate font-medium text-gray-900">{group.name ?? t('A file')}</span>
                <span className="shrink-0 text-gray-500">{t('{reviewed} of {total} reviewed', { reviewed: group.reviewed, total: group.total })}</span>
              </summary>
              {/* Loose vertebrae: these have not joined the spine yet. Reviewing one adds it to the timeline's. */}
              <SpineLog
                loose
                items={(whole.includes(group.uploadId) ? group.docs : group.docs.slice(0, LISTED)).map(doc => {
                  const row = reviewRow({ ...doc, title: titleOf(doc) ?? doc.title }, t);
                  return {
                    id: doc.id,
                    state: 'unreviewed' as const,
                    children: (
                      // The whole row is the link.
                      <Link to={`/documents/${doc.id}?edit=1`} className="block bg-white border border-amber-200 rounded-lg px-4 py-3 hover:border-amber-300 hover:shadow-sm transition-all">
                        <p className="flex items-baseline gap-3 text-sm">
                          <span className="shrink-0 whitespace-nowrap font-medium text-gray-900">{doc.doc_date ? format.date(doc.doc_date) : t('No date')}</span>
                          <span className="min-w-0 truncate text-gray-700">{[row.kind, row.clinic].filter(Boolean).join(' · ')}</span>
                        </p>
                        {(row.title || doc.to_check) ? (
                          <p className="mt-0.5 truncate text-xs text-gray-500">
                            {[row.title, doc.to_check ? tn(doc.to_check, '{n} value to check', '{n} values to check') : null].filter(Boolean).join(' · ')}
                          </p>
                        ) : null}
                      </Link>
                    ),
                  };
                })}
              />
              {group.docs.length > LISTED && !whole.includes(group.uploadId) && (
                <button type="button" onClick={() => setWhole(prev => [...prev, group.uploadId])} className="mt-2 ml-10 text-sm text-brand-700 hover:underline">
                  {t('Show the other {n}', { n: group.docs.length - LISTED })}
                </button>
              )}
            </details>
          ))}
        </div>
      )}
    </div>
  );
}
