import { composeMail, whenRow } from '../mail/layout.js';
import { recipientLanguage, tm, type Recipient } from '../mail/i18n.js';
import type { MailMessage } from '../mail/types.js';

/**
 * What a person of a clinic app's clinics is mailed about how they sign in (docs/clinic-backbone.md, SECURITY.md **M-62**): by Spine and not by the app, since these are what tells them
 * someone else is at it. They have no Spine account, so nothing here sends them to one. Never a record's content.
 */
export type CodePurpose = 'setup' | 'device';

export function personCodeMail(to: Recipient, app: string, code: string, purpose: CodePurpose): MailMessage {
  const lang = recipientLanguage(to);
  return composeMail({
    to, kind: 'clinic',
    subject: tm(lang, '{code} is your code for {app}', { code, app }),
    preheader: tm(lang, 'Type it in the app’s page. It works once, for ten minutes.'),
    heading: tm(lang, 'Your code for {app}', { app }),
    intro: [tm(lang, purpose === 'setup' ? 'Type this code in {app} to choose how you sign in:' : 'Type this code in {app} to sign in on this browser:', { app })],
    code,
    outro: [tm(lang, purpose === 'setup'
      ? 'The code works once and expires in ten minutes. If you did not ask for it, do nothing, and give it to nobody.'
      : 'The code works once and expires in ten minutes. If you did not just try to sign in, someone knows your password: change it in the app.')],
  });
}

export type WayChange = 'passkey_added' | 'password_set' | 'passkey_removed' | 'password_removed' | 'started_again' | 'new_browser' | 'deleted';
const WHAT: Record<WayChange, string> = {
  passkey_added: 'From now on a new passkey opens {app} for you.',
  password_set: 'A password was set for signing in to {app}.',
  passkey_removed: 'One of your passkeys was removed and opens {app} no more.',
  password_removed: 'The password you signed in to {app} with was removed.',
  started_again: 'The way you sign in to {app} was set up again with a code from your mail. Everything you signed in with before stopped working.',
  new_browser: 'Someone signed in to {app} as you, with your password, on a browser it did not know.',
  deleted: 'The way you sign in to {app} was deleted, with your place at its clinics.',
};
/** What to do when it was not they, where taking a way in away is not it: a known password is changed, and after a beginning with a mailed code it is the mailbox that someone reads. */
const MAILBOX = 'If it was you, there is nothing to do. If not, someone reads your mail: change its password, and tell whoever runs your clinic at once.';
const IF_NOT: Partial<Record<WayChange, string>> = {
  started_again: MAILBOX, deleted: MAILBOX,
  new_browser: 'If it was you, there is nothing to do. If not, someone knows your password: change it in the app, which signs them out, and tell whoever runs your clinic.',
};

export function wayChangeMail(to: Recipient, app: string, what: WayChange, at: string): MailMessage {
  const lang = recipientLanguage(to);
  const subject = what === 'new_browser' ? 'A new sign-in to {app}' : 'How you sign in to {app} changed';
  return composeMail({
    to, kind: 'clinic',
    subject: tm(lang, subject, { app }), heading: tm(lang, subject, { app }),
    intro: [tm(lang, WHAT[what], { app })],
    details: [whenRow(to, at), [tm(lang, 'App'), app]],
    outro: [...(what === 'started_again' ? [tm(lang, 'Your clinics open again once their owner or an administrator lets you back in. If you own one, its printed recovery key does.')] : []), tm(lang, IF_NOT[what] ?? 'If it was you, there is nothing to do. If not, someone is signed in as you: in the app, take away the ways to sign in you do not know, and tell whoever runs your clinic.')],
  });
}
