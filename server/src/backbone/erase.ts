import { randomUUID } from 'node:crypto';
import { getAccountsStore } from 'spine-core/store/index.js';
import type { BackboneUpload } from 'spine-core/store/types.js';
import { objects } from '../objects/index.js';
import { logger } from 'spine-core/logger.js';
import { reasonOf } from '../failure.js';

/**
 * What deleting an account does to the clinics it owns on the backbone (docs/clinic-backbone.md): each passes to its next member (an admin first, then
 * whoever joined first), so a clinic's archive does not go with one person; a clinic with nobody else in it goes, with its records' files. The
 * account's own memberships go with its rows (`PRACTICE_ERASE`).
 */
export async function handOverClinicsOf(userId: string): Promise<void> {
  const s = getAccountsStore();
  const at = new Date().toISOString();
  // What the account was sending goes first, with its room, in every clinic it is in.
  for (const u of await s.backbone.uploadsBy(userId)) await discardUpload(u, 'ended');
  const { passed, alone, memberships } = await s.backbone.handOver(userId, at);
  // The clinic's log says the owner changed, and that the account left: its members should move the key on, as after any removal.
  for (const p of passed) await s.backbone.log({ id: randomUUID(), clinic_id: p.clinic_id, member_id: p.from, action: 'owner_changed', target_id: p.to, file_id: null, record_id: null, at });
  for (const m of memberships) await s.backbone.log({ id: randomUUID(), clinic_id: m.clinic_id, member_id: m.member_id, action: 'account_deleted', target_id: m.member_id, file_id: null, record_id: null, at });
  for (const clinicId of alone) {
    for (const u of await s.backbone.uploadsOf(clinicId)) await discardUpload(u, 'ended');
    for (const recordId of await s.backbone.deleteClinic(clinicId)) await objects().remove(recordKey(clinicId, recordId));
  }
}

/**
 * A large record that will not be finished (docs/clinic-backbone.md, "Large records"), cancelled by its sender, past its day, or ended with its sender's
 * membership: its row goes first, in one statement, with its room; then the bucket's session or the pieces, and the object only when no record holds
 * it, so a finish that took it at the same moment keeps what it kept. Logged in the clinic's log. False when it had gone already.
 */
export async function discardUpload(u: BackboneUpload, why: 'cancelled' | 'expired' | 'ended'): Promise<boolean> {
  const s = getAccountsStore();
  if (!(await s.backbone.endUpload(u.id))) return false;
  await removeWhatCame(u);
  await s.backbone.log({ id: randomUUID(), clinic_id: u.clinic_id, member_id: u.member_id, action: `upload_${why}`, target_id: null, file_id: u.file_id, record_id: u.record_id, at: new Date().toISOString() });
  return true;
}

/** An upload a finish took and did not keep (the size, the room, a failure): its room back, and what came of it removed. */
export async function abandonUpload(u: BackboneUpload): Promise<void> {
  await getAccountsStore().backbone.release(u.clinic_id, u.size);
  await removeWhatCame(u);
}

async function removeWhatCame(u: BackboneUpload): Promise<void> {
  const r = objects().resumable;
  const key = recordKey(u.clinic_id, u.record_id);
  // A session that could not be ended now ends by itself within Google's week, and its bytes are removed below whenever they came.
  if (r.kind === 'direct' && u.session) await r.cancel(u.session).catch(err => logger.warn('could not end a bucket upload session; it ends by itself', { upload: u.id, reason: reasonOf(err) }));
  if (r.kind === 'pieces') await r.cancel(key);
  if (!(await getAccountsStore().backbone.record(u.clinic_id, u.record_id))) await objects().remove(key);
}

/** The hourly sweep: uploads whose day has passed go, and count no more against their clinic's room. */
export async function sweepUploads(now = new Date()): Promise<number> {
  let n = 0;
  for (const u of await getAccountsStore().backbone.expiredUploads(now.toISOString())) if (await discardUpload(u, 'expired')) n++;
  return n;
}

/** Where a record's sealed bytes are kept: under its clinic, by ids the server made. */
export const recordKey = (clinicId: string, recordId: string) => `backbone/${clinicId}/${recordId}`;
