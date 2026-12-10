import { getAccountsStore } from 'spine-core/store/index.js';
import { objects } from '../objects/index.js';

/**
 * What deleting an account does to the clinics it owns on the backbone (docs/clinic-backbone.md): each passes to its next member (an admin first, then
 * whoever joined first), so a clinic's archive does not go with one person; a clinic with nobody else in it goes, with its records' files. The
 * account's own memberships go with its rows (`PRACTICE_ERASE`).
 */
export async function handOverClinicsOf(userId: string): Promise<void> {
  const s = getAccountsStore();
  const { alone } = await s.backbone.handOver(userId, new Date().toISOString());
  for (const clinicId of alone) {
    for (const recordId of await s.backbone.deleteClinic(clinicId)) await objects().remove(recordKey(clinicId, recordId));
  }
}

/** Where a record's sealed bytes are kept: under its clinic, by ids the server made. */
export const recordKey = (clinicId: string, recordId: string) => `backbone/${clinicId}/${recordId}`;
