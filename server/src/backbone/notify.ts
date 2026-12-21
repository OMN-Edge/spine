import type { FastifyBaseLogger } from 'fastify';
import { publicUrl } from 'spine-core/config.js';
import { getAccountsStore } from 'spine-core/store/index.js';
import type { BackboneClinic, BackboneRole } from 'spine-core/store/types.js';
import { noteApp } from '../apps/events.js';
import { mailAfter } from '../identity/index.js';
import type { MailMessage } from '../mail/index.js';
import { composeMail, whenRow } from '../mail/layout.js';
import { named, recipientLanguage, recipientOf, tm, type Recipient } from '../mail/i18n.js';

/**
 * What a clinic's people are told when its keys change (SECURITY.md **M-62**): a new drop-box key, and a clinic made under an account. Whoever holds a
 * manager's session could make either, and every file and appointment link sealed to the clinic after it is theirs to open; so it is told, by Spine and
 * not by the app, to the people it concerns: by mail, and in the app's entry under Account (`dropbox_keyed`, `clinic_created`), naming who made it. Never
 * a record's content: the clinic's name, the app's, who, and when. Best effort: what was made stands whatever this does.
 */
export type KeyChange = 'dropbox_keyed' | 'clinic_created' | 'recovery_replaced' | 'member_rekeyed';

const KEYED = {
  subject: 'A new key for a clinic’s drop box',
  intro: '{by} made a new key for the drop box of {clinic}, in {app}. The files and appointment links patients send from now on are sealed to it, and only the people it was given to can open them.',
  outro: 'If it was expected, there is nothing to do. If nobody in the clinic made it, someone may hold a key they should not: tell the clinic’s owner, and end the app’s access under your account.',
};
const RECOVERY = {
  subject: 'A new recovery key for a clinic',
  intro: '{by} made a new printed recovery key for {clinic}, in {app}. The clinic’s keys are sealed to it from now on, and the old paper opens only what was not sealed to the new one yet.',
  outro: 'If it was expected, keep the new paper where the clinic keeps its other important papers. If nobody in the clinic made it, end the app’s access under your account and tell the clinic.',
};
const MEMBER_KEY = {
  subject: 'A clinic member’s key changed',
  intro: 'The key {by} uses for {clinic}, in {app}, was changed. What the clinic’s people seal to them from now on is sealed to the new one.',
  outro: 'If it was expected, there is nothing to do. If not, someone may be using their account: tell the clinic’s owner, and end the app’s access under your account.',
};
const CREATED = {
  subject: 'A clinic was created under your account',
  intro: 'The clinic {clinic} was created under your account, in {app}. You are its owner.',
  outro: 'If you made it, there is nothing to do. If you did not, end the app’s access under your account.',
};

export function keyChangeMail(to: Recipient, kind: KeyChange, o: { clinic: string; app: string; by: string; at: string }): MailMessage {
  const lang = recipientLanguage(to);
  const words = kind === 'dropbox_keyed' ? KEYED : kind === 'recovery_replaced' ? RECOVERY : kind === 'member_rekeyed' ? MEMBER_KEY : CREATED;
  const values = { clinic: o.clinic, app: o.app, by: o.by };
  return composeMail({
    to,
    subject: tm(lang, words.subject),
    heading: tm(lang, words.subject),
    intro: [tm(lang, words.intro, values)],
    details: [whenRow(to, o.at), [tm(lang, 'Clinic'), o.clinic], [tm(lang, 'App'), o.app], [tm(lang, 'Made by'), o.by]],
    action: { label: tm(lang, 'See your apps'), url: publicUrl('/account') },
    outro: [tm(lang, words.outro)],
  });
}

const ROLE_WORD: Record<BackboneRole, string> = { owner: 'owner', admin: 'admin', doctor: 'doctor', desk: 'front desk' };
const ROLE_CHANGED = {
  subject: 'Your role in a clinic changed',
  intro: '{by} changed your role in {clinic}, in {app}, from {before} to {after}.',
  outro: 'If this is not what you expected, ask the clinic’s owner.',
};

export function roleChangeMail(to: Recipient, o: { clinic: string; app: string; by: string; before: BackboneRole; after: BackboneRole; at: string }): MailMessage {
  const lang = recipientLanguage(to);
  return composeMail({
    to,
    subject: tm(lang, ROLE_CHANGED.subject),
    heading: tm(lang, ROLE_CHANGED.subject),
    intro: [tm(lang, ROLE_CHANGED.intro, { by: o.by, clinic: o.clinic, app: o.app, before: tm(lang, ROLE_WORD[o.before]), after: tm(lang, ROLE_WORD[o.after]) })],
    details: [whenRow(to, o.at), [tm(lang, 'Clinic'), o.clinic], [tm(lang, 'App'), o.app], [tm(lang, 'Changed by'), o.by]],
    outro: [tm(lang, ROLE_CHANGED.outro)],
  });
}

/** Tells a member, by mail from Spine and not the app, that their role changed and who changed it: nobody is moved down quietly. Best effort. */
export async function tellRoleChange(log: FastifyBaseLogger, clinic: BackboneClinic, userId: string, before: BackboneRole, after: BackboneRole, byUserId: string): Promise<void> {
  try {
    const s = getAccountsStore();
    const user = await s.users.findById(userId);
    if (!user) return;
    const app = (await s.apps.byId(clinic.app_id))?.name ?? '—';
    mailAfter(userId, roleChangeMail(recipientOf(user), { clinic: clinic.name, app, by: named(await s.users.findById(byUserId)), before, after, at: new Date().toISOString() }), 'role change');
  } catch (err) {
    log.warn({ err: (err as Error).message }, 'a member was not told their role changed');
  }
}

/**
 * Tells the people a change concerns: for a new drop-box key, the clinic's owner and every member it was sealed to (`reviewers`, member ids); for a new
 * clinic, its owner. `byUserId` is the account whose session made it.
 */
export async function tellKeyChange(log: FastifyBaseLogger, kind: KeyChange, clinic: BackboneClinic, byUserId: string, reviewers: readonly string[] = []): Promise<void> {
  try {
    const s = getAccountsStore();
    const members = (await s.backbone.members(clinic.id)).filter(m => m.state === 'active');
    // `reviewers`: for a drop-box key, those it was sealed to; for a member's key, that member.
    const told = new Set(members.filter(m => m.role === 'owner' || ((kind === 'dropbox_keyed' || kind === 'member_rekeyed') && reviewers.includes(m.id))).map(m => m.user_id));
    const app = (await s.apps.byId(clinic.app_id))?.name ?? '—';
    const by = named(await s.users.findById(byUserId));
    const now = new Date().toISOString();
    for (const userId of told) {
      const user = await s.users.findById(userId);
      if (!user) continue;
      await noteApp(log, userId, clinic.app_id, kind, clinic.id, undefined, { clinic: clinic.name, by });
      mailAfter(userId, keyChangeMail(recipientOf(user), kind, { clinic: clinic.name, app, by, at: now }), kind === 'dropbox_keyed' ? 'drop-box key' : kind === 'recovery_replaced' ? 'new recovery key' : kind === 'member_rekeyed' ? 'member key' : 'new clinic');
    }
  } catch (err) {
    log.warn({ err: (err as Error).message, kind }, 'the clinic’s people were not told of a key change');
  }
}
