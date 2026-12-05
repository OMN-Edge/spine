import { useMemo } from 'react';
import { useI18n } from './i18n';
import type { ReaderLanguage } from 'spine-core/languages';

/** The languages screens are written in: the interface's four, and on a reader's pages Italian and Spanish too. */
type ScreenLanguage = ReaderLanguage;

/**
 * Dates, times, money and sizes as the reader's language writes them (T-05): one place, so a screen never shows `2/17/2027` beside `17.02.2027` or `€3.99` beside `3,99 €`.
 * The language is always the screens', never the browser's (`undefined` in an `Intl` call is the browser's, which is how an English-set browser showed a Romanian page
 * its dates). English is day month year with the month spelled (`17 Sept 2026`, 12-hour time), Romanian and German `17.09.2026`, French `17/09/2026`, and 24-hour time elsewhere.
 * A date with no time (`2026-09-17`) is a calendar day and is never moved by the time zone; a timestamp is shown in the reader's own.
 */
const LOCALE: Record<ScreenLanguage, string> = { en: 'en-GB', ro: 'ro-RO', de: 'de-DE', fr: 'fr-FR', it: 'it-IT', es: 'es-ES' };

const instant = (value: string | Date): { date: Date; day: boolean } => {
  if (value instanceof Date) return { date: value, day: false };
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? { date: new Date(`${value}T00:00:00Z`), day: true } : { date: new Date(value), day: false };
};

const dateOptions = (lang: ScreenLanguage): Intl.DateTimeFormatOptions => (lang === 'en' ? { day: 'numeric', month: 'short', year: 'numeric' } : { day: '2-digit', month: '2-digit', year: 'numeric' });
const timeOptions = (lang: ScreenLanguage): Intl.DateTimeFormatOptions => (lang === 'en' ? { hour: 'numeric', minute: '2-digit', hour12: true } : { hour: '2-digit', minute: '2-digit', hour12: false });

export function formatDate(value: string | Date, lang: ScreenLanguage): string {
  const { date, day } = instant(value);
  return new Intl.DateTimeFormat(LOCALE[lang], { ...dateOptions(lang), ...(day ? { timeZone: 'UTC' } : {}) }).format(date);
}

export function formatDateTime(value: string | Date, lang: ScreenLanguage): string {
  const { date } = instant(value);
  return new Intl.DateTimeFormat(LOCALE[lang], { ...dateOptions(lang), ...timeOptions(lang) }).format(date);
}

export function formatTime(value: string | Date, lang: ScreenLanguage): string {
  return new Intl.DateTimeFormat(LOCALE[lang], timeOptions(lang)).format(instant(value).date);
}

/** A day and a short month ("17 Sept", "17 sept."), for a label that has no room for a year. */
export function formatDayMonth(value: string | Date, lang: ScreenLanguage): string {
  const { date, day } = instant(value);
  return new Intl.DateTimeFormat(LOCALE[lang], { day: 'numeric', month: 'short', ...(day ? { timeZone: 'UTC' } : {}) }).format(date);
}

export function formatNumber(n: number, lang: ScreenLanguage): string {
  return new Intl.NumberFormat(LOCALE[lang]).format(n);
}

/** A number typed as the language writes it ("10.000.000", "0,5" in Romanian; "10,000,000", "0.5" in English), back to a number: NaN where it is not one. */
export function readNumber(text: string, lang: ScreenLanguage): number {
  const parts = new Intl.NumberFormat(LOCALE[lang]).formatToParts(12345.6);
  const group = parts.find(p => p.type === 'group')?.value ?? ',';
  const decimal = parts.find(p => p.type === 'decimal')?.value ?? '.';
  const plain = text.replace(/[\s\u00a0\u202f]/g, '').split(group).join('').replace(decimal, '.');
  return /^\d+(\.\d+)?$/.test(plain) ? Number(plain) : Number.NaN;
}

/** An amount in whole units: no cents where there are none ("€49", "49 €"), two where there are ("€24.90", "24,90 €"); a symbol, not the code, where the currency has one in that language. */
export function formatAmount(amount: number, currency: string, lang: ScreenLanguage): string {
  const whole = Number.isInteger(amount);
  return new Intl.NumberFormat(LOCALE[lang], { style: 'currency', currency, currencyDisplay: 'narrowSymbol', minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2 }).format(amount);
}

