import { randomUUID } from 'node:crypto';
import { getAccountsStore } from 'spine-core/store/index.js';
import type { BackboneDeposit, BackboneUpload } from 'spine-core/store/types.js';
import { objects } from '../objects/index.js';
import { logger } from 'spine-core/logger.js';
import { reasonOf } from '../failure.js';
import { receivedOfUpload, UPLOAD_MS } from '../uploads/pieces.js';
import { noteMembersGone, tellMember } from './members.js';

/**
 * What deleting a clinic person's sign-in does to the clinics they own on the backbone (docs/clinic-backbone.md). The route refuses
 * an owner others work with, so what goes here is a clinic with nobody else in it, with its records' files; one someone joined in between passes to them (one who holds the clinic's latest
 * key, an admin first; else whoever joined first), so its archive does not go with one person. Then
 * their own places and ways in go (`clinicPeople.erase`). Every step can be run again.
 */
export async function erasePerson(personId: string): Promise<void> {
  const s = getAccountsStore();
  const at = new Date().toISOString();
  // What they were sending goes first, with its room, in every clinic they are in.
  for (const u of await s.backbone.uploadsBy(personId)) await discardUpload(u, 'ended');
  // Read before the hand-over: each clinic's app learns from its feed that they left (M-62).
  const places = (await s.backbone.clinicsOf(personId, true)).map(x => ({ clinic: x.clinic, member: x.member }));
  const { passed, alone, memberships } = await s.backbone.handOver(personId, at);
  await noteMembersGone(places);
  // And that the clinic's next member is its owner now.
  for (const p of passed) {
    const clinic = await s.backbone.clinicById(p.clinic_id);
    const next = clinic ? (await s.backbone.members(p.clinic_id)).find(m => m.id === p.to) : undefined;
    if (clinic && next) await tellMember({ warn: (obj, msg) => logger.warn(msg, obj) }, 'member_role', clinic, next);
  }
  // The clinic's log says the owner changed, and that they left: its members should move the key on, as after any removal.
  for (const p of passed) await s.backbone.log({ id: randomUUID(), clinic_id: p.clinic_id, member_id: p.from, action: 'owner_changed', target_id: p.to, file_id: null, record_id: null, at, role_before: p.role, role_after: 'owner' });
  for (const m of memberships) await s.backbone.log({ id: randomUUID(), clinic_id: m.clinic_id, member_id: m.member_id, action: 'person_deleted', target_id: m.member_id, file_id: null, record_id: null, at });
  for (const clinicId of alone) {
    for (const u of await s.backbone.uploadsOf(clinicId)) await discardUpload(u, 'ended');
    for (const d of await s.backbone.depositsIn(clinicId)) await removeDepositBytes(d);
    for (const recordId of await s.backbone.deleteClinic(clinicId)) await objects().remove(recordKey(clinicId, recordId));
  }
  await s.clinicPeople.erase(personId);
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

/** Where a deposit's sealed bytes are kept: under its clinic, by ids the server made. */
export const depositKey = (clinicId: string, depositId: string) => `backbone-deposits/${clinicId}/${depositId}`;

/** Whatever is stored of a deposit: a bucket's session or the pieces on a disk, and the object. */
export async function removeDepositBytes(d: BackboneDeposit): Promise<void> {
  const r = objects().resumable;
  const key = depositKey(d.clinic_id, d.id);
  if (r.kind === 'direct' && d.session) await r.cancel(d.session).catch(err => logger.warn('could not end a bucket upload session; it ends by itself', { deposit: d.id, reason: reasonOf(err) }));
  if (r.kind === 'pieces') await r.cancel(key);
  await objects().remove(key);
}

/** One line of the clinic's log about a deposit: who did it (`patient`, whom Spine does not know; `system`, the hourly sweep), never what is in it. */
export const logDeposit = (d: BackboneDeposit, actor: string, action: string, extra: { file?: string | null; record?: string | null } = {}) =>
  getAccountsStore().backbone.log({ id: randomUUID(), clinic_id: d.clinic_id, member_id: actor, action, target_id: d.id, file_id: extra.file ?? null, record_id: extra.record ?? null, at: new Date().toISOString() });

/**
 * A deposit that will not be reviewed: one whose bytes are still on their way (cancelled by its patient, past its day, its app closed) or one waiting
 * past its days. The row changes first, in one statement, with the room; then the bytes. Logged in the clinic's log. False when it had gone already.
 */
export async function discardDeposit(d: BackboneDeposit, why: 'cancelled' | 'expired' | 'ended'): Promise<boolean> {
  const s = getAccountsStore();
  const actor = why === 'cancelled' ? 'patient' : 'system';
  // What was read may have been decided since (accepted, finished): only the row as it stands is discarded.
  const now = await s.backbone.deposit(d.id);
  if (!now || now.state !== d.state) return false;
  if (d.state === 'uploading') {
    if (!(await s.backbone.endDeposit(d.id))) return false;
    await removeDepositBytes(d);
    await logDeposit(d, actor, `deposit_upload_${why}`);
    return true;
  }
  if (d.state === 'pending') {
    const closed = await s.backbone.closeDeposit(d.id, 'expired', null, new Date().toISOString());
    if (!closed) return false;
    await removeDepositBytes(d);
    await logDeposit(d, actor, 'deposit_expired');
    return true;
  }
  return false;
}

/** How many bytes of an unfinished deposit the store holds; null when it no longer has it (a bucket's session that ended). */
export function receivedOfDeposit(d: BackboneDeposit): Promise<number | null> {
  return receivedOfUpload(depositKey(d.clinic_id, d.id), d);
}

/**
 * An upload that has received no byte lives a short time (`emptyMs`, from its start); one that has received some lives on, to the day. The deposit as it
 * stands (its time moved on when it had bytes and its short time had passed), or null when its time is over. A store that cannot say what it received
 * throws: that is not "nothing received", and the upload is not ended for it.
 */
export async function liveUpload(d: BackboneDeposit, now: Date): Promise<BackboneDeposit | null> {
  const at = now.toISOString();
  if (d.state !== 'uploading' || d.expires_at > at) return d;
  const until = new Date(Date.parse(d.created_at) + UPLOAD_MS).toISOString();
  if (until <= at) return null;
  const got = await receivedOfDeposit(d);
  if (!got) return null;
  await getAccountsStore().backbone.extendDeposit(d.id, until);
  return { ...d, expires_at: until };
}

/** One deposit's discard that cannot end a pass: a failure is said with the object's key, and the deposit is tried again by the next sweep. */
async function discardOne(d: BackboneDeposit, why: 'cancelled' | 'expired' | 'ended'): Promise<boolean> {
  try {
    return await discardDeposit(d, why);
  } catch (err) {
    logger.warn('could not remove a deposit; it is tried again', { deposit: d.id, key: depositKey(d.clinic_id, d.id), reason: reasonOf(err) });
    return false;
  }
}

/**
 * The hourly sweep: unfinished uploads past their time and deposits not reviewed in their days go, with their bytes; old decided rows are pruned. One that
 * cannot be removed is said and left for the next pass, and does not stop the others; the bytes of one decided in the last day are removed again, in case a
 * removal failed after its row was closed.
 */
export async function sweepDeposits(now = new Date()): Promise<number> {
  const s = getAccountsStore();
  let n = 0;
  for (const d of await s.backbone.expiredDeposits(now.toISOString())) {
    let live: BackboneDeposit | null;
    try {
      live = await liveUpload(d, now);
    } catch (err) {
      logger.warn('could not tell what a deposit’s upload received; it is looked at again', { deposit: d.id, key: depositKey(d.clinic_id, d.id), reason: reasonOf(err) });
      continue;
    }
    if (live && live.expires_at !== d.expires_at) continue;
    if (await discardOne(d, 'expired')) n++;
  }
  for (const d of await s.backbone.closedDepositsSince(new Date(now.getTime() - 86_400_000).toISOString())) {
    await removeDepositBytes(d).catch(err => logger.warn('could not remove a deposit’s bytes; they are tried again', { deposit: d.id, key: depositKey(d.clinic_id, d.id), reason: reasonOf(err) }));
  }
  await s.backbone.pruneDeposits(new Date(now.getTime() - 90 * 86_400_000).toISOString());
  return n;
}
