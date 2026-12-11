import { useEffect, useRef } from 'react';
import { useI18n } from '../i18n';
import { action } from './buttons';

export interface PickOption { value: string; label: string; /** Shown at the end of the line (a count). */ hint?: string }

/** Whether the screen is a phone's: there the list is a sheet that stays until its button is pressed. */
const onPhone = () => typeof window !== 'undefined' && !!window.matchMedia?.('(max-width: 639px)').matches;

/**
 * A list that a button opens, of which one is chosen or, with `several`, any number (each line then has a box that is ticked). On a phone it is a sheet that comes up from the bottom
 * over the dimmed page, as tall as its lines need and no taller than most of the screen: its name, a line a choice, and a button at the bottom (`done`: what closing it shows) that
 * closes it, so nothing is small to press. On a wide screen it is a small list under the button; one of one choice closes when it is made, one of several stays until something else
 * is pressed. The holder is `relative`; `side` is the edge of it the wide list starts from.
 */
export default function PickList({ title, options, values, several = false, done, onChange, onClose, side = 'left' }: {
  title: string; options: PickOption[]; values: string[]; several?: boolean; done?: string; onChange: (value: string) => void; onClose: () => void; side?: 'left' | 'right';
}) {
  const { t } = useI18n();
  const box = useRef<HTMLDivElement>(null);
  // Set up once, whatever the holder passes at each of its draws: a list of several is drawn again at every tick, and starting over moved the keys' place back to the first ticked line.
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close.current(); } };
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) close.current(); };
    document.addEventListener('keydown', key);
    document.addEventListener('mousedown', away);
    // With keys the list starts at what is chosen. Not on a phone: there the line would stay tinted as if it were, ticked or not.
    if (!onPhone()) box.current?.querySelector<HTMLElement>('[aria-selected=true] button')?.focus();
    // Under a phone's sheet the page stays where it is: it moved under a finger on the dimmed part, the owner found.
    const root = document.documentElement;
    const was = root.style.overflow;
    if (onPhone()) root.style.overflow = 'hidden';
    return () => { document.removeEventListener('keydown', key); document.removeEventListener('mousedown', away); root.style.overflow = was; };
  }, []);
  return (
    <>
      <div aria-hidden className="fixed inset-0 z-40 touch-none bg-black/50 sm:hidden" />
      <div
        ref={box} role="dialog" aria-label={title} data-pick-list
        className={`fixed inset-x-0 bottom-0 z-50 flex max-h-[85dvh] flex-col rounded-t-2xl bg-white text-gray-900 shadow-lg max-sm:pb-[env(safe-area-inset-bottom)] sm:absolute sm:inset-x-auto sm:bottom-auto sm:top-full sm:max-h-none ${side === 'left' ? 'sm:left-0' : 'sm:right-0'} sm:mt-1 sm:w-64 sm:rounded-lg sm:border sm:border-gray-200`}
      >
        <h2 className="px-4 pb-2 pt-5 text-center font-display text-xl font-normal sm:hidden">{title}</h2>
        <ul role="listbox" aria-label={title} aria-multiselectable={several || undefined} className="min-h-0 flex-1 overflow-auto overscroll-contain px-4 text-base sm:max-h-72 sm:px-0 sm:py-1 sm:text-sm">
          {options.map(o => {
            const on = values.includes(o.value);
            return (
              <li key={o.value || 'all'} role="option" aria-selected={on} className="border-b border-gray-100 last:border-0 sm:border-0">
                <button
                  type="button" onClick={() => { onChange(o.value); if (!several && !onPhone()) onClose(); }}
                  className={`flex w-full items-center gap-2.5 py-3 text-left [@media(hover:hover)]:hover:bg-brand-50 focus:outline-none focus-visible:bg-brand-50 sm:px-3 sm:py-1.5 ${on ? 'font-medium' : ''}`}
                >
                  {several
                    ? <span aria-hidden className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-sm border text-[11px] leading-none ${on ? 'border-brand-600 bg-brand-600 text-white' : 'border-gray-400'}`}>{on ? '✓' : ''}</span>
                    : <span aria-hidden className="w-4 shrink-0 text-brand-700">{on ? '✓' : ''}</span>}
                  <span className="min-w-0 flex-1 break-words">{o.label}</span>
                  {o.hint && <span className="shrink-0 font-normal tabular-nums text-gray-500">{o.hint}</span>}
                </button>
              </li>
            );
          })}
        </ul>
        <button type="button" onClick={onClose} className={`${action({ size: 'lg' })} m-4 sm:hidden`}>{done ?? t('Done')}</button>
      </div>
    </>
  );
}
