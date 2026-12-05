import { useEffect, useRef } from 'react';
import { useI18n } from '../i18n';

export interface PickOption { value: string; label: string; /** Shown at the end of the line (a count). */ hint?: string }

/** Whether the screen is a phone's: there the list covers it and stays until Done. */
const onPhone = () => typeof window !== 'undefined' && !!window.matchMedia?.('(max-width: 639px)').matches;

/**
 * One thing chosen from a list that a button opens. On a phone the list covers the screen: its name, a line a choice with a tick on the chosen one, and Done at the bottom, so a long
 * list (a specialty for every doctor) has the whole screen and nothing is small to press. On a wide screen it is a small list under the button and closes when one is chosen. The
 * holder is `relative`; `side` is the edge of it the wide list starts from.
 */
export default function PickList({ title, options, value, onChange, onClose, side = 'left' }: { title: string; options: PickOption[]; value: string; onChange: (value: string) => void; onClose: () => void; side?: 'left' | 'right' }) {
  const { t } = useI18n();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) onClose(); };
    document.addEventListener('keydown', key);
    document.addEventListener('mousedown', away);
    box.current?.querySelector<HTMLElement>('[aria-selected=true] button')?.focus();
    return () => { document.removeEventListener('keydown', key); document.removeEventListener('mousedown', away); };
  }, [onClose]);
  return (
    <div
      ref={box} role="dialog" aria-label={title} data-pick-list
      className={`fixed inset-0 z-50 flex flex-col bg-white text-gray-900 max-sm:pb-[env(safe-area-inset-bottom)] max-sm:pt-[env(safe-area-inset-top)] sm:absolute sm:inset-auto sm:top-full ${side === 'left' ? 'sm:left-0' : 'sm:right-0'} sm:mt-1 sm:w-64 sm:rounded-lg sm:border sm:border-gray-200 sm:shadow-lg`}
    >
      <h2 className="px-4 pb-3 pt-6 text-center font-display text-xl font-normal sm:hidden">{title}</h2>
      <ul role="listbox" aria-label={title} className="min-h-0 flex-1 overflow-auto px-4 text-base sm:max-h-72 sm:px-0 sm:py-1 sm:text-sm">
        {options.map(o => (
          <li key={o.value || 'all'} role="option" aria-selected={o.value === value} className="border-b border-gray-100 last:border-0 sm:border-0">
            <button
              type="button" onClick={() => { onChange(o.value); if (!onPhone()) onClose(); }}
              className={`flex w-full items-baseline gap-2 py-3 text-left hover:bg-brand-50 focus:outline-none focus-visible:bg-brand-50 sm:px-3 sm:py-1.5 ${o.value === value ? 'font-medium' : ''}`}
            >
              <span aria-hidden className="w-4 shrink-0 text-brand-700">{o.value === value ? '✓' : ''}</span>
              <span className="min-w-0 flex-1 break-words">{o.label}</span>
              {o.hint && <span className="shrink-0 font-normal tabular-nums text-gray-500">{o.hint}</span>}
            </button>
          </li>
        ))}
      </ul>
      <button type="button" onClick={onClose} className="m-4 rounded bg-brand-600 px-4 py-2.5 text-base font-medium text-white hover:bg-brand-700 sm:hidden">{t('Done')}</button>
    </div>
  );
}
