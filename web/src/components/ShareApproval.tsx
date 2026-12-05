import { useState } from 'react';
import { useI18n } from '../i18n';
import { LanguageSwitcher } from './LanguageSwitcher';
import { ThemeSwitcher } from './ThemeSwitcher';

/**
 * A link the owner wants to approve is not opened until this browser is let in (SECURITY.md M-19): the reader asks the owner, waits while they decide (with the
 * code to read to them), or is told they were not approved and may ask again.
 */
export default function ShareApproval({ state, ask, error, code }: { state: 'needed' | 'pending' | 'denied'; ask: (note: string) => Promise<void>; error: string; code: string }) {
  const { t } = useI18n();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const send = async () => { setBusy(true); try { await ask(note); } finally { setBusy(false); } };
  return (
    <div className="min-h-screen flex items-center justify-center px-4">
      <div className="max-w-sm w-full text-center">
        <p className="text-gray-900 font-medium mb-2">{state === 'denied' ? t('Not approved') : t('Approval needed')}</p>
        {state === 'needed' && (
          <>
            <p className="text-gray-500 text-sm mb-4">{t('The person who shared this approves each browser before it opens. Send them a request.')}</p>
            <label htmlFor="req-note" className="block text-xs text-gray-500 text-left mb-1">{t('Who are you? (optional)')}</label>
            <input id="req-note" value={note} maxLength={120} onChange={e => setNote(e.target.value)} className="w-full text-sm border border-gray-200 rounded-lg px-3 py-2 mb-3" />
            <button disabled={busy} onClick={() => void send()} className="w-full bg-brand-600 text-white rounded px-4 py-2 text-sm font-medium hover:bg-brand-700 disabled:opacity-50">{t('Ask for access')}</button>
            {error && <p className="text-xs text-red-600 mt-3" role="alert">{t('Could not send the request')}</p>}
          </>
        )}
        {state === 'pending' && (
          <>
            <p className="text-gray-500 text-sm" role="status">{t('Your request was sent, for this browser only. It opens here when they approve.')}</p>
            <p className="text-gray-500 text-sm mt-2">{t('This usually takes as long as it takes them to open their phone. You can leave this page open.')}</p>
            {code && (
              <div className="mt-4">
                <p className="text-xs text-gray-500">{t('Your code')}</p>
                <p className="font-mono text-lg tracking-widest text-gray-900" data-testid="visitor-code">{code}</p>
                <p className="text-xs text-gray-500 mt-1">{t('Read it to the person who shared this link, so they can check that the request is yours.')}</p>
              </div>
            )}
          </>
        )}
        {state === 'denied' && (
          <>
            <p className="text-gray-500 text-sm mb-4" role="alert">{t('The person who shared this did not approve this request. Ask them for a new link, or to approve again.')}</p>
            <button disabled={busy} onClick={() => void send()} className="border border-gray-300 text-gray-800 rounded px-4 py-2 text-sm hover:bg-gray-50 disabled:opacity-50">{t('Ask again')}</button>
          </>
        )}
        <div className="mt-6 flex items-center justify-center gap-2"><LanguageSwitcher list="all" /><ThemeSwitcher /></div>
      </div>
    </div>
  );
}
