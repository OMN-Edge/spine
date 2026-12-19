import type { MailMessage } from '../mail/index.js';
import { composeMail } from '../mail/layout.js';
import { recipientLanguage, tm, type Recipient } from '../mail/i18n.js';
import { publicUrl } from 'spine-core/config.js';

/**
 * The mail of doctors on Spine (SECURITY.md **M-60**). None says who wrote or what about (SECURITY.md P8): a doctor's name can say what a
 * person is treated for, and a message is sealed anyway. The review's answer is the one with words in it, written by the person who looked.
 */

/** A doctor who read a link the person sent asks to connect. */
export function practiceAskMail(to: Recipient): MailMessage {
  const lang = recipientLanguage(to);
  return composeMail({
    to,
    subject: tm(lang, 'A doctor asks to connect with you'),
    heading: tm(lang, 'A doctor asks to connect with you'),
    intro: [tm(lang, 'A doctor who opened a link you sent asks to connect with you on Spine. Nothing more is shared until you say yes and choose what.')],
    action: { label: tm(lang, 'See who asks'), url: publicUrl('/?talk=open') },
  });
}

/** A new message waits, from the person's doctor or from a patient. */
export function practiceMessageMail(to: Recipient, toDoctor: boolean): MailMessage {
  const lang = recipientLanguage(to);
  const heading = toDoctor ? tm(lang, 'A patient wrote to you on Spine') : tm(lang, 'Your doctor wrote to you on Spine');
  return composeMail({
    to,
    subject: heading,
    heading,
    intro: [tm(lang, 'The message is sealed: only you can read it, in Spine.')],
    action: { label: tm(lang, 'Read it'), url: publicUrl(toDoctor ? '/practice/conversations' : '/?talk=open') },
  });
}

/** A person looked at a practice's register entry: it is open, or it is not and why. */
export function practiceDecisionMail(to: Recipient, opened: boolean, reason: string | null): MailMessage {
  const lang = recipientLanguage(to);
  if (opened) {
    return composeMail({
      to,
      subject: tm(lang, 'Your practice on Spine is open'),
      heading: tm(lang, 'Your practice on Spine is open'),
      intro: [tm(lang, 'We looked at your entry in the register and opened your practice. Patients can now find your profile by its address and connect with you.')],
      action: { label: tm(lang, 'Open your practice'), url: publicUrl('/practice') },
    });
  }
  return composeMail({
    to,
    subject: tm(lang, 'Your practice on Spine is not open yet'),
    heading: tm(lang, 'Your practice on Spine is not open yet'),
    intro: [tm(lang, 'We looked at the register entry you gave and could not open your practice:'), reason ?? '', tm(lang, 'You can give it again from your practice’s page.')],
    action: { label: tm(lang, 'Give it again'), url: publicUrl('/practice/register') },
  });
}

/** A clinic's software the person connected sent something to their Spine: said once while things wait, with nothing of who or what. */
export function inboxMail(to: Recipient): MailMessage {
  const lang = recipientLanguage(to);
  return composeMail({
    to,
    subject: tm(lang, 'Something arrived in your Spine'),
    heading: tm(lang, 'Something arrived in your Spine'),
    intro: [tm(lang, 'A clinic’s software you connected sent something to your Spine. It is sealed, and your device takes it in the next time you open Spine.')],
    action: { label: tm(lang, 'Open Spine'), url: publicUrl('/?talk=open') },
  });
}
