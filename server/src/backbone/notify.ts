import type { FastifyBaseLogger } from 'fastify';
import { getAccountsStore } from 'spine-core/store/index.js';
import type { BackboneClinic, BackboneRole, ClinicPerson } from 'spine-core/store/types.js';
import { mailAfter } from '../identity/index.js';
import type { MailMessage } from '../mail/index.js';
import { composeMail, whenRow } from '../mail/layout.js';
import { named, recipientLanguage, tm, type Recipient } from '../mail/i18n.js';

/**
 * What a clinic's people are told when its keys change (SECURITY.md **M-62**): a new drop-box key, a new recovery key, a member's new key, a clinic made in their name. Whoever holds a
 * manager's session could make either, and every file and appointment link sealed to the clinic after it is theirs to open; so it is told, by Spine and
 * not by the app, to the people it concerns, by mail, naming who made it; the clinic's log says it too. Never
 * a record's content: the clinic's name, the app's, who, and when. Best effort: what was made stands whatever this does.
 */
export type KeyChange = 'owner_back' | 'dropbox_keyed' | 'clinic_created' | 'recovery_replaced' | 'member_rekeyed';

const personRecipient = (p: ClinicPerson) => ({ email: p.email, language: p.language, display_name: p.name });
const personNamed = (p: ClinicPerson | null): string => named(p ? { email: p.email, display_name: p.name } : null);

const KEYED = {
  subject: 'A new key for a clinic’s drop box',
  intro: '{by} made a new key for the drop box of {clinic}, in {app}. The files and appointment links patients send from now on are sealed to it, and only the people it was given to can open them.',
  outro: 'If it was expected, there is nothing to do. If nobody in the clinic made it, someone may hold a key they should not: tell the clinic’s owner, who can remove whoever is named here and make a new key.',
};
const RECOVERY = {
  subject: 'A new recovery key for a clinic',
  intro: '{by} made a new printed recovery key for {clinic}, in {app}. The clinic’s keys are sealed to it from now on, and the old paper opens only what was not sealed to the new one yet.',
  outro: 'If it was expected, keep the new paper where the clinic keeps its other important papers. If you did not make it, someone is signed in as you: sign in as you always do, make a new recovery key, and remove the ways to sign in you do not know. Do not set up how you sign in again: you would need the newest paper to open the clinic.',
};
const MEMBER_KEY = {
  subject: 'A clinic member’s key changed',
  intro: 'The key {by} uses for {clinic}, in {app}, was changed. What the clinic’s people seal to them from now on is sealed to the new one.',
  outro: 'If it was expected, there is nothing to do. If not, someone may be signed in as them: tell the clinic’s owner, who can remove them until it is clear.',
};
const CREATED = {
  subject: 'A clinic was created in your name',
  intro: 'The clinic {clinic} was created in your name, in {app}. You are its owner.',
  outro: 'If you made it, there is nothing to do. If you did not, someone is signed in as you: in the app, set a new password or remove the ways to sign in you do not know, which ends every other session.',
};
const OWNER_BACK = {
  subject: 'A clinic was opened with its recovery key',
  intro: '{by} set up how they sign in again, and opened {clinic}, in {app}, with its printed recovery key.',
  outro: 'If you know of it, there is nothing to do. If not, ask them in person or by phone: someone who reads their mail and holds the paper could have done this.',
};

export function keyChangeMail(to: Recipient, kind: KeyChange, o: { clinic: string; app: string; by: string; at: string }): MailMessage {
  const lang = recipientLanguage(to);
  const words = kind === 'dropbox_keyed' ? KEYED : kind === 'recovery_replaced' ? RECOVERY : kind === 'member_rekeyed' ? MEMBER_KEY : kind === 'owner_back' ? OWNER_BACK : CREATED;
  const values = { clinic: o.clinic, app: o.app, by: o.by };
  return composeMail({
    to, kind: 'clinic',
    subject: tm(lang, words.subject),
    heading: tm(lang, words.subject),
    intro: [tm(lang, words.intro, values)],
    details: [whenRow(to, o.at), [tm(lang, 'Clinic'), o.clinic], [tm(lang, 'App'), o.app], [tm(lang, 'Made by'), o.by]],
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
    to, kind: 'clinic',
    subject: tm(lang, ROLE_CHANGED.subject),
    heading: tm(lang, ROLE_CHANGED.subject),
    intro: [tm(lang, ROLE_CHANGED.intro, { by: o.by, clinic: o.clinic, app: o.app, before: tm(lang, ROLE_WORD[o.before]), after: tm(lang, ROLE_WORD[o.after]) })],
    details: [whenRow(to, o.at), [tm(lang, 'Clinic'), o.clinic], [tm(lang, 'App'), o.app], [tm(lang, 'Changed by'), o.by]],
    outro: [tm(lang, ROLE_CHANGED.outro)],
  });
}

