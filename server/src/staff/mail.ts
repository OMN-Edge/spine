import type { MailMessage } from '../mail/index.js';
import { composeMail } from '../mail/layout.js';
import { recipientLanguage, tm, type Recipient } from '../mail/i18n.js';
import { publicUrl } from 'spine-core/config.js';
import type { JobLevel } from 'spine-core/store/types.js';

/**
 * Mail about a person's jobs on the operator's side: what they now hold, in words, and a way to the page. Never a word of a request (SECURITY.md P8).
 */
export function jobsMail(to: Recipient, jobs: { support: boolean; billing: JobLevel; marketing: JobLevel }): MailMessage {
  const lang = recipientLanguage(to);
  const lines: string[] = [];
  if (jobs.support) lines.push(tm(lang, 'Support: you answer the people who write to Spine.'));
  if (jobs.billing === 'look') lines.push(tm(lang, 'Billing: you can read the invoices, the payments and the subscriptions.'));
  if (jobs.billing === 'change') lines.push(tm(lang, 'Billing: you can read the invoices, the payments and the subscriptions, and pay back.'));
  if (jobs.marketing === 'look') lines.push(tm(lang, 'Marketing: you can read the numbers.'));
  if (jobs.marketing === 'change') lines.push(tm(lang, 'Marketing: you can read the numbers and change the targets and the mail to people.'));
  const none = lines.length === 0;
  return composeMail({
    to,
    subject: none ? tm(lang, 'You no longer hold a job at Spine') : tm(lang, 'Your jobs at Spine have changed'),
    heading: none ? tm(lang, 'You no longer hold a job at Spine') : tm(lang, 'Your jobs at Spine have changed'),
    intro: none ? [tm(lang, 'The administrator took away your jobs at Spine. Your own account is as it was.')] : [tm(lang, 'The administrator changed what you do at Spine. You now hold:'), ...lines],
    ...(none ? {} : { action: { label: tm(lang, 'Open the operator’s side'), url: publicUrl('/admin') } }),
    outro: [tm(lang, 'If you did not expect this, write to the administrator.')],
  });
}

/** The person is told an answer waits, in a mail that says nothing of it (SECURITY.md P8): the words are sealed and the server cannot read them anyway. */
export function answerWaitsMail(to: Recipient): MailMessage {
  const lang = recipientLanguage(to);
  return composeMail({
    to,
    subject: tm(lang, 'An answer waits for you in Spine'),
    heading: tm(lang, 'An answer waits for you in Spine'),
    intro: [tm(lang, 'Someone at Spine answered what you wrote. The answer is in Spine, where only you can read it.')],
    action: { label: tm(lang, 'Read the answer'), url: publicUrl('/?support=open') },
  });
}
