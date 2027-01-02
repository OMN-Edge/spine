import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Transform } from 'node:stream';
import { publicUrl } from 'spine-core/config.js';
import { backboneDepositLimits, backboneStateBytes, type DepositLimits } from '../config.js';
import { depositRoutes } from './deposits.js';
import { copyRoutes } from './patient-copies.js';
import { getAccountsStore } from 'spine-core/store/index.js';
import type { BackboneAccess, BackboneClinic, BackboneFile, BackboneKeyLink, BackboneMember, BackboneRecord, BackboneRole, BackboneUpload, BackboneSealedTo } from 'spine-core/store/types.js';
import { hashOf } from '../apps/tokens.js';
import { objects } from '../objects/index.js';
import { RangeNotSatisfiable, spanOf } from '../objects/types.js';
import { bytesSent, rangeAsked, rangeRefused, streamedHeaders } from '../ranges.js';
import { abandonUpload, discardUpload, recordKey, removeDepositBytes } from '../backbone/erase.js';
import { PIECE_UNIT, UPLOAD_MS, receivedOfUpload, registerPieceRoute } from '../uploads/pieces.js';
import { beforeOf, LIST_PAGE, nextOf } from '../backbone/paging.js';
import { windowCounter, type WindowLimit } from '../rate-limit.js';
import { readSlots } from '../read-slots.js';
import { backboneReadBytesPerHour, readBudget } from '../read-budget.js';
import { spaceFor } from '../disk-space.js';
import { countUse } from '../apps/usage.js';
import { clinicLimits, countClinicRead } from '../billing/clinics.js';
import { pathOf } from '../apps/dpop.js';
import { tellKeyChange, tellRoleChange } from '../backbone/notify.js';
import { isRecent, personSession, RECENT } from '../backbone/session.js';
import { newRecoveryTry, recoveryProved } from '../backbone/recovery-proof.js';
import { membersOf, tellMember } from '../backbone/members.js';
import { appOfAssertion } from '../apps/assertion.js';
import { bodyHash, keepAnswers, onlyOnce } from '../idempotency.js';

/**
 * The clinic backbone (docs/clinic-backbone.md, SECURITY.md **M-62**): a clinic's app keeps the clinic's own records here, sealed on the staff's
 * devices with the clinic's key, which Spine never holds. A person of the clinic signs in inside the app (`routes/clinic-people.ts`): their page (never the
 * app's server) holds a session of twelve hours bound to a key it made and cannot export, and
 * calls these routes with it, each call proved by the key (DPoP, `apps/dpop.ts`). The server keeps who is in which clinic and with what role, each
 * member's public key, the clinic's key sealed to each of them and to the clinic's recovery key, the sealed records with their sizes and times, and a
 * log of who opened or wrote what, which the clinic's owner and admins read. Every route checks the session, that its app is still open, and that
 * the person is an active member of the clinic with the role the step needs.
 */
const ID = /^[A-Za-z0-9_-]{16,64}$/;
const FILE = /^[A-Za-z0-9_-]{1,64}$/;
const B64 = /^[A-Za-z0-9_-]+$/;
const KEY = /^[A-Za-z0-9_-]{43}$/;
const WRAPPED = 200;
const INVITE_MS = 7 * 86_400_000;
const RECORD_BYTES = 20 * 1024 * 1024;
const ROLES: BackboneRole[] = ['admin', 'doctor', 'desk'];
const MANAGERS: BackboneRole[] = ['owner', 'admin'];
/** Who can be on a care team: anyone but the front desk, which asks to open a care file for some hours. */
const CARERS: BackboneRole[] = ['owner', 'admin', 'doctor'];
const ACCESS: BackboneAccess[] = ['care_team_and_admins', 'care_team'];
const ASK_HOURS = 12;
const MAX_FILE_VERSIONS = 200;
/** A page of the clinic's log. */
const LOG_PAGE = 200;

const wrappedOk = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= WRAPPED && B64.test(v);
const openToApps = (reply: FastifyReply) => reply.header('Access-Control-Allow-Origin', '*').header('Access-Control-Allow-Headers', 'Authorization, DPoP, Content-Type, Content-Range, Range, If-Range, Idempotency-Key, X-Key-Version, X-Replaces, X-Upload-Token, X-Deposit-Secret').header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS').header('Access-Control-Expose-Headers', 'X-Key-Version, X-State-Id, X-Copy-Version, Range, Content-Range, Accept-Ranges, ETag, Idempotent-Replayed').header('Cache-Control', 'no-store');
// `recovery_key`: the public half of the printed recovery key now, which each version of a key is sealed to; an app keeps its own copy from the owner's page, as at
// the clinic's setup, since a server that lied could show another (docs/clinic-backbone.md, "Replacing the recovery key").
/**
 * A clinic's id, made from what the owner's device made for it (docs/clinic-backbone.md, "Which versions a device believes"), so the device can name the clinic in its marks before this
 * server answers, and nobody chooses an id: the keys sealed in it are random, and only the owner and this server ever have them.
 */
const clinicIdOf = (made: string[]) => createHash('blake2b512').update(['spine-clinic-id:v1', ...made].join('\n')).digest().subarray(0, 16).toString('base64url');
const clinicOut = (c: BackboneClinic) => ({ id: c.id, name: c.name, key_version: c.key_version, access: c.access, bytes: c.bytes, created_at: c.created_at, recovery_key: c.recovery_key, recovery_set: c.recovery_set });
const uploadOut = (u: BackboneUpload, received: number) => ({ id: u.id, file_id: u.file_id, record_id: u.record_id, key_version: u.key_version, size: u.size, received, expires_at: u.expires_at });
const memberOut = (m: BackboneMember) => ({ id: m.id, role: m.role, public_key: m.public_key, state: m.state, created_at: m.created_at, removed_at: m.removed_at });
/** The person's own place, with what their device makes their key for this clinic from (`key_slot`, beside the secret only they have) and checks the clinic's key with. */
const meOut = (m: BackboneMember) => ({ ...memberOut(m), key_slot: m.key_slot, start_mark: m.start_mark });
/** The label a member's key is made from, with the person's secret: 16 to 32 random bytes the app's page made, base64url. */
const SLOT = /^[A-Za-z0-9_-]{22,43}$/;

const MINUTE = 60_000;
const HOUR = 3_600_000;
/** Requests refused for want of a session or a token, from one address: counted before any body is read, so none sends heavy bodies without one. */
const REFUSALS: WindowLimit = { max: 60, windowMs: MINUTE };
declare module 'fastify' {
  interface FastifyRequest { backbone?: { personId: string; appId: string; tokenHash: string; jkt: string; signedInAt: string } }
  interface FastifyContextConfig {
    /** A backbone route's limit for one session, counted once the session is known (each route's `rateLimit` is then the address's, ten times it). */
    perSession?: WindowLimit;
  }
}

export interface BackboneRouteOptions {
  maxClinicBytes?: number;
  /** What one file's current state may be, in bytes: `SPINE_BACKBONE_STATE_KB` unless a test sets it. */
  maxStateBytes?: number;
  /** What patients may leave in a clinic's drop box: the `SPINE_BACKBONE_DEPOSIT_*` settings unless a test sets them. */
  deposits?: Partial<DepositLimits>;
}

