import { envNumber } from './config.js';
import { FixedWindows } from './rate-limit.js';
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
/**
 * In the process: with more than one instance (Cloud Run) each keeps its own, so a source may read the budget from each instance it reaches
 * (SECURITY.md S-57 says so). The request limits are counted in the database under `SPINE_LIMITS=store`; a count of bytes is not, yet.
 */
const windows = new FixedWindows(() => ({ bytes: 0 }));

export const readBudget = {
  /** Takes `bytes` from the key's budget for the window; false, with nothing taken, when that would pass `limit`. */
  take(key: string, bytes: number, limit: number = shareReadBytesPerHour(), windowMs: number = HOUR, now: number = Date.now()): boolean {
    const have = windows.current(key, now, windowMs);
    if (have.bytes + bytes > limit) return false;
    have.bytes += bytes;
    windows.keep(key, have);
    return true;
  },
};
