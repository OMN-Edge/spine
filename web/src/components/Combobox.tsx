import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useI18n } from '../i18n';

export interface ComboOption {
  value: string;
  label: string;
  /** Shown beside the label, and searched too (a specialty, a count). */
  hint?: string;
  /** What the closed control shows where the label is too long for it (a language's name without its English one); the list keeps the label. */
  short?: string;
}

/** Text as it is searched: without case or accents. */
export const fold = (text: string) => text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

const FIELD = 'w-full border border-gray-300 rounded-lg px-3 py-1.5 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-brand-500 disabled:bg-gray-50 disabled:text-gray-500';

/**
 * What typed text stands for: the entry shown under those words, if there is one, else the text. A name typed as the list shows it is that
 * entry and not a second one beside it (a tag the app shows as "Medicație" is stored under another name).
 */
export const typedValue = (options: ComboOption[], text: string): string => options.find(o => fold(o.label) === fold(text.trim()))?.value ?? text.trim();

/** Above this many options, or where something new can be added, the list can be searched by typing; below, it is only chosen from. */
const SEARCH_ABOVE = 8;

/**
 * The app's one dropdown. A long list (more than eight options) or one that takes something new is typed into: the list narrows as you type
 * (case, accents and word order do not matter), arrows and Enter choose, Escape closes. With `newLabel` the typed text can also be added as
 * something new, which calls `onChange(text, true)`; a value that is not among the options is shown as it is. A short fixed list is only
 * chosen from, the same to look at: a click or Enter opens it, the arrows move, Enter or Space chooses, Escape closes.
 */
