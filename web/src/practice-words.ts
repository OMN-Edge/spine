import { isSupportedLanguage, SUPPORTED_LANGUAGES } from 'spine-core/languages';
import { msg } from './i18n';
import { languageName } from './i18n/useTranslation';

/**
 * What a doctor's profile says of the languages they speak and of when they answer, kept as codes so each reader meets them in their own language (the review
 * of 2026-12-11: both were typed sentences, shown to every reader as typed). A profile made before, or a doctor's own words, is still text and is shown as written.
 */
export const ANSWERS = [
  { code: 'within-a-day', label: msg('Usually within a day') },
  { code: 'within-days', label: msg('Within a few days') },
  { code: 'working-days', label: msg('On working days') },
  { code: 'no-messages', label: msg('Not by message: call the practice') },
] as const;

/** When the doctor answers, in the reader's words: a ready sentence by its code, anything else as the doctor wrote it. */
export const answersText = (hours: string, t: (text: string) => string): string => {
  const ready = ANSWERS.find(a => a.code === hours);
  return ready ? t(ready.label) : hours;
};

/** The languages a doctor speaks, named in the reader's language; one that is not a code (typed before there was a list) as it was typed. */
export const spokenText = (languages: string[], readerLanguage: string): string =>
  languages.map(l => (isSupportedLanguage(l) ? languageName(l, readerLanguage) : l)).join(', ');

/** The languages offered, named in the doctor's language and in its alphabet's order. */
export const languageChoices = (readerLanguage: string): Array<{ value: string; label: string }> =>
  SUPPORTED_LANGUAGES.map(code => ({ value: code, label: languageName(code, readerLanguage) })).sort((a, b) => a.label.localeCompare(b.label, readerLanguage));
