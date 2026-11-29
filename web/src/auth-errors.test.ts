import { describe, expect, it } from 'vitest';
import { notYet, refusalOf, requestError, resetError, signInError, verifyError } from './auth-errors';
import type { I18n } from './i18n';

const t = ((s: string) => s) as I18n['t'];
/** A refusal as the client throws it: the server's own words are in `message`, and no screen may show them. */
const refusal = (status: number, code = '', message = 'server words, in English, for a log') => Object.assign(new Error(message), { status, code });

describe('what a refusal on the way in says', () => {
  it('reads the status and the code, and nothing from anything else', () => {
    expect(refusalOf(refusal(401, 'invalid_link'))).toEqual({ status: 401, code: 'invalid_link' });
    expect(refusalOf(new Error('offline'))).toEqual({ status: 0, code: '' });
    expect(refusalOf(null)).toEqual({ status: 0, code: '' });
  });

  it('never shows the server\'s words, whatever was refused', () => {
    const errors = [refusal(400), refusal(401), refusal(403, 'unknown_code'), refusal(500), new Error('TypeError: failed to fetch')];
    for (const err of errors) {
      for (const said of [requestError(t, err, 'fallback'), signInError(t, err, 'password'), signInError(t, err, 'code'), signInError(t, err, 'passkey'), verifyError(t, err), resetError(t, err, false)]) {
        expect(said).not.toContain('server words');
        expect(said).not.toContain('TypeError');
      }
    }
  });

  it('says a limit, a pause on new accounts and an address that is not one the same on every page', () => {
    expect(requestError(t, refusal(429), 'fallback')).toBe('Too many attempts, try again in a few minutes');
    expect(signInError(t, refusal(429), 'password')).toBe('Too many attempts, try again in a few minutes');
    expect(requestError(t, refusal(503, 'signups_paused'), 'fallback')).toBe('Spine is not taking new accounts just now. Try again later.');
    expect(requestError(t, refusal(400, 'invalid_email'), 'fallback')).toBe('That does not look like an email address.');
    expect(requestError(t, refusal(500), 'fallback')).toBe('fallback');
  });

  it('takes an address not yet confirmed and an account not yet approved as steps to take, not as mistakes', () => {
    expect(notYet(refusal(403, 'email_not_verified'))).toBe('unverified');
    expect(notYet(refusal(403, 'awaiting_approval'))).toBe('waiting');
    expect(notYet(refusal(401, 'invalid_credentials'))).toBeNull();
    expect(notYet(new Error('offline'))).toBeNull();
  });

  it('does not say which half of a wrong sign-in was wrong, and says a wrong code as a wrong code', () => {
    expect(signInError(t, refusal(401), 'password')).toBe('The email address or the password is not right.');
    expect(signInError(t, refusal(400), 'password')).toBe('Type your email address and your password.');
    expect(signInError(t, refusal(401), 'code')).toBe('That code is not right. Try again.');
    expect(signInError(t, refusal(400), 'code')).toBe('Type the code.');
    expect(signInError(t, refusal(401, 'login_expired'), 'code')).toBe('That took too long. Sign in again.');
    expect(signInError(t, refusal(429, 'too_many_codes'), 'code')).toBe('No more codes can be sent for this sign-in. Use the last one, or sign in again.');
    expect(signInError(t, refusal(403, 'email_not_verified'), 'password')).toContain('Confirm your email address first');
  });

  it('says of a link that no longer works why, and where a new one comes from', () => {
    expect(verifyError(t, refusal(400, 'invalid_link'))).toBe('This link does not work any more: it was used, or it is more than 24 hours old. Sign in to get a new one.');
    expect(resetError(t, refusal(400, 'invalid_link'), false)).toBe('This link does not work any more: it was used, or it is more than an hour old. Ask for a new one.');
    expect(verifyError(t, refusal(500))).toBe('Your address could not be confirmed just now. Open the link again in a moment.');
  });

  it('tells a missing second-factor code from a wrong one by whether one was typed', () => {
    expect(resetError(t, refusal(401, 'second_factor_required'), false)).toBe('Type the code.');
    expect(resetError(t, refusal(401, 'second_factor_required'), true)).toBe('That code is not right. Try again.');
    expect(resetError(t, refusal(403, 'recovery_proof_required'), false)).toBe('This account can only be reset with its recovery kit.');
  });
});