export function Combobox({ id, ariaLabel, options, value, onChange, placeholder, className = FIELD, wrapperClassName = 'relative w-full', listClassName = 'left-0 right-0', disabled, newLabel, commitOnBlur }: {
  id?: string;
  ariaLabel?: string;
  options: ComboOption[];
  value: string;
  onChange: (value: string, isNew?: boolean) => void;
  placeholder?: string;
  className?: string;
  wrapperClassName?: string;
  /** Where the list sits and how wide it is, when it should not be the box's width. */
  listClassName?: string;
  disabled?: boolean;
  /** Offers the typed text as a new entry, worded by this. */
  newLabel?: (text: string) => string;
  /** Typed text left in the box when focus moves on is taken as a new entry (a name being typed, not chosen). */
  commitOnBlur?: boolean;
}) {
  const { t } = useI18n();
  const listId = useId();
  const box = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [at, setAt] = useState(0);

  const chosen = options.find(o => o.value === value);
  const shown = chosen?.short ?? chosen?.label ?? value;
  const typed = query.trim();
  const searchable = newLabel !== undefined || options.length > SEARCH_ABOVE;

  const matches = useMemo(() => {
    const words = fold(typed).split(/\s+/).filter(Boolean);
    if (words.length === 0) return options;
    return options.filter(o => {
      const hay = fold(`${o.label} ${o.hint ?? ''}`);
      return words.every(w => hay.includes(w));
    });
  }, [options, typed]);

  // The entries on offer: the matches, then "add" for the typed text.
  const entries: Array<{ option?: ComboOption; add?: string }> = [
    ...matches.map(option => ({ option })),
    ...(newLabel && typed ? [{ add: typed }] : []),
  ];

  // A list that is only chosen from opens on what is chosen now; a searched one on its first match.
  useEffect(() => { setAt(searchable ? 0 : Math.max(0, options.findIndex(o => o.value === value))); }, [typed, open]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [open]);

  const pick = (entry: { option?: ComboOption; add?: string } | undefined) => {
    if (!entry) return;
    if (entry.option) onChange(entry.option.value);
    else if (entry.add) onChange(entry.add, true);
    setOpen(false);
    setQuery('');
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); if (!open) { setOpen(true); return; } setAt(i => Math.min(entries.length - 1, i + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setAt(i => Math.max(0, i - 1)); }
    else if ((e.key === 'Enter' || (!searchable && e.key === ' ')) && !open && !searchable) { e.preventDefault(); setOpen(true); }
    else if ((e.key === 'Enter' || (!searchable && e.key === ' ')) && open) { e.preventDefault(); pick(entries[at]); }
    else if (e.key === 'Escape' && open) { e.preventDefault(); e.stopPropagation(); setOpen(false); setQuery(''); }
  };

  return (
    <div ref={box} className={wrapperClassName}>
      {searchable ? (
        <input
          id={id} type="text" role="combobox" aria-label={ariaLabel} aria-expanded={open} aria-controls={listId} aria-autocomplete="list"
          autoComplete="off" disabled={disabled}
          // A list only chosen from has no keyboard on a touch screen, which covered the list; one that takes a new entry needs it.
          inputMode={newLabel === undefined && typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches ? 'none' : undefined}
          // Open, the box is for typing; what is chosen stays visible, greyed, until something is typed.
          placeholder={open ? shown || placeholder : placeholder}
          className={`${className} pr-7`}
          value={open ? query : shown}
          onChange={e => { setQuery(e.target.value); setOpen(true); }}
          onFocus={e => { setOpen(true); setQuery(''); e.currentTarget.select(); }}
          onClick={() => setOpen(true)}
          onBlur={() => { if (commitOnBlur && newLabel && typed && typed !== shown) onChange(typed, true); }}
          onKeyDown={onKey}
        />
      ) : (
        <button
          id={id} type="button" role="combobox" aria-label={ariaLabel} aria-expanded={open} aria-controls={listId} aria-haspopup="listbox"
          disabled={disabled} className={`${className} pr-7 text-left truncate`}
          onClick={() => setOpen(o => !o)} onKeyDown={onKey}
        >
          {shown ? shown : <span className="text-gray-500">{placeholder ?? '\u00a0'}</span>}
        </button>
      )}
      <span aria-hidden className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-gray-500 text-xs">▾</span>
      {open && (
        <ul id={listId} role="listbox" className={`absolute z-50 ${listClassName} mt-1 max-h-60 overflow-auto bg-white border border-gray-200 rounded-lg shadow-lg py-1 text-sm`}>
          {entries.length === 0 && <li className="px-3 py-1.5 text-gray-500">{t('No match')}</li>}
          {entries.map((entry, i) => (
            <li
              key={entry.option ? `o-${entry.option.value}` : 'add'} role="option" aria-selected={entry.option ? entry.option.value === value : false}
              onMouseDown={e => { e.preventDefault(); pick(entry); }} onMouseEnter={() => setAt(i)}
              className={`px-3 py-1.5 cursor-pointer flex items-baseline justify-between gap-3 ${i === at ? 'bg-brand-50' : ''} ${entry.add ? 'text-brand-700' : 'text-gray-900'}`}
            >
              {entry.option ? (
                <>
                  <span className={`min-w-0 break-words ${entry.option.value === value ? 'font-medium' : ''}`}>{entry.option.label}</span>
                  {entry.option.hint && <span className="text-xs text-gray-500 shrink-0">{entry.option.hint}</span>}
                </>
              ) : <span>{newLabel!(entry.add!)}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * Several values, shown as chips, added by choosing from the options or typing a new one. The value is the list.
 */
export function ChipPicker({ id, ariaLabel, options, value, onChange, placeholder, newLabel }: {
  id?: string;
  ariaLabel?: string;
  options: ComboOption[];
  value: string[];
  onChange: (value: string[]) => void;
  placeholder?: string;
  newLabel?: (text: string) => string;
}) {
  const { t } = useI18n();
  const left = options.filter(o => !value.some(v => fold(v) === fold(o.value)));
  const said = (v: string) => options.find(o => o.value === v)?.label ?? v;
  return (
    <div className="space-y-2">
      {value.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {value.map(v => (
            <span key={v} className="inline-flex items-center gap-1 rounded-full bg-gray-100 text-gray-700 text-xs pl-2.5 pr-1.5 py-0.5">
              {said(v)}
              <button type="button" aria-label={t('Remove {name}', { name: said(v) })} className="text-gray-500 hover:text-red-600" onClick={() => onChange(value.filter(x => x !== v))}>✕</button>
            </span>
          ))}
        </div>
      )}
      <Combobox
        id={id} ariaLabel={ariaLabel} options={left} value="" placeholder={placeholder} newLabel={newLabel}
        onChange={(v, isNew) => { const name = isNew ? typedValue(options, v) : v.trim(); if (name && !value.some(x => fold(x) === fold(name))) onChange([...value, name]); }}
      />
    </div>
  );
}
