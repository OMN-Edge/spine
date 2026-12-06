import { useEffect, useId, useRef, useState } from 'react';
import { LANGUAGE_NAMES, isReaderLanguage } from 'spine-core/languages';
import { fold } from './Combobox';
import { LANGUAGES, languageChoice, useI18n } from '../i18n';

/** The look of a control in the top bar that holds a value which matters on the screen (whose records are open). */
export const TOP_BAR_CONTROL = 'rounded border border-gray-300 bg-white px-3 py-1 text-sm text-gray-700 hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-brand-500';

const NONE: string[] = [];

/** The width of the open list (`w-64`), in pixels. */
const LIST_WIDTH = 256;

/** Which way the open list grows: back from the button's right edge where there is room for it on that side, else forward from the left edge. */
export function listSide(button: { left: number; right: number }): 'left' | 'right' {
  return button.right - LIST_WIDTH >= 0 ? 'left' : 'right';
}

/**
 * Which languages the list offers. `screens`: the languages the screens are written in, where there is no document to translate (the public
 * pages, signing in). `more`: those, then a row that opens every language, where there are documents (the app, the demo). `all`: every
 * language at once, where the reader is someone a link was sent to and their language is the point (a share's page, a card).
 */
export type LanguageList = 'screens' | 'more' | 'all';

/** The rows of the open list: the short one is the languages the screens are written in; the long one is every language whose name, in any spelling, holds each word typed (`note` is what a language with no screens is marked with, so it can be typed too). */
export function languageRows(view: 'short' | 'long', query = '', note = '', reader = false) {
  // On a share's reader's pages the screens are written in the reader's languages too (T-64).
  const rows = reader ? LANGUAGES.map(l => ({ ...l, screens: l.screens || isReaderLanguage(l.code) })) : LANGUAGES;
  if (view === 'short') return rows.filter(l => l.screens);
  const words = fold(query.trim()).split(/\s+/).filter(Boolean);
  return rows.filter(l => { const hay = fold(`${languageChoice(l.code)} ${l.screens ? '' : note}`); return words.every(w => hay.includes(w)); });
}

/** The device's own language, as one of the list's codes, or null where the list has no such language. */
export function deviceLanguage(browser: string | undefined = typeof navigator === 'undefined' ? undefined : navigator.language): string | null {
  const code = (browser ?? '').slice(0, 2).toLowerCase();
  return LANGUAGES.some(l => l.code === code) ? code : null;
}

/**
 * The long list with the languages a reader most likely wants first: the device's own, then the ones the documents were written in. Each is marked in the list, so a doctor abroad sees
 * which is theirs and which is the paper's. Only where nothing is typed: a search keeps its own order.
 */
export function markedFirst<L extends { code: string }>(rows: L[], device: string | null, documents: string[]): L[] {
  const rank = (l: L) => (l.code === device ? 0 : documents.includes(l.code) ? 1 : 2);
  return [...rows].sort((a, b) => rank(a) - rank(b));
}

/** What a place's list opens on, and whether its short list ends in the row that opens the long one. */
export const opensOn = (list: LanguageList): 'short' | 'long' => (list === 'all' ? 'long' : 'short');
export const offersMore = (list: LanguageList, view: 'short' | 'long') => view === 'short' && list === 'more';

/**
 * The language, as its own name and an arrow: a thing set once, so it is words and not a field (docs/design.md, the shapes). The list is wider
 * than the button, so it opens towards the side with room, worked out from where the button is on the screen: from the right edge in a
 * corner (the top bar), from the left where the button starts a row at the screen's left edge (a phone's menu, a share's page). A place is
 * not told, since a page's layout changes with the width of the screen, and it was cut off at the edge each time one was wrong.
 */
