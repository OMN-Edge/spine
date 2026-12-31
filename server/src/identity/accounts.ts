import { removeFromBackup } from '../backup.js';
import { leaveBilling } from '../billing/leave.js';
import { removeAllObjects } from '../vault-files.js';
import { objects } from '../objects/index.js';
import { removeShare } from '../shared-files.js';
import { removeCertificateOf } from '../practices/certificates.js';
import { handOverClinicsOf } from '../backbone/erase.js';
import { discardStudiesOfUser } from '../inbox-studies.js';
import { noteAccountGone, noteInboxesWiped } from '../apps/events.js';
import fs from 'fs';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { publicUrl, resolveBackupDir } from 'spine-core/config.js';
import { logger } from 'spine-core/logger.js';
import { reasonOf } from '../failure.js';
import { type UserTokenKind, getAccountsStore } from 'spine-core/store/index.js';
import type { VaultKeys } from 'spine-core/store/types.js';
import { createUserToken, hashUserToken } from './user-tokens.js';
import { hashPassword } from './passwords.js';
import type { MailMessage } from '../mail/index.js';
import { composeMail, whenRow } from '../mail/layout.js';
import { recipientLanguage, tm, tmn, type Recipient } from '../mail/i18n.js';
import { mailCountry } from '../mail/when.js';

/**
 * How long a link works. Verification can sit in an inbox overnight; a reset is
 * something the user is doing right now, and the shorter it lives the less a
 * forwarded or leaked one is worth.
 */
export const VERIFY_TTL_MS = 24 * 60 * 60 * 1000;
export const RESET_TTL_MS = 60 * 60 * 1000;

/**
 * Issue a token, replacing any unspent one of the same kind (and, for a confirmation link, of the same sign-up), and return it. This
 * is the only time the raw value exists on the server.
 */
export async function issueUserToken(
  userId: string,
  kind: UserTokenKind,
  ttlMs: number,
  signup: string | null = null,
): Promise<string> {
  const store = getAccountsStore();
  await store.users.invalidateTokens(userId, kind, signup);

  const token = createUserToken();
  const now = Date.now();
  await store.users.createToken({
    id: uuidv4(),
    userId,
    kind,
    tokenHash: hashUserToken(token),
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + ttlMs).toISOString(),
    signup,
  });
  return token;
}

/**
 * The token goes in the URL **fragment**. A fragment is never sent to the server,
 * so it stays out of nginx's access log, and never in a Referer header. The page
 * reads it and posts it.
 */
export const verificationLink = (token: string) => publicUrl(`/verify#${token}`);
export const resetLink = (token: string) => publicUrl(`/reset#${token}`);
export const signInLink = () => publicUrl('/login');

/**
 * No medical content: nothing about records, documents or health. The subject and
 * sender are visible to the mail provider and to anyone who sees the inbox, so what
 * the sender is called is the operator's choice (SECURITY.md P8).
 */
export function verificationMail(to: Recipient, link: string): MailMessage {
  const lang = recipientLanguage(to);
  return composeMail({
    to,
    subject: tm(lang, 'Confirm your email address'),
    heading: tm(lang, 'Confirm your email address'),
    intro: [tm(lang, 'Press the button to finish creating your Spine account.')],
    action: { label: tm(lang, 'Confirm email address'), url: link },
    outro: [tm(lang, 'The link works once and expires in 24 hours. If you did not ask for this, ignore this message.')],
  });
}

/**
 * Sent when the administrator approves an account (only when a mailer is set up). Neutral like the rest. With `welcome`, it is the welcome as well (the first
 * step and its button), so an account approved after it confirmed its address gets one mail and not two.
 */
export function approvedMail(to: Recipient, link: string, welcome = false): MailMessage {
  const lang = recipientLanguage(to);
  return composeMail({
    to,
    subject: tm(lang, 'Your account is ready'),
    heading: tm(lang, 'Your account is ready'),
    intro: welcome
      ? [tm(lang, 'Your account has been approved.'), tm(lang, 'The first step is to add the documents you already have. Spine reads them, sorts them and puts them on a timeline.')]
      : [tm(lang, 'Your account has been approved. You can sign in now:')],
    action: welcome ? { label: tm(lang, 'Add your documents'), url: publicUrl('/upload') } : { label: tm(lang, 'Sign in'), url: link },
  });
}

export function resetMail(to: Recipient, link: string): MailMessage {
  const lang = recipientLanguage(to);
  return composeMail({
    to,
    subject: tm(lang, 'Reset your password'),
    heading: tm(lang, 'Reset your password'),
    intro: [tm(lang, 'Someone asked to reset the password of your Spine account. Use the button to choose a new one.'), tm(lang, 'Have your recovery kit at hand. Only the kit opens what you keep in Spine under a new password: without it, the reset can only start your account over, empty.')],
    action: { label: tm(lang, 'Choose a new password'), url: link },
    outro: [tm(lang, 'The link works once and expires in one hour. If you did not ask for this, ignore this message: your password has not changed.')],
  });
}

