import { useEffect, useState } from 'react';
import { api } from '../api';
import LegalText from '../components/LegalText';
import { PublicPage, usePublicOptions } from '../components/PublicPage';
import { screensIn, useI18n } from '../i18n';
import { Loading } from '../components/ui';

/**
 * The privacy notice, the terms, the intended purpose and the refund policy: public, read before there is an account. They are written in
 * English only, so a reader of another language is told so above the text, in their own.
 */
export default function LegalPage({ doc }: { doc: 'privacy' | 'terms' | 'purpose' | 'refunds' }) {
  const { t } = useI18n();
  const options = usePublicOptions();
  const [text, setText] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setText(null); setFailed(false);
    api.legal(doc).then(r => setText(r.markdown)).catch(() => setFailed(true));
  }, [doc]);
  return (
    <PublicPage options={options}>
      <div className="mx-auto max-w-6xl px-4 py-14 sm:px-6">
        <div className="max-w-2xl">
          {text === null && !failed && <Loading className="text-sm text-ink/60" />}
          {failed && <p className="text-sm text-red-600">{t('This text could not be loaded.')}</p>}
          {text !== null && <EnglishOnly />}
          {text !== null && <LegalText markdown={text} />}
        </div>
      </div>
    </PublicPage>
  );
}

/** The line above a text that exists in English only, in the reader's language; nothing where the screens are in English too. */
export function EnglishOnly() {
  const { t, lang } = useI18n();
  if (screensIn(lang) === 'en') return null;
  return <p className="mb-8 border-l-2 border-ink/25 pl-3 text-sm text-ink/70">{t('This text is in English only.')}</p>;
}
