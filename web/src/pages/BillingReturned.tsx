import { useEffect, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { afterReturn, BILLING_CHANNEL } from '../billing';
import { Wordmark } from '../components/Logo';
import { useI18n } from '../i18n';

/** How long the tab waits for the tab Spine is open in to answer, and then for its own closing. */
const ANSWER_MS = 600;

/**
 * Where the payment provider's own pages (the card, the invoices, cancelling) send the person back: they were opened in a tab of their own, so this page tells the tab
 * Spine is open in (which reads the plan again) and closes itself. A browser that does not let it close shows where Spine is; where no Spine tab answers (the provider's
 * page opened in this one), it goes on to the account page. It shows nothing of the account and asks for nothing, so it is drawn before any password.
 */
export function ReturnedView() {
  const { t } = useI18n();
  return (
    <div className="min-h-screen bg-gray-50">
      <header className="mx-auto flex max-w-6xl items-center px-5 py-5 sm:px-8"><Wordmark /></header>
      <main className="mx-auto max-w-xl px-5 pt-[14vh] sm:px-8">
        <h1 className="font-display text-[2rem] font-normal leading-tight text-gray-900">{t('You can close this tab.')}</h1>
        <p className="mt-4 text-lg text-gray-700">{t('Spine is open in the other one, with your plan as it is now.')}</p>
      </main>
    </div>
  );
}

export default function BillingReturned() {
  const [then, setThen] = useState<'wait' | 'note' | 'account'>('wait');
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') { setThen('account'); return; }
    const channel = new BroadcastChannel(BILLING_CHANNEL);
    let answered = false;
    channel.onmessage = (e: MessageEvent) => { if ((e.data as { kind?: unknown } | null)?.kind === 'here') answered = true; };
    channel.postMessage({ kind: 'returned' });
    const timer = window.setTimeout(() => {
      if (answered) window.close();
      // Still here: the browser kept the tab open, or there is no other tab.
      window.setTimeout(() => setThen(afterReturn(answered)), 200);
    }, ANSWER_MS);
    return () => { window.clearTimeout(timer); channel.close(); };
  }, []);
  if (then === 'account') return <Navigate to="/account" replace />;
  return then === 'note' ? <ReturnedView /> : <div className="min-h-screen bg-gray-50" />;
}
