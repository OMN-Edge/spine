import { useI18n } from '../i18n';

/**
 * The buttons that turn a document's pages, the owner's page and a link's alike: each named "Page N" for a screen reader, the one shown marked as current, and
 * where the document's page is another of the file's (a document that starts on the file's third page) its place in the file as a tooltip. None for one page.
 */
export default function PageTabs({ pages, current, onChoose, className = '' }: { pages: Array<{ id: string; page_number: number }>; current: number; onChoose: (index: number) => void; className?: string }) {
  const { t } = useI18n();
  if (pages.length <= 1) return null;
  return (
    <div className={`flex flex-wrap gap-1 ${className}`}>
      {pages.map((p, i) => (
        <button
          key={p.id} type="button" onClick={() => onChoose(i)}
          aria-label={t('Page {n}', { n: i + 1 })} aria-current={i === current ? 'true' : undefined}
          title={p.page_number !== i + 1 ? t('Page {n} of the file', { n: p.page_number }) : undefined}
          className={`text-xs px-2 py-1 rounded ${i === current ? 'bg-brand-600 text-white' : 'bg-white border border-gray-200 text-gray-600 hover:border-gray-300'}`}
        >
          {i + 1}
        </button>
      ))}
    </div>
  );
}