/** Tells a member, by mail from Spine and not the app, that their role changed and who changed it: nobody is moved down quietly. Best effort. */
export async function tellRoleChange(log: FastifyBaseLogger, clinic: BackboneClinic, personId: string, before: BackboneRole, after: BackboneRole, byPersonId: string): Promise<void> {
  try {
    const s = getAccountsStore();
    const person = await s.clinicPeople.byId(personId);
    if (!person) return;
    const app = (await s.apps.byId(clinic.app_id))?.name ?? '—';
    mailAfter(personId, roleChangeMail(personRecipient(person), { clinic: clinic.name, app, by: personNamed(await s.clinicPeople.byId(byPersonId)), before, after, at: new Date().toISOString() }), 'role change');
  } catch (err) {
    log.warn({ err: (err as Error).message }, 'a member was not told their role changed');
  }
}

/**
 * Tells the people a change concerns: for a new drop-box key, the clinic's owner and every member it was sealed to (`reviewers`, member ids); for a new
 * clinic, its owner; for an owner who came back with the paper, them and every admin. `byPersonId` is whose session made it.
 */
export async function tellKeyChange(log: FastifyBaseLogger, kind: KeyChange, clinic: BackboneClinic, byPersonId: string, reviewers: readonly string[] = []): Promise<void> {
  try {
    const s = getAccountsStore();
    const members = (await s.backbone.members(clinic.id)).filter(m => m.state === 'active');
    // `reviewers`: for a drop-box key, those it was sealed to; for a member's key, that member.
    const told = new Set(members.filter(m => m.role === 'owner' || (kind === 'owner_back' && m.role === 'admin') || ((kind === 'dropbox_keyed' || kind === 'member_rekeyed') && reviewers.includes(m.id))).map(m => m.person_id));
    const app = (await s.apps.byId(clinic.app_id))?.name ?? '—';
    const by = personNamed(await s.clinicPeople.byId(byPersonId));
    const now = new Date().toISOString();
    for (const personId of told) {
      const person = await s.clinicPeople.byId(personId);
      if (!person) continue;
      mailAfter(personId, keyChangeMail(personRecipient(person), kind, { clinic: clinic.name, app, by, at: now }), kind === 'dropbox_keyed' ? 'drop-box key' : kind === 'recovery_replaced' ? 'new recovery key' : kind === 'member_rekeyed' ? 'member key' : kind === 'owner_back' ? 'owner back' : 'new clinic');
    }
  } catch (err) {
    log.warn({ err: (err as Error).message, kind }, 'the clinic’s people were not told of a key change');
  }
}

const WAITS = {
  subject: 'Someone at a clinic waits to be let back in',
  intro: '{by} set up how they sign in to {app} again, and opens nothing of {clinic} until you let them back in.',
  outro: 'Ask them yourself, in person or by phone, before you let them back in from the app: whoever reads their mail could have done this.',
};
export function waitsMail(to: Recipient, o: { clinic: string; app: string; by: string; at: string }): MailMessage {
  const lang = recipientLanguage(to);
  return composeMail({
    to, kind: 'clinic',
    subject: tm(lang, WAITS.subject), heading: tm(lang, WAITS.subject),
    intro: [tm(lang, WAITS.intro, o)],
    details: [whenRow(to, o.at), [tm(lang, 'Clinic'), o.clinic], [tm(lang, 'App'), o.app]],
    outro: [tm(lang, WAITS.outro)],
  });
}

/** Tells those who may let a suspended member back in that they wait: the clinic's owner, and its admins for anyone but an admin. Nobody is told of an owner, who proves the printed key. */
export async function tellWaits(log: FastifyBaseLogger, clinicId: string, memberId: string): Promise<void> {
  try {
    const s = getAccountsStore();
    const clinic = await s.backbone.clinicById(clinicId), members = await s.backbone.members(clinicId);
    const waiting = members.find(m => m.id === memberId);
    if (!clinic || !waiting || waiting.role === 'owner') return;
    const app = (await s.apps.byId(clinic.app_id))?.name ?? '—', by = personNamed(await s.clinicPeople.byId(waiting.person_id)), at = new Date().toISOString();
    for (const m of members.filter(x => x.state === 'active' && (x.role === 'owner' || (x.role === 'admin' && waiting.role !== 'admin')))) {
      const person = await s.clinicPeople.byId(m.person_id);
      if (person) mailAfter(person.id, waitsMail(personRecipient(person), { clinic: clinic.name, app, by, at }), 'member waiting');
    }
  } catch (err) {
    log.warn({ err: (err as Error).message }, 'a clinic was not told that someone waits to be let back in');
  }
}
