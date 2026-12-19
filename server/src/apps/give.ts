import type { AccountsStore } from 'spine-core/store/types.js';
import { publicUrl } from 'spine-core/config.js';
import { mailAfter, normaliseEmail } from '../identity/index.js';
import { composeMail, operatorContact } from '../mail/layout.js';
import { recipientLanguage, recipientOf, tm, type Recipient } from '../mail/i18n.js';
import type { MailMessage } from '../mail/types.js';

/**
 * A clinic app whose developer's account was deleted keeps working for its clinics and patients, and nobody can change it (docs/integrations.md, "When its
 * developer's account is deleted"). The support job gives it to another account, on the admin page or with `npm run cli -- give-app`: that account
 * changes it from then on, sees it on its Clinic apps page, and is told by mail. Only an app with no developer is given, to an account whose address is
 * confirmed and that is not waiting for the operator's approval.
 */
export type GiveOutcome = 'given' | 'none' | 'has developer' | 'no account';

/** `by` is the account of whoever has the support job, or null for the command line (recorded so in the operator's log). */
export async function giveApp(store: AccountsStore, appId: string, email: string, by: string | null, now: string): Promise<GiveOutcome> {
  const app = await store.apps.byId(appId);
  if (!app) return 'none';
  if (app.user_id !== null) return 'has developer';
  const to = await store.users.findByEmail(normaliseEmail(email));
  if (!to || !to.email_verified_at || to.approved === 0) return 'no account';
  // Two given at once: the second finds it has a developer.
  if (!(await store.apps.give(appId, to.id, now))) return 'has developer';
  await store.staff.log({ at: now, actor_id: by, subject_id: appId, kind: 'clinic_app_given', detail: JSON.stringify({ to: to.id, ...(by ? {} : { by: 'command line' }) }) });
  mailAfter(to.id, appGivenMail(recipientOf(to), app.name), 'clinic app given');
  return 'given';
}

/** To the account an app was given to: which app, that it can change it now, and that the app's keys are its server's (Spine keeps only their public halves). */
export function appGivenMail(to: Recipient, appName: string): MailMessage {
  const lang = recipientLanguage(to);
  const contact = operatorContact();
  return composeMail({
    to,
    subject: tm(lang, 'A clinic app was given to you'),
    heading: tm(lang, 'A clinic app was given to you'),
    intro: [
      tm(lang, 'A person at Spine gave you the clinic app “{name}”, whose developer’s account was deleted. You can now change its name, contact, addresses, keys and secret from your Clinic apps page.', { name: appName }),
      tm(lang, 'Spine keeps only the public halves of its keys: the private keys and the secret are on the app’s server. If you do not have them, replace the keys and the secret from that page; everyone who allowed the app signs in to it again after new keys.'),
    ],
    action: { label: tm(lang, 'Open Clinic apps'), url: publicUrl('/clinic-apps') },
    outro: contact ? [tm(lang, 'If you did not ask for this, write to {contact}.', { contact })] : [],
  });
}
