/**
 * One piece of work at a time for each key, in the order asked, and any number for different keys: a link's copy is made and sent once at a time, a page is turned
 * once at a time. A failure is the caller's (it is what `run` answers) and does not stop the next piece for that key. Nothing is kept for a key with nothing waiting.
 */
export function keyedQueue(): <T>(key: string, work: () => Promise<T>) => Promise<T> {
  const tails = new Map<string, Promise<void>>();
  return <T>(key: string, work: () => Promise<T>): Promise<T> => {
    const run = (tails.get(key) ?? Promise.resolve()).then(work);
    const settled: Promise<void> = run.then(() => undefined, () => undefined).then(() => { if (tails.get(key) === settled) tails.delete(key); });
    tails.set(key, settled);
    return run;
  };
}