/** Said when someone opens the owner's card; the wording names no record, because the mail is the provider's to see (SECURITY.md P8). */
export function cardOpenedMail(to: Recipient, at: string, country: string | null): MailMessage {
  const lang = recipientLanguage(to);
  return composeMail({
    to,
    subject: tm(lang, 'Your emergency card was opened'),
    heading: tm(lang, 'Your emergency card was opened'),
    // The heading says it; the when and the where are what the reader needs, and the preview says who.
    preheader: tm(lang, 'Someone opened your card.'),
    intro: [],
    details: [whenRow(to, at), ...(country ? [[tm(lang, 'From'), mailCountry(lang, country)] as [string, string]] : [])],
    action: { label: tm(lang, 'Open your card'), url: publicUrl('/emergency') },
    outro: [tm(lang, 'If you, or someone you showed it to, opened it, there is nothing to do. If not, turn it off on the card’s page.')],
  });
}

/** Once a year, for a card not looked at: it names nothing that is on it, and the mail is the provider's to see (SECURITY.md P8). */
export function cardReviewMail(to: Recipient): MailMessage {
  const lang = recipientLanguage(to);
  return composeMail({
    to,
    subject: tm(lang, 'A reminder about your emergency card'),
    heading: tm(lang, 'Is your emergency card still right?'),
    intro: [tm(lang, 'It has been a year since you last looked at your emergency card.')],
    action: { label: tm(lang, 'Open your card'), url: publicUrl('/emergency') },
    outro: [tm(lang, 'Check that it is still right. If you do nothing it stays as it is, and we will write once more next year.')],
  });
}

/** A reminder is due. It says that and nothing of what it is for: no medical content ever goes by mail (SECURITY.md M-53). */
export function remindersDueMail(to: Recipient, n: number): MailMessage {
  const lang = recipientLanguage(to);
  return composeMail({
    to,
    subject: tmn(lang, n, 'A reminder is due in Spine', 'Reminders are due in Spine'),
    heading: tmn(lang, n, 'A reminder is due', '{n} reminders are due'),
    // The heading says it; a sentence saying it again was all the mail had before its button. What it is about is the one thing it cannot say.
    preheader: tmn(lang, n, 'Sign in to see it. This message does not say what it is about.', 'Sign in to see them. This message does not say what they are about.'),
    intro: [],
    action: { label: tmn(lang, n, 'See the reminder', 'See the reminders'), url: publicUrl('/reminders') },
    outro: [tmn(lang, n, 'Sign in to see it. This message does not say what it is about.', 'Sign in to see them. This message does not say what they are about.')],
  });
}

/**
 * Tells the owner that a browser is waiting to open one of their share links, now: someone is usually at a desk with the link open. Neutral like the rest:
 * no label, no note, nothing about what is shared (the label is the owner's own words and may name a doctor or a condition, the note is a stranger's). It
 * names the country of the visitor's address, never the address, and says that approving means comparing the code on both screens (S-40), as the
 * approval page does. The link opens a page that asks them to sign in, so it grants nothing by itself.
 */
export function accessRequestMail(to: Recipient, link: string, requestedAt: string, country: string | null): MailMessage {
  const lang = recipientLanguage(to);
  return composeMail({
    to,
    subject: tm(lang, 'Someone opened your share link and is waiting'),
    preheader: tm(lang, 'They see nothing until you approve.'),
    heading: tm(lang, 'Someone opened your share link and is waiting'),
    intro: [tm(lang, 'Someone opened a share link of yours that asks for your approval, and is waiting now.')],
    details: [whenRow(to, requestedAt), ...(country ? [[tm(lang, 'From'), mailCountry(lang, country)] as [string, string]] : [])],
    action: { label: tm(lang, 'Review the request'), url: link },
    outro: [tm(lang, 'When you review it, ask them for the code on their screen and approve only if it is the same as the one Spine shows you. If you do not expect anyone, deny it, or turn the link off from Share links.')],
  });
}

/** A deletion that began and could not be finished: billing let the account go (its plan has ended there), and removing its files or rows failed. Asked for again, it finishes. */
export class DeletionUnfinished extends Error {
  readonly code = 'deletion_unfinished';
  constructor() { super('the account was deleted only in part: ask for its deletion again to finish it'); }
}

export interface DeletedAccount {
  /** Sealed objects in its vault. The server knows no more of what it holds: no uploads or documents. */
  objects: number;
}

