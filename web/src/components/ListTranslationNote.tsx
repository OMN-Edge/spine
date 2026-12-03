import { Link } from 'react-router-dom';
import type { TranslationStop } from '../api';
import { useI18n } from '../i18n';
import { useBilling } from '../billing';

/**
 * One line above a list whose cards are not all in the reader's language: that their titles are being translated, or why translation
 * stopped and what starts it again, so a list half in one language and half in another is never left without a word. Nothing per card.
 */
export default function ListTranslationNote({ translating, stopped, className = '' }: { translating: boolean; stopped: TranslationStop | null; className?: string }) {
  const { t } = useI18n();
  const billing = useBilling();
  if (!translating && !stopped) return null;
  if (translating && !stopped) return <p role="status" className={`text-xs text-gray-500 ${className}`}>{t('Translating the titles…')}</p>;
  const plans = billing?.enabled && billing.prices ? <> <Link to="/plans" className="font-medium underline">{t('See the plans')}</Link></> : null;
  return (
    <p role="status" className={`rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-900 ${className}`}>
      {stopped === 'plan' ? <>{t('Your plan does not translate lists. The documents are shown as they were written.')}{plans}</>
        : stopped === 'service' ? t('Translation is not available right now. The documents are shown as they were written, and are translated when it is back.')
        : t('Translation has stopped for this account. The documents are shown as they were written.')}
    </p>
  );
}
