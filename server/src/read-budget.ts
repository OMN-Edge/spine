import { envNumber } from './config.js';
import { FixedWindows, windowCounter } from './rate-limit.js';
import { limitsWhere } from './limits.js';
/**
 * How many bytes of a share one source may read in an hour (SECURITY.md S-57). A share's id is in every address, and its sealed copy can be a
 * hundred megabytes; a limit on requests lets a source with the id pull the whole copy sixty times a minute, from a home connection, so the
 * limit is in bytes. `SPINE_SHARE_READ_MB_PER_HOUR`, default 2048; a bad value gives the default.
 */
export function shareReadBytesPerHour(env: NodeJS.ProcessEnv = process.env): number {
  return envNumber(env.SPINE_SHARE_READ_MB_PER_HOUR, 2048) * 1024 * 1024;
}

/**
 * How many bytes of a clinic's records one backbone session may read in an hour (SECURITY.md M-62, as S-57 for shares): a clinic reads back its
 * scans, gigabytes each, so the budget is large, and it bounds what a stolen session takes before it is noticed. `SPINE_BACKBONE_READ_MB_PER_HOUR`,
 * default 20480 (20 GB); a bad value gives the default.
 */
export function backboneReadBytesPerHour(env: NodeJS.ProcessEnv = process.env): number {
  return envNumber(env.SPINE_BACKBONE_READ_MB_PER_HOUR, 20480) * 1024 * 1024;
}

const HOUR = 60 * 60 * 1000;
/** Where the count is kept: so many kilobytes (a 32-bit count holds 2 TB of them), rounded up. */
const KIB = 1024;

/**
 * A budget of bytes by key and window. In the process by default; with `SPINE_LIMITS=store` (limits.ts) in the accounts database under `name`, so a
 * source cannot read the budget from each instance it reaches (SECURITY.md S-57, M-62). Counted in the database, a read the budget refuses still
 * counts: once a key has passed its budget every later read in the window is refused, where in the process a smaller one that fits is taken.
 */
export function makeReadBudget(name: string) {
  const windows = new FixedWindows(() => ({ bytes: 0 }));
  const counted = windowCounter(name);
  return {
    /** Takes `bytes` from the key's budget for the window; false when that would pass `limit` (in the process, with nothing taken). */
    async take(key: string, bytes: number, limit: number = shareReadBytesPerHour(), windowMs: number = HOUR, now: number = Date.now()): Promise<boolean> {
      if (limitsWhere() === 'store') return (await counted.add(key, windowMs, Math.ceil(bytes / KIB), now)) <= Math.floor(limit / KIB);
      const have = windows.current(key, now, windowMs);
      if (have.bytes + bytes > limit) return false;
      have.bytes += bytes;
      windows.keep(key, have);
      return true;
    },
  };
}

export const readBudget = makeReadBudget('read budget');
