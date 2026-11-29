import type { FastifyRequest } from 'fastify';
import { getMailer, type MailMessage } from '../mail/index.js';
import { composeMail } from '../mail/layout.js';
import { publicUrl } from 'spine-core/config.js';
import { recipientLanguage, recipientTimeZone, tm, type Recipient } from '../mail/i18n.js';
import { mailMoment } from '../mail/when.js';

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

export function newSignInMail(to: Recipient, at: string): MailMessage {
  const lang = recipientLanguage(to);
  return composeMail({
    to,
    subject: tm(lang, 'New sign-in to your account'),
    heading: tm(lang, 'New sign-in to your account'),
    intro: [tm(lang, 'Your account was signed in on {when}, from a browser it had not been used from before.', { when: mailMoment(lang, at, recipientTimeZone(to)) })],
    action: { label: tm(lang, 'See your sign-ins'), url: publicUrl('/account') },
    outro: [tm(lang, 'If that was you, there is nothing to do. If it was not, end the sign-ins you do not recognise and change your password.')],
  });
}

/**
 * What a security-change mail can say, by name: the English sentence is the source of its translation (mail/i18n.ts), and `{email}` is the
 * one value a sentence takes. Never a word about the records themselves.
 */
export const CHANGES = {
  emailRecoveryOn: 'Recovery of your account by email was turned on',
  emailRecoveryOff: 'Recovery of your account by email was turned off',
  wiped: 'Your records were erased and your account started over, with the same password',
  deviceEnrolled: 'A device was let in to your account by one that was signed in',
  passwordChanged: 'Your password was changed',
  recoveryKitReplaced: 'Your recovery kit was replaced',
  passkeyAdded: 'A passkey was added to your account',
  passkeyClosedVault: 'A passkey can no longer open your records',
  passkeyOpensVault: 'A passkey can now open your records',
  passkeyRemoved: 'A passkey was removed from your account',
  twoFactorOn: 'Two-factor sign-in was turned on',
  twoFactorOff: 'Two-factor sign-in was turned off',
  resetByLink: 'Your password was reset with a link sent to this address',
  resetByLinkErased: 'Your password was reset with a link sent to this address, and your records were erased',
} as const;
export type Change = keyof typeof CHANGES;

export function securityChangeMail(to: Recipient, change: Change, at: string, values?: { email?: string }): MailMessage {
  const lang = recipientLanguage(to);
  return composeMail({
    to,
    subject: tm(lang, 'A security setting on your account changed'),
    heading: tm(lang, 'A security setting changed'),
    intro: [tm(lang, '{what}, on {when}.', { what: tm(lang, CHANGES[change], values), when: mailMoment(lang, at, recipientTimeZone(to)) })],
    action: { label: tm(lang, 'Open your account'), url: publicUrl('/account') },
    outro: [tm(lang, 'If that was you, there is nothing to do. If it was not, someone may know your password: reset it from the sign-in page with “Forgot your password?”, then end the sign-ins you do not recognise.')],
  });
}

/**
 * Mail about who may open a person's records, to the side it happened to, each with a subject of its own: it is someone else's act, not a change
 * to one's own account, so it does not speak of passwords. `{email}` is the other account's address; the server holds no person's name, so the
 * records are "records they keep" (SECURITY.md P8).
 */
export const ACCESS = {
  accepted: { subject: 'Someone accepted your invitation', text: '{email} accepted your invitation, on {when}. Their access starts when you compare the code they read out to you, on that person’s page in Spine.', action: 'Open People', path: '/profiles' },
  letIn: { subject: 'You can open records someone keeps', text: '{email} let you open records they keep in Spine, on {when}.', action: 'Open Spine', path: '/profiles' },
  paused: { subject: 'Your access to records was paused', text: '{email} paused your access to records they keep, on {when}. They open again when you are let back in.', action: 'Open Spine', path: '/profiles' },
  resumed: { subject: 'Your access to records is back', text: '{email} let you back into records they keep, on {when}.', action: 'Open Spine', path: '/profiles' },
  ended: { subject: 'Your access to records ended', text: '{email} ended your access to records they keep, on {when}. You can no longer open them.', action: 'Open Spine', path: '/profiles' },
  promoted: { subject: 'Records you kept were taken over', text: 'The records of a person you looked after were taken over by that person, on {when}, and your access to them is paused until they let you back in.', action: 'Open People', path: '/profiles' },
  seatTaken: { subject: 'Someone took a seat in your plan', text: '{email} accepted your invitation and holds a seat in your plan, since {when}.', action: 'Open your account', path: '/account' },
  seatLeft: { subject: 'Someone left your plan', text: '{email} gave up their seat in your plan, on {when}.', action: 'Open your account', path: '/account' },
  seatRemoved: { subject: 'Your seat in a shared plan ended', text: 'Your seat in a shared plan was ended by the account that pays for it, on {when}: your records are untouched and your account has its own plan again.', action: 'Open your account', path: '/account' },
} as const;
export type AccessEvent = keyof typeof ACCESS;

export function accessMail(to: Recipient, event: AccessEvent, at: string, values: { email?: string } = {}): MailMessage {
  const lang = recipientLanguage(to);
  const m = ACCESS[event];
  return composeMail({
    to,
    subject: tm(lang, m.subject),
    heading: tm(lang, m.subject),
    intro: [tm(lang, m.text, { ...values, when: mailMoment(lang, at, recipientTimeZone(to)) })],
    action: { label: tm(lang, m.action), url: publicUrl(m.path) },
  });
}