export function LanguageSwitcher({ className = '', list = 'more', documents = NONE }: { className?: string; list?: LanguageList; /** The languages the documents on the page were written in (a share's list): marked in the list. */ documents?: string[] }) {
  const { lang, setLang, t, readerPages } = useI18n();
  const listId = useId();
  const holder = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [side, setSide] = useState<'left' | 'right'>('left');
  const [view, setView] = useState<'closed' | 'short' | 'long'>('closed');
  const [query, setQuery] = useState('');
  const [at, setAt] = useState(0);

  const measure = () => { const r = holder.current?.getBoundingClientRect(); if (r) setSide(listSide(r)); };
  useEffect(() => {
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);
  useEffect(() => {
    if (view === 'closed') return;
    const away = (e: MouseEvent) => { if (!holder.current?.contains(e.target as Node)) setView('closed'); };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [view]);
  useEffect(() => { if (view === 'long') search.current?.focus(); }, [view]);

  const short = languageRows('short', '', '', readerPages);
  const device = deviceLanguage();
  const long = languageRows('long', query, t('documents only'), readerPages);
  const rows = view === 'long' ? (query.trim() ? long : markedFirst(long, device, documents)) : short;
  // What a language is marked with: the device's own, the documents', and one the screens are not written in.
  const notes = (l: { code: string; screens: boolean }) => [l.code === device ? t('device language') : '', documents.includes(l.code) ? t('documents’ language') : '', view === 'long' && !l.screens ? t('documents only') : ''].filter(Boolean).join(', ');
  const more = view !== 'closed' && offersMore(list, view);
  const count = rows.length + (more ? 1 : 0);

  const show = (which: 'short' | 'long') => {
    measure();
    setQuery('');
    setAt(which === 'short' ? Math.max(0, short.findIndex(l => l.code === lang)) : 0);
    setView(which);
  };
  const close = () => { setView('closed'); button.current?.focus(); };
  const choose = (i: number) => {
    if (more && i === rows.length) { show('long'); return; }
    const chosen = rows[i];
    if (!chosen) return;
    setLang(chosen.code);
    close();
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (view === 'closed') { if (e.key === 'ArrowDown') { e.preventDefault(); show(opensOn(list)); } return; }
    if (e.key === 'ArrowDown') { e.preventDefault(); setAt(i => Math.min(count - 1, i + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setAt(i => Math.max(0, i - 1)); }
    else if (e.key === 'Enter' || (view === 'short' && e.key === ' ')) { e.preventDefault(); choose(at); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    else if (e.key === 'Tab') setView('closed');
  };
  const row = (i: number) => `px-3 py-1.5 cursor-pointer flex items-baseline justify-between gap-3 ${i === at ? 'bg-brand-50' : ''}`;

  return (
    <span ref={holder} className={`relative inline-block ${className}`} onKeyDown={onKey}>
      <button
        ref={button} type="button" aria-haspopup="listbox" aria-expanded={view !== 'closed'} aria-controls={listId}
        onClick={() => (view === 'closed' ? show(opensOn(list)) : setView('closed'))}
        className="inline-flex items-center gap-1 whitespace-nowrap rounded px-1 py-1.5 text-sm opacity-80 hover:opacity-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
      >
        <span className="sr-only">{t('Language')}: </span>{LANGUAGES.find(l => l.code === lang)?.name ?? lang}<span aria-hidden className="text-xs opacity-60">▾</span>
      </button>
      {view !== 'closed' && (
        <div className={`absolute z-50 mt-2 ${side === 'left' ? 'right-0' : 'left-0'} ${view === 'long' ? 'w-64' : 'w-52'} rounded-lg border border-gray-200 bg-white py-1 text-left text-sm font-normal text-gray-900 shadow-lg`}>
          {view === 'long' && (
            <div className="px-2 pb-1 pt-1">
              <input
                ref={search} type="text" role="combobox" aria-label={t('Search languages')} aria-expanded aria-controls={listId} aria-autocomplete="list" autoComplete="off"
                // On a touch screen the keyboard would cover the list, which is short enough to scroll.
                inputMode={typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches ? 'none' : undefined}
                placeholder={t('Search languages')} value={query} onChange={e => { setQuery(e.target.value); setAt(0); }}
                className="w-full rounded border border-gray-300 bg-white px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500"
              />
            </div>
          )}
          <ul id={listId} role="listbox" aria-label={t('Language')} className="max-h-60 overflow-auto">
            {view === 'long' && rows.length === 0 && <li className="px-3 py-1.5 text-gray-500">{t('No match')}</li>}
            {rows.map((l, i) => (
              <li key={l.code} role="option" lang={l.code} aria-selected={l.code === lang} onMouseDown={e => { e.preventDefault(); choose(i); }} onMouseEnter={() => setAt(i)} className={row(i)}>
                <span className={`min-w-0 break-words ${l.code === lang ? 'font-medium' : ''}`}>{view === 'long' ? languageChoice(l.code, lang) : l.name}</span>
                {notes(l) && <span lang={lang} className="max-w-[55%] text-right text-xs text-gray-500">{notes(l)}</span>}
                {view === 'short' && l.code === lang && <span aria-hidden className="text-brand-700">✓</span>}
              </li>
            ))}
            {more && (
              <li role="option" aria-selected={false} onMouseDown={e => { e.preventDefault(); choose(rows.length); }} onMouseEnter={() => setAt(rows.length)} className={`${row(rows.length)} mt-1 border-t border-gray-100 pt-2 text-gray-600`}>
                {t('More, for documents…')}
              </li>
            )}
          </ul>
        </div>
      )}
    </span>
  );
}

const NOTICE_KEY = 'spine.lang-notice';

/**
 * In a language the screens are not written in, a line at the top of every page says that they are in English and that documents are
 * translated into it. Closed, it stays closed for that language in this browser.
 */
export function LanguageNotice() {
  const { lang, screens, t } = useI18n();
  const [closed, setClosed] = useState<string | null>(() => { try { return localStorage.getItem(NOTICE_KEY); } catch { return null; } });
  if (screens === lang || closed === lang) return null;
  // In English, as the sentence around it is.
  const name = LANGUAGE_NAMES[lang];
  const close = () => { setClosed(lang); try { localStorage.setItem(NOTICE_KEY, lang); } catch { /* closed for this visit */ } };
  return (
    <div role="status" className="bg-sky-50 border-b border-sky-100 px-4 sm:px-6 py-2 text-sm text-sky-900 flex items-center justify-between gap-3">
      <span>{t('{language} is used for translating your documents. The screens are not available in it yet, so they are in English.', { language: name })}</span>
      <button type="button" onClick={close} className="shrink-0 underline">{t('Dismiss')}</button>
    </div>
  );
}

