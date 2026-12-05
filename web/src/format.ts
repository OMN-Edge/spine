import { useMemo } from 'react';
import { useI18n } from './i18n';
import { currencySymbol, formatAmount, formatBytes, formatCents, formatDate, formatDateTime, formatDayMonth, formatMoney, formatMonth, formatNumber, formatTime, type ScreenLanguage } from './format-core';

/** The formatters below are pure and import nothing of React (`format-core.ts`), so the papers made on the device use them too; here they are again for the screens, with `useFormat`. */
export * from './format-core';

/** The formatters for the language the screens are in, for a component to call. */
export function useFormat() {
  const { screens: shown, t } = useI18n();
  const screens = shown as ScreenLanguage;
  return useMemo(() => ({
    date: (v: string | Date) => formatDate(v, screens),
    dateTime: (v: string | Date) => formatDateTime(v, screens),
    time: (v: string | Date) => formatTime(v, screens),
    dayMonth: (v: string | Date) => formatDayMonth(v, screens),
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
