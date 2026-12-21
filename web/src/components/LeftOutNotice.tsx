import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useI18n } from '../i18n';
import { PAGES_LEFT_OUT, type LeftOut } from '../api/left-out';
import { action } from './buttons';

/** What a link went without, one line a document: the words of the notice and of the app-link page, written once. */
export function LeftOutList({ leftOut }: { leftOut: LeftOut[] }) {
  const { t, tn } = useI18n();
  return (
    <ul className="mt-2 list-disc pl-5">
      {leftOut.map(d => (
        <li key={d.document_id}>
          <Link to={`/documents/${d.document_id}`} className="font-medium underline">{d.title || t('Untitled document')}</Link>
          {': '}{tn(d.pages.length, 'page {pages}', 'pages {pages}', { pages: d.pages.join(', ') })}
        </li>
      ))}
    </ul>
  );
}

/**
 * A link was made without the picture of some pages, because their file could not be read on this device. Said where the person is, whichever
 * screen made the link, until they close it.
 */
export default function LeftOutNotice() {
  const { t } = useI18n();
  const [leftOut, setLeftOut] = useState<LeftOut[] | null>(null);
  useEffect(() => {
    const on = (e: Event) => setLeftOut((e as CustomEvent<LeftOut[]>).detail);
    window.addEventListener(PAGES_LEFT_OUT, on);
    return () => window.removeEventListener(PAGES_LEFT_OUT, on);
  }, []);
  if (!leftOut) return null;
  return (
    <div role="status" className="mb-4 rounded-lg border border-brand-200 bg-brand-50 p-4 text-sm text-brand-900">
      <LeftOutWords leftOut={leftOut} />
      <div className="mt-3">
        <button type="button" onClick={() => setLeftOut(null)} className={action({ size: 'sm', kind: 'outlined' })}>{t('Close')}</button>
      </div>
    </div>
  );
}

/** The heading, the list and what to do, for the notice and for the app-link page. */
export function LeftOutWords({ leftOut }: { leftOut: LeftOut[] }) {
  const { t, tn } = useI18n();
  return (
    <>
      <p className="font-medium">{t('The link was made without some pictures')}</p>
      <p className="mt-1">{t('These pages could not be read on this device, so the link holds them without their picture:')}</p>
      <LeftOutList leftOut={leftOut} />
      <p className="mt-2">{tn(leftOut.length, 'To put the pictures back, upload that document again.', 'To put the pictures back, upload those documents again.')}</p>
    </>
  );
}
