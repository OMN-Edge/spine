import type { ReactNode } from 'react';
import { useI18n } from '../i18n';
import type { useTranslation } from '../i18n/useTranslation';
import AiLabel from './AiLabel';
import { labelClass } from './ui';

type Translation = ReturnType<typeof useTranslation>;

/**
 * Where a document stands in its reader's language, the owner's page and a link's alike: translating (with a spinner), or translated with the switch to the
 * original, and, when it could not be done whole, that only part was or none was. `said` is the line beside the switch in the page's own words: the owner reads
 * "Translated from", a link's reader the warning that the original prevails, which is deliberate there.
 */
export function TranslationLine({ tr, said }: { tr: Translation; said: string }) {
  const { t } = useI18n();
  return (
    <>
      {(tr.translating || tr.active) && (
        <p className="text-xs text-gray-500 mt-1 flex flex-wrap items-center gap-1.5" role="status">
          {tr.translating && <span aria-hidden="true" className="inline-block h-3 w-3 rounded-full border-2 border-brand-500 border-t-transparent animate-spin" />}
          {tr.translating ? t('Translating…') : said}{' '}
          {tr.active && (
            <button type="button" onClick={() => tr.setShowOriginal(o => !o)} className="text-brand-600 hover:underline">
              {tr.showOriginal ? t('Show translation') : t('Show original')}
            </button>
          )}
        </p>
      )}
      {tr.partial && <p className="text-xs text-gray-500 mt-1">{t('Only part of this document could be translated. The rest is shown in the original.')}</p>}
      {tr.failed && <p className="text-xs text-gray-500 mt-1">{t('Could not translate this document. Showing the original.')}</p>}
    </>
  );
}

/** The document's own words under their translation, folded. */
function Original({ text }: { text: string }) {
  const { t } = useI18n();
  return (
    <details className="mt-2 text-xs text-gray-500">
      <summary className="cursor-pointer">{t('Original text')}</summary>
      <p className="mt-1 whitespace-pre-wrap">{text}</p>
    </details>
  );
}

/**
 * The head of a document's page, the owner's and a link's alike: its name, who and when, the episode, where its translation stands, the tags, the summary and the notes,
 * and under a translated summary or note the original. `heading` is the level the page's outline needs (the owner's page has no other `h1`; a link's has its own above).
 * `waiting` makes the translated parts pulse until they have come.
 */
export function DocumentHead({ heading: Heading, title, badge, byline, sentBy, episode, translation, tags, summary, summaryBy, notes, original, waiting = false }: {
  heading: 'h1' | 'h2';
  title: string;
  /** Beside the name (the owner's "Reviewed"). */
  badge?: ReactNode;
  byline: string;
  /** Who sent it, where a clinic's app did: the inbox's name (`sent_by`). */
  sentBy?: string | null;
  episode?: ReactNode;
  translation?: ReactNode;
  tags: string[];
  summary: string | null;
  /** `clinic`: the summary is the clinic's own words, not a model's, so it carries no AI label (a translation of it still does). */
  summaryBy?: 'clinic' | null;
  notes: string | null;
  /** The document's own summary and notes, given only while a translation is shown. */
  original?: { summary: string | null; notes: string | null } | null;
  waiting?: boolean;
}) {
  const { t } = useI18n();
  const pulse = waiting ? 'animate-pulse motion-reduce:animate-none' : '';
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 mb-1">
        <Heading className={`text-lg font-semibold text-gray-900 break-words min-w-0 ${pulse}`}>{title}</Heading>
        {badge}
      </div>
      <p className="text-sm text-gray-500">{byline}</p>
      {sentBy && <p className="text-xs text-gray-500 mt-1">{t('Sent by {name}', { name: sentBy })}</p>}
      {episode && <p className="text-xs text-gray-500 mt-1">{episode}</p>}
      {translation}
      {tags.length > 0 && (
        <div className="flex flex-wrap gap-1 mt-2">
          {tags.map((tag, i) => <span key={i} className="text-xs bg-gray-100 text-gray-600 px-2 py-0.5 rounded-full">{tag}</span>)}
        </div>
      )}
      {summary && <p className={`text-sm text-gray-700 leading-relaxed mt-4 ${pulse}`}>{(summaryBy !== 'clinic' || (original?.summary && summary !== original.summary)) && <AiLabel className="mr-1.5" />}{summary}</p>}
      {original?.summary && summary !== original.summary && <Original text={original.summary} />}
      {notes && (
        <div id="section-notes" className="mt-4 rounded-lg transition-shadow">
          <p className={labelClass}>{t('Notes')}</p>
          <p className={`text-sm text-gray-700 whitespace-pre-wrap ${pulse}`}>{notes}</p>
          {original?.notes && notes !== original.notes && <Original text={original.notes} />}
        </div>
      )}
    </>
  );
}
