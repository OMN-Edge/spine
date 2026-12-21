import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import ro from './ro.json';
import { appWords, type AppWords } from '@omn-edge/chat-kit/screen';
import fr from './fr.json';
import de from './de.json';
import { fill } from './fill';
import { INTERFACE_LANGUAGES, LANGUAGE_NAMES, OWN_LANGUAGE_NAMES, SUPPORTED_LANGUAGES, isInterfaceLanguage, isReaderLanguage, isSupportedLanguage, type InterfaceLanguage, type ReaderLanguage, type SupportedLanguage } from 'spine-core/languages';

/**
 * The interface in four languages; documents are translated into any language of a longer list, and in one of those the screens are in
 * English, which a notice at the top of the page says (`components/LanguageSwitcher.tsx`, with the switcher). The source of every string is its English text, written where it is used:
 * `t('Share links')`. A language file maps an English string to its translation, and a string it does not have
 * is shown in English rather than as a key, so a missing translation is a plain English word and not a hole.
 * `i18n-coverage.test.ts` (in the server's tests, which are the project's only runner) fails when a string used
 * in the source is missing from any language file.
 *
 *   t('Uploaded {date}', { date })                    a string, with values filled in
 *   tn(n, '{n} document', '{n} documents')            the form that fits the number (Romanian has three)
 *   tx('Open {link} now', { link: <Link /> })         a sentence with an element inside it
 *   msg('Timeline')                                    a string kept in a list, shown with t(label)
 */

export type LanguageCode = SupportedLanguage;

/** A language's name in itself ("Italiano"), as written down (`OWN_LANGUAGE_NAMES`): a browser may not know it. */
function ownName(code: SupportedLanguage): string {
  return OWN_LANGUAGE_NAMES[code] ?? LANGUAGE_NAMES[code];
}

/** Every language on offer: the four the screens are written in first, then the others by their English name. */
export const LANGUAGES: ReadonlyArray<{ code: LanguageCode; name: string; screens: boolean }> = [
  ...INTERFACE_LANGUAGES.map(code => ({ code, name: ownName(code), screens: true })),
  ...SUPPORTED_LANGUAGES.filter(code => !isInterfaceLanguage(code))
    .sort((a, b) => LANGUAGE_NAMES[a].localeCompare(LANGUAGE_NAMES[b]))
    .map(code => ({ code, name: ownName(code), screens: false })),
];

/**
 * A language as a choice in a list: named in itself and, where that differs, in English too ("Italiano (Italian)"), so the English order
 * can be followed and either name typed. In a sentence the name in itself is enough.
 */
export const languageChoice = (code: LanguageCode, screen = 'en'): string => {
  const own = LANGUAGES.find(l => l.code === code)?.name ?? LANGUAGE_NAMES[code];
  // Its own name, and in brackets the screen's name for it: "Deutsch (germană)" on a Romanian screen, "Română" alone there.
  let named: string = LANGUAGE_NAMES[code];
  if (screen !== 'en') { try { named = new Intl.DisplayNames([screen], { type: 'language' }).of(code) ?? named; } catch { /* the English name */ } }
  return own.toLocaleLowerCase() === named.toLocaleLowerCase() ? own : `${own} (${named})`;
};

const DICTIONARIES: Record<Exclude<InterfaceLanguage, 'en'>, Record<string, string>> = { ro, fr, de };

/**
 * The pages a share's reader meets are also written in Italian and Spanish (`READER_LANGUAGES`, T-64). Those files hold the reader's strings
 * only, so they are loaded on those pages alone (`useReaderPages`), and the owner's screens stay in the four.
 */
const READER_DICTIONARIES: Partial<Record<string, Record<string, string>>> = {};
const loadReader: Record<string, () => Promise<{ default: Record<string, string> }>> = {
  it: () => import('./it.json'),
  es: () => import('./es.json'),
};

/** Loads a reader's language file once; true when it is there to use. */
export async function loadReaderLanguage(lang: string): Promise<boolean> {
  if (READER_DICTIONARIES[lang]) return true;
  const load = loadReader[lang];
  if (!load) return false;
  READER_DICTIONARIES[lang] = (await load()).default;
  return true;
}

