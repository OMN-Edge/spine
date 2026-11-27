/**
 * The languages a document can be translated into: a fixed list, not whatever is asked for. A translation is kept per document and language,
 * and a share recipient can ask for one, so the list bounds what the cache can hold and what a model can be asked to do, and the language's
 * name in the prompt is always one of these, never text a reader sent (SECURITY.md M-13).
 *
 * The interface itself is written in `INTERFACE_LANGUAGES` only; in any other language of the list the screens are in English and the
 * documents are translated (the page says so).
 */
export const INTERFACE_LANGUAGES = ['en', 'ro', 'fr', 'de'] as const;

export const SUPPORTED_LANGUAGES = [
  ...INTERFACE_LANGUAGES,
  'it', 'es', 'pt', 'nl', 'pl', 'cs', 'sk', 'hu', 'bg', 'el', 'hr', 'sl', 'sr', 'bs', 'mk', 'sq', 'uk', 'ru', 'tr',
  'sv', 'da', 'nb', 'fi', 'et', 'lv', 'lt', 'ca', 'ar', 'he', 'fa', 'hi', 'bn', 'ur', 'zh', 'ja', 'ko', 'vi', 'th', 'id', 'ms', 'sw',
] as const;
export type SupportedLanguage = (typeof SUPPORTED_LANGUAGES)[number];
export type InterfaceLanguage = (typeof INTERFACE_LANGUAGES)[number];

/**
 * The languages the pages a share's reader meets are written in (the shared records, the emergency card, the paper with a code): the
 * interface's four and the languages people are most often sent abroad to. The owner's own screens stay in the four (T-64).
 */
export const READER_LANGUAGES = [...INTERFACE_LANGUAGES, 'it', 'es'] as const;
export type ReaderLanguage = (typeof READER_LANGUAGES)[number];
export const isReaderLanguage = (value: unknown): value is ReaderLanguage =>
  typeof value === 'string' && (READER_LANGUAGES as readonly string[]).includes(value);

/** Each language's name in English, as the model is told it. */
/**
 * Each language's name in itself, written down rather than asked of the browser: a browser's language data can lack one (the render's Chrome named
 * Albanian only in English), and a list of languages to choose from should read the same everywhere.
 */
export const OWN_LANGUAGE_NAMES: Record<SupportedLanguage, string> = { en: "English", ro: "Română", fr: "Français", de: "Deutsch", it: "Italiano", es: "Español", pt: "Português", nl: "Nederlands", pl: "Polski", cs: "Čeština", sk: "Slovenčina", hu: "Magyar", bg: "Български", el: "Ελληνικά", hr: "Hrvatski", sl: "Slovenščina", sr: "Српски", bs: "Bosanski", mk: "Македонски", sq: "Shqip", uk: "Українська", ru: "Русский", tr: "Türkçe", sv: "Svenska", da: "Dansk", nb: "Norsk bokmål", fi: "Suomi", et: "Eesti", lv: "Latviešu", lt: "Lietuvių", ca: "Català", ar: "العربية", he: "עברית", fa: "فارسی", hi: "हिन्दी", bn: "বাংলা", ur: "اردو", zh: "中文", ja: "日本語", ko: "한국어", vi: "Tiếng Việt", th: "ไทย", id: "Indonesia", ms: "Melayu", sw: "Kiswahili" };

export const LANGUAGE_NAMES: Record<SupportedLanguage, string> = {
  en: 'English', ro: 'Romanian', fr: 'French', de: 'German',
  it: 'Italian', es: 'Spanish', pt: 'Portuguese', nl: 'Dutch', pl: 'Polish', cs: 'Czech', sk: 'Slovak', hu: 'Hungarian', bg: 'Bulgarian',
  el: 'Greek', hr: 'Croatian', sl: 'Slovenian', sr: 'Serbian', bs: 'Bosnian', mk: 'Macedonian', sq: 'Albanian', uk: 'Ukrainian',
  ru: 'Russian', tr: 'Turkish', sv: 'Swedish', da: 'Danish', nb: 'Norwegian', fi: 'Finnish', et: 'Estonian', lv: 'Latvian',
  lt: 'Lithuanian', ca: 'Catalan', ar: 'Arabic', he: 'Hebrew', fa: 'Persian', hi: 'Hindi', bn: 'Bengali', ur: 'Urdu',
  zh: 'Chinese (Simplified)', ja: 'Japanese', ko: 'Korean', vi: 'Vietnamese', th: 'Thai', id: 'Indonesian', ms: 'Malay', sw: 'Swahili',
};

export const isSupportedLanguage = (value: unknown): value is SupportedLanguage =>
  typeof value === 'string' && (SUPPORTED_LANGUAGES as readonly string[]).includes(value);

export const isInterfaceLanguage = (value: unknown): value is InterfaceLanguage =>
  typeof value === 'string' && (INTERFACE_LANGUAGES as readonly string[]).includes(value);

/**
 * What a document is written in, as a lowercase two- or three-letter code, or null. A code outside the list
 * above is fine here (a document can be in Icelandic); it just is not a language documents are translated into.
 */
export function cleanLanguageCode(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const code = value.trim().toLowerCase().split(/[-_]/)[0];
  return /^[a-z]{2,3}$/.test(code) ? code : null;
}