/** The same from an amount in minor units (cents), as the server and the payment provider count. */
export function formatMoney(minor: number, currency: string, lang: ScreenLanguage): string {
  return formatAmount(minor / 100, currency, lang);
}

/** An amount of a document, from minor units: always with its cents, so a column of them lines up ("€9.00" over "€2.90"). */
export function formatCents(minor: number, currency: string, lang: ScreenLanguage): string {
  return new Intl.NumberFormat(LOCALE[lang], { style: 'currency', currency, currencyDisplay: 'narrowSymbol', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(minor / 100);
}

/** A size: "640 MB", "25 GB", "1.5 GB" ("1,5 GB"): one decimal only where there is one to show. */
export function formatBytes(bytes: number, lang: ScreenLanguage): string {
  const unit = bytes >= 1024 ** 3 ? { size: 1024 ** 3, name: 'GB' } : { size: 1024 ** 2, name: 'MB' };
  const value = bytes >= 1024 ** 3 ? bytes / unit.size : Math.max(1, Math.round(bytes / unit.size));
  return `${new Intl.NumberFormat(LOCALE[lang], { maximumFractionDigits: 1 }).format(value)} ${unit.name}`;
}

/** The sign a currency is written with in the language ("€", "lei"), or its code where there is none. */
/** A month and its year, spelled out ("November 2026", "noiembrie 2026"), for a choice of month. */
export function formatMonth(month: string, lang: ScreenLanguage): string {
  return new Intl.DateTimeFormat(LOCALE[lang], { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${month}-01T00:00:00Z`));
}

export function currencySymbol(currency: string, lang: ScreenLanguage): string {
  return new Intl.NumberFormat(LOCALE[lang], { style: 'currency', currency, currencyDisplay: 'narrowSymbol' }).formatToParts(0).find(p => p.type === 'currency')?.value ?? currency;
}

/** A name that starts a line written with a capital, as the language writes it (a Turkish "i" is not an English one); the rest as it is. */
export function startsWithCapital(text: string, lang: ScreenLanguage): string {
  return text.charAt(0).toLocaleUpperCase(LOCALE[lang]) + text.slice(1);
}

/** A text that is a calendar day as the reading wrote it (`2025-09-16`) shown as the reader writes dates; any other text as it is. What is stored keeps it as written. */
export function formatDateOrAsIs(text: string, lang: ScreenLanguage): string {
  const day = text.trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? formatDate(day, lang) : text;
}

/** The formatters for the language the screens are in, for a component to call. */
export function useFormat() {
  const { screens: shown, t } = useI18n();
  const screens = shown as ScreenLanguage;
  return useMemo(() => ({
    date: (v: string | Date) => formatDate(v, screens),
    dateTime: (v: string | Date) => formatDateTime(v, screens),
    time: (v: string | Date) => formatTime(v, screens),
    dayMonth: (v: string | Date) => formatDayMonth(v, screens),
    dateOrAsIs: (text: string) => formatDateOrAsIs(text, screens),
    month: (m: string) => formatMonth(m, screens),
    number: (n: number) => formatNumber(n, screens),
    amount: (n: number, currency: string) => formatAmount(n, currency, screens),
    money: (minor: number, currency: string) => formatMoney(minor, currency, screens),
    cents: (minor: number, currency: string) => formatCents(minor, currency, screens),
    bytes: (n: number) => formatBytes(n, screens),
    symbol: (currency: string) => currencySymbol(currency, screens),
    /** A moment as a conversation says it: "today at 08:14", "yesterday at 21:40", else the date and the time. */
    relative: (v: string | Date) => {
      const d = typeof v === 'string' ? new Date(v) : v;
      const day = (x: Date) => `${x.getFullYear()}-${x.getMonth()}-${x.getDate()}`;
      const now = new Date();
      const time = formatTime(d, screens);
      if (day(d) === day(now)) return t('today at {time}', { time });
      if (day(d) === day(new Date(now.getTime() - 86_400_000))) return t('yesterday at {time}', { time });
      return formatDateTime(d, screens);
    },
  }), [screens, t]);
}