/** The language the screens are written in on a reader's page: the reader's own where its file is loaded, else as everywhere else. */
export const readerScreensIn = (lang: LanguageCode): ReaderLanguage => (isReaderLanguage(lang) && (isInterfaceLanguage(lang) || READER_DICTIONARIES[lang]) ? lang : 'en');
const STORAGE_KEY = 'spine.lang';

export const isLanguage = (value: unknown): value is LanguageCode => isSupportedLanguage(value);

/** The language the screens are in: the chosen one if they are written in it, else English. */
export const screensIn = (lang: LanguageCode): InterfaceLanguage => (isInterfaceLanguage(lang) ? lang : 'en');

/**
 * The language to start in: the one remembered in this browser, else the browser's own if the screens are written in it, else English.
 * Any language can be chosen; only one the screens are in is chosen for the person.
 */
export function initialLanguage(preferred?: string | null): LanguageCode {
  if (isLanguage(preferred)) return preferred;
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (isLanguage(stored)) return stored;
  } catch { /* private window: the browser's language will do */ }
  const browser = (typeof navigator !== 'undefined' ? navigator.language : 'en').slice(0, 2).toLowerCase();
  return isInterfaceLanguage(browser) ? browser : 'en';
}

/** Marks an English string that is stored now and shown later (in a table of labels): `t(label)` finds its translation. */
export const msg = (english: string) => english;

/** One of the screens' strings as a language's screens show it (English where they are not written in it). */
export const inScreens = (lang: LanguageCode, english: string): string => {
  const screens = screensIn(lang);
  return screens === 'en' ? english : DICTIONARIES[screens][english] ?? english;
};

/** The screens' own words in a language the screens are written in, for what the assistant may be told of a screen (`screen-controls.ts`). */
const wordsCache = new Map<string, AppWords>();
export function screenWords(lang: LanguageCode): AppWords {
  const screens = screensIn(lang);
  let found = wordsCache.get(screens);
  if (!found) {
    found = screens === 'en' ? appWords(DICTIONARIES.ro, true) : appWords(DICTIONARIES[screens], false);
    wordsCache.set(screens, found);
  }
  return found;
}

let chosenListener: ((lang: LanguageCode) => void) | null = null;
/** Who is told when the person picks a language (the app, to keep it on the account while signed in); one listener, null to stop. */
export function onLanguageChosen(listener: ((lang: LanguageCode) => void) | null): void { chosenListener = listener; }

export interface I18n {
  lang: LanguageCode;
  /** The language the screens are written in now: `lang` where they are, else English. */
  screens: ReaderLanguage;
  /** A share's reader's pages are open: the screens may be in a reader's language too. */
  readerPages: boolean;
  /** Called by the reader's pages while they are open. */
  setReaderPages: (on: boolean) => void;
  /** The person picks a language: remembered in this browser, and passed to `onLanguageChosen`. */
  setLang: (lang: LanguageCode) => void;
  /** Switches to a language the account already has: remembered in this browser, and not reported as a choice. */
  applyLang: (lang: LanguageCode) => void;
  /** Start in this language unless the reader has chosen one in this browser; not remembered as their choice. */
  preferLang: (lang: string | null | undefined) => void;
  t: (english: string, values?: Record<string, string | number>) => string;
  tn: (n: number, one: string, other: string, values?: Record<string, string | number>) => string;
  tx: (english: string, values: Record<string, ReactNode>) => ReactNode;
}

