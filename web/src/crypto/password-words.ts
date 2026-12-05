import { msg } from '../i18n';
import type { PasswordProblem } from './password-policy';

/**
 * What a page says of a password the policy refuses, in English as the dictionaries key it: the caller shows it with `t`. Apart from the policy itself, which
 * `api/account.ts` checks with and a share's reader's pages therefore load: these words are never on those pages, so they are not asked of the reader's languages.
 */
export function policyMessage(problem: PasswordProblem): string {
  return problem === 'short' ? msg('The password must be at least 12 characters.')
    : problem === 'long' ? msg('The password is too long.')
    : msg('That password is too easy to guess: use a longer phrase that is not a common word, a pattern or part of your address.');
}
