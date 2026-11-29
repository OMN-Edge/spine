import type { I18n } from './i18n';

/**
 * What a refusal on the way in says on the screen. The server answers in short English words with a `code` beside them; a page says its
 * own sentence for the code, in the reader's language, and falls back to a sentence of its own for anything it does not know. The
 * server's words reach no screen from here: they are not translated, and they are written for a log.
 */
type T = I18n['t'];

/** The status and code of an `ApiError`, read by shape so this file needs nothing of the client. */
export function refusalOf(err: unknown): { status: number; code: string } {
  const e = (typeof err === 'object' && err !== null ? err : {}) as { status?: unknown; code?: unknown };
  return { status: typeof e.status === 'number' ? e.status : 0, code: typeof e.code === 'string' ? e.code : '' };
}

/** What every one of these pages can be told: a limit, a pause on new accounts, an address that is not one, a box not ticked. */
function common(t: T, err: unknown): string | null {
  const { status, code } = refusalOf(err);
  if (status === 429) return t('Too many attempts, try again in a few minutes');
  if (code === 'signups_paused') return t('Spine is not taking new accounts just now. Try again later.');
  if (code === 'invalid_email') return t('That does not look like an email address.');
  if (code === 'consent_needed') return t('Tick both boxes to go on.');
  return null;
}

/** Asking for a link (sign-up, a new confirmation link, a reset link). */
export const requestError = (t: T, err: unknown, fallback: string): string => common(t, err) ?? fallback;

/**
 * A refusal at sign-in that is a step not yet taken, not a mistake: the address not confirmed, the account not approved. Said as a notice,
 * not in the red of an error, as the approval already was (T-14); null for a refusal that is an error.
 */
export function notYet(err: unknown): 'unverified' | 'waiting' | null {
  const { code } = refusalOf(err);
  return code === 'email_not_verified' ? 'unverified' : code === 'awaiting_approval' ? 'waiting' : null;
}

/** Signing in. `step` is where the person is: the server's 400 and 401 mean a different thing at each. */
export function signInError(t: T, err: unknown, step: 'password' | 'code' | 'passkey'): string {
  const { status, code } = refusalOf(err);
  if (code === 'email_not_verified') return t('Confirm your email address first: follow the link in the message we sent you.');
  if (code === 'login_expired') return t('That took too long. Sign in again.');
  if (code === 'code_not_sent') return t('The code could not be sent. Try again in a moment.');
  if (code === 'too_many_codes') return t('No more codes can be sent for this sign-in. Use the last one, or sign in again.');
  const known = common(t, err);
  if (known) return known;
  if (step === 'code' && status === 400) return t('Type the code.');
  if (step === 'code' && status === 401) return t('That code is not right. Try again.');
  if (step === 'password' && status === 400) return t('Type your email address and your password.');
  if (step === 'password' && status === 401) return t('The email address or the password is not right.');
  return t('Could not sign in');
}

/** The link that confirms an address. */
export function verifyError(t: T, err: unknown): string {
  if (refusalOf(err).code === 'invalid_link') return t('This link does not work any more: it was used, or it is more than 24 hours old. Sign in to get a new one.');
  return common(t, err) ?? t('Your address could not be confirmed just now. Open the link again in a moment.');
}

/** A reset. `typedCode` is whether a second-factor code was sent with it: the server gives one code for a missing and for a wrong one. */
export function resetError(t: T, err: unknown, typedCode: boolean): string {
  const { code } = refusalOf(err);
  if (code === 'invalid_link') return t('This link does not work any more: it was used, or it is more than an hour old. Ask for a new one.');
  if (code === 'second_factor_required') return typedCode ? t('That code is not right. Try again.') : t('Type the code.');
  if (code === 'recovery_proof_required') return t('This account can only be reset with its recovery kit.');
  if (code === 'email_recovery_off') return t('Recovery by email is turned off for this account, so only your recovery kit can reset it.');
  if (code === 'password_policy') return t('That password is too easy to guess: use a longer phrase that is not a common word, a pattern or part of your address.');
  return common(t, err) ?? t('The password could not be changed just now. Try again in a moment.');
}
