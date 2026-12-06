import { logger } from 'spine-core/logger.js';

/** What a failure says of itself for a log line: the error's message, never its stack or what it was carrying. */
export const reasonOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * The handler for work whose failure nobody waits on (a mail, a count, a sweep, an alert after the answer): it is not dropped in silence (S9) but
 * leaves a line with what failed and why, and no content. `detail` adds what helps the operator find it (an account id, never a record).
 */
export const logFailure =
  (what: string, detail: Record<string, unknown> = {}) =>
  (err: unknown): void => {
    logger.warn(`${what} failed`, { ...detail, error: reasonOf(err) });
  };