/**
 * What deleting an account would remove, without removing it. Counted from the vault, the only thing of its records the server has,
 * so the CLI can show it before asking for confirmation.
 */
export async function describeAccount(userId: string): Promise<DeletedAccount> {
  const objects = await getAccountsStore().vault.list(userId, 0);
  return { objects: objects.filter(o => !o.deleted).length };
}

/**
 * Remove an account, its rows and its files, including the backup mirror's copy of its
 * vault, which would otherwise keep them for good. Database snapshots already taken still contain the rows until retention prunes
 * them (7 by default).
 *
 * Files first: if the process dies halfway, the account still exists and the
 * command can be run again, whereas rows deleted first would leave sealed files
 * nothing refers to. And the backup's copy before the live one: it is the step
 * most likely to fail (the backup is often on another disk, which the process
 * must be allowed to write to: `spine-web.service`), and when it does nothing of
 * the records is gone yet. The other way round, an account was left signed in with no records.
 *
 * Throws `BillingHolds` where billing keeps the account for now (nothing was deleted), and `DeletionUnfinished` where a step after billing failed: every step can be run again.
 */
export async function deleteAccount(userId: string): Promise<DeletedAccount> {
  const user = await getAccountsStore().users.findById(userId);
  const summary = await describeAccount(userId);
  // Billing first: it may refuse (a refund that waits), and nothing of the account may be gone when it does. One that was never let in has bought nothing and is not known there.
  if (user?.email_verified_at && user.approved !== 0) await leaveBilling(userId);
  try {
    await removeFiles(userId);
    // A doctor's certificate goes with the account, unless the practice was declined as a fraud (docs/doctors.md, "What is kept"); starting over keeps it.
    await removeCertificateOf(userId);
    // A clinic the account owns on the backbone passes to its next member, or goes when nobody else is in it.
    await handOverClinicsOf(userId);
    // What clinics were sending the account, and what waits for it: the bytes go with the rows. The apps it registered stay, with what waits in their
    // inboxes for other people, until the support job gives them to another account (docs/integrations.md, "When its developer's account is deleted");
    // one that never served anyone goes with the account (`UNSERVED_APPS`), and has no inbox to wait in.
    await discardStudiesOfUser(userId);
    // Each clinic app it allowed learns it is gone, from its feed, by the identifier it knew; nothing else of the account is kept for it.
    await noteAccountGone(userId);
    await getAccountsStore().users.delete(userId);
  } catch (err) {
    // The account is there still, with its sign-in, so the deletion can be asked for again and goes on from here; until then billing sells it nothing (it is deleted there).
    logger.error('an account was deleted in part: ask for its deletion again to finish it', { account: userId, reason: reasonOf(err) });
    throw new DeletionUnfinished();
  }
  return summary;
}

/**
 * Start over: everything the account holds goes, as `deleteAccount` removes it, but the account itself stays, with its address, password, vault keys
 * (the master password and recovery kit that open the vault, the passkeys that open it), second factor and plan (`users.wipe` says what goes). The vault
 * is emptied, not remade: the same keys open the now empty archive, so there is nothing new to keep safe. The same order as a deletion, files first and
 * the backup's copy first of all, so a failure there leaves everything as it was. Every sign-in ends (the sessions are among what goes).
 */
export async function wipeAccount(userId: string): Promise<DeletedAccount> {
  const store = getAccountsStore();
  const summary = await describeAccount(userId);
  await removeFiles(userId);
  await noteInboxesWiped(userId);
  await discardStudiesOfUser(userId);
  await store.users.wipe(userId);
  return summary;
}

/** The sealed vault, the backup's copy and then the live one, so no ciphertext of the account is left; then the sealed shares' files. */
async function removeFiles(userId: string): Promise<void> {
  // The backup mirrors the vault's files, which are there only when the objects are files on this machine
  if (objects().kind === 'filesystem') removeFromBackup(userId, resolveBackupDir());
  await removeAllObjects(userId);
  for (const id of await getAccountsStore().shared.eraseFor(userId)) await removeShare(id);
}

/**
 * Accounts whose address was never confirmed end after a week (SECURITY.md S-51): open registration made a row for each sign-up, and a spread of
 * addresses filled the table with rows nobody would ever use. An account waiting for the operator's approval is not one of them, and neither is
 * one the operator made, which is confirmed at creation. Returns how many ended.
 */
export async function sweepUnverified(now = new Date(), days = 7): Promise<number> {
  const cutoff = new Date(now.getTime() - days * 86_400_000).toISOString();
  let ended = 0;
  for (const user of await getAccountsStore().users.list()) {
    if (user.email_verified_at === null && user.approved !== 0 && user.created_at < cutoff) {
      await deleteAccount(user.id);
      ended++;
    }
  }
  return ended;
}
