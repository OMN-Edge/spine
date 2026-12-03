import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useI18n } from '../i18n';
import { useFormat } from '../format';
import { STEPPED_ASIDE, useTuckedWhileReading } from './chat-bubble';

/**
 * The assistant in the demo, to be seen and not used (the owner, 2026-11-27): the demo's core has no model (`core.worker.ts`, nothing leaves
 * the visitor's device), so the panel shows one question asked of the demo's own papers and the answer the assistant gives to it, with
 * the box to ask a new one turned off and saying why. The values are every TSH the demo's papers hold, as printed: its three thyroid sheets and the
 * annual check-up's panel (`core/src/testing/clinic/specs.ts`), the four Trends draws.
 */
const TSH = [
  { date: '2025-02-17', value: '9.80', place: 'above' },
  { date: '2025-06-02', value: '5.10', place: 'above' },
  { date: '2025-11-24', value: '2.30', place: 'within' },
  { date: '2025-12-15', value: '2.1', place: 'within' },
] as const;

export function demoAnswer(t: (s: string, v?: Record<string, string | number>) => string, date: (iso: string) => string): string[] {
  return [
    ...TSH.map(p => {
      // The value as the sheet prints it, as Trends and the assistant show one in every language.
      const at = { date: date(p.date), value: p.value };
      return p.place === 'above' ? t('On {date}: {value} µIU/mL, above the range the sheet prints (0.40 – 4.00).', at) : t('On {date}: {value} µIU/mL, within the range the sheet prints.', at);
    }),
    t('What this means for you is your doctor’s to say.'),
  ];
}

export default function DemoAsk() {
  const { t } = useI18n();
  const format = useFormat();
  const [open, setOpen] = useState(false);
  // On a phone it steps aside while the page is read downwards, as the account's button does (F-11).
  const tucked = useTuckedWhileReading();
  if (!open) {
    return (
      <button
        type="button" onClick={() => setOpen(true)} aria-label={t('Ask your records')}
        className={`[body[data-nav-open]_&]:hidden fixed bottom-24 right-5 z-30 flex items-center sm:bottom-5 gap-2 rounded-full border border-gray-200 bg-white/95 p-3 sm:py-2.5 sm:pl-3.5 sm:pr-4 text-sm text-gray-700 shadow-md backdrop-blur transition hover:shadow-lg hover:text-gray-900 ${tucked ? STEPPED_ASIDE : ''}`}
      >
        <svg viewBox="0 0 24 24" className="h-4 w-4 text-brand-600" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8L12 3zM18 15l.8 2.2L21 18l-2.2.8L18 21l-.8-2.2L15 18l2.2-.8L18 15z" />
        </svg>
        <span className="hidden sm:inline">{t('Ask')}</span>
      </button>
    );
  }
  return (
    <aside role="complementary" aria-label={t('Ask your records')} className="fixed inset-0 z-40 flex flex-col bg-white sm:inset-auto sm:bottom-3 sm:right-3 sm:top-[4.25rem] sm:w-[25rem] sm:rounded-xl sm:border sm:border-gray-200 sm:shadow-[0_10px_40px_-12px_rgba(15,23,42,0.2)]">
      <div className="flex items-center justify-between gap-3 border-b border-gray-100 px-4 py-3">
        <h2 className="text-[0.95rem] font-medium text-gray-900">{t('Ask your records')}</h2>
        <button type="button" onClick={() => setOpen(false)} aria-label={t('Close')} className="rounded-lg p-1.5 text-gray-500 hover:bg-gray-100 hover:text-gray-700">
          <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
        </button>
      </div>
      <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4 text-sm">
        <p className="text-xs text-gray-500">{t('An example: what the assistant answers when asked about the demo’s papers.')}</p>
        <p className="ml-auto max-w-[85%] rounded-2xl rounded-br-md bg-brand-600 px-3.5 py-2 text-white">{t('How has my TSH changed?')}</p>
        <div className="space-y-2 text-gray-900">
          {demoAnswer(t, format.date).map(line => <p key={line}>{line}</p>)}
          <p><Link to="/trends?name=tsh" onClick={() => setOpen(false)} className="text-brand-700 underline">{t('See it drawn on Trends')}</Link></p>
        </div>
      </div>
      <div className="border-t border-gray-100 px-4 py-3">
        <input type="text" disabled aria-label={t('Your question')} placeholder={t('Ask about your records, or paste a file…')} className="w-full rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-sm" />
        <p className="mt-2 text-xs text-gray-500">{t('The demo answers no new questions, and its papers do not leave this device; a file you add to it is read by the AI model, as in an account. In your own account you ask about your own papers.')}</p>
      </div>
    </aside>
  );
}
