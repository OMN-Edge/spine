import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useI18n } from '../i18n';
import { useFormat } from '../format';
import { ChatButton, ChatFrame, Icon, iconButton, ICONS, useChatFrame, useSteppedAside } from './chat-frame';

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
  // The box is turned off, so there is nothing to give the focus to.
  const frame = useChatFrame(open, useRef<HTMLTextAreaElement>(null), false);
  const aside = useSteppedAside();
  if (!frame.mounted) return <ChatButton label={t('Ask your records')} aside={aside} onOpen={() => setOpen(true)} />;
  return (
    <ChatFrame frame={frame} top="sm:top-[4.25rem]" aria-label={t('Ask your records')}>
      <div className="flex items-center justify-between gap-3 border-b border-gray-100 px-4 py-3">
        <h2 className="text-[0.95rem] font-medium text-gray-900">{t('Ask your records')}</h2>
        <button type="button" onClick={() => setOpen(false)} aria-label={t('Close')} className={iconButton}><Icon d={ICONS.close} /></button>
      </div>
      <div data-chat-scroll className="flex-1 overflow-y-auto overscroll-contain px-4 py-4 space-y-4 text-sm">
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
    </ChatFrame>
  );
}
