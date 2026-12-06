/**
 * Bounded parallelism for the calls that wait on a model provider or a local program.
 *
 * Reading a page, checking whether two pages belong together and extracting a document
 * are independent of each other, and each mostly waits, so doing several at once is much
 * faster. But providers rate-limit, and a Raspberry Pi runs out of memory and cores, so the
 * number in flight is a setting (`SPINE_LLM_CONCURRENCY`), not "everything at once".
 *
 * Only the waiting is parallel. Anything that writes to the database stays in a plain loop
 * after the results are in: the store shares one connection, and a transaction must not
 * have other work interleave with it.
 */

/** At most `limit` of the calls passed to the returned function run at once; the rest wait their turn. */
export function limiter(limit: number): <T>(fn: () => Promise<T>) => Promise<T> {
  let active = 0;
  const waiting: Array<() => void> = [];

  return async function run<T>(fn: () => Promise<T>): Promise<T> {
    if (active < limit) active += 1;
    else await new Promise<void>(resolve => waiting.push(resolve));
    try {
      return await fn();
    } finally {
      // Hand the slot straight to the next in line, so the count never overshoots.
      const next = waiting.shift();
      if (next) next();
      else active -= 1;
    }
  };
}

/**
 * `fn` over every item, at most `limit` at a time, results in the order of the items.
 *
 * After the first failure no further item is started, so a provider outage or an unreadable
 * page does not keep spending calls on the rest, and the first error is the one thrown.
 * Items already in flight are allowed to finish; their results are dropped.
 */
export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  let failure: { error: unknown } | null = null;

  const worker = async () => {
    while (!failure) {
      const index = next++;
      if (index >= items.length) return;
      try {
        results[index] = await fn(items[index], index);
      } catch (error) {
        failure ??= { error };
        return;
      }
    }
  };

  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
  if (failure) throw (failure as { error: unknown }).error;
  return results;
}

/** Background work kept per person: asked for many times, run once soon after, one run at a time. */
export interface PerUserDebounce<T> {
  /** Asks for the work, with these items, `delayMs` (the default given when it was made) after the last ask; an ask during a run is run after it. */
  schedule(userId: string, items?: Iterable<T>, delayMs?: number): void;
  /** Whether the person's work is running or waiting to. */
  isRunning(userId: string): boolean;
  /** Runs at once what waits, and resolves when no run of the person's is left. For tests, and for anything that has to continue afterwards. */
  settle(userId: string): Promise<void>;
}

/**
 * Work that follows a person's changes (embedding their documents, looking for links, proposing episodes): many changes in a row ask once,
 * `delayMs` after the last, and a person's runs never overlap, an ask during one being run when it ends, with every item asked for since.
 * `work` gets the items asked for (each once, in the order first asked). Never throws to the caller: a failed run is given to `failed`, and
 * the next ask tries again.
 */
export function perUserDebounce<T = never>(
  work: (userId: string, items: T[]) => Promise<void>,
  delayMs: number,
  failed: (err: unknown) => void,
): PerUserDebounce<T> {
  const pending = new Map<string, Set<T>>();
  const runs = new Map<string, Promise<void>>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();

  const start = (userId: string): Promise<void> => {
    const running = runs.get(userId);
    if (running) return running;
    // Nothing asked (a timer whose ask a run already took): no run. A run's body starts only after it is recorded, so its end always takes the
    // record away: run at once, an empty body ended before it was recorded and stayed recorded, busy for ever, and a settle spun on it.
    if (!pending.has(userId)) return Promise.resolve();
    const run = Promise.resolve().then(async () => {
      try {
        for (let items = pending.get(userId); items; items = pending.get(userId)) {
          pending.delete(userId);
          await work(userId, [...items]).catch(failed);
        }
      } finally {
        if (runs.get(userId) === run) runs.delete(userId);
      }
    });
    runs.set(userId, run);
    return run;
  };

  return {
    schedule(userId, items = [], delay = delayMs) {
      const queue = pending.get(userId) ?? new Set<T>();
      for (const item of items) queue.add(item);
      pending.set(userId, queue);
      clearTimeout(timers.get(userId));
      const timer = setTimeout(() => {
        timers.delete(userId);
        // A run in progress takes what was asked when it ends.
        void start(userId);
      }, delay);
      (timer as { unref?: () => void }).unref?.(); // a browser timer has no unref (this runs on the device too)
      timers.set(userId, timer);
    },
    isRunning: userId => runs.has(userId) || pending.has(userId),
    async settle(userId) {
      clearTimeout(timers.get(userId));
      timers.delete(userId);
      while (runs.has(userId) || pending.has(userId)) await start(userId);
    },
  };
}
