import { useCallback, useEffect, useState } from 'react';

type Update = string[] | ((prev: string[]) => string[]);

const stored = (key: string): string[] => {
  try { return JSON.parse(sessionStorage.getItem(key) ?? '[]') as string[]; } catch { return []; }
};

/**
 * The documents of an upload changed by a split or a join and not yet read again, kept for the tab so a reload does not forget them, each upload's under its own
 * key. Going from one upload's page to another's reads the other's list: the page stays mounted, and the list it held was written under the next upload's key.
 * `track` adds to it only once the grouping is confirmed (before, nothing is read, and the server marks what it changes).
 */
export function useRegroupPending(id: string | undefined, unconfirmed: boolean) {
  const key = `spine.regroup.${id}`;
  const [kept, setKept] = useState(() => ({ key, list: stored(key) }));
  // Another upload: its own list, read at once, before anything is written.
  if (kept.key !== key) setKept({ key, list: stored(key) });
  const pending = kept.key === key ? kept.list : stored(key);
  const setPending = useCallback((update: Update) => setKept(k => ({ key: k.key, list: typeof update === 'function' ? update(k.list) : update })), []);
  useEffect(() => {
    try { sessionStorage.setItem(kept.key, JSON.stringify(kept.list)); } catch { /* the list still works without it */ }
  }, [kept]);
  const track = (update: (prev: string[]) => string[]) => { if (!unconfirmed) setPending(update); };
  return { pending, setPending, track };
}
