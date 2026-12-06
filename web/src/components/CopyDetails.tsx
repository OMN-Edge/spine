import { useState } from 'react';
import { useI18n } from '../i18n';
import { action } from './buttons';

/**
 * Puts a short report on the clipboard for the person to send to support. Where the browser refuses the clipboard, the report is shown to
 * be selected and copied by hand.
 */
export default function CopyDetails({ report }: { report: string }) {
  const { t } = useI18n();
  const [state, setState] = useState<'idle' | 'copied' | 'manual'>('idle');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(report);
      setState('copied');
    } catch {
      setState('manual');
    }
  };
  return (
    <div>
      <button type="button" onClick={() => void copy()} className={action({ kind: 'outlined', full: true })}>
        {state === 'copied' ? t('Copied') : t('Copy details for support')}
      </button>
      <details className="mt-2 text-xs text-gray-500">
        <summary className="cursor-pointer">{t('What is copied')}</summary>
        <pre className="mt-1 whitespace-pre-wrap break-words rounded-lg bg-gray-50 p-2 font-mono text-gray-700">{report}</pre>
      </details>
      {state === 'manual' && (
        <textarea readOnly rows={7} value={report} aria-label={t('Details for support')} onFocus={e => e.currentTarget.select()}
          className="mt-3 w-full rounded-lg border border-gray-300 bg-white p-2 font-mono text-xs text-gray-700" />
      )}
    </div>
  );
}
