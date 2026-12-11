import { randomUUID } from 'node:crypto';
import { getAccountsStore } from 'spine-core/store/index.js';
import { objects } from '../objects/index.js';

/**
 * What deleting an account does to the clinics it owns on the backbone (docs/clinic-backbone.md): each passes to its next member (an admin first, then
 * whoever joined first), so a clinic's archive does not go with one person; a clinic with nobody else in it goes, with its records' files. The
 * account's own memberships go with its rows (`PRACTICE_ERASE`).
 */
export async function handOverClinicsOf(userId: string): Promise<void> {
  const s = getAccountsStore();
  const at = new Date().toISOString();
  const { passed, alone, memberships } = await s.backbone.handOver(userId, at);
  // The clinic's log says the owner changed, and that the account left: its members should move the key on, as after any removal.
  for (const p of passed) await s.backbone.log({ id: randomUUID(), clinic_id: p.clinic_id, member_id: p.from, action: 'owner_changed', target_id: p.to, file_id: null, record_id: null, at });
  for (const m of memberships) await s.backbone.log({ id: randomUUID(), clinic_id: m.clinic_id, member_id: m.member_id, action: 'account_deleted', target_id: m.member_id, file_id: null, record_id: null, at });
  for (const clinicId of alone) {
    for (const recordId of await s.backbone.deleteClinic(clinicId)) await objects().remove(recordKey(clinicId, recordId));
  }
}

/** Where a record's sealed bytes are kept: under its clinic, by ids the server made. */
export const recordKey = (clinicId: string, recordId: string) => `backbone/${clinicId}/${recordId}`;
