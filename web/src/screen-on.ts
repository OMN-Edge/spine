import { useEffect } from 'react';

/**
 * Keeps the screen on while `on` holds (something is being saved, a code is held out to be scanned). A browser that cannot hold it, or refuses,
 * is not an error. A lock is let go when the page is hidden, so it is asked for again when the page is back.
 */
export function useScreenOn(on: boolean): void {
  useEffect(() => {
    if (!on || typeof navigator === 'undefined' || !('wakeLock' in navigator)) return;
    let lock: { release(): Promise<void> } | null = null;
    let live = true;
    const take = () => { void (navigator as unknown as { wakeLock: { request(type: 'screen'): Promise<{ release(): Promise<void> }> } }).wakeLock.request('screen').then(l => { if (live) lock = l; else void l.release(); }).catch(() => undefined); };
    take();
    const back = () => { if (document.visibilityState === 'visible') take(); };
    document.addEventListener('visibilitychange', back);
    return () => { live = false; document.removeEventListener('visibilitychange', back); void lock?.release().catch(() => undefined); };
  }, [on]);
}
