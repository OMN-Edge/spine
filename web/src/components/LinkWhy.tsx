import type { LinkWhy } from '../api';
import { useI18n } from '../i18n';
import { tagName } from '../titles';
import { useTerms } from '../useListTitles';

/**
 * Why two documents are suggested as connected: the signals the data gave, as names and numbers. Never a sentence a model wrote and
 * never a claim about the care (FR-ORG-07, FR-ORG-08).
 */
export default function LinkWhyLine({ why }: { why: LinkWhy | null | undefined }) {
  const { t } = useI18n();
  const terms = useTerms();
  if (!why) return null;
  const parts = [
    why.tests && t('same test: {names}', { names: why.tests.join(', ') }),
    why.doctors && t('same doctor: {names}', { names: why.doctors.join(', ') }),
    why.same_provider && t('same provider'),
    why.tags && t('same tags: {names}', { names: why.tags.map(tag => tagName(tag, t, terms.tag)).join(', ') }),
    why.similarity !== undefined && why.similarity >= 0.5 && t('reads alike'),
    why.days_apart !== undefined && (why.days_apart === 0 ? t('the same day') : t('dates {n} days apart', { n: why.days_apart })),
  ].filter(Boolean);
  return parts.length > 0 ? <span>{parts.join(' · ')}</span> : null;
}
