import type { FastifyRequest } from 'fastify';
import { getMailer, type MailMessage } from '../mail/index.js';
import { composeMail, operatorContact, whenRow } from '../mail/layout.js';
import { publicUrl } from 'spine-core/config.js';
import { recipientLanguage, tm, type Recipient } from '../mail/i18n.js';
import { mailCountry } from '../mail/when.js';
import { browserOf } from 'spine-core/browser-name.js';
import { countryOf } from '../geo.js';

/**
 * Mail about the account itself, sent after the response and only when a mailer exists. Never medical text
 * (SECURITY.md P8): what happened to the account and when, nothing about the records. A failure is logged with the
 * provider's status and never the message.
 */
export function mailAfter(req: FastifyRequest, userId: string, message: MailMessage, what: string): void {
  const mailer = getMailer();
  if (!mailer.enabled) return;
  void mailer.send(message).catch(err => {
    req.log.error({ userId, err: err instanceof Error ? err.message : String(err) }, `could not send ${what} mail`);
  });
}

/** What a request says of where it came from, for the new sign-in's mail: the browser as it called itself (it proves nothing) and the country of its address. The address itself is in no mail. */
export async function signInFrom(req: FastifyRequest): Promise<{ agent: string | null; country: string | null }> {
  const agent = req.headers['user-agent'];
  return { agent: typeof agent === 'string' ? agent.slice(0, 200) : null, country: await countryOf(req.ip ?? null).catch(() => null) };
}

export function newSignInMail(to: Recipient, at: string, from: { agent?: string | null; country?: string | null } = {}): MailMessage {
  const lang = recipientLanguage(to);
  const browser = from.agent ? browserOf(from.agent) : '';
  return composeMail({
    to,
    subject: tm(lang, 'New sign-in to your account'),
    heading: tm(lang, 'New sign-in to your account'),
    intro: [tm(lang, 'Someone signed in to your account from a browser that had not been used before.')],
    details: [
      whenRow(to, at),
      ...(browser ? [[tm(lang, 'Browser'), browser] as [string, string]] : []),
      ...(from.country ? [[tm(lang, 'From'), mailCountry(lang, from.country)] as [string, string]] : []),
    ],
    action: { label: tm(lang, 'See your sign-ins'), url: publicUrl('/account') },
    outro: [tm(lang, 'If that was you, there is nothing to do. If it was not, change your password, and end the sign-ins and remove the passkeys you do not recognise.')],
  });
}

/**
 * What a security-change mail can say, by name: the English sentence is the source of its translation (mail/i18n.ts), and `{email}` is the
 * one value a sentence takes. Never a word about the records themselves. `subject` is the subject and the heading, so an inbox of them says what changed in each; `advice` is what the reader does if it was not them, which depends on
 * what an intruder now holds: the password (they can still sign in, so they change it from the account; the forgot path would start the
 * account over without the kit), the password changed under them (only a reset gets them back in), or the mailbox (a reset link went to it).
 */
export const CHANGES = {
  emailRecoveryOn: { subject: 'Recovery by email was turned on', text: 'Recovery by email was turned on', advice: 'signedIn' },
  emailRecoveryOff: { subject: 'Recovery by email was turned off', text: 'Recovery by email was turned off', advice: 'signedIn' },
  deviceEnrolled: { subject: 'A new device was let in to your account', text: 'It was let in by a device that was already signed in', advice: 'signedIn' },
  passwordChanged: { subject: 'Your password was changed', text: 'Your password was changed', advice: 'lockedOut' },
  recoveryKitReplaced: { subject: 'Your recovery kit was replaced', text: 'Your recovery kit was replaced', advice: 'signedIn' },
  passkeyAdded: { subject: 'A passkey was added to your account', text: 'A passkey was added to your account', advice: 'signedIn' },
  passkeyClosedVault: { subject: 'A passkey can no longer open your records', text: 'A passkey can no longer open your records', advice: 'signedIn' },
  passkeyOpensVault: { subject: 'A passkey can now open your records', text: 'A passkey can now open your records', advice: 'signedIn' },
  passkeyRemoved: { subject: 'A passkey was removed from your account', text: 'A passkey was removed from your account', advice: 'signedIn' },
  twoFactorOn: { subject: 'Two-factor sign-in was turned on', text: 'Two-factor sign-in was turned on', advice: 'signedIn' },
  twoFactorOff: { subject: 'Two-factor sign-in was turned off', text: 'Two-factor sign-in was turned off', advice: 'signedIn' },
  resetByLink: { subject: 'Your password was reset by a link', text: 'Your password was reset with a link sent to this address, and your passkeys were removed', advice: 'mailbox' },
} as const;
export type Change = keyof typeof CHANGES;

/** The last paragraph of a security mail, by what the intruder would hold. A password change signs out every other browser, so it does not ask for that. */
export const ADVICE = {
  signedIn: 'If that was you, there is nothing to do. If it was not, someone can get into your account: sign in, change your password from your account page, and end the sign-ins and remove the passkeys you do not recognise.',
  lockedOut: 'If that was you, there is nothing to do. If it was not, someone knows your password and changed it: reset it from the sign-in page with “Forgot your password?”, with your recovery kit at hand. A reset signs out every browser and removes every passkey.',
  mailbox: 'If that was you, there is nothing to do. If it was not, someone can read the mail sent to this address: change the password of your mailbox first, then reset your Spine password from the sign-in page with “Forgot your password?”, with your recovery kit at hand.',
} as const;