const make = (lang: LanguageCode, setLang: (lang: LanguageCode) => void, preferLang: I18n['preferLang'] = () => {}, applyLang: I18n['applyLang'] = () => {}, readerPages = false, setReaderPages: I18n['setReaderPages'] = () => {}): I18n => {
  const screens = readerPages ? readerScreensIn(lang) : screensIn(lang);
  const dictionary: Record<string, string> = screens === 'en' ? {} : (DICTIONARIES as Record<string, Record<string, string>>)[screens] ?? READER_DICTIONARIES[screens] ?? {};
  const t: I18n['t'] = (english, values) => fill(dictionary[english] ?? english, values);
  const rules = new Intl.PluralRules(screens);
  return {
    lang,
    screens,
    readerPages,
    setReaderPages,
    setLang,
    applyLang,
    preferLang,
    t,
    // The forms of a plural are kept as "one|few|other" under the key "one-english|other-english"; a language with
    // no "few" has two, and one with a "few" (Romanian) has three.
    tn: (n, one, other, values) => {
      const forms = (dictionary[`${one}|${other}`] ?? `${one}|${other}`).split('|');
      const category = rules.select(n);
      const form = category === 'one' ? forms[0] : category === 'few' && forms.length > 2 ? forms[1] : forms[forms.length - 1];
      return fill(form, { n, ...values });
    },
    tx: (english, values) => {
      const text = dictionary[english] ?? english;
      return text.split(/(\{\w+\})/g).map((part, i) => {
        const name = /^\{(\w+)\}$/.exec(part)?.[1];
        return name && name in values ? <span key={i} style={{ display: 'contents' }}>{values[name]}</span> : part;
      });
    },
  };
};

const Context = createContext<I18n>(make('en', () => {}));
/** The screens' words in one language, whatever the screens are in now: for a paper made in its own language (the printed emergency card). English where the screens are not written in it. */
export const wordsIn = (lang: LanguageCode): Pick<I18n, 't' | 'tn'> => { const { t, tn } = make(lang, () => {}); return { t, tn }; };
export const useI18n = () => useContext(Context);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<LanguageCode>(() => initialLanguage());
  const [readerPages, setReaderPages] = useState(false);
  // Bumped when a reader's language file has loaded, so the screens are drawn again in it.
  const [loaded, setLoaded] = useState(0);
  useEffect(() => {
    if (!readerPages || READER_DICTIONARIES[lang] || !loadReader[lang]) return;
    let live = true;
    void loadReaderLanguage(lang).then(ok => { if (ok && live) setLoaded(n => n + 1); }).catch(() => undefined);
    return () => { live = false; };
  }, [readerPages, lang]);

  // The screens' language: in a language they are not written in, they are English.
  useEffect(() => { document.documentElement.lang = readerPages ? readerScreensIn(lang) : screensIn(lang); }, [lang, readerPages, loaded]);

  const applyLang = useCallback((next: LanguageCode) => {
    setLangState(next);
    try { localStorage.setItem(STORAGE_KEY, next); } catch { /* it still changes for this visit */ }
  }, []);
  const setLang = useCallback((next: LanguageCode) => {
    applyLang(next);
    chosenListener?.(next);
  }, [applyLang]);

  // A page's own language, such as the one a share link was made in, applies unless the reader has chosen one here.
  const preferLang = useCallback((preferred: string | null | undefined) => {
    if (!isLanguage(preferred)) return;
    let chosen: string | null = null;
    try { chosen = localStorage.getItem(STORAGE_KEY); } catch { /* none */ }
    if (!isLanguage(chosen)) setLangState(preferred);
  }, []);

  const value = useMemo(() => make(lang, setLang, preferLang, applyLang, readerPages, setReaderPages), [lang, setLang, preferLang, applyLang, readerPages, setReaderPages, loaded]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

/** The browser's own language, where a reader's page is written in it. */
export const readerBrowserLanguage = (browser: string | undefined): LanguageCode | null => {
  const code = (browser ?? '').slice(0, 2).toLowerCase();
  return isReaderLanguage(code) ? code : null;
};

/**
 * Marks the reader's pages as open while the calling page is: their strings are then in the reader's language where it has a file. A browser
 * set to one of those languages starts in it, as a browser set to one of the four does everywhere; a language the reader chose here, or the
 * one the link was made in, still comes first.
 */
export function useReaderPages(): void {
  const { setReaderPages, preferLang } = useI18n();
  useEffect(() => {
    setReaderPages(true);
    preferLang(readerBrowserLanguage(typeof navigator === 'undefined' ? undefined : navigator.language));
    return () => setReaderPages(false);
  }, [setReaderPages, preferLang]);
}