export async function backboneRoutes(app: FastifyInstance, opts: BackboneRouteOptions = {}) {
  const store = () => getAccountsStore();
  /**
   * How much a clinic of this app may keep, before it writes; null where its clinics may add nothing, what they used being owed for too long, and that was answered (docs/billing.md, "Clinics").
   * Asked where something is added, and nowhere else: reading, exporting, keys, members and deleting go on.
   */
  const roomOf = async (reply: FastifyReply, appId: string): Promise<number | null> => {
    const { stopped, bytes } = await clinicLimits(appId);
    if (stopped) { reply.status(402).send({ error: 'this app’s clinics can read their records and add none until what they used is paid for, by whoever runs the app', code: 'unpaid' }); return null; }
    return opts.maxClinicBytes ?? bytes;
  };
  /** The same room, for what finishes something let in before (a large record, a deposit that waits): not refused for what is owed. */
  const roomLeft = async (appId: string): Promise<number> => opts.maxClinicBytes ?? (await clinicLimits(appId)).bytes;
  const stateBytes = opts.maxStateBytes ?? backboneStateBytes();

  app.addHook('onRequest', async (req, reply) => { if (req.url.startsWith('/api/backbone/')) openToApps(reply); });
  // A write sent again with its Idempotency-Key answers what the first made (`idempotency.ts`).
  keepAnswers(app);
  app.options('/api/backbone/*', async (_req, reply) => reply.status(204).send());

  // Counted where the server's limits are (`SPINE_LIMITS`, `limits.ts`): in the process, or in the database for every instance (SECURITY.md M-62).
  const refusals = windowCounter('backbone refused calls');
  const perSession = windowCounter('backbone session calls');
  /** The session the request carries, for an app that is still open; 401 otherwise. */
  const session = async (req: FastifyRequest, reply: FastifyReply) => {
    // A person of the app's, signed in inside it (`routes/clinic-people.ts`). A drop-box session is another table's, and opens nothing here.
    const s = await personSession(req);
    if (!s) {
      // Checked before the body is read (`onRequest`), and counted for the address: made-up sessions cannot send bodies, nor be tried without end.
      if (await refusals.over(`ip:${req.ip}`, REFUSALS)) return reply.status(429).send({ error: 'too many requests, try again later', code: 'rate_limited' });
      return reply.status(401).send({ error: 'sign in again', code: 'session' });
    }
    req.backbone = { personId: s.person.id, appId: s.app.id, tokenHash: s.tokenHash, jkt: s.jkt, signedInAt: s.signedInAt };
    // Each person's calls are counted for their session: a clinic's whole staff behind one address do not share one count.
    const limit = req.routeOptions.config?.perSession;
    if (limit && (await perSession.over(`${req.backbone.tokenHash}:${req.routeOptions.url}`, limit))) return reply.status(429).send({ error: 'too many requests, try again later', code: 'rate_limited' });
  };
  /** The person's membership of the clinic named in the address, with one of the roles a step needs; 404 for a clinic they are not in. */
  const member = async (req: FastifyRequest<{ Params: { id: string } }>, roles: BackboneRole[] = ['owner', 'admin', 'doctor', 'desk']) => {
    const found = ID.test(req.params.id) ? await store().backbone.memberOf(req.backbone!.personId, req.params.id) : null;
    if (!found || found.clinic.app_id !== req.backbone!.appId) return { error: 404 as const };
    if (!roles.includes(found.member.role)) return { error: 403 as const };
    return found;
  };
  const log = (clinicId: string, memberId: string, action: string, more: { target?: string; file?: string; record?: string; before?: BackboneRole; after?: BackboneRole } = {}) =>
    store().backbone.log({ id: randomUUID(), clinic_id: clinicId, member_id: memberId, action, target_id: more.target ?? null, file_id: more.file ?? null, record_id: more.record ?? null, at: new Date().toISOString(), role_before: more.before ?? null, role_after: more.after ?? null });
  const refuse = (reply: FastifyReply, status: 403 | 404) => reply.status(status).send(status === 404 ? { error: 'no such clinic', code: 'not_found' } : { error: 'your role does not allow this', code: 'role' });
  /** Whether a care file's key is sealed, by the clinic's choice, to the owner and admins as well as its care team. */
  const managersOpen = (c: BackboneClinic) => c.access === 'care_team_and_admins';
  /**
   * What this member may do with a file: `write` (and read) for any member on a shared file, and on a care file for its care team (and the owner and
   * admins when the clinic chose so); `read` while an ask of theirs is given; nothing otherwise.
   */
  const accessTo = async (clinic: BackboneClinic, me: BackboneMember, f: BackboneFile): Promise<'write' | 'read' | null> => {
    if (f.kind === 'shared') return 'write';
    if ((managersOpen(clinic) && MANAGERS.includes(me.role)) || (await store().backbone.careTeam(clinic.id, f.file_id)).includes(me.id)) return 'write';
    return (await store().backbone.grantUntil(clinic.id, f.file_id, me.id, new Date().toISOString())) ? 'read' : null;
  };
  /** Who may seal a care file's key to someone, or make a new version of it: those who write it, and the owner (who holds the printed recovery key). */
  const keyHolder = async (clinic: BackboneClinic, me: BackboneMember, f: BackboneFile) => me.role === 'owner' || (await accessTo(clinic, me, f)) === 'write';
  /** Who opens a care file for good: its care team, and the owner and admins when the clinic chose so; each version of its key names exactly them. */
  const openers = async (clinic: BackboneClinic, fileId: string): Promise<string[]> => {
    const care = await store().backbone.careTeam(clinic.id, fileId);
    const all = (await store().backbone.members(clinic.id)).filter(m => m.state === 'active');
    return all.filter(m => care.includes(m.id) || (managersOpen(clinic) && MANAGERS.includes(m.role))).map(m => m.id).sort();
  };
  /** A key sealed to each of several members, with the public key each copy was sealed to. */
  const keyList = (v: unknown): BackboneSealedTo[] | null =>
    Array.isArray(v) && v.length <= 500 && v.every(w => w && typeof w.member_id === 'string' && markOk(w.public_key) && wrappedOk(w.wrapped)) && new Set(v.map(w => w.member_id)).size === v.length ? v : null;
  /** Every version of a key, once each, sealed to one person or to the recovery key: all that are `needed` (those not passed over), and none past the latest. */
  const versionList = (v: unknown, latest: number, needed: number[]): Array<{ version: number; wrapped: string }> | null =>
    Array.isArray(v) && v.length <= latest && v.every(w => w && Number.isInteger(w.version) && w.version >= 1 && w.version <= latest && wrappedOk(w.wrapped)) && new Set(v.map(w => w.version)).size === v.length && needed.every(n => v.some(w => w.version === n)) ? v : null;
  /** A key of 32 bytes made by a device and kept as it is sent: a mark (`start_mark`, `recovery_mark`) or a link's proof. The server cannot check either. */
  const markOk = (v: unknown): v is string => typeof v === 'string' && KEY.test(v);
  /** What ties a new version to an earlier one, in its form: an earlier version, and a proof. */
  const linkOf = (v: unknown, version: unknown): BackboneKeyLink | null => {
    const l = v as { follows?: unknown; proof?: unknown } | null | undefined;
    return l && typeof l === 'object' && Number.isInteger(l.follows) && (l.follows as number) >= 1 && (l.follows as number) < Number(version) && markOk(l.proof) ? { follows: l.follows as number, proof: l.proof } : null;
  };
  /** Whether someone who holds `held` may make `version` following `follows`: they hold that one, and every one it would pass over, or a version nobody gave them would be passed over unseen. */
  const mayFollow = async (clinicId: string, fileId: string, follows: number, version: number, held: Array<{ version: number }>) =>
    [follows, ...(await store().backbone.versionsNeeded(clinicId, fileId, version - 1)).filter(v => v > follows)].every(v => held.some(k => k.version === v));
  const LINK = { error: 'link: the earlier version this one follows, and the proof made with it', code: 'link' };
  const NOT_HELD = { error: 'a new version is made by someone who holds the one it follows, and any it passes over', code: 'no_key' };
  const KEY_CHANGED = { error: 'someone’s public key is not the one this was sealed to: read the clinic again, check their new key with them, and seal to it', code: 'changed' };
  const sameSet = (a: string[], b: string[]) => a.length === b.length && [...a].sort().join() === [...b].sort().join();
  /**
   * `recovery_set` as sent with a key sealed to the recovery key: the one the writer sealed to, so a write that crossed a new recovery key is refused (`409 recovery_changed`:
   * seal to the new one, as the owner's page kept it) rather than filed under the new one. Absent: taken as it comes, as before recovery keys could be replaced.
   */
  const setOf = (v: unknown): number | undefined | null => (v === undefined ? undefined : Number.isInteger(v) && (v as number) >= 1 ? (v as number) : null);
  const RECOVERY_CHANGED = { error: 'the clinic’s recovery key was replaced meanwhile: seal to the new one as the clinic’s owner gave it, never to one read here alone', code: 'recovery_changed' };
  /** `key_slot` as sent. Required: a key made from anything but the person's secret would be gone with the device it was made on. */
  const slotOf = (v: unknown): string | undefined => (typeof v === 'string' && SLOT.test(v) ? v : undefined);

  // ---- Clinics ----

  app.get('/api/backbone/clinics', { onRequest: session }, async (req, reply) => {
    const mine = (await store().backbone.clinicsOf(req.backbone!.personId, true)).filter(x => x.clinic.app_id === req.backbone!.appId);
    const [inside, out] = [mine.filter(x => x.member.state === 'active'), mine.filter(x => x.member.state === 'suspended')];
    // `waiting`: the clinics that have yet to let this person back in since they began again. Their name and the person's role there, to say so; nothing of them opens.
    return reply.send({ clinics: inside.map(x => ({ ...clinicOut(x.clinic), me: meOut(x.member) })), waiting: out.map(x => ({ id: x.clinic.id, name: x.clinic.name, member: x.member.id, role: x.member.role })) });
  });

  // A new clinic: the person's device made the clinic's key, sealed it to its own new key pair and to the public half of the key pair a recovery key
  // it showed once makes.
  app.post<{ Body: { name?: unknown; public_key?: unknown; wrapped?: unknown; recovery_key?: unknown; recovery_wrapped?: unknown; access?: unknown; key_slot?: unknown; start_mark?: unknown; recovery_mark?: unknown } }>('/api/backbone/clinics', { onRequest: session, config: { rateLimit: { max: 100, timeWindow: '1 hour' }, perSession: { max: 10, windowMs: HOUR } } }, async (req, reply) => {
    const { name, public_key: pk, wrapped, recovery_key: recoveryKey, recovery_wrapped: recovery, access: chosen } = req.body ?? {};
    const slot = slotOf(req.body?.key_slot);
    if (slot === undefined) return reply.status(400).send({ error: 'key_slot: the label your key for this clinic is made from, 22 to 43 characters of base64url', code: 'invalid' });
    const access = chosen === undefined ? 'care_team_and_admins' : ACCESS.find(a => a === chosen);
    if (!access) return reply.status(400).send({ error: `access: one of ${ACCESS.join(', ')}` });
    const n = typeof name === 'string' && name.trim().length > 0 && name.length <= 120 && !/[\u0000-\u001f]/.test(name) ? name.trim() : null;
    if (!n || typeof pk !== 'string' || !KEY.test(pk) || !wrappedOk(wrapped) || typeof recoveryKey !== 'string' || !KEY.test(recoveryKey) || !wrappedOk(recovery)) return reply.status(400).send({ error: 'a name, your public key, the clinic’s key sealed to it, the recovery key’s public half and the clinic’s key sealed to it', code: 'invalid' });
    const { start_mark: mark, recovery_mark: paperMark } = req.body ?? {};
    if (!markOk(mark) || !markOk(paperMark)) return reply.status(400).send({ error: 'start_mark and recovery_mark: the clinic’s check code under your key and under the recovery key', code: 'mark' });
    if ((await store().backbone.clinicsOf(req.backbone!.personId)).filter(x => x.member.role === 'owner').length >= 5) return reply.status(409).send({ error: 'five clinics at most', code: 'too_many' });
    if ((await roomOf(reply, req.backbone!.appId)) === null) return reply;
    const id = clinicIdOf([pk, wrapped, recoveryKey, recovery]);
    const memberId = randomBytes(16).toString('base64url');
    const kept = await store().backbone.createClinic(req.backbone!.personId, { id, app_id: req.backbone!.appId, name: n, recovery_key: recoveryKey, access, recovery_wrapped: recovery, recovery_mark: paperMark, member: { id: memberId, public_key: pk, wrapped, key_slot: slot, start_mark: mark } }, new Date().toISOString());
    if (!kept) return reply.status(409).send({ error: 'this clinic was made already: it is in your list', code: 'exists' });
    await log(id, memberId, 'created', { after: 'owner' });
    // Told to the owner by Spine, by mail: a clinic made from a session they did not hold is seen (M-62).
    const made = await store().backbone.clinicById(id);
    if (made) await tellKeyChange(req.log, 'clinic_created', made, req.backbone!.personId);
    if (made) await tellMember(req.log, 'member_added', made, { id: memberId, person_id: req.backbone!.personId, role: 'owner' });
    return reply.send({ clinic: { id, name: n, key_version: 1, access }, member: { id: memberId, role: 'owner' } });
  });

  app.get<{ Params: { id: string } }>('/api/backbone/clinics/:id', { onRequest: session }, async (req, reply) => {
    const found = await member(req);
    if ('error' in found) return refuse(reply, found.error);
    const s = store();
    const people = await s.backbone.members(found.clinic.id);
    // Every member sees who else is in the clinic, with their public keys: a care file's key is sealed to its care team by whoever makes it, the
    // front desk included.
    return reply.send({
      clinic: clinicOut(found.clinic), me: meOut(found.member), keys: await s.backbone.keysOf(found.member.id),
      // Who does not hold every version of the clinic's key, of those this member may give it to: an admin gives doctors and the desk, the owner anyone.
      ...(MANAGERS.includes(found.member.role) ? { missing: (await s.backbone.lackingKeys(found.clinic.id)).filter(id => found.member.role === 'owner' || people.some(m => m.id === id && !MANAGERS.includes(m.role))) } : {}),
      members: people.filter(m => m.state === 'active' || MANAGERS.includes(found.member.role)).map(memberOut),
      // Each version sealed to the recovery key, for the owner's new device: it opens them with the printed key, and nobody else can.
      // `recovery_made_by_another`: the printed key was made by someone other than the owner now (the clinic was handed over): a new one should be made, with the
      // old paper if it was handed over too, so every care file is sealed to it at once.
      ...(found.member.role === 'owner' ? { recovery: await s.backbone.recoveryOf(found.clinic.id), recovery_mark: found.clinic.recovery_mark, recovery_made_by_another: found.clinic.recovery_by !== '' && found.clinic.recovery_by !== found.clinic.person_id } : {}),
    });
  });

  // ---- People ----

  app.post<{ Params: { id: string }; Body: { role?: unknown } }>('/api/backbone/clinics/:id/invites', { onRequest: session, config: { rateLimit: { max: 300, timeWindow: '1 hour' }, perSession: { max: 30, windowMs: HOUR } } }, async (req, reply) => {
    const found = await member(req, ['owner', 'admin']);
    if ('error' in found) return refuse(reply, found.error);
    const role = req.body?.role as BackboneRole;
    if (!ROLES.includes(role) || (role === 'admin' && found.member.role !== 'owner')) return reply.status(400).send({ error: 'doctor or desk, or admin (by the owner)', code: 'invalid' });
    const code = randomBytes(18).toString('base64url');
    const now = new Date();
    await store().backbone.invite(found.clinic.id, { code_hash: hashOf(code), role, created_by: found.member.id, expires_at: new Date(now.getTime() + INVITE_MS).toISOString(), created_at: now.toISOString() });
    await log(found.clinic.id, found.member.id, 'invited', { target: role });
    return reply.send({ code, expires_at: new Date(now.getTime() + INVITE_MS).toISOString() });
  });

  app.post<{ Body: { code?: unknown; public_key?: unknown; key_slot?: unknown; start_mark?: unknown } }>('/api/backbone/invites/accept', { onRequest: session, config: { rateLimit: { max: 200, timeWindow: '1 hour' }, perSession: { max: 20, windowMs: HOUR } } }, async (req, reply) => {
    const { code, public_key: pk } = req.body ?? {};
    const slot = slotOf(req.body?.key_slot);
    if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{24}$/.test(code) || typeof pk !== 'string' || !KEY.test(pk) || slot === undefined) return reply.status(400).send({ error: 'the invitation’s code, your public key and the label it is made from (key_slot)', code: 'invalid' });
    // The check code the invitation was handed over with, under the member's own key: the code itself is never sent here.
    const mark = req.body?.start_mark;
    if (!markOk(mark)) return reply.status(400).send({ error: 'start_mark: the clinic’s check code from the invitation, under your key', code: 'mark' });
    const now = new Date().toISOString();
    // An invitation of a clinic set up through another app is not this app's to accept: refused before it is spent.
    const invited = await store().backbone.invitedTo(hashOf(code), now);
    if (!invited || invited.app_id !== req.backbone!.appId) return reply.status(404).send({ error: 'no such invitation, or it ended', code: 'not_found' });
    const m = await store().backbone.accept(req.backbone!.personId, hashOf(code), { id: randomBytes(16).toString('base64url'), public_key: pk, key_slot: slot, start_mark: mark }, now);
    const found = m ? await store().backbone.memberOf(req.backbone!.personId, m.clinic_id) : null;
    if (!m || !found) return reply.status(404).send({ error: 'no such invitation, or it ended, or you are in this clinic already', code: 'not_found' });
    await log(m.clinic_id, m.id, 'joined', { after: m.role });
    await tellMember(req.log, 'member_added', found.clinic, m);
    return reply.send({ clinic: clinicOut(found.clinic), me: memberOut(m) });
  });

  // Someone who began again with a new secret is let back in as they were let in: by a code the clinic hands them itself, so a mailbox alone never opens a clinic. It is good for that
  // member and nobody else, and they keep their role and their care teams; the clinic's keys are then sealed to their new key pair, as to anyone who joins.
  app.post<{ Params: { id: string; mid: string } }>('/api/backbone/clinics/:id/members/:mid/invite', { onRequest: session, config: { rateLimit: { max: 300, timeWindow: '1 hour' }, perSession: { max: 30, windowMs: HOUR } } }, async (req, reply) => {
    const found = await member(req, ['owner', 'admin']);
    if ('error' in found) return refuse(reply, found.error);
    const target = (await store().backbone.members(found.clinic.id)).find(m => m.id === req.params.mid && m.state === 'suspended');
    if (!target || target.role === 'owner' || (target.role === 'admin' && found.member.role !== 'owner')) return reply.status(404).send({ error: 'no such member you may let back in', code: 'not_found' });
    const code = randomBytes(18).toString('base64url'), now = new Date(), expires_at = new Date(now.getTime() + INVITE_MS).toISOString();
    await store().backbone.invite(found.clinic.id, { code_hash: hashOf(code), role: target.role, member_id: target.id, created_by: found.member.id, expires_at, created_at: now.toISOString() });
    await log(found.clinic.id, found.member.id, 'invited_back', { target: target.id });
    return reply.send({ code, expires_at });
  });

  /** The clinic this person owns and is out of, since they began again. */
  const ownerOut = async (req: FastifyRequest<{ Params: { id: string } }>) =>
    (await store().backbone.clinicsOf(req.backbone!.personId, true)).find(x => x.clinic.id === req.params.id && x.clinic.app_id === req.backbone!.appId && x.member.state === 'suspended' && x.member.role === 'owner');

  // An owner who began again has nobody above them to let them back in: they prove the printed recovery key (`recovery-proof.ts`). What the key opens is given with the try, sealed to it.
  app.post<{ Params: { id: string } }>('/api/backbone/clinics/:id/me/recovery', { onRequest: session, config: { rateLimit: { max: 100, timeWindow: '1 hour' }, perSession: { max: 20, windowMs: HOUR } } }, async (req, reply) => {
    const found = await ownerOut(req);
    if (!found) return refuse(reply, 404);
    return reply.send({ ...newRecoveryTry(found.clinic.id, found.member.id, req.backbone!.jkt), member: found.member.id, key_version: found.clinic.key_version, recovery: await store().backbone.recoveryOf(found.clinic.id), recovery_mark: found.clinic.recovery_mark });
  });
  app.put<{ Params: { id: string }; Body: { challenge?: unknown; proof?: unknown; public_key?: unknown; key_slot?: unknown; start_mark?: unknown; wrapped?: unknown } }>('/api/backbone/clinics/:id/me/recovery', { onRequest: session, config: { rateLimit: { max: 100, timeWindow: '1 hour' }, perSession: { max: 20, windowMs: HOUR } } }, async (req, reply) => {
    const found = await ownerOut(req);
    if (!found) return refuse(reply, 404);
    const { challenge, proof, public_key: pk, start_mark: mark, wrapped } = req.body ?? {};
    const slot = slotOf(req.body?.key_slot);
    const list = versionList(wrapped, found.clinic.key_version, await store().backbone.versionsNeeded(found.clinic.id, '', found.clinic.key_version));
    if (typeof challenge !== 'string' || !markOk(proof) || typeof pk !== 'string' || !KEY.test(pk) || slot === undefined || !markOk(mark) || !list) return reply.status(400).send({ error: 'the challenge, its proof, your new public key and its label (key_slot), the clinic’s check code under it, and every version of the clinic’s key sealed to it', code: 'invalid' });
    if (!(await recoveryProved({ clinicId: found.clinic.id, memberId: found.member.id, jkt: req.backbone!.jkt, challenge, proof, newPublicKey: pk, recoveryKey: found.clinic.recovery_key }))) return reply.status(403).send({ error: 'the recovery key was not proved: check the paper, and ask for a new challenge', code: 'recovery' });
    if (await store().backbone.rekey(found.clinic.id, found.member.id, { public_key: pk, start_mark: mark, key_slot: slot, wrapped: list, files: [] }, true) !== 'ok' || !(await store().backbone.ownerBack(found.clinic.id, found.member.id))) return reply.status(409).send({ error: 'the clinic’s people changed meanwhile; read your clinics again', code: 'changed' });
    await log(found.clinic.id, found.member.id, 'recovered', { target: found.member.id });
    await tellKeyChange(req.log, 'owner_back', found.clinic, req.backbone!.personId);
    await tellMember(req.log, 'member_added', found.clinic, found.member);
    return reply.send({ ok: true });
  });

  // An owner's or admin's device seals the clinic's key to a member who joined.
  app.put<{ Params: { id: string; mid: string }; Body: { version?: unknown; wrapped?: unknown; public_key?: unknown } }>('/api/backbone/clinics/:id/members/:mid/keys', { onRequest: session }, async (req, reply) => {
    const found = await member(req, ['owner', 'admin']);
    if ('error' in found) return refuse(reply, found.error);
    const { version, wrapped, public_key: pk } = req.body ?? {};
    if (typeof version !== 'number' || !Number.isInteger(version) || version < 1 || !wrappedOk(wrapped) || !markOk(pk)) return reply.status(400).send({ error: 'a version, the key sealed to the member, and the public key it was sealed to', code: 'invalid' });
    // An admin seals keys to doctors and the desk; the owner to anyone. Nothing already sealed is replaced (the store keeps the first).
    const target = (await store().backbone.members(found.clinic.id)).find(m => m.id === req.params.mid && m.state === 'active');
    if (!target || (found.member.role === 'admin' && MANAGERS.includes(target.role))) return reply.status(404).send({ error: 'no such member you may give a key to', code: 'not_found' });
    if (target.public_key !== pk) return reply.status(409).send(KEY_CHANGED);
    if (!(await store().backbone.giveKey(found.clinic.id, version, { member_id: target.id, public_key: pk, wrapped }))) return reply.status(409).send({ error: 'that member has this version already, or there is no such version', code: 'has_key' });
    await log(found.clinic.id, found.member.id, 'key_given', { target: target.id });
    return reply.send({ ok: true });
  });

  app.delete<{ Params: { id: string; mid: string } }>('/api/backbone/clinics/:id/members/:mid', { onRequest: session }, async (req, reply) => {
    const found = await member(req, ['owner', 'admin']);
    if ('error' in found) return refuse(reply, found.error);
    const target = (await store().backbone.members(found.clinic.id)).find(m => m.id === req.params.mid && m.state !== 'removed');
    // An admin removes doctors and the desk; the owner removes anyone but themselves.
    if (!target || target.role === 'owner' || (found.member.role === 'admin' && MANAGERS.includes(target.role))) return reply.status(404).send({ error: 'no such member you may remove', code: 'not_found' });
    if (!(await store().backbone.remove(found.clinic.id, target.id, new Date().toISOString()))) return reply.status(404).send({ error: 'no such member you may remove', code: 'not_found' });
    await log(found.clinic.id, found.member.id, 'removed', { target: target.id });
    await tellMember(req.log, 'member_removed', found.clinic, target, 'removed');
    // What they were sending goes with them: a removed member's upload neither finishes nor keeps the clinic's room.
    for (const u of (await store().backbone.uploadsOf(found.clinic.id)).filter(x => x.member_id === target.id)) await discardUpload(u, 'ended');
    return reply.send({ ok: true, rotate: true });
  });

  // The app's server reads who works at one of its clinics, proving itself with an assertion signed by its own key for exactly this address, each once
  // (as its feed and its drop-box sessions): to check the list it keeps against Spine's after it was down, or the feed was cut short. Each member by
  // the identifier the app knows, with their role and since when; no keys, nobody outside the clinic; another app's clinic, or none, is 404.
  app.get<{ Params: { id: string } }>('/api/backbone/apps/clinics/:id/members', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req, reply) => {
    const a = await appOfAssertion(req, pathOf(req));
    if (!a) return reply.status(401).header('WWW-Authenticate', 'Bearer error="invalid_client"').send({ error: 'an assertion of an open app, signed with its key', code: 'invalid_client' });
    const clinic = ID.test(req.params.id) ? await store().backbone.clinicById(req.params.id) : null;
    if (!clinic || clinic.app_id !== a.id) return reply.status(404).send({ error: 'no such clinic of this app', code: 'not_found' });
    return reply.send({ members: await membersOf(clinic.id, a.id) });
  });

  // A member's role changed in place, keeping who they are, their care teams (but the front desk's) and their history (docs/clinic-backbone.md, "People").
  // Who may change whom is who may invite and remove them: the owner anyone but themselves, an admin doctors and the desk to doctor or desk; nobody to or
  // from owner, which holds the printed recovery key. What the new role may not open goes as when someone leaves (`setRole`); the member is mailed and the
  // app told.
  app.put<{ Params: { id: string; mid: string }; Body: { role?: unknown } }>('/api/backbone/clinics/:id/members/:mid/role', { onRequest: session, config: { rateLimit: { max: 300, timeWindow: '1 hour' }, perSession: { max: 30, windowMs: HOUR } } }, async (req, reply) => {
    const found = await member(req, ['owner', 'admin']);
    if ('error' in found) return refuse(reply, found.error);
    const role = req.body?.role as BackboneRole;
    if (!ROLES.includes(role) || (role === 'admin' && found.member.role !== 'owner')) return reply.status(400).send({ error: 'doctor or desk, or admin (by the owner)', code: 'invalid' });
    const target = (await store().backbone.members(found.clinic.id)).find(m => m.id === req.params.mid && m.state === 'active');
    if (!target || target.role === 'owner' || target.id === found.member.id || (found.member.role === 'admin' && MANAGERS.includes(target.role))) return reply.status(404).send({ error: 'no such member whose role you may change', code: 'not_found' });
    if (target.role === role) return reply.status(409).send({ error: 'that is their role already', code: 'same_role' });
    const before = await store().backbone.setRole(found.clinic.id, target.id, target.role, role, new Date().toISOString());
    if (!before) return reply.status(409).send({ error: 'their role changed meanwhile; read the clinic again', code: 'changed' });
    await log(found.clinic.id, found.member.id, 'role_changed', { target: target.id, before, after: role });
    await tellMember(req.log, 'member_role', found.clinic, { ...target, role });
    await tellRoleChange(req.log, found.clinic, target.person_id, before, role, req.backbone!.personId);
    // The clinic's key stays (every member holds it); a move down may leave care files and the drop box stale, which the clinic's reads show.
    return reply.send({ ok: true, role });
  });

  // A new version of the clinic's key, after someone was removed: sealed to every active member and to the recovery key.
  app.post<{ Params: { id: string }; Body: { version?: unknown; wrapped?: unknown; recovery_wrapped?: unknown; link?: unknown } }>('/api/backbone/clinics/:id/keys', { onRequest: session, config: { rateLimit: { max: 600, timeWindow: '1 hour' }, perSession: { max: 60, windowMs: HOUR } } }, async (req, reply) => {
    const found = await member(req, ['owner', 'admin']);
    if ('error' in found) return refuse(reply, found.error);
    const { version, wrapped, recovery_wrapped: recovery } = req.body ?? {};
    const list = keyList(wrapped);
    if (typeof version !== 'number' || !Number.isInteger(version) || !list || !wrappedOk(recovery)) return reply.status(400).send({ error: 'the next version, the key sealed to every active member (with the public key each was sealed to), and to the recovery key’s public half', code: 'invalid' });
    const link = linkOf(req.body?.link, version);
    if (!link) return reply.status(400).send(LINK);
    // The owner may follow any version: the printed key opens them all.
    if (found.member.role !== 'owner' && !(await mayFollow(found.clinic.id, '', link.follows, version, await store().backbone.keysOf(found.member.id)))) return reply.status(409).send(NOT_HELD);
    const set = setOf((req.body as { recovery_set?: unknown } | undefined)?.recovery_set);
    if (set === null) return reply.status(400).send({ error: 'recovery_set: a whole number from 1', code: 'invalid' });
    const done = await store().backbone.rotate(found.clinic.id, version, link, list, recovery, new Date().toISOString(), set);
    if (done === 'recovery_changed') return reply.status(409).send(RECOVERY_CHANGED);
    if (done === 'changed') return reply.status(409).send(KEY_CHANGED);
    if (done !== 'ok') return reply.status(409).send({ error: done === 'stale' ? 'not the next version' : 'not every active member, or someone else', code: done });
    await log(found.clinic.id, found.member.id, 'rotated');
    return reply.send({ ok: true, key_version: version });
  });

  // A member's new key pair, made from their secret under a new label, when they think their key for this clinic was seen. The clinic's key of each version they hold, and the keys of
  // the care files they hold, are sealed to it by their own device; a care file not sent again is sealed to them again by those who open it.
  app.put<{ Params: { id: string }; Body: { public_key?: unknown; wrapped?: unknown; files?: unknown; key_slot?: unknown; start_mark?: unknown } }>('/api/backbone/clinics/:id/me/key', { onRequest: session, config: { rateLimit: { max: 50, timeWindow: '1 hour' }, perSession: { max: 5, windowMs: HOUR } } }, async (req, reply) => {
    const found = await member(req);
    if ('error' in found) return refuse(reply, found.error);
    const { public_key: pk, wrapped, files } = req.body ?? {};
    const slot = slotOf(req.body?.key_slot);
    const latest = found.clinic.key_version;
    const list = Array.isArray(wrapped) && wrapped.length <= latest && wrapped.every(w => w && Number.isInteger(w.version) && w.version >= 1 && w.version <= latest && wrappedOk(w.wrapped)) ? wrapped as Array<{ version: number; wrapped: string }> : null;
    const fileList = files === undefined ? [] : Array.isArray(files) && files.length <= 2000 && files.every(f => f && typeof f.file_id === 'string' && FILE.test(f.file_id) && Array.isArray(f.keys) && f.keys.length >= 1 && f.keys.length <= MAX_FILE_VERSIONS && f.keys.every((k: { version?: unknown; wrapped?: unknown }) => k && Number.isInteger(k.version) && (k.version as number) >= 1 && wrappedOk(k.wrapped))) && new Set(files.map(f => f.file_id)).size === files.length ? files as Array<{ file_id: string; keys: Array<{ version: number; wrapped: string }> }> : null;
    const owner = found.member.role === 'owner';
    if (typeof pk !== 'string' || !KEY.test(pk) || !list || (owner && list.length < 1) || !fileList || slot === undefined) return reply.status(400).send({ error: 'your new public key and its label (key_slot), the clinic’s keys sealed to it, and the care files’ keys you hold, sealed to it', code: 'invalid' });
    // A new key pair needs a new mark, or the member's devices would have nothing to check the clinic's key with.
    const mark = req.body?.start_mark;
    if (!markOk(mark)) return reply.status(400).send({ error: 'start_mark: the clinic’s check code under your new key', code: 'mark' });
    // Only soon after signing in: whoever holds a session could otherwise put a key of their own in a member's place, and the clinic's people would seal to it what that member may open.
    if (!isRecent(req.backbone!.signedInAt)) return reply.status(403).send(RECENT);
    const done = await store().backbone.rekey(found.clinic.id, found.member.id, { public_key: pk, start_mark: mark, key_slot: slot, wrapped: list, files: fileList }, owner);
    if (done === 'not_found') return refuse(reply, 404);
    if (done !== 'ok') return reply.status(409).send({ error: done === 'versions' ? 'a version of the clinic’s key you do not hold, or one twice' : 'not each version you hold of a care file’s key, or a file you hold none of', code: done });
    await log(found.clinic.id, found.member.id, 'rekeyed', { target: found.member.id });
    // Told by Spine to the member and the owner, and to the app's feed (`member_key`): an app asks before its people seal to a key that just changed.
    await tellKeyChange(req.log, 'member_rekeyed', found.clinic, req.backbone!.personId, [found.member.id]);
    await tellMember(req.log, 'member_key', found.clinic, found.member);
    return reply.send({ ok: true });
  });

  // ---- The owner hands the clinic on, and replaces the printed recovery key ----

  // The owner gives the clinic to an active admin who holds every version of its key (docs/clinic-backbone.md, "Handing the clinic over"): they are its owner from now on,
  // and the owner an admin. The printed recovery key stays the clinic's until the new owner makes another (`recovery_made_by_another`); both are mailed.
  app.post<{ Params: { id: string }; Body: { member_id?: unknown } }>('/api/backbone/clinics/:id/owner', { onRequest: session, config: { rateLimit: { max: 50, timeWindow: '1 hour' }, perSession: { max: 5, windowMs: HOUR } } }, async (req, reply) => {
    const found = await member(req, ['owner']);
    if ('error' in found) return refuse(reply, found.error);
    if (!isRecent(req.backbone!.signedInAt)) return reply.status(403).send(RECENT);
    const to = (await store().backbone.members(found.clinic.id)).find(m => m.id === req.body?.member_id && m.state === 'active');
    if (!to || to.role !== 'admin') return reply.status(404).send({ error: 'an active admin of the clinic', code: 'not_found' });
    // They run the clinic from their own keys: one who does not hold every version cannot give it to anyone, nor check it.
    if ((await store().backbone.lackingKeys(found.clinic.id)).includes(to.id)) return reply.status(409).send({ error: 'they do not hold every version of the clinic’s key yet: seal it to them first', code: 'no_key' });
    if ((await store().backbone.clinicsOf(to.person_id)).filter(x => x.member.role === 'owner').length >= 5) return reply.status(409).send({ error: 'they own five clinics already', code: 'too_many' });
    if (!(await store().backbone.passOwnership(found.clinic.id, found.member.id, to.id, to.person_id, new Date().toISOString()))) return reply.status(409).send({ error: 'the clinic’s people changed meanwhile; read the clinic again', code: 'changed' });
    await log(found.clinic.id, found.member.id, 'owner_changed', { target: to.id, before: 'admin', after: 'owner' });
    await log(found.clinic.id, found.member.id, 'role_changed', { target: found.member.id, before: 'owner', after: 'admin' });
    const clinic = (await store().backbone.clinicById(found.clinic.id)) ?? found.clinic;
    await tellMember(req.log, 'member_role', clinic, { ...to, role: 'owner' });
    await tellMember(req.log, 'member_role', clinic, { ...found.member, role: 'admin' });
    await tellRoleChange(req.log, clinic, to.person_id, 'admin', 'owner', req.backbone!.personId);
    await tellRoleChange(req.log, clinic, found.member.person_id, 'owner', 'admin', req.backbone!.personId);
    return reply.send({ ok: true, owner: to.id });
  });

  // A new printed recovery key (docs/clinic-backbone.md, "Replacing the recovery key"): its public half and every version of the clinic's key sealed to it, made
  // on the owner's device. The care files follow, sealed to it one by one by whoever holds each (below); until then each opens with the old paper.
  app.put<{ Params: { id: string }; Body: { recovery_key?: unknown; wrapped?: unknown; recovery_mark?: unknown } }>('/api/backbone/clinics/:id/recovery', { onRequest: session, config: { rateLimit: { max: 50, timeWindow: '1 hour' }, perSession: { max: 5, windowMs: HOUR } } }, async (req, reply) => {
    const found = await member(req, ['owner']);
    if ('error' in found) return refuse(reply, found.error);
    // The paper proves who the owner is when they come back (`me/recovery`): a page left open is not enough to change it.
    if (!isRecent(req.backbone!.signedInAt)) return reply.status(403).send(RECENT);
    const { recovery_key: recoveryKey, wrapped } = req.body ?? {};
    const list = versionList(wrapped, found.clinic.key_version, await store().backbone.versionsNeeded(found.clinic.id, '', found.clinic.key_version));
    if (typeof recoveryKey !== 'string' || !KEY.test(recoveryKey) || !list) return reply.status(400).send({ error: 'the new recovery key’s public half, and every version of the clinic’s key sealed to it', code: 'invalid' });
    const mark = req.body?.recovery_mark;
    if (!markOk(mark)) return reply.status(400).send({ error: 'recovery_mark: the clinic’s check code under the new recovery key', code: 'mark' });
    const done = await store().backbone.replaceRecovery(found.clinic.id, req.backbone!.personId, recoveryKey, mark, list, new Date().toISOString());
    if (typeof done !== 'number') return done === 'not_found' ? refuse(reply, 404) : reply.status(409).send({ error: done === 'changed' ? 'the clinic’s key moved on meanwhile; read the clinic again' : 'not every version, once', code: done });
    await log(found.clinic.id, found.member.id, 'recovery_replaced', { target: String(done) });
    const clinic = (await store().backbone.clinicById(found.clinic.id)) ?? found.clinic;
    await tellKeyChange(req.log, 'recovery_replaced', clinic, req.backbone!.personId);
    return reply.send({ ok: true, recovery_set: done });
  });

  // The care files not yet sealed to the present recovery key that this member can seal (another member: those they write), 200 at a time; for the owner, every
  // one, with those still holding the old paper's copies beside the new key's that someone else added, which the owner's device checks and puts in place.
  app.get<{ Params: { id: string }; Querystring: { after?: string } }>('/api/backbone/clinics/:id/recovery/files', { onRequest: session, config: { rateLimit: { max: 600, timeWindow: '1 minute' }, perSession: { max: 60, windowMs: MINUTE } } }, async (req, reply) => {
    const found = await member(req);
    if ('error' in found) return refuse(reply, found.error);
    const after = typeof req.query.after === 'string' && FILE.test(req.query.after) ? req.query.after : '';
    const page = await store().backbone.filesWithoutRecovery(found.clinic.id, after, LIST_PAGE, found.member.role === 'owner');
    const mine: string[] = [];
    for (const fileId of page) {
      const f = await store().backbone.file(found.clinic.id, fileId);
      if (f && (await keyHolder(found.clinic, found.member, f))) mine.push(fileId);
    }
    // No public half here: seal to the one the app kept from the owner's page, which a server that lied could not change.
    return reply.send({ recovery_set: found.clinic.recovery_set, files: mine, next: page.length === LIST_PAGE ? page[page.length - 1] : null });
  });

  // A care file's key, every version, sealed to the present recovery key by someone who holds it; what an earlier recovery key held of the file then goes.
  app.put<{ Params: { id: string; file: string }; Body: { keys?: unknown } }>('/api/backbone/clinics/:id/files/:file/recovery', { onRequest: session, config: { rateLimit: { max: 6000, timeWindow: '1 hour' }, perSession: { max: 600, windowMs: HOUR } } }, async (req, reply) => {
    const found = await member(req);
    if ('error' in found) return refuse(reply, found.error);
    const f = FILE.test(req.params.file) ? await store().backbone.file(found.clinic.id, req.params.file) : null;
    if (!f || f.kind !== 'care') return reply.status(404).send({ error: 'no such care file', code: 'not_found' });
    if (!(await keyHolder(found.clinic, found.member, f))) return reply.status(403).send({ error: 'only someone who holds the file’s key can seal it', code: 'ask' });
    const keys = versionList(req.body?.keys, f.key_version, await store().backbone.versionsNeeded(found.clinic.id, f.file_id, f.key_version));
    if (!keys) return reply.status(400).send({ error: 'every version of the file’s key, sealed to the recovery key', code: 'invalid' });
    const set = setOf((req.body as { recovery_set?: unknown } | undefined)?.recovery_set);
    if (set === null) return reply.status(400).send({ error: 'recovery_set: a whole number from 1', code: 'invalid' });
    const done = await store().backbone.sealFileRecovery(found.clinic.id, f.file_id, keys, set, found.member.role === 'owner');
    if (done === 'recovery_changed') return reply.status(409).send(RECOVERY_CHANGED);
    if (done !== 'ok') return reply.status(done === 'not_found' ? 404 : 409).send({ error: 'not every version, once', code: done });
    await log(found.clinic.id, found.member.id, 'file_recovery', { file: f.file_id });
    return reply.send({ ok: true });
  });

  // ---- Who opens a patient's care file: the owner's choice ----

  app.put<{ Params: { id: string }; Body: { access?: unknown } }>('/api/backbone/clinics/:id/access', { onRequest: session, config: { rateLimit: { max: 100, timeWindow: '1 hour' }, perSession: { max: 10, windowMs: HOUR } } }, async (req, reply) => {
    const found = await member(req, ['owner']);
    if ('error' in found) return refuse(reply, found.error);
    const access = ACCESS.find(a => a === req.body?.access);
    if (!access) return reply.status(400).send({ error: `one of ${ACCESS.join(', ')}` });
    await store().backbone.setAccess(found.clinic.id, access, new Date().toISOString());
    await log(found.clinic.id, found.member.id, 'access_changed', { target: access });
    return reply.send({ ok: true, access });
  });

  // ---- Care files: a patient's file with a key of its own, sealed to its care team ----

  // Any member makes one (the front desk too, for a new patient): the device made its key and sealed it to everyone who opens it and to the recovery
  // key, and need not be one of them.
  app.post<{ Params: { id: string }; Body: { care_team?: unknown; keys?: unknown; recovery_wrapped?: unknown } }>('/api/backbone/clinics/:id/files', { onRequest: session, config: { rateLimit: { max: 600, timeWindow: '1 minute' }, perSession: { max: 60, windowMs: MINUTE } } }, async (req, reply) => {
    const found = await member(req);
    if ('error' in found) return refuse(reply, found.error);
    const { care_team: team, keys, recovery_wrapped: recovery } = req.body ?? {};
    const list = keyList(keys);
    const care = Array.isArray(team) && team.length <= 50 && team.every(t => typeof t === 'string') && new Set(team).size === team.length ? team as string[] : null;
    if (!care || !list || !wrappedOk(recovery)) return reply.status(400).send({ error: 'its care team, its key sealed to each who opens it, and to the recovery key', code: 'invalid' });
    const active = (await store().backbone.members(found.clinic.id)).filter(m => m.state === 'active');
    if (!care.every(id => active.some(m => m.id === id && CARERS.includes(m.role)))) return reply.status(400).send({ error: 'a care team of the clinic’s doctors, admins or owner (the front desk asks instead)', code: 'care_team' });
    const opening = active.filter(m => care.includes(m.id) || (managersOpen(found.clinic) && MANAGERS.includes(m.role))).map(m => m.id).sort();
    if (opening.length === 0) return reply.status(400).send({ error: 'somebody must open it', code: 'care_team' });
    if (!sameSet(list.map(k => k.member_id), opening)) return reply.status(409).send({ error: 'the key sealed to exactly those who open it', code: 'members', openers: opening });
    // Spine makes a care file's id, at random: nobody can take a patient's id first, and the app keeps it inside the patient's sealed desk file.
    // Made by someone who does not open it (the desk), it is stale at once: its first record waits for a version its maker never knew.
    const fileId = `c${randomBytes(16).toString('base64url')}`;
    const stale = !opening.includes(found.member.id);
    const set = setOf((req.body as { recovery_set?: unknown } | undefined)?.recovery_set);
    if (set === null) return reply.status(400).send({ error: 'recovery_set: a whole number from 1', code: 'invalid' });
    if ((await roomOf(reply, req.backbone!.appId)) === null) return reply;
    const made = await store().backbone.createCareFile(found.clinic.id, { file_id: fileId, created_by: found.member.id, care_team: care, keys: list, recovery_wrapped: recovery, stale, ...(set !== undefined ? { recovery_set: set } : {}) }, new Date().toISOString());
    if (made === 'recovery_changed') return reply.status(409).send(RECOVERY_CHANGED);
    if (made === 'changed') return reply.status(409).send(KEY_CHANGED);
    if (!made) return reply.status(409).send({ error: 'try again', code: 'taken' });
    await log(found.clinic.id, found.member.id, 'file_created', { file: fileId });
    return reply.send({ file: { file_id: fileId, kind: 'care', key_version: 1, stale } });
  });

  app.get<{ Params: { id: string; file: string } }>('/api/backbone/clinics/:id/files/:file', { onRequest: session, config: { rateLimit: { max: 3000, timeWindow: '1 minute' }, perSession: { max: 300, windowMs: MINUTE } } }, async (req, reply) => {
    const found = await member(req);
    if ('error' in found) return refuse(reply, found.error);
    const f = FILE.test(req.params.file) ? await store().backbone.file(found.clinic.id, req.params.file) : null;
    if (!f) return reply.status(404).send({ error: 'no such file', code: 'not_found' });
    const out = { file_id: f.file_id, kind: f.kind, key_version: f.key_version, stale: f.stale, created_at: f.created_at };
    await log(found.clinic.id, found.member.id, 'list', { file: f.file_id });
    if (f.kind === 'shared') return reply.send({ file: out, access: 'write' });
    const access = await accessTo(found.clinic, found.member, f);
    const team = await store().backbone.careTeam(found.clinic.id, f.file_id);
    // The owner gets each version sealed to the recovery key, as for the clinic's key: with the printed key, the clinic's way back to a care file
    // nobody opens any more (its only doctor left, every device lost).
    // Each with the recovery key it is sealed to (`recovery_set`): the clinic's present one, or an earlier one until the file is sealed to the present one.
    const sealedForRecovery = await store().backbone.fileRecoveryOf(found.clinic.id, f.file_id);
    const recovery = found.member.role === 'owner' ? { recovery: sealedForRecovery } : {};
    // Whether the file waits to be sealed to the clinic's present recovery key (it was replaced since): whoever holds its key does it (`PUT …/recovery`).
    const recoveryMissing = (await store().backbone.versionsNeeded(found.clinic.id, f.file_id, f.key_version)).some(v => !sealedForRecovery.some(r => r.recovery_set === found.clinic.recovery_set && r.version === v));
    // Who treats the patient is for those who open the file (and the owner): one who does not learns only that it exists, to ask.
    if (!access) return reply.send({ file: out, access: null, ...(found.member.role === 'owner' ? { care_team: team } : {}), ...recovery });
    // Who opens it for good and lacks any version of its key (someone added, an admin who joined): one who has them all seals them to them.
    const holders = await store().backbone.holders(found.clinic.id, f.file_id, f.key_version);
    return reply.send({
      file: out, access, care_team: team, keys: await store().backbone.fileKeysOf(found.clinic.id, f.file_id, found.member.id), ...recovery,
      missing: (await openers(found.clinic, f.file_id)).filter(id => !holders.includes(id)), recovery_missing: recoveryMissing,
      ...(access === 'read' ? { until: await store().backbone.grantUntil(found.clinic.id, f.file_id, found.member.id, new Date().toISOString()) } : {}),
    });
  });

  // Someone who opens the file seals each version of its key to a person: one added to its care team, or one who opens it and has no key yet. The
  // owner may too, whoever opens it: with the printed recovery key they hold every version (logged as any other).
  app.put<{ Params: { id: string; file: string; mid: string }; Body: { keys?: unknown; public_key?: unknown } }>('/api/backbone/clinics/:id/files/:file/members/:mid', { onRequest: session, config: { rateLimit: { max: 1200, timeWindow: '1 hour' }, perSession: { max: 120, windowMs: HOUR } } }, async (req, reply) => {
    const found = await member(req);
    if ('error' in found) return refuse(reply, found.error);
    const f = FILE.test(req.params.file) ? await store().backbone.file(found.clinic.id, req.params.file) : null;
    if (!f || f.kind !== 'care' || !(await keyHolder(found.clinic, found.member, f))) return reply.status(404).send({ error: 'no care file you open', code: 'not_found' });
    if (f.stale) return reply.status(409).send({ error: 'make a new version of its key first', code: 'rotate' });
    const target = (await store().backbone.members(found.clinic.id)).find(m => m.id === req.params.mid && m.state === 'active');
    if (!target) return reply.status(404).send({ error: 'no such member', code: 'not_found' });
    const keys = versionList(req.body?.keys, f.key_version, await store().backbone.versionsNeeded(found.clinic.id, f.file_id, f.key_version));
    const pk = req.body?.public_key;
    if (!keys || !markOk(pk)) return reply.status(400).send({ error: 'every version of the file’s key, once each, sealed to the member, and the public key they were sealed to', code: 'invalid' });
    if (target.public_key !== pk) return reply.status(409).send(KEY_CHANGED);
    const already = (await openers(found.clinic, f.file_id)).includes(target.id);
    if (!already && !CARERS.includes(target.role)) return reply.status(403).send({ error: 'the front desk asks to open a care file, for some hours', code: 'desk' });
    if (!already) await store().backbone.addToCare(found.clinic.id, f.file_id, target.id, found.member.id, new Date().toISOString());
    const added = await store().backbone.giveFileKeys(found.clinic.id, f.file_id, { member_id: target.id, public_key: pk }, keys);
    if (already && added === 0) return reply.status(409).send({ error: 'they have every version already', code: 'has_key' });
    await log(found.clinic.id, found.member.id, already ? 'key_given' : 'care_added', { target: target.id, file: f.file_id });
    return reply.send({ ok: true });
  });

  // Off the care team: by anyone on it, or the owner or an admin. The file is stale until someone who opens it makes a new version of its key.
  app.delete<{ Params: { id: string; file: string; mid: string } }>('/api/backbone/clinics/:id/files/:file/members/:mid', { onRequest: session, config: { rateLimit: { max: 1200, timeWindow: '1 hour' }, perSession: { max: 120, windowMs: HOUR } } }, async (req, reply) => {
    const found = await member(req);
    if ('error' in found) return refuse(reply, found.error);
    const f = FILE.test(req.params.file) ? await store().backbone.file(found.clinic.id, req.params.file) : null;
    const team = f?.kind === 'care' ? await store().backbone.careTeam(found.clinic.id, f.file_id) : [];
    if (!f || f.kind !== 'care' || !(team.includes(found.member.id) || MANAGERS.includes(found.member.role))) return reply.status(404).send({ error: 'no care file you may change', code: 'not_found' });
    if (!team.includes(req.params.mid)) return reply.status(404).send({ error: 'not on its care team', code: 'not_found' });
    if ((await openers(found.clinic, f.file_id)).filter(id => id !== req.params.mid).length === 0) return reply.status(409).send({ error: 'nobody would open it: add someone first', code: 'last' });
    await store().backbone.removeFromCare(found.clinic.id, f.file_id, req.params.mid);
    await log(found.clinic.id, found.member.id, 'care_removed', { target: req.params.mid, file: f.file_id });
    return reply.send({ ok: true, rotate: true });
  });

  // A new version of a care file's key, sealed to exactly those who open it for good and to the recovery key (by one of them, or the owner).
  app.post<{ Params: { id: string; file: string }; Body: { version?: unknown; keys?: unknown; recovery_wrapped?: unknown; link?: unknown } }>('/api/backbone/clinics/:id/files/:file/keys', { onRequest: session, config: { rateLimit: { max: 600, timeWindow: '1 hour' }, perSession: { max: 60, windowMs: HOUR } } }, async (req, reply) => {
    const found = await member(req);
    if ('error' in found) return refuse(reply, found.error);
    const f = FILE.test(req.params.file) ? await store().backbone.file(found.clinic.id, req.params.file) : null;
    if (!f || f.kind !== 'care' || !(await keyHolder(found.clinic, found.member, f))) return reply.status(404).send({ error: 'no care file you open', code: 'not_found' });
    const { version, keys, recovery_wrapped: recovery } = req.body ?? {};
    const list = keyList(keys);
    if (typeof version !== 'number' || !Number.isInteger(version) || !list || !wrappedOk(recovery)) return reply.status(400).send({ error: 'the next version, sealed to each who opens the file and to the recovery key', code: 'invalid' });
    const link = linkOf(req.body?.link, version);
    if (!link) return reply.status(400).send(LINK);
    if (found.member.role !== 'owner' && !(await mayFollow(found.clinic.id, f.file_id, link.follows, version, await store().backbone.fileKeysOf(found.clinic.id, f.file_id, found.member.id)))) return reply.status(409).send(NOT_HELD);
    // Each version is sealed again to whoever joins the file, in one body: a bound keeps that body small.
    if (version > MAX_FILE_VERSIONS) return reply.status(409).send({ error: `${MAX_FILE_VERSIONS} versions at most: copy the records into a new care file and delete this one`, code: 'versions' });
    const opening = await openers(found.clinic, f.file_id);
    if (!sameSet(list.map(k => k.member_id), opening)) return reply.status(409).send({ error: 'the key sealed to exactly those who open it', code: 'members', openers: opening });
    const set = setOf((req.body as { recovery_set?: unknown } | undefined)?.recovery_set);
    if (set === null) return reply.status(400).send({ error: 'recovery_set: a whole number from 1', code: 'invalid' });
    const rotated = await store().backbone.rotateFile(found.clinic.id, f.file_id, version, link, list, recovery, set);
    if (rotated === 'recovery_changed') return reply.status(409).send(RECOVERY_CHANGED);
    if (rotated === 'changed') return reply.status(409).send(KEY_CHANGED);
    if (rotated !== 'ok') return reply.status(409).send({ error: 'not the next version', code: 'stale' });
    await log(found.clinic.id, found.member.id, 'file_rotated', { file: f.file_id });
    return reply.send({ ok: true, key_version: version });
  });

  // ---- Deleting a file: the owner or an admin, with everything it holds ----

  // Whatever was being sent into it ends first; then its row, its records, its keys, its copies and the deposits filed into it go, and their bytes
  // after their rows, so nothing is left that a row names. The clinic's log keeps who deleted it and when.
  app.delete<{ Params: { id: string; file: string } }>('/api/backbone/clinics/:id/files/:file', { onRequest: session, config: { rateLimit: { max: 600, timeWindow: '1 hour' }, perSession: { max: 60, windowMs: HOUR } } }, async (req, reply) => {
    const found = await member(req, MANAGERS);
    if ('error' in found) return refuse(reply, found.error);
    const f = FILE.test(req.params.file) ? await store().backbone.file(found.clinic.id, req.params.file) : null;
    if (!f) return reply.status(404).send({ error: 'no such file', code: 'not_found' });
    for (const u of await store().backbone.uploadsOf(found.clinic.id)) if (u.file_id === f.file_id) await discardUpload(u, 'ended');
    const gone = await store().backbone.deleteFile(found.clinic.id, f.file_id);
    if (!gone) return reply.status(404).send({ error: 'no such file', code: 'not_found' });
    // The rows are gone and the room given back: a store that fails to remove some bytes now leaves them unnamed, said in the log, never a refusal.
    const leftover = (err: unknown) => req.log.warn({ err: (err as Error).message, clinic: found.clinic.id }, 'a deleted file’s bytes were not all removed from the store');
    for (const id of gone.records) await objects().remove(recordKey(found.clinic.id, id)).catch(leftover);
    for (const d of gone.deposits) await removeDepositBytes(d).catch(leftover);
    await log(found.clinic.id, found.member.id, 'file_deleted', { file: f.file_id });
    return reply.send({ ok: true, records: gone.records.length });
  });

  // ---- Asking to open a care file, for some hours ----

  app.post<{ Params: { id: string; file: string } }>('/api/backbone/clinics/:id/files/:file/asks', { onRequest: session, config: { rateLimit: { max: 600, timeWindow: '1 hour' }, perSession: { max: 60, windowMs: HOUR } } }, async (req, reply) => {
    const found = await member(req);
    if ('error' in found) return refuse(reply, found.error);
    const f = FILE.test(req.params.file) ? await store().backbone.file(found.clinic.id, req.params.file) : null;
    if (!f || f.kind !== 'care') return reply.status(404).send({ error: 'no such care file', code: 'not_found' });
    if (await accessTo(found.clinic, found.member, f)) return reply.status(409).send({ error: 'you open it already', code: 'open' });
    const a = await store().backbone.ask({ id: randomBytes(16).toString('base64url'), clinic_id: found.clinic.id, file_id: f.file_id, member_id: found.member.id, created_at: new Date().toISOString() });
    await log(found.clinic.id, found.member.id, 'asked', { file: f.file_id });
    return reply.send({ ask: { id: a.id, file_id: a.file_id, state: a.state, created_at: a.created_at } });
  });

  // The asks waiting on files whose key this member holds, and their own asks of the last day.
  app.get<{ Params: { id: string } }>('/api/backbone/clinics/:id/asks', { onRequest: session, config: { rateLimit: { max: 1200, timeWindow: '1 minute' }, perSession: { max: 120, windowMs: MINUTE } } }, async (req, reply) => {
    const found = await member(req);
    if ('error' in found) return refuse(reply, found.error);
    const out = (a: { id: string; file_id: string; member_id: string; state: string; until: string | null; created_at: string }) => ({ id: a.id, file_id: a.file_id, member_id: a.member_id, state: a.state, until: a.until, created_at: a.created_at });
    const { waiting, mine } = await store().backbone.asksFor(found.clinic.id, found.member.id, new Date().toISOString());
    // Only asks this member can answer: one reading a file for some hours holds its key too, and answers nothing.
    const answerable = [];
    for (const a of waiting) {
      const f = await store().backbone.file(found.clinic.id, a.file_id);
      if (f && (await accessTo(found.clinic, found.member, f)) === 'write') answerable.push(a);
    }
    return reply.send({ waiting: answerable.map(out), mine: mine.map(out) });
  });

  // Given by someone who opens the file for good: every version of its key sealed to the one who asked, readable for some hours (twelve at most).
  app.post<{ Params: { id: string; aid: string }; Body: { hours?: unknown; keys?: unknown; public_key?: unknown } }>('/api/backbone/clinics/:id/asks/:aid/give', { onRequest: session, config: { rateLimit: { max: 1200, timeWindow: '1 hour' }, perSession: { max: 120, windowMs: HOUR } } }, async (req, reply) => {
    const found = await member(req);
    if ('error' in found) return refuse(reply, found.error);
    const a = ID.test(req.params.aid) ? await store().backbone.askById(found.clinic.id, req.params.aid) : null;
    const f = a ? await store().backbone.file(found.clinic.id, a.file_id) : null;
    if (!a || !f || a.state !== 'waiting' || (await accessTo(found.clinic, found.member, f)) !== 'write') return reply.status(404).send({ error: 'no waiting ask on a file you open', code: 'not_found' });
    const hours = req.body?.hours;
    const keys = versionList(req.body?.keys, f.key_version, await store().backbone.versionsNeeded(found.clinic.id, f.file_id, f.key_version));
    if (typeof hours !== 'number' || !Number.isInteger(hours) || hours < 1 || hours > ASK_HOURS || !keys) return reply.status(400).send({ error: `hours (1 to ${ASK_HOURS}) and every version of the file’s key sealed to the one who asked` });
    const pk = req.body?.public_key;
    if (!markOk(pk)) return reply.status(400).send({ error: 'public_key: the one the file’s key was sealed to', code: 'invalid' });
    if ((await store().backbone.members(found.clinic.id)).find(m => m.id === a.member_id && m.state === 'active')?.public_key !== pk) return reply.status(409).send(KEY_CHANGED);
    const now = new Date();
    const until = new Date(now.getTime() + hours * 3_600_000).toISOString();
    const given = await store().backbone.decide(found.clinic.id, a.id, { state: 'given', by: found.member.id, until, public_key: pk, keys }, now.toISOString());
    if (given === 'changed') return reply.status(409).send(KEY_CHANGED);
    if (!given) return reply.status(404).send({ error: 'no waiting ask on a file you open', code: 'not_found' });
    await log(found.clinic.id, found.member.id, 'ask_given', { target: a.member_id, file: a.file_id });
    return reply.send({ ok: true, until });
  });

  app.post<{ Params: { id: string; aid: string } }>('/api/backbone/clinics/:id/asks/:aid/decline', { onRequest: session, config: { rateLimit: { max: 1200, timeWindow: '1 hour' }, perSession: { max: 120, windowMs: HOUR } } }, async (req, reply) => {
    const found = await member(req);
    if ('error' in found) return refuse(reply, found.error);
    const a = ID.test(req.params.aid) ? await store().backbone.askById(found.clinic.id, req.params.aid) : null;
    const f = a ? await store().backbone.file(found.clinic.id, a.file_id) : null;
    if (!a || !f || a.state !== 'waiting' || (await accessTo(found.clinic, found.member, f)) !== 'write') return reply.status(404).send({ error: 'no waiting ask on a file you open', code: 'not_found' });
    await store().backbone.decide(found.clinic.id, a.id, { state: 'declined', by: found.member.id, until: null, keys: [] }, new Date().toISOString());
    await log(found.clinic.id, found.member.id, 'ask_declined', { target: a.member_id, file: a.file_id });
    return reply.send({ ok: true });
  });

  // ---- Records ----

  /**
   * A record's sealed bytes, streamed and never held whole (a large record is gigabytes), within a slot for the person (no more reads open at once
   * than one account may have, S-58) and a budget of bytes an hour for the session (S-57), each said as a 429 an app can wait out.
   */
  const sendObject = async (req: FastifyRequest, reply: FastifyReply, o: { clinicId: string; key: string; size: number; etag: string; headers: Record<string, string>; logged: () => Promise<unknown> }) => {
    // A `Range` reads part of it (a download cut off goes on from where it stopped). What is read is never changed, so its id is its version (`If-Range`).
    const asked = rangeAsked(req.headers, o.etag);
    const span = asked ? spanOf(asked, o.size) : undefined;
    if (span === null) return rangeRefused(reply, o.size);
    const release = readSlots.take(`backbone:${req.backbone!.personId}`);
    if (!release) return reply.status(429).send({ error: 'too many reads are open at once; try again in a moment', code: 'too_many_reads' });
    let opened: Awaited<ReturnType<ReturnType<typeof objects>['stream']>>;
    try { opened = await objects().stream(o.key, span ?? undefined); } catch (err) {
      release();
      if (err instanceof RangeNotSatisfiable) return rangeRefused(reply, err.size);
      throw err;
    }
    if (!opened) { release(); return reply.status(404).send({ error: 'no such record', code: 'not_found' }); }
    // The hour's budget is taken for the bytes this read sends, as the store says them (a bucket may answer a whole object to a range it ignored).
    if (!(await readBudget.take(`backbone:${req.backbone!.tokenHash}`, bytesSent(opened), backboneReadBytesPerHour()))) {
      opened.body.destroy();
      release();
      return reply.status(429).send({ error: 'this session has read all it may this hour; try again later', code: 'read_budget' });
    }
    opened.body.once('close', release);
    opened.body.on('error', err => req.log.error({ err }, 'a backbone record could not be read to the end'));
    try {
      await o.logged();
      await countUse(req.log, req.backbone!.appId, { records_read: 1, bytes_read: bytesSent(opened) });
      await countClinicRead(req.log, o.clinicId, bytesSent(opened));
    } catch (err) {
      // Nothing is sent: the file is closed and the slot given back, or the person would hold it for good.
      opened.body.destroy();
      release();
      throw err;
    }
    for (const [k, v] of Object.entries(o.headers)) reply.header(k, v);
    return streamedHeaders(reply.type('application/octet-stream'), opened, o.etag).send(opened.body);
  };
  const sendRecord = (req: FastifyRequest, reply: FastifyReply, found: { clinic: BackboneClinic; member: BackboneMember }, r: BackboneRecord, more: Record<string, string>) =>
    sendObject(req, reply, { clinicId: found.clinic.id, key: recordKey(found.clinic.id, r.id), size: r.size, etag: `"${r.id}"`, headers: { ...more, 'X-Key-Version': String(r.key_version) }, logged: () => log(found.clinic.id, found.member.id, 'read', { file: r.file_id, record: r.id }) });

  await app.register(async scope => {
    scope.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: RECORD_BYTES }, (_req, body, done) => done(null, body));
    // A record, or with `state` the file's new current state: the same checks, the same storage, one more condition.
    const keep = async (req: FastifyRequest<{ Params: { id: string; file: string }; Body: Buffer }>, reply: FastifyReply, state?: { replaces: string | null }) => {
      const found = await member(req);
      if ('error' in found) return refuse(reply, found.error);
      const version = Number(req.headers['x-key-version']);
      if (!FILE.test(req.params.file) || !Buffer.isBuffer(req.body) || req.body.length === 0 || !Number.isInteger(version) || version < 1) {
        return reply.status(400).send({ error: 'a file id, the sealed record, and the key version it is sealed with', code: 'invalid' });
      }
      // Sent again (its answer was lost): the record the first made, not a second one.
      const again = await onlyOnce(req, reply, `backbone:${found.clinic.id}:${found.member.id}`, bodyHash(req, String(version), state ? `state:${state.replaces ?? 'none'}` : 'record', req.body));
      if (again) return reply;
      // A file the clinic has not got yet is shared (under the clinic's key); a care file takes records from those who open it for good, under the
      // latest version of its own key, and none while it is stale.
      const existing = await store().backbone.file(found.clinic.id, req.params.file);
      if (existing?.kind === 'care') {
        if ((await accessTo(found.clinic, found.member, existing)) !== 'write') return reply.status(403).send({ error: 'you do not write this care file', code: 'ask' });
        if (existing.stale) return reply.status(409).send({ error: 'make a new version of its key first', code: 'rotate' });
        if (version !== existing.key_version) return reply.status(400).send({ error: 'the latest version of the file’s key', code: 'version' });
      } else if (version > found.clinic.key_version) {
        return reply.status(400).send({ error: 'a file id, the sealed record, and the key version it is sealed with', code: 'invalid' });
      }
      const maxBytes = await roomOf(reply, req.backbone!.appId);
      if (maxBytes === null) return reply;
      const record = { id: randomBytes(16).toString('base64url'), clinic_id: found.clinic.id, file_id: req.params.file, key_version: version, size: req.body.length, created_by: found.member.id, created_at: new Date().toISOString() };
      // Room is looked at before anything is stored: in the clinic, and on the server's disk (S-56).
      if (!(await store().backbone.hasRoom(found.clinic.id, record.size, maxBytes))) return reply.status(413).send({ error: 'the clinic holds all it may', code: 'full' });
      if (!(await spaceFor(record.size))) return reply.status(507).send({ error: 'the server is short of room just now; try again later', code: 'storage_low' });
      await objects().put(recordKey(found.clinic.id, record.id), req.body);
      const kept = await store().backbone.putRecord(found.clinic.id, record, maxBytes, existing?.kind ?? 'shared', state);
      if (kept !== 'ok') {
        await objects().remove(recordKey(found.clinic.id, record.id));
        if (kept === 'changed') return reply.status(409).send({ error: 'someone saved a newer state: read it, then save yours over it', code: 'changed', state_id: (await store().backbone.stateOf(found.clinic.id, record.file_id))?.id ?? null });
        if (kept === 'gone') return reply.status(404).send({ error: 'the file was deleted', code: 'deleted' });
        if (kept === 'left') return refuse(reply, 404);
        return kept === 'full' ? reply.status(413).send({ error: 'the clinic holds all it may', code: 'full' }) : reply.status(409).send({ error: 'the file was made a care file just now: send it again', code: 'kind' });
      }
      await log(found.clinic.id, found.member.id, state ? 'state_write' : 'write', { file: record.file_id, record: record.id });
      await countUse(req.log, req.backbone!.appId, { records_written: 1, bytes_written: record.size });
      const out = { id: record.id, file_id: record.file_id, key_version: version, size: record.size, created_at: record.created_at };
      return reply.send(state ? { state: out } : { record: out });
    };
    scope.post<{ Params: { id: string; file: string }; Body: Buffer }>('/api/backbone/clinics/:id/files/:file/records', { onRequest: session, bodyLimit: RECORD_BYTES, config: { rateLimit: { max: 6000, timeWindow: '1 minute' }, perSession: { max: 600, windowMs: MINUTE } } }, (req, reply) => keep(req, reply));
    // The file's current state, replaced whole (the body is taken up to a record's size and the state's own limit answers `too_big`, since the framework's refusal has no code of ours): `X-Replaces` names the state it replaces (`none` for the first), so a write made from an older one is refused.
    scope.put<{ Params: { id: string; file: string }; Body: Buffer }>('/api/backbone/clinics/:id/files/:file/state', { onRequest: session, bodyLimit: RECORD_BYTES, config: { rateLimit: { max: 6000, timeWindow: '1 minute' }, perSession: { max: 600, windowMs: MINUTE } } }, async (req, reply) => {
      const replaces = req.headers['x-replaces'];
      if (typeof replaces !== 'string' || !(replaces === 'none' || ID.test(replaces))) return reply.status(400).send({ error: 'X-Replaces: the id of the state you read, or none', code: 'replaces' });
      if (Buffer.isBuffer(req.body) && req.body.length > stateBytes) return reply.status(413).send({ error: `a state is ${stateBytes / 1024} KB at most: keep larger things as records`, code: 'too_big' });
      return keep(req, reply, { replaces: replaces === 'none' ? null : replaces });
    });
  });

  app.get<{ Params: { id: string; file: string } }>('/api/backbone/clinics/:id/files/:file/state', { onRequest: session, config: { rateLimit: { max: 6000, timeWindow: '1 minute' }, perSession: { max: 600, windowMs: MINUTE } } }, async (req, reply) => {
    const found = await member(req);
    if ('error' in found) return refuse(reply, found.error);
    if (!FILE.test(req.params.file)) return reply.status(400).send({ error: 'a file id', code: 'invalid' });
    const f = await store().backbone.file(found.clinic.id, req.params.file);
    if (f && !(await accessTo(found.clinic, found.member, f))) return reply.status(403).send({ error: 'ask to open this care file', code: 'ask' });
    const r = f ? await store().backbone.stateOf(found.clinic.id, f.file_id) : null;
    if (!r) return reply.status(404).send({ error: 'the file has no state yet: save one with X-Replaces: none', code: 'none' });
    return sendRecord(req, reply, found, r, { 'X-State-Id': r.id });
  });

  app.get<{ Params: { id: string; file: string }; Querystring: { before?: string } }>('/api/backbone/clinics/:id/files/:file/states', { onRequest: session, config: { rateLimit: { max: 3000, timeWindow: '1 minute' }, perSession: { max: 300, windowMs: MINUTE } } }, async (req, reply) => {
    const found = await member(req);
    if ('error' in found) return refuse(reply, found.error);
    if (!FILE.test(req.params.file)) return reply.status(400).send({ error: 'a file id', code: 'invalid' });
    const f = await store().backbone.file(found.clinic.id, req.params.file);
    if (f && !(await accessTo(found.clinic, found.member, f))) return reply.status(403).send({ error: 'ask to open this care file', code: 'ask' });
    const before = beforeOf(req.query.before);
    await log(found.clinic.id, found.member.id, 'list', { file: req.params.file });
    const states = await store().backbone.states(found.clinic.id, req.params.file, before);
    return reply.send({ states: states.map(r => ({ id: r.id, key_version: r.key_version, size: r.size, created_by: r.created_by, created_by_role: r.created_by_role, created_at: r.created_at })), next: nextOf(states.map(r => ({ id: r.id, at: r.created_at })), LIST_PAGE) });
  });

  app.get<{ Params: { id: string }; Querystring: { after?: string } }>('/api/backbone/clinics/:id/files', { onRequest: session, config: { rateLimit: { max: 1200, timeWindow: '1 minute' }, perSession: { max: 120, windowMs: MINUTE } } }, async (req, reply) => {
    const found = await member(req);
    if ('error' in found) return refuse(reply, found.error);
    const after = typeof req.query.after === 'string' && FILE.test(req.query.after) ? req.query.after : null;
    await log(found.clinic.id, found.member.id, 'list');
    const allCare = managersOpen(found.clinic) && MANAGERS.includes(found.member.role);
    return reply.send({ files: await store().backbone.files(found.clinic.id, { memberId: found.member.id, allCare, now: new Date().toISOString() }, 200, after) });
  });

  app.get<{ Params: { id: string; file: string }; Querystring: { before?: string } }>('/api/backbone/clinics/:id/files/:file/records', { onRequest: session, config: { rateLimit: { max: 3000, timeWindow: '1 minute' }, perSession: { max: 300, windowMs: MINUTE } } }, async (req, reply) => {
    const found = await member(req);
    if ('error' in found) return refuse(reply, found.error);
    if (!FILE.test(req.params.file)) return reply.status(400).send({ error: 'a file id', code: 'invalid' });
    const f = await store().backbone.file(found.clinic.id, req.params.file);
    if (f && !(await accessTo(found.clinic, found.member, f))) return reply.status(403).send({ error: 'ask to open this care file', code: 'ask' });
    const before = beforeOf(req.query.before);
    await log(found.clinic.id, found.member.id, 'list', { file: req.params.file });
    const records = await store().backbone.records(found.clinic.id, req.params.file, before);
    return reply.send({ records: records.map(r => ({ id: r.id, key_version: r.key_version, size: r.size, created_by: r.created_by, created_by_role: r.created_by_role, created_at: r.created_at })), next: nextOf(records.map(r => ({ id: r.id, at: r.created_at })), LIST_PAGE) });
  });

  app.get<{ Params: { id: string; rid: string } }>('/api/backbone/clinics/:id/records/:rid', { onRequest: session, config: { rateLimit: { max: 6000, timeWindow: '1 minute' }, perSession: { max: 600, windowMs: MINUTE } } }, async (req, reply) => {
    const found = await member(req);
    if ('error' in found) return refuse(reply, found.error);
    const r = ID.test(req.params.rid) ? await store().backbone.record(found.clinic.id, req.params.rid) : null;
    const f = r ? await store().backbone.file(found.clinic.id, r.file_id) : null;
    if (r && f && !(await accessTo(found.clinic, found.member, f))) return reply.status(403).send({ error: 'ask to open this care file', code: 'ask' });
    if (!r) return reply.status(404).send({ error: 'no such record', code: 'not_found' });
    return sendRecord(req, reply, found, r, {});
  });

  // ---- Large records: sent in pieces, resumably, straight to a bucket or to Spine on a disk (docs/clinic-backbone.md, "Large records") ----

  /** Whether this member may write the file a record goes to now: the same rules as a record's (`keep`), said the same way. */
  const mayWrite = async (clinic: BackboneClinic, me: BackboneMember, fileId: string, version: number): Promise<{ status: 400 | 403 | 409; body: { error: string; code: string } } | null> => {
    const existing = await store().backbone.file(clinic.id, fileId);
    if (existing?.kind === 'care') {
      if ((await accessTo(clinic, me, existing)) !== 'write') return { status: 403, body: { error: 'you do not write this care file', code: 'ask' } };
      if (existing.stale) return { status: 409, body: { error: 'make a new version of its key first', code: 'rotate' } };
      if (version !== existing.key_version) return { status: 400, body: { error: 'the latest version of the file’s key', code: 'version' } };
    } else if (version > clinic.key_version) {
      return { status: 400, body: { error: 'the key version the record is sealed with', code: 'version' } };
    }
    return null;
  };
  /** How many bytes of an upload the store holds; null when the store no longer has it (a bucket's session that ended). */
  const receivedOf = (u: BackboneUpload): Promise<number | null> => receivedOfUpload(recordKey(u.clinic_id, u.record_id), u);
  /** The member's own upload in this clinic, still in its time. */
  const ownUpload = async (req: FastifyRequest<{ Params: { id: string; uid: string } }>, found: { clinic: BackboneClinic; member: BackboneMember }) => {
    const u = ID.test(req.params.uid) ? await store().backbone.upload(req.params.uid) : null;
    return u && u.clinic_id === found.clinic.id && u.member_id === found.member.id && u.expires_at > new Date().toISOString() ? u : null;
  };
  /**
   * Whoever started the upload may still send it: still a member of the clinic, the app still open.
   * The token proves the upload, not the person: a member removed, or out until the clinic lets them back in, sends nothing more.
   */
  const stillSending = async (u: BackboneUpload): Promise<boolean> => {
    const m = (await store().backbone.members(u.clinic_id)).find(x => x.id === u.member_id && x.state === 'active');
    const found = m ? await store().backbone.memberOf(m.person_id, u.clinic_id) : null;
    if (!m || !found) return false;
    const state = (await store().apps.byId(found.clinic.app_id))?.state;
    return state === 'open' || state === 'review';
  };

  app.post<{ Params: { id: string; file: string }; Body: { size?: unknown; key_version?: unknown } }>('/api/backbone/clinics/:id/files/:file/uploads', { onRequest: session, config: { rateLimit: { max: 1200, timeWindow: '1 minute' }, perSession: { max: 120, windowMs: MINUTE } } }, async (req, reply) => {
    const found = await member(req);
    if ('error' in found) return refuse(reply, found.error);
    const size = Number(req.body?.size), version = Number(req.body?.key_version);
    if (!FILE.test(req.params.file) || !Number.isSafeInteger(size) || size < 1 || !Number.isInteger(version) || version < 1) {
      return reply.status(400).send({ error: 'a file id, and in the body the record’s size in bytes and the key version it is sealed with', code: 'invalid' });
    }
    // Sent again (its answer was lost): the same upload, with a new token for a disk's pieces, since a token is kept only as its hash.
    const again = await onlyOnce(req, reply, `backbone:${found.clinic.id}:${found.member.id}`, bodyHash(req, String(size), String(version)), async kept => {
      const earlier = await store().backbone.upload(String((JSON.parse(kept) as { upload_id?: unknown }).upload_id ?? ''));
      const received = earlier && earlier.member_id === found.member.id && earlier.expires_at > new Date().toISOString() ? await receivedOf(earlier) : null;
      if (!earlier || received === null) { reply.status(404).send({ error: 'the upload this request started has ended: start another', code: 'not_found' }); return; }
      let more: { url: string; headers: Record<string, string> };
      if (earlier.session) more = { url: earlier.session, headers: {} };
      else {
        const token = randomBytes(32).toString('base64url');
        await store().backbone.setUploadToken(earlier.id, hashOf(token));
        more = { url: publicUrl(`/api/backbone/uploads/${earlier.id}`), headers: { 'X-Upload-Token': token } };
      }
      reply.send({ upload: { ...uploadOut(earlier, received), ...more, piece_multiple: PIECE_UNIT } });
    });
    if (again) return reply;
    const refused = await mayWrite(found.clinic, found.member, req.params.file, version);
    if (refused) return reply.status(refused.status).send(refused.body);
    const maxBytes = await roomOf(reply, req.backbone!.appId);
    if (maxBytes === null) return reply;
    const resumable = objects().resumable;
    if (resumable.kind === 'pieces' && !(await spaceFor(size))) return reply.status(507).send({ error: 'the server is short of room just now; try again later', code: 'storage_low' });
    const now = new Date();
    const u: BackboneUpload = {
      id: randomBytes(16).toString('base64url'), clinic_id: found.clinic.id, file_id: req.params.file, member_id: found.member.id, record_id: randomBytes(16).toString('base64url'),
      key_version: version, size, session: null, token_hash: null, created_at: now.toISOString(), expires_at: new Date(now.getTime() + UPLOAD_MS).toISOString(),
    };
    let headers: Record<string, string> = {};
    if (resumable.kind === 'pieces') {
      // Spine takes the pieces itself: the token goes in a header, never in the address, so no log line holds it.
      const token = randomBytes(32).toString('base64url');
      u.token_hash = hashOf(token);
      headers = { 'X-Upload-Token': token };
    }
    // Room for it beside what is kept and on its way, taken in one statement, before a bucket's session exists to be left behind.
    if (!(await store().backbone.startUpload(u, maxBytes))) return reply.status(413).send({ error: 'the clinic holds all it may', code: 'full' });
    let url: string;
    if (resumable.kind === 'direct') {
      const origin = typeof req.headers.origin === 'string' && /^https?:\/\/[^/\s]+$/.test(req.headers.origin) ? req.headers.origin : null;
      try {
        url = await resumable.start(recordKey(u.clinic_id, u.record_id), size, origin);
      } catch (err) {
        await store().backbone.endUpload(u.id);
        throw err;
      }
      // The bucket's session address is its capability, kept to ask how far it got and to end it (SECURITY.md M-62).
      await store().backbone.setUploadSession(u.id, url);
    } else {
      url = publicUrl(`/api/backbone/uploads/${u.id}`);
    }
    await log(found.clinic.id, found.member.id, 'upload_started', { file: u.file_id, record: u.record_id });
    // What a retry gets back is made again from the upload's row: its token is not kept, nor its bucket's address twice.
    if (req.idempotency) req.idempotency.keep = JSON.stringify({ upload_id: u.id });
    return reply.send({ upload: { ...uploadOut(u, 0), url, headers, piece_multiple: PIECE_UNIT } });
  });

  app.get<{ Params: { id: string; uid: string } }>('/api/backbone/clinics/:id/uploads/:uid', { onRequest: session, config: { rateLimit: { max: 6000, timeWindow: '1 minute' }, perSession: { max: 600, windowMs: MINUTE } } }, async (req, reply) => {
    const found = await member(req);
    if ('error' in found) return refuse(reply, found.error);
    const u = await ownUpload(req, found);
    const received = u ? await receivedOf(u) : null;
    if (!u || received === null) return reply.status(404).send({ error: 'no such upload of yours, or its time has passed', code: 'not_found' });
    return reply.send({ upload: uploadOut(u, received) });
  });

  app.post<{ Params: { id: string; uid: string } }>('/api/backbone/clinics/:id/uploads/:uid/finish', { onRequest: session, config: { rateLimit: { max: 1200, timeWindow: '1 minute' }, perSession: { max: 120, windowMs: MINUTE } } }, async (req, reply) => {
    const found = await member(req);
    if ('error' in found) return refuse(reply, found.error);
    const seen = await ownUpload(req, found);
    const received = seen ? await receivedOf(seen) : null;
    if (!seen || received === null) return reply.status(404).send({ error: 'no such upload of yours, or its time has passed', code: 'not_found' });
    if (received < seen.size) return reply.status(409).send({ error: 'not every byte has come: send the rest, then finish', code: 'incomplete', received, size: seen.size });
    // Who may write the file is asked again: it may have changed while the pieces came. A key moved on makes the upload useless: it is ended.
    const refused = await mayWrite(found.clinic, found.member, seen.file_id, seen.key_version);
    if (refused) {
      if (refused.body.code === 'version' || refused.body.code === 'rotate') await discardUpload(seen, 'ended');
      return reply.status(refused.status).send(refused.body);
    }
    // Taken once: of two finishes at the same moment, only one has it.
    const u = await store().backbone.claimUpload(found.clinic.id, seen.id, found.member.id, new Date().toISOString());
    if (!u) return reply.status(404).send({ error: 'no such upload of yours, or its time has passed', code: 'not_found' });
    const key = recordKey(u.clinic_id, u.record_id);
    const resumable = objects().resumable;
    // What the store holds is what was declared, or nothing is filed: the size the clinic is charged for is the size kept. A bucket may take more
    // bytes than its session was told; this is where that is refused.
    const holds = resumable.kind === 'pieces' ? await resumable.received(key) : await objects().size(key);
    if (holds !== u.size) {
      await abandonUpload(u);
      await log(found.clinic.id, found.member.id, 'upload_ended', { file: u.file_id, record: u.record_id });
      return reply.status(409).send({ error: 'the store does not hold the size that was declared; start again', code: 'size' });
    }
    const existing = await store().backbone.file(found.clinic.id, u.file_id);
    const record = { id: u.record_id, clinic_id: u.clinic_id, file_id: u.file_id, key_version: u.key_version, size: u.size, created_by: found.member.id, created_at: new Date().toISOString() };
    // The row first, then the bytes in its place: no object without a row. Whatever stops it gives the room back and removes what came.
    let kept: Awaited<ReturnType<ReturnType<typeof store>['backbone']['putRecord']>>;
    try {
      kept = await store().backbone.putRecord(found.clinic.id, record, await roomLeft(found.clinic.app_id), existing?.kind ?? 'shared', undefined, true);
    } catch (err) {
      await abandonUpload(u);
      throw err;
    }
    if (kept !== 'ok') {
      await abandonUpload(u);
      if (kept === 'gone') return reply.status(404).send({ error: 'the file was deleted', code: 'deleted' });
      if (kept === 'left') return refuse(reply, 404);
      return kept === 'full' ? reply.status(413).send({ error: 'the clinic holds all it may', code: 'full' }) : reply.status(409).send({ error: 'the file was made a care file just now: send it again', code: 'kind' });
    }
    if (resumable.kind === 'pieces') {
      try {
        await resumable.complete(key);
      } catch (err) {
        await store().backbone.dropRecord(found.clinic.id, record.id);
        await resumable.cancel(key);
        throw err;
      }
    }
    // The file deleted while the bytes were put in place: they go with the record, rather than stay with no row.
    if (!(await store().backbone.file(found.clinic.id, record.file_id))) {
      await store().backbone.dropRecord(found.clinic.id, record.id);
      await objects().remove(key);
      return reply.status(404).send({ error: 'the file was deleted', code: 'deleted' });
    }
    await log(found.clinic.id, found.member.id, 'write', { file: record.file_id, record: record.id });
    await countUse(req.log, req.backbone!.appId, { records_written: 1, bytes_written: record.size });
    return reply.send({ record: { id: record.id, file_id: record.file_id, key_version: record.key_version, size: record.size, created_at: record.created_at } });
  });

  app.delete<{ Params: { id: string; uid: string } }>('/api/backbone/clinics/:id/uploads/:uid', { onRequest: session, config: { rateLimit: { max: 1200, timeWindow: '1 minute' }, perSession: { max: 120, windowMs: MINUTE } } }, async (req, reply) => {
    const found = await member(req);
    if ('error' in found) return refuse(reply, found.error);
    const u = await ownUpload(req, found);
    if (!u || !(await discardUpload(u, 'cancelled'))) return reply.status(404).send({ error: 'no such upload of yours, or its time has passed', code: 'not_found' });
    return reply.send({ ok: true });
  });

  // The pieces, on a store that is a disk: the same requests a bucket's session takes, with the upload's token in `X-Upload-Token` (`uploads/pieces.ts`).
  await registerPieceRoute<BackboneUpload>(app, {
    path: '/api/backbone/uploads/:uid', name: 'backbone',
    find: uid => store().backbone.upload(uid),
    stillSending,
    discard: u => discardUpload(u, 'ended'),
    keyOf: u => recordKey(u.clinic_id, u.record_id),
  });

  // ---- Deposits: files a patient sends to the clinic's drop box, which a person of the clinic accepts or rejects (docs/clinic-backbone.md, "Deposits from patients") ----
  await depositRoutes(app, { store, roomOf, roomLeft, limits: { ...backboneDepositLimits(), ...opts.deposits }, member, refuse, log, accessTo, mayWrite, sendObject, session });

  // ---- A patient's copy of a care file, read by its id alone (docs/clinic-backbone.md, step 10) ----
  await copyRoutes(app, { maxBytes: stateBytes, roomOf, session, member, refuse, log, accessTo });

  // ---- The log: who opened or wrote what, for the clinic's owner and admins ----

  app.get<{ Params: { id: string }; Querystring: { before?: string } }>('/api/backbone/clinics/:id/log', { onRequest: session }, async (req, reply) => {
    const found = await member(req, ['owner', 'admin']);
    if ('error' in found) return refuse(reply, found.error);
    const before = beforeOf(req.query.before);
    const entries = await store().backbone.logOf(found.clinic.id, before, LOG_PAGE);
    return reply.send({ log: entries.map(e => ({ member_id: e.member_id, action: e.action, target_id: e.target_id, role_before: e.role_before ?? null, role_after: e.role_after ?? null, file_id: e.file_id, record_id: e.record_id, at: e.at })), next: nextOf(entries, LOG_PAGE) });
  });
}
