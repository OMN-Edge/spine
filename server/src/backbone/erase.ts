import { randomUUID } from 'node:crypto';
import { getAccountsStore } from 'spine-core/store/index.js';
import type { AppEventKind, BackboneDeposit, BackboneUpload } from 'spine-core/store/types.js';
import { noteApp } from '../apps/events.js';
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
  // What the account was sending to a clinic's drop box goes too, with its room: a file waiting for review leaves with its patient; one accepted is the clinic's now.
  for (const d of await s.backbone.depositsBy(userId)) await discardDeposit(d, 'ended');
  const { passed, alone, memberships } = await s.backbone.handOver(userId, at);
  // The clinic's log says the owner changed, and that the account left: its members should move the key on, as after any removal.
  for (const p of passed) await s.backbone.log({ id: randomUUID(), clinic_id: p.clinic_id, member_id: p.from, action: 'owner_changed', target_id: p.to, file_id: null, record_id: null, at });
  for (const m of memberships) await s.backbone.log({ id: randomUUID(), clinic_id: m.clinic_id, member_id: m.member_id, action: 'account_deleted', target_id: m.member_id, file_id: null, record_id: null, at });
  for (const clinicId of alone) {
    for (const u of await s.backbone.uploadsOf(clinicId)) await discardUpload(u, 'ended');
    for (const d of await s.backbone.depositsIn(clinicId)) await removeDepositBytes(d);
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

/** Where a deposit's sealed bytes are kept: under its clinic, by ids the server made. */
export const depositKey = (clinicId: string, depositId: string) => `backbone-deposits/${clinicId}/${depositId}`;

const quiet = { warn: (obj: { err: string; kind: string }, msg: string) => logger.warn(msg, obj) };

/** Whatever is stored of a deposit: a bucket's session or the pieces on a disk, and the object. */
export async function removeDepositBytes(d: BackboneDeposit): Promise<void> {
  const r = objects().resumable;
  const key = depositKey(d.clinic_id, d.id);
  if (r.kind === 'direct' && d.session) await r.cancel(d.session).catch(err => logger.warn('could not end a bucket upload session; it ends by itself', { deposit: d.id, reason: reasonOf(err) }));
  if (r.kind === 'pieces') await r.cancel(key);
  await objects().remove(key);
}

/** One line of the clinic's log about a deposit: who did it (a patient is named by their identifier for the app, `system` is the hourly sweep), never what is in it. */
export const logDeposit = (d: BackboneDeposit, actor: string, action: string, extra: { file?: string | null; record?: string | null } = {}) =>
  getAccountsStore().backbone.log({ id: randomUUID(), clinic_id: d.clinic_id, member_id: actor, action, target_id: d.id, file_id: extra.file ?? null, record_id: extra.record ?? null, at: new Date().toISOString() });

/** The patient's own log under Account (docs/integrations.md, "What happened"): the kind and the time, with the deposit's id. Never in the app's feed. */
export async function noteDeposit(log: Parameters<typeof noteApp>[0], d: BackboneDeposit, kind: Extract<AppEventKind, `deposit_${string}`>): Promise<void> {
  if (!d.user_id) return;
  const grant = await getAccountsStore().apps.grantById(d.grant_id);
  if (grant) await noteApp(log, d.user_id, grant.app_id, kind, d.id);
}

/**
 * A deposit that will not be reviewed: one whose bytes are still on their way (cancelled by its patient, past its day, ended with its account) or one waiting
 * past its days, or with its account. The row changes first, in one statement, with the room; then the bytes. Logged in the clinic's log; an expired one
 * waiting for review is told to its patient. False when it had gone already.
 */
export async function discardDeposit(d: BackboneDeposit, why: 'cancelled' | 'expired' | 'ended'): Promise<boolean> {
  const s = getAccountsStore();
  const actor = why === 'cancelled' ? `patient:${d.sub}` : 'system';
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
    await logDeposit(d, actor, why === 'expired' ? 'deposit_expired' : 'deposit_removed');
    if (why === 'expired') await noteDeposit(quiet, d, 'deposit_expired');
    return true;
  }
  return false;
}

/** The hourly sweep: unfinished uploads past their day and deposits not reviewed in their days go, with their bytes; old decided rows are pruned. */
export async function sweepDeposits(now = new Date()): Promise<number> {
  const s = getAccountsStore();
  let n = 0;
  for (const d of await s.backbone.expiredDeposits(now.toISOString())) if (await discardDeposit(d, 'expired')) n++;
  await s.backbone.pruneDeposits(new Date(now.getTime() - 90 * 86_400_000).toISOString());
  return n;
}
