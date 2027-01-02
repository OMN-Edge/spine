import { createHash } from 'node:crypto';
import { getAccountsStore } from 'spine-core/store/index.js';
import type { BackboneRole } from 'spine-core/store/types.js';
import { appSecret, eventId } from '../apps/events.js';
import { subjectFor } from '../apps/tokens.js';

/**
 * Who works at an app's clinics, told to the app (docs/integrations.md, step 8; SECURITY.md **M-62**): its server holds no member's session, so Spine says it, signed or proved. A
 * sign-in's ID token names the person's clinics of that app (`clinicsClaim`); the feed tells each change (`member_added`, `member_role`, `member_suspended`, `member_removed`, with the
 * clinic, the member, their role and, for a removal, why); and the app's key reads one clinic's whole list (`membersOf`). Each names the person by the identifier that app knows (`sub`),
 * and nothing of anyone outside the clinic.
 */
export type MemberChange = 'member_added' | 'member_role' | 'member_removed' | 'member_key' | 'member_suspended';
/** Why someone left a clinic: removed by its owner or an admin, or they deleted their sign-in. */
export type LeftBecause = 'removed' | 'person_deleted';

/** The person's clinics of their app, active, with their member id and role: the `spine_clinics` claim. */
export async function clinicsClaim(personId: string): Promise<Array<{ id: string; member: string; role: BackboneRole }>> {
  return (await getAccountsStore().backbone.clinicsOf(personId)).map(x => ({ id: x.clinic.id, member: x.member.id, role: x.member.role }));
}

const keep = (id: string, at: string, kind: MemberChange, clinic: { id: string; app_id: string }, member: { id: string; person_id: string; role: BackboneRole }, reason?: LeftBecause) =>
  getAccountsStore().apps.recordGone(member.person_id, [{ id, app_id: clinic.app_id, grant_id: '', sub: subjectFor(appSecret(), clinic.app_id, member.person_id), inbox_id: null, kind, ref: clinic.id, detail: { member: member.id, role: member.role, ...(reason ? { reason } : {}) }, at }]);

/** One change of who works at a clinic, in the app's feed. Best effort, as every event: the change has happened whatever this does. */
export async function tellMember(log: { warn: (obj: { err: string; kind: string }, msg: string) => void }, kind: MemberChange, clinic: { id: string; app_id: string }, member: { id: string; person_id: string; role: BackboneRole }, reason?: LeftBecause): Promise<void> {
  const at = new Date().toISOString();
  try { await keep(eventId(Date.parse(at)), at, kind, clinic, member, reason); } catch (err) { log.warn({ err: (err as Error).message, kind }, 'an app event was not kept'); }
}

/** Before a person's sign-in is deleted, their places at clinics: a `member_removed` for each, with an id fixed by the membership, so a deletion run again does not tell twice. */
export async function noteMembersGone(memberships: ReadonlyArray<{ clinic: { id: string; app_id: string }; member: { id: string; person_id: string; role: BackboneRole } }>): Promise<void> {
  const at = new Date().toISOString();
  for (const m of memberships) {
    const h = createHash('sha256').update(`app-event member gone\n${m.member.id}`).digest('hex');
    await keep(`${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`, at, 'member_removed', m.clinic, m.member, 'person_deleted');
  }
}

/** One of the app's clinics' active members, each by the identifier the app knows: what the app checks its own list against. */
export async function membersOf(clinicId: string, appId: string): Promise<Array<{ member: string; sub: string; role: BackboneRole; since: string }>> {
  return (await getAccountsStore().backbone.members(clinicId)).filter(m => m.state === 'active').map(m => ({ member: m.id, sub: subjectFor(appSecret(), appId, m.person_id), role: m.role, since: m.created_at }));
}
