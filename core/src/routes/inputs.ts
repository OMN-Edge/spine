import { MAX_QUESTION } from '../chat/index.js';
import { describeError } from '../failure.js';
import { logger } from '../logger.js';

/**
 * Checks of what a request carries that more than one route makes, so the owner's routes and a share's reader's say the same about the same thing.
 */

/** An id as a route takes one from a body or a query: text of 1 to 64 characters. What it names is then looked up as the user's; this only bounds it. */
export const isId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 64;

export const QUESTION_ERROR = `question is required, at most ${MAX_QUESTION} characters`;

/** A question to the assistant, trimmed, or null for one that is not text, has nothing in it, or is too long. */
export const readQuestion = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() && value.length <= MAX_QUESTION ? value.trim() : null;

/**
 * How a failure of the desk's assistant is answered, on the owner's device and on a share alike: the relay's 403 (the one asking holds no support key) is said as
 * it is, with the relay's code, so the desk can tell "not yours to ask" from "did not answer"; anything else is a 502. The error is logged without what it quotes.
 */
export function deskFailure(err: unknown, where: Record<string, unknown> = {}): { status: number; body: { error: string; code?: string } } {
  logger.warn('the desk’s assistant did not answer', { ...where, error: describeError(err) });
  const code = (err as { code?: unknown } | null)?.code;
  const status = (err as { status?: unknown } | null)?.status === 403 ? 403 : 502;
  return { status, body: { error: 'the assistant did not answer', ...(typeof code === 'string' ? { code } : {}) } };
}
