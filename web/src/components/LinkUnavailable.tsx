import { useI18n } from '../i18n';
import { LanguageSwitcher } from './LanguageSwitcher';
import { ThemeSwitcher } from './ThemeSwitcher';
import { Wordmark } from './Logo';

/**
 * A link or a card that does not open, wherever it is found out (on the way in, or when its list cannot be read): whose it was (Spine's name), what happened and
 * what to do, in the page's normal type and in the reader's language, with the choice of language and theme. Not two grey lines on an empty page (F-31).
 */
export default function LinkUnavailable({ message, title }: { message: string; title?: string }) {
  const { t } = useI18n();
  return (
    <div className="min-h-screen flex items-center justify-center px-4">
      <div className="text-center max-w-sm">
        <Wordmark className="mb-8" />
        <h1 className="text-lg text-gray-900 font-medium mb-2">{title ?? t('Link unavailable')}</h1>
        <p className="text-gray-700">{message}</p>
        <div className="mt-8 flex items-center justify-center gap-2"><LanguageSwitcher list="all" /><ThemeSwitcher /></div>
      </div>
    </div>
  );
}
