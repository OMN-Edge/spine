/** The month `n` months before `month` (YYYY-MM), for the counts that are kept for a window of months. */
export const monthsBefore = (month: string, n: number): string => {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1 - n, 1)).toISOString().slice(0, 7);
};

/**
 * The month a usage count's key holds (a meter's or a pool's `…YYYY-MM…`), or none for the trial's total and a once-only allowance. Both adapters
 * read it with this, so a key cannot be forgotten on one engine and kept on the other.
 */
export const monthOfKey = (key: string): string | null => /\d{4}-\d{2}/.exec(key)?.[0] ?? null;

/** Of a user's usage keys, those more than thirteen months older than `month`: thirteen, not twelve, so a yearly ceiling can sum the twelve months behind it. */
export const usageKeysToForget = (keys: string[], month: string): string[] => {
  const cutoff = monthsBefore(month, 13);
  return keys.filter(k => { const m = monthOfKey(k); return m !== null && m < cutoff; });
};
