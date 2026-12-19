import type { FastifyReply, FastifyRequest } from 'fastify';
import { countInStore, limitsWhere } from './limits.js';
import { logFailure, reasonOf } from './failure.js';

/**
 * A fixed-window counter, keyed by whatever the caller chooses.
 *
 * `@fastify/rate-limit` marks a request with a per-request symbol and skips any
 * further limiter on the same request, so a route cannot stack a per-source limit
 * with a per-address one using the plugin alone. This covers the second kind:
 * "no more than N of these per address", and the instance-wide caps.
 *
 * In memory and per process, which is all one process needs; with `SPINE_LIMITS=store` the count is in the accounts database under the limiter's
 * `name`, shared by every instance (limits.ts). Expired keys are dropped as they are met, so the map does not grow without bound.
 */
export interface WindowLimit {
  max: number;
  windowMs: number;
}

/** The most keys one limiter holds; an attacker with a great many source addresses cannot make the map grow past it. */
const MAX_KEYS = 100_000;

/**
 * Fixed windows in the process, one per key, each with what it counts (`T`): the request limiter's count, the share-read budget's bytes, whether a
 * card's owner was mailed. The map is in the order the windows began (a key is added when its window starts and removed when it ends), so the first
 * key that has not ended stops the walk: a request pays for the windows that ended, not for every key there is (SECURITY.md S-53). Never more than
 * `maxKeys`: past it the oldest windows end early.
 */
export class FixedWindows<T extends object> {
  private readonly windows = new Map<string, T & { start: number }>();
  constructor(private readonly fresh: () => T, private readonly maxKeys = MAX_KEYS) {}

  /** The key's window as of `now`: the one running, or a new one, which is kept only once `keep` is called with it. */
  current(key: string, now: number, windowMs: number): T & { start: number } {
    for (const [k, w] of this.windows) {
      if (now - w.start < windowMs) break;
      this.windows.delete(k);
    }
    while (this.windows.size >= this.maxKeys) this.windows.delete(this.windows.keys().next().value as string);
    return this.windows.get(key) ?? { ...this.fresh(), start: now };
  }

  keep(key: string, window: T & { start: number }): void {
    this.windows.set(key, window);
  }
}

/**
 * A count in a window, by a name and a key, kept where the server's limits are kept (`limits.ts`): in the process, or with `SPINE_LIMITS=store` in the
 * accounts database under `name`, where every instance counts into the same window. For the limits a route counts itself, once it knows whose request
 * it is (a clinic's inbox or session, an address refused), which the plugin's own limiter cannot key. A count the database cannot make lets the
 * request through and says so, as `windowLimiter` does: the database is needed for the request itself, so a limiter is not what is down.
 */
export function windowCounter(name: string) {
  const windows = new FixedWindows(() => ({ count: 0 }));
  return {
    /** Adds `by` (one request) to the key's window and answers the count in it. */
    async add(key: string, windowMs: number, by = 1, now = Date.now()): Promise<number> {
      if (limitsWhere() === 'store') return countInStore(name, key, windowMs, now, by).catch(err => { logFailure('counting a limit', { limiter: name })(err); return 0; });
      const w = windows.current(key, now, windowMs);
      w.count += by;
      windows.keep(key, w);
      return w.count;
    },
    /** Adds one, and says whether that passes `limit`. */
    async over(key: string, limit: WindowLimit): Promise<boolean> {
      return (await this.add(key, limit.windowMs)) > limit.max;
    },
  };
}

export function windowLimiter(
  limit: WindowLimit,
  keyOf: (req: FastifyRequest) => string | null,
  message = 'too many requests, try again later',
  /** What the limiter is called where the count is shared: the same on every instance and different for every limiter (a name taken twice would make two limits one). */
  name: string,
) {
  const windows = new FixedWindows(() => ({ count: 0 }));
  const shared = limitsWhere() === 'store';

  return async function enforce(req: FastifyRequest, reply: FastifyReply) {
    const key = keyOf(req);
    if (key === null) return; // nothing to key on (e.g. no email in the body)

    const now = Date.now();
    if (shared) {
      // A count that cannot be made lets the request through and says so: the database is needed for the request itself, so the limiter is not what is down.
      const count = await countInStore(name, key, limit.windowMs, now).catch(err => { req.log.error({ limiter: name, err: reasonOf(err) }, 'a limit could not be counted'); return 0; });
      if (count > limit.max) {
        req.log.warn({ ip: req.ip, ...limit, limiter: name }, 'rate limit exceeded');
        return reply.status(429).send({ error: message });
      }
      return;
    }
    const current = windows.current(key, now, limit.windowMs);
    current.count += 1;
    windows.keep(key, current);

    if (current.count > limit.max) {
      req.log.warn({ ip: req.ip, ...limit, limiter: name }, 'rate limit exceeded');
      return reply.status(429).send({ error: message });
    }
  };
}
