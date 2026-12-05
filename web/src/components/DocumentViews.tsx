import type { ReactNode } from 'react';
import { useI18n } from '../i18n';

export type PhoneView = 'paper' | 'read';

/**
 * A document's page, the owner's and a shared link's alike: what was read and the paper side by side from the medium width up, and on a phone two views, "What was read" and
 * "The paper" (in that order, as the two stand side by side), switched under the head and kept there while scrolling, the paper under the document's name and date. A page with no paper to show (a link without
 * scans) is what was read alone, with no switch. Each page keeps which view is open, so a detail pressed can send the reader to the paper.
 */
export default function DocumentViews({ view, onView, read, paper, title, byline, heading = 'h2', className = '', scrolls = false }: {
  view: PhoneView;
  onView: (view: PhoneView) => void;
  /** What was read: the summary, doctors, results and details. */
  read: ReactNode;
  /** The paper: the pages and their tools; null where there is none to show. */
  paper: ReactNode | null;
  title: string;
  byline: string;
  /** The level of the name above the paper on a phone: the owner's page has no other first heading there. */
  heading?: 'h1' | 'h2';
  className?: string;
  /** Each side scrolls by itself from the medium width up (the owner's page, which is as high as the window). */
  scrolls?: boolean;
}) {
  const { t } = useI18n();
  const Heading = heading;
  const own = scrolls ? 'md:overflow-y-auto' : '';
  return (
    <>
      {paper !== null && (
        <div role="tablist" aria-label={t('Views of this document')} className="md:hidden sticky top-0 z-10 -mx-4 mb-3 flex border-b border-gray-200 bg-gray-50/95 px-4 backdrop-blur">
          {([['read', t('What was read')], ['paper', t('The paper')]] as const).map(([key, name]) => (
            <button
              key={key} type="button" role="tab" aria-selected={view === key} onClick={() => onView(key)}
              className={`flex-1 border-b-[3px] py-2.5 text-sm ${view === key ? 'border-brand-600 font-semibold text-brand-700' : 'border-transparent text-gray-500'}`}
            >{name}</button>
          ))}
        </div>
      )}
      <div className={`flex flex-col md:flex-row gap-6 ${className}`}>
        <div className={`w-full shrink-0 flex-col gap-4 ${own} ${paper !== null ? `md:w-96 ${view === 'paper' ? 'hidden md:flex' : 'flex'}` : 'flex md:max-w-2xl'}`}>{read}</div>
        {paper !== null && (
          <div className={`flex-1 min-w-0 ${own} ${view === 'read' ? 'hidden md:block' : ''}`}>
            <div className="md:hidden mb-3">
              <p className="text-xs text-gray-500">{byline}</p>
              <Heading className="text-lg font-semibold text-gray-900 break-words">{title}</Heading>
            </div>
            {paper}
          </div>
        )}
      </div>
    </>
  );
}
