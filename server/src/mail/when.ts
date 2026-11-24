import type { InterfaceLanguage } from 'spine-core/languages.js';

/**
 * Dates, times, amounts and countries as a mail writes them: in the reader's language, and a time on the reader's clock when the account's browser has
 * said which zone it is in (`users.time_zone`), with the zone named ("22 November 2026 at 16:05, Eastern European Standard Time"). Where no zone is
 * known the time is UTC and says so. All of it is the platform's own (Intl), so nothing here needs a translation.
 */
const LOCALE: Record<InterfaceLanguage, string> = { en: 'en-GB', ro: 'ro-RO', fr: 'fr-FR', de: 'de-DE' };

/** An IANA zone Intl knows (Europe/Bucharest, America/New_York, UTC), nothing longer than a zone name. */
export function isTimeZone(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 64 || !/^[A-Za-z][A-Za-z0-9_+\-/]*$/.test(value)) return false;
  try { new Intl.DateTimeFormat('en', { timeZone: value }); return true; } catch { return false; }
}

/** A moment: the day, the hour on the reader's clock, and the zone that hour is in. */
export function mailMoment(lang: InterfaceLanguage, iso: string, zone: string | null | undefined): string {
  const timeZone = zone && isTimeZone(zone) ? zone : 'UTC';
  const at = new Date(iso);
  const when = new Intl.DateTimeFormat(LOCALE[lang], { dateStyle: 'long', timeStyle: 'short', timeZone }).format(at);
  const name = timeZone === 'UTC' ? 'UTC' : new Intl.DateTimeFormat(LOCALE[lang], { timeZone, timeZoneName: 'long' }).formatToParts(at).find(p => p.type === 'timeZoneName')?.value;
  return name ? `${when} (${name})` : when;
}

/** A day, with no hour: when a trial ends, when a request was made. A date-only string (2026-12-06) is that day wherever the reader is. */
export function mailDay(lang: InterfaceLanguage, iso: string): string {
  const day = /^\d{4}-\d{2}-\d{2}$/.test(iso) ? new Date(`${iso}T12:00:00Z`) : new Date(iso);
  return new Intl.DateTimeFormat(LOCALE[lang], { dateStyle: 'long', timeZone: 'UTC' }).format(day);
}

/** An amount in a currency, from its smallest unit (5929 EUR cents is €59.29, or 59,29 € in German). */
export function mailAmount(lang: InterfaceLanguage, minor: number, currency: string): string {
  try { return new Intl.NumberFormat(LOCALE[lang], { style: 'currency', currency: currency.toUpperCase() }).format(minor / 100); } catch { return `${(minor / 100).toFixed(2)} ${currency.toUpperCase()}`; }
}

/** A country from its two-letter code, named in the reader's language (DE is Germany, Germania, Allemagne, Deutschland). */
export function mailCountry(lang: InterfaceLanguage, code: string): string {
  try { return new Intl.DisplayNames([LOCALE[lang]], { type: 'region' }).of(code.toUpperCase()) ?? code; } catch { return code; }
}
