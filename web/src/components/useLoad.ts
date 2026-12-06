import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * What a page loads from what it is given (a filter, a test's name): loaded again when one of `deps` changes, and only the answer to the latest asking is
 * kept, so a slow answer to an earlier filter never lands over a later one. `keep` leaves the last answer on screen while the next comes (a list that is
 * filtered); without it the page is empty, and says it is loading, until it does (another test's chart). `reload` asks again for the same, and `refresh`
 * does so quietly, the answer on screen until the new one replaces it (a change made from the chat).
 */
export function useLoad<T>(load: () => Promise<T>, deps: unknown[], { keep = false }: { keep?: boolean } = {}): { data: T | undefined; error: unknown; loading: boolean; reload: () => void; refresh: () => void } {
  const [state, setState] = useState<{ data?: T; error?: unknown; loading: boolean }>({ loading: true });
  const [asked, setAsked] = useState(0);
  const quiet = useRef(false);
  useEffect(() => {
    let live = true;
    if (quiet.current) quiet.current = false;
    else setState(s => ({ data: keep ? s.data : undefined, loading: true }));
    load().then(
      data => { if (live) setState({ data, loading: false }); },
      error => { if (live) setState(s => ({ data: s.data, error, loading: false })); },
    );
    return () => { live = false; };
    // `load` is a new function each render; what decides what is loaded is `deps`, and a reload.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, asked]);
  const reload = useCallback(() => setAsked(n => n + 1), []);
  const refresh = useCallback(() => { quiet.current = true; setAsked(n => n + 1); }, []);
  return { data: state.data, error: state.error, loading: state.loading, reload, refresh };
}
