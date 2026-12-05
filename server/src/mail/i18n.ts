import { isInterfaceLanguage, type InterfaceLanguage } from 'spine-core/languages.js';
import { DICTIONARIES } from './translations.js';

/**
 * The words of account mail in the account's language, written as the screens are (web/src/i18n/index.tsx): the source of every string is its
 * English text where it is used, `tm(lang, 'Reset your password')`, and a language file maps an English string to its translation. A string
 * a language lacks is shown in English, never as a key. `__tests__/mail-i18n.test.ts` fails when a mail uses one a language does not have.
 *
 * Mail is written in the four languages the screens are; an account in any other language of the list gets English mail.
 */
export type Recipient = string | { email: string; language?: string | null; time_zone?: string | null; display_name?: string | null };

/** An account as a mail is addressed to it: the address, the language and the clock it reads in, and the name it is greeted by; nothing else of the account. */
export const recipientOf = (u: { email: string; language?: string | null; time_zone?: string | null; display_name?: string | null }): Exclude<Recipient, string> =>
  ({ email: u.email, language: u.language, time_zone: u.time_zone, display_name: u.display_name });

export const recipientEmail = (to: Recipient): string => (typeof to === 'string' ? to : to.email);

/** The language a message to this recipient is written in: the account's if mail is written in it, else English. */
export const recipientLanguage = (to: Recipient): InterfaceLanguage => {
  const language = typeof to === 'string' ? null : to.language;
  return isInterfaceLanguage(language) ? language : 'en';
};

/** The zone the reader's clock is in, if the account's browser has said (`mail/when.ts` writes times in it). */
export const recipientTimeZone = (to: Recipient): string | null => (typeof to === 'string' ? null : to.time_zone ?? null);

/** The account's own name (`users.display_name`, the person in its records marked "Me"), which a mail greets by; null where it has none. */
export const recipientName = (to: Recipient): string | null => (typeof to === 'string' ? null : to.display_name?.trim() || null);

/** Another account as a mail names it: "Jane Example (jane@example.com)", or the address alone where it has no name, as the family page does. */
export const named = (u: { email: string; display_name?: string | null } | null | undefined): string =>
  !u ? '—' : u.display_name?.trim() ? `${u.display_name.trim()} (${u.email})` : u.email;

/** English strings looked up in a language that has no translation of them, collected so a test can list them. */
export const missing = new Set<string>();

const fill = (text: string, values?: Record<string, string | number>) =>
  values ? text.replace(/\{(\w+)\}/g, (whole, name: string) => (name in values ? String(values[name]) : whole)) : text;

const find = (lang: InterfaceLanguage, english: string): string => {
  if (lang === 'en') return english;
  const found = DICTIONARIES[lang][english];
  if (found === undefined) missing.add(`${lang}: ${english}`);
  return found ?? english;
};

export function tm(lang: InterfaceLanguage, english: string, values?: Record<string, string | number>): string {
  return fill(find(lang, english), values);
}

/**
 * The form that fits the number, as the screens' `tn`: the forms of a plural are kept as "one|few|other" under the key "one-english|other-english"
 * (a language with no "few" has two, Romanian has three).
 */
export function tmn(lang: InterfaceLanguage, n: number, one: string, other: string, values?: Record<string, string | number>): string {
  const forms = find(lang, `${one}|${other}`).split('|');
  const category = new Intl.PluralRules(lang).select(n);
  const form = category === 'one' ? forms[0] : category === 'few' && forms.length > 2 ? forms[1] : forms[forms.length - 1];
  return fill(form, { n, ...values });
}