export function securityChangeMail(to: Recipient, change: Change, at: string, values?: { email?: string }): MailMessage {
  const lang = recipientLanguage(to);
  const { subject, text, advice } = CHANGES[change];
  return composeMail({
    to,
    subject: tm(lang, subject),
    preheader: tm(lang, 'If this was not you, this message says what to do.'),
    heading: tm(lang, subject),
    // The fuller sentence only where the subject is shorter than what happened.
    intro: text === subject ? [] : [`${tm(lang, text, values)}.`],
    details: [whenRow(to, at)],
    action: { label: tm(lang, 'Open your account'), url: publicUrl('/account') },
    outro: [tm(lang, ADVICE[advice])],
  });
}

/**
 * The records were erased: by the owner starting over from the account, or by a reset by link without the kit. The gravest thing that can happen
 * to an account, so it has a mail of its own and not a security setting's: what happened, that nothing can bring them back (only the owner's keys
 * ever opened them), and the step if it was not the owner, which depends on how (`ADVICE`). Nothing about what the records were.
 */
export function recordsErasedMail(to: Recipient, how: 'wiped' | 'resetByLink', at: string): MailMessage {
  const lang = recipientLanguage(to);
  return composeMail({
    to,
    subject: tm(lang, 'Your records in Spine were erased'),
    heading: tm(lang, 'Your records in Spine were erased'),
    intro: [
      how === 'wiped'
        ? tm(lang, 'Your records were erased and your account started over, with the same password.')
        : tm(lang, 'Your password was reset with a link sent to this address, without the recovery kit, so your records were erased and your account started over.'),
      tm(lang, 'They cannot be brought back from Spine: nobody but you could open them. If you saved an export, your records are in it.'),
    ],
    details: [whenRow(to, at)],
    action: { label: tm(lang, 'Open your account'), url: publicUrl('/account') },
    // The footer gives the address to write to; said again here it made the gravest mail the longest.
    outro: [tm(lang, ADVICE[how === 'wiped' ? 'signedIn' : 'mailbox'])],
  });
}

/**
 * The last mail to an address whose account was deleted, by its owner or by the operator on the owner's request: that it is gone with everything in it, and
 * whom to write to if the owner did not ask for it. Built before the account goes, sent after.
 */
export function accountDeletedMail(to: Recipient, at: string): MailMessage {
  const lang = recipientLanguage(to);
  const contact = operatorContact();
  return composeMail({
    to,
    subject: tm(lang, 'Your Spine account was deleted'),
    heading: tm(lang, 'Your Spine account was deleted'),
    intro: [tm(lang, 'Your Spine account and everything in it were deleted. Nothing of it is kept, and this is the last mail Spine sends to this address.')],
    details: [whenRow(to, at)],
    outro: contact ? [tm(lang, 'If you did not ask for this, write to {contact}.', { contact })] : [],
  });
}

/**
 * Mail about who may open a person's records, to the side it happened to, each with a subject of its own: it is someone else's act, not a change
 * to one's own account, so it does not speak of passwords. `{email}` is the other account as `named()` writes it, its own name and its address
 * (the account holder's "Me", the one name the server holds); the records are "records they keep", never the name of a person in them (SECURITY.md P8).
 */
export const ACCESS = {
  accepted: { subject: 'Someone accepted your invitation', text: '{email} accepted your invitation. Their access starts when you compare the code they read out to you, on that person’s page in Spine.', action: 'Open People', path: '/profiles' },
  letIn: { subject: 'You can open records someone keeps', text: '{email} let you open records they keep in Spine.', action: 'Open People', path: '/profiles' },
  paused: { subject: 'Your access to records was paused', text: '{email} paused your access to records they keep. They open again when you get access back.' },
  resumed: { subject: 'Your access to records is back', text: '{email} let you back into records they keep.', action: 'Open People', path: '/profiles' },
  ended: { subject: 'Your access to records ended', text: '{email} ended your access to records they keep. You can no longer open them.' },
  left: { subject: 'Someone gave up access to records you keep', text: '{email} gave up their access to records you keep. They can no longer open them.' },
  promoted: { subject: 'Records you kept were taken over', text: '{email} took over their own records, which you looked after, and your access to them is paused until they let you back in.', action: 'Open People', path: '/profiles' },
  seatTaken: { subject: 'Someone took a seat in your plan', text: '{email} accepted your invitation and now holds a seat in your plan.', action: 'Open your account', path: '/account' },
  seatLeft: { subject: 'Someone left your plan', text: '{email} gave up their seat in your plan.' },
  seatRemoved: { subject: 'Your seat in a shared plan ended', text: '{email}, who pays for the plan, ended your seat in it. Your records are untouched, and your account is on a plan of its own again: your trial while it lasts, else the free plan.', action: 'Open your account', path: '/account' },
} as const;
export type AccessEvent = keyof typeof ACCESS;

/** No time in these: the mail's own date says when, and the minute is not evidence of anything here. */
export function accessMail(to: Recipient, event: AccessEvent, values: { email?: string } = {}): MailMessage {
  const lang = recipientLanguage(to);
  const m = ACCESS[event];
  return composeMail({
    to,
    subject: tm(lang, m.subject),
    heading: tm(lang, m.subject),
    intro: [tm(lang, m.text, values)],
    // No button where there is nothing to do (a pause, an end, someone leaving): the mail says it all.
    ...('action' in m ? { action: { label: tm(lang, m.action), url: publicUrl(m.path) } } : {}),
  });
}

