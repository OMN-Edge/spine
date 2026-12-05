import { randomInt, timingSafeEqual } from 'node:crypto';
import { composeMail } from '../mail/layout.js';
import { recipientLanguage, tm, type Recipient } from '../mail/i18n.js';
import type { MailMessage } from '../mail/types.js';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { getMailer } from '../mail/index.js';
import { reasonOf } from '../failure.js';
import { serverMac } from '../config.js';

/**
 * The second step for an account with no authenticator, when the operator asks for one (`SPINE_EMAIL_2FA=required`): a six-digit code mailed to the
 * address after the password was right. It proves the mailbox as well as the password; it does not help against a stolen mailbox (SECURITY.md S-20).
 * The code is kept in the pending login, which is in the session and so in the accounts database, as a keyed hash: it never sits in the clear, and it
 * is good for the pending login's own few minutes and for the one session that asked for it.
 */
export const emailSecondFactorRequired = (env: NodeJS.ProcessEnv = process.env): boolean => (env.SPINE_EMAIL_2FA ?? '').trim().toLowerCase() === 'required';

export const newEmailCode = (): string => String(randomInt(0, 1_000_000)).padStart(6, '0');

const keyed = (userId: string, code: string): Buffer => serverMac(['email-2fa', userId, code]);

export const hashEmailCode = (userId: string, code: string): string => keyed(userId, code).toString('hex');

/** Whether what was typed is the code the hash was made from: spaces and dashes are ignored, as for the other codes. */
export function emailCodeMatches(userId: string, typed: string, hash: string): boolean {
  const digits = typed.replace(/[\s-]/g, '');
  if (!/^\d{6}$/.test(digits)) return false;
  const want = Buffer.from(hash, 'hex');
  const got = keyed(userId, digits);
  return want.length === got.length && timingSafeEqual(want, got);
}

/**
 * Mails a new sign-in code to the account and answers the hash to keep for it; or, when the mail cannot go, answers 503 itself and returns null,
 * since without the code there is no way in. Sent before the answer: the sign-in, a resend and turning the code on all wait on it.
 */
export async function mailSignInCode(req: FastifyRequest, reply: FastifyReply, user: Exclude<Recipient, string> & { id: string }): Promise<string | null> {
  const code = newEmailCode();
  try {
    await getMailer().send(signInCodeMail(user, code));
  } catch (err) {
    req.log.error({ userId: user.id, err: reasonOf(err) }, 'could not send the sign-in code');
    await reply.status(503).send({ error: 'could not send the code, try again', code: 'code_not_sent' });
    return null;
  }
  return hashEmailCode(user.id, code);
}

export function signInCodeMail(to: Recipient, code: string): MailMessage {
  const lang = recipientLanguage(to);
  return composeMail({
    to,
    // The code in the subject, so the phone's notification shows it and the mail need not be opened (the owner's choice). Whoever reads a lock
    // screen sees it; they would still need the password, which the code follows.
    subject: tm(lang, '{code} is your Spine sign-in code', { code }),
    preheader: tm(lang, 'Type it in the page where you just entered your password. It works once, for five minutes.'),
    heading: tm(lang, 'Your sign-in code'),
    intro: [tm(lang, 'Type this code in the page where you just entered your password:')],
    code,
    outro: [tm(lang, 'The code works once and expires in five minutes. If you did not just try to sign in, someone knows your password: sign in and change it from your account page.')],
  });
}
