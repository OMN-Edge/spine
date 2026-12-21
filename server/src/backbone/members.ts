import { createHash } from 'node:crypto';
import { getAccountsStore } from 'spine-core/store/index.js';
import type { AppEventKind, BackboneRole } from 'spine-core/store/types.js';
import { appSecret, noteApp } from '../apps/events.js';
import { subjectFor } from '../apps/tokens.js';

/**
 * Who works at an app's clinics, told to the app (docs/integrations.md, step 8; SECURITY.md **M-62**): its server holds no member's session, so Spine says
 * it, signed or proved. A `clinic` sign-in's ID token names the person's clinics of that app (`clinicsClaim`); the feed tells each change
 * (`member_added`, `member_role`, `member_removed`, with the clinic, the member, their role and, for a removal, why); and the app's key reads one clinic's
 * whole list (`membersOf`). Each names the person by the identifier that app knows (`sub`), never the account, and nothing of anyone outside the clinic.
 */
export type MemberChange = 'member_added' | 'member_role' | 'member_removed' | 'member_key';
/** Why someone left a clinic: removed by its owner or an admin, or their Spine account deleted. */
export type LeftBecause = 'removed' | 'account_deleted';

/** The person's clinics of this app, active, with their member id and role: the `spine_clinics` claim. */
export async function clinicsClaim(userId: string, appId: string): Promise<Array<{ id: string; member: string; role: BackboneRole }>> {
  return (await getAccountsStore().backbone.clinicsOf(userId)).filter(x => x.clinic.app_id === appId).map(x => ({ id: x.clinic.id, member: x.member.id, role: x.member.role }));
}

/** One change of who works at a clinic, in the app's feed. Best effort, as every event: the change has happened whatever this does. */
export function tellMember(log: { warn: (obj: { err: string; kind: string }, msg: string) => void }, kind: MemberChange, clinic: { id: string; app_id: string }, member: { id: string; user_id: string; role: BackboneRole }, reason?: LeftBecause): Promise<void> {
  return noteApp(log, member.user_id, clinic.app_id, kind as AppEventKind, clinic.id, undefined, { member: member.id, role: member.role, ...(reason ? { reason } : {}) });
}

/**
 * Before an account is deleted, its places at clinics: a `member_removed` for each, kept without the account (as its `ended`), with an id fixed by the
 * membership so a deletion run again does not tell twice. `memberships` is read before the hand-over.
 */
export async function noteMembersGone(userId: string, memberships: ReadonlyArray<{ clinic: { id: string; app_id: string }; member: { id: string; role: BackboneRole } }>): Promise<void> {
  const s = getAccountsStore();
  const grants = await s.apps.grants(userId);
  const at = new Date().toISOString();
  const rows = memberships.flatMap(m => {
    const g = grants.find(x => x.app_id === m.clinic.app_id);
    if (!g) return [];
    const h = createHash('sha256').update(`app-event member gone\n${m.member.id}`).digest('hex');
    return [{ id: `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`, app_id: m.clinic.app_id, grant_id: g.id, sub: subjectFor(appSecret(), m.clinic.app_id, userId), inbox_id: null, kind: 'member_removed' as const, ref: m.clinic.id, detail: { member: m.member.id, role: m.member.role, reason: 'account_deleted' }, at }];
  });
  await s.apps.recordGone(userId, rows);
}

/** One of the app's clinics' active members, each by the identifier the app knows: what the app checks its own list against. */
export async function membersOf(clinicId: string, appId: string): Promise<Array<{ member: string; sub: string; role: BackboneRole; since: string }>> {
  return (await getAccountsStore().backbone.members(clinicId)).filter(m => m.state === 'active').map(m => ({ member: m.id, sub: subjectFor(appSecret(), appId, m.user_id), role: m.role, since: m.created_at }));
}
