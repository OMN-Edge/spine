import { useI18n } from '../i18n';

/** Beside a person's name, the one who is the account itself: "You", where the list and the page would otherwise speak of them as of anyone else (F-12). */
export function YouMark() {
  const { t } = useI18n();
  return <span className="ml-2 align-middle rounded-full bg-brand-50 px-2 py-0.5 font-sans text-xs font-medium text-brand-800">{t('You')}</span>;
}
