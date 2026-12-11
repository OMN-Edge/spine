import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { randomBytes, randomUUID } from 'node:crypto';
import { getAccountsStore } from 'spine-core/store/index.js';
import type { BackboneAccess, BackboneClinic, BackboneFile, BackboneMember, BackboneRole } from 'spine-core/store/types.js';
import { hashOf, signerFrom } from '../apps/tokens.js';
import { objects } from '../objects/index.js';
import { recordKey } from '../backbone/erase.js';
import { spaceFor } from '../disk-space.js';
import { countUse } from '../apps/usage.js';

/**
 * The clinic backbone (docs/clinic-backbone.md, SECURITY.md **M-62**): a clinic's app keeps the clinic's own records here, sealed on the staff's
 * devices with the clinic's key, which Spine never holds. A person of the clinic signs in to the app with Spine (scope `clinic`); the app exchanges
 * the access token for a session of twelve hours, and calls these routes with it. The server keeps who is in which clinic and with what role, each
 * member's public key, the clinic's key sealed to each of them and to the clinic's recovery key, the sealed records with their sizes and times, and a
 * log of who opened or wrote what, which the clinic's owner and admins read. Every route checks the session, that its app is still open, and that
 * the person is an active member of the clinic with the role the step needs.
 */
const ID = /^[A-Za-z0-9_-]{16,64}$/;
const FILE = /^[A-Za-z0-9_-]{1,64}$/;
const B64 = /^[A-Za-z0-9_-]+$/;
const KEY = /^[A-Za-z0-9_-]{43}$/;
const WRAPPED = 200;
const SESSION_MS = 12 * 3_600_000;
const INVITE_MS = 7 * 86_400_000;
const RECORD_BYTES = 20 * 1024 * 1024;
const STATE_BYTES = 256 * 1024;
const ROLES: BackboneRole[] = ['admin', 'doctor', 'desk'];
const MANAGERS: BackboneRole[] = ['owner', 'admin'];
/** Who can be on a care team: anyone but the front desk, which asks to open a care file for some hours. */
const CARERS: BackboneRole[] = ['owner', 'admin', 'doctor'];
const ACCESS: BackboneAccess[] = ['everyone', 'care_team_and_admins', 'care_team'];
const ASK_HOURS = 12;
const MAX_FILE_VERSIONS = 200;

const wrappedOk = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= WRAPPED && B64.test(v);
const openToApps = (reply: FastifyReply) => reply.header('Access-Control-Allow-Origin', '*').header('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Key-Version, X-Replaces').header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS').header('Access-Control-Expose-Headers', 'X-Key-Version, X-State-Id').header('Cache-Control', 'no-store');
const clinicOut = (c: BackboneClinic) => ({ id: c.id, name: c.name, key_version: c.key_version, access: c.access, bytes: c.bytes, created_at: c.created_at });
const memberOut = (m: BackboneMember) => ({ id: m.id, role: m.role, public_key: m.public_key, state: m.state, created_at: m.created_at, removed_at: m.removed_at });

/** The clinic's bytes: `SPINE_BACKBONE_CLINIC_MB` megabytes (1 GB unless set). */
export const clinicBytes = (env: NodeJS.ProcessEnv = process.env): number => {
  const mb = Number(env.SPINE_BACKBONE_CLINIC_MB ?? 1024);
  return (Number.isFinite(mb) && mb > 0 ? Math.floor(mb) : 1024) * 1024 * 1024;
};

declare module 'fastify' {
  interface FastifyRequest { backbone?: { userId: string; appId: string } }
}

export interface BackboneRouteOptions {
  /** The secret "Sign in with Spine" signs with (`routes/apps.ts`): the access tokens a session is made from are checked with it. */
  secret: string;
  maxClinicBytes?: number;
}

export async function backboneRoutes(app: FastifyInstance, opts: BackboneRouteOptions) {
  const store = () => getAccountsStore();
  const signer = signerFrom(opts.secret);
  const maxBytes = opts.maxClinicBytes ?? clinicBytes();

  app.addHook('onRequest', async (req, reply) => { if (req.url.startsWith('/api/backbone/')) openToApps(reply); });
  app.options('/api/backbone/*', async (_req, reply) => reply.status(204).send());

  /** The session the request carries, for an app that is still open; 401 otherwise. */
  const session = async (req: FastifyRequest, reply: FastifyReply) => {
    const m = typeof req.headers.authorization === 'string' ? /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization) : null;
    const s = m ? await store().backbone.session(hashOf(m[1]), new Date().toISOString()) : null;
    // The session lasts only while what the person allowed does (they can end it under Account), and while the app is open: one waiting for a
    // person after a change keeps its clinics, so they are not cut off by an edit; one closed or deleted is not.
    const grant = s ? await store().apps.grantOf(s.user_id, s.app_id) : null;
    const state = s ? (await store().apps.byId(s.app_id))?.state : undefined;
    if (!s || !grant || grant.id !== s.grant_id || grant.state !== 'open' || !grant.scopes.includes('clinic') || (state !== 'open' && state !== 'review')) return reply.status(401).send({ error: 'sign in again', code: 'session' });
    req.backbone = { userId: s.user_id, appId: s.app_id };
  };
  /** The person's membership of the clinic named in the address, with one of the roles a step needs; 404 for a clinic they are not in. */
  const member = async (req: FastifyRequest<{ Params: { id: string } }>, roles: BackboneRole[] = ['owner', 'admin', 'doctor', 'desk']) => {
    const found = ID.test(req.params.id) ? await store().backbone.memberOf(req.backbone!.userId, req.params.id) : null;
    if (!found || found.clinic.app_id !== req.backbone!.appId) return { error: 404 as const };
    if (!roles.includes(found.member.role)) return { error: 403 as const };
    return found;
  };
  const log = (clinicId: string, memberId: string, action: string, more: { target?: string; file?: string; record?: string } = {}) =>
    store().backbone.log({ id: randomUUID(), clinic_id: clinicId, member_id: memberId, action, target_id: more.target ?? null, file_id: more.file ?? null, record_id: more.record ?? null, at: new Date().toISOString() });
  const refuse = (reply: FastifyReply, status: 403 | 404) => reply.status(status).send({ error: status === 404 ? 'no such clinic' : 'your role does not allow this' });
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
  const keyList = (v: unknown): Array<{ member_id: string; wrapped: string }> | null =>
    Array.isArray(v) && v.length <= 500 && v.every(w => w && typeof w.member_id === 'string' && wrappedOk(w.wrapped)) && new Set(v.map(w => w.member_id)).size === v.length ? v : null;
  /** Every version of a care file's key, once each, sealed to one person. */
  const versionList = (v: unknown, latest: number): Array<{ version: number; wrapped: string }> | null =>
    Array.isArray(v) && v.length === latest && v.every(w => w && Number.isInteger(w.version) && w.version >= 1 && w.version <= latest && wrappedOk(w.wrapped)) && new Set(v.map(w => w.version)).size === latest ? v : null;
  const sameSet = (a: string[], b: string[]) => a.length === b.length && [...a].sort().join() === [...b].sort().join();

  // ---- A session, from a "Sign in with Spine" access token with the clinic scope ----

  app.post<{ Body: { access_token?: unknown } }>('/api/backbone/sessions', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req, reply) => {
    const token = req.body?.access_token;
    const claims = typeof token === 'string' ? signer.verify(token, 'at+jwt') : null;
    const grant = claims && typeof claims.gid === 'string' ? await store().apps.grantById(claims.gid) : null;
    const a = grant ? await store().apps.byId(grant.app_id) : null;
    if (!grant || grant.state !== 'open' || grant.app_id !== claims?.client_id || a?.state !== 'open' || !grant.scopes.includes('clinic')) return reply.status(401).send({ error: 'an access token of an open app, with the clinic scope', code: 'token' });
    const value = randomBytes(32).toString('base64url');
    const now = new Date();
    await store().backbone.putSession(grant.user_id, { token_hash: hashOf(value), app_id: a.id, grant_id: grant.id, expires_at: new Date(now.getTime() + SESSION_MS).toISOString(), created_at: now.toISOString() });
    return reply.send({ session: value, expires_at: new Date(now.getTime() + SESSION_MS).toISOString() });
  });

  // ---- Clinics ----

  app.get('/api/backbone/clinics', { preHandler: session }, async (req, reply) => {
    const mine = (await store().backbone.clinicsOf(req.backbone!.userId)).filter(x => x.clinic.app_id === req.backbone!.appId);
    return reply.send({ clinics: mine.map(x => ({ ...clinicOut(x.clinic), me: memberOut(x.member) })) });
  });

  // A new clinic: the person's device made the clinic's key, sealed it to its own new key pair and to the public half of the key pair a recovery key
  // it showed once makes.
  app.post<{ Body: { name?: unknown; public_key?: unknown; wrapped?: unknown; recovery_key?: unknown; recovery_wrapped?: unknown; access?: unknown } }>('/api/backbone/clinics', { preHandler: session, config: { rateLimit: { max: 10, timeWindow: '1 hour' } } }, async (req, reply) => {
    const { name, public_key: pk, wrapped, recovery_key: recoveryKey, recovery_wrapped: recovery, access: chosen } = req.body ?? {};
    const access = chosen === undefined ? 'care_team_and_admins' : ACCESS.find(a => a === chosen);
    if (!access) return reply.status(400).send({ error: `access: one of ${ACCESS.join(', ')}` });
    const n = typeof name === 'string' && name.trim().length > 0 && name.length <= 120 && !/[\u0000-\u001f]/.test(name) ? name.trim() : null;
    if (!n || typeof pk !== 'string' || !KEY.test(pk) || !wrappedOk(wrapped) || typeof recoveryKey !== 'string' || !KEY.test(recoveryKey) || !wrappedOk(recovery)) return reply.status(400).send({ error: 'a name, your public key, the clinic’s key sealed to it, the recovery key’s public half and the clinic’s key sealed to it' });
    if ((await store().backbone.clinicsOf(req.backbone!.userId)).filter(x => x.member.role === 'owner').length >= 5) return reply.status(409).send({ error: 'five clinics at most', code: 'too_many' });
    const id = randomBytes(16).toString('base64url');
    const memberId = randomBytes(16).toString('base64url');
    await store().backbone.createClinic(req.backbone!.userId, { id, app_id: req.backbone!.appId, name: n, recovery_key: recoveryKey, access, recovery_wrapped: recovery, member: { id: memberId, public_key: pk, wrapped } }, new Date().toISOString());
    await log(id, memberId, 'created');
    return reply.send({ clinic: { id, name: n, key_version: 1, access }, member: { id: memberId, role: 'owner' } });
  });

  app.get<{ Params: { id: string } }>('/api/backbone/clinics/:id', { preHandler: session }, async (req, reply) => {
    const found = await member(req);
    if ('error' in found) return refuse(reply, found.error);
    const s = store();
    // Every member sees who else is in the clinic, with their public keys: a care file's key is sealed to its care team by whoever makes it, the
    // front desk included.
    return reply.send({
      clinic: clinicOut(found.clinic), me: memberOut(found.member), keys: await s.backbone.keysOf(found.member.id),
      members: (await s.backbone.members(found.clinic.id)).filter(m => m.state === 'active' || MANAGERS.includes(found.member.role)).map(memberOut),
      // Each version sealed to the recovery key, for the owner's new device: it opens them with the printed key, and nobody else can.
      ...(found.member.role === 'owner' ? { recovery: await s.backbone.recoveryOf(found.clinic.id) } : {}),
    });
  });

  // ---- People ----

  app.post<{ Params: { id: string }; Body: { role?: unknown } }>('/api/backbone/clinics/:id/invites', { preHandler: session, config: { rateLimit: { max: 30, timeWindow: '1 hour' } } }, async (req, reply) => {
    const found = await member(req, ['owner', 'admin']);
    if ('error' in found) return refuse(reply, found.error);
    const role = req.body?.role as BackboneRole;
    if (!ROLES.includes(role) || (role === 'admin' && found.member.role !== 'owner')) return reply.status(400).send({ error: 'doctor or desk, or admin (by the owner)' });
    const code = randomBytes(18).toString('base64url');
    const now = new Date();
    await store().backbone.invite(found.clinic.id, { code_hash: hashOf(code), role, created_by: found.member.id, expires_at: new Date(now.getTime() + INVITE_MS).toISOString(), created_at: now.toISOString() });
    await log(found.clinic.id, found.member.id, 'invited', { target: role });
    return reply.send({ code, expires_at: new Date(now.getTime() + INVITE_MS).toISOString() });
  });

  app.post<{ Body: { code?: unknown; public_key?: unknown } }>('/api/backbone/invites/accept', { preHandler: session, config: { rateLimit: { max: 20, timeWindow: '1 hour' } } }, async (req, reply) => {
    const { code, public_key: pk } = req.body ?? {};
    if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{24}$/.test(code) || typeof pk !== 'string' || !KEY.test(pk)) return reply.status(400).send({ error: 'the invitation’s code and your public key' });
    const now = new Date().toISOString();
    // An invitation of a clinic set up through another app is not this app's to accept: refused before it is spent.
    const invited = await store().backbone.invitedTo(hashOf(code), now);
    if (!invited || invited.app_id !== req.backbone!.appId) return reply.status(404).send({ error: 'no such invitation, or it ended' });
    const m = await store().backbone.accept(req.backbone!.userId, hashOf(code), { id: randomBytes(16).toString('base64url'), public_key: pk }, now);
    const found = m ? await store().backbone.memberOf(req.backbone!.userId, m.clinic_id) : null;
    if (!m || !found) return reply.status(404).send({ error: 'no such invitation, or it ended, or you are in this clinic already' });
    await log(m.clinic_id, m.id, 'joined');
    return reply.send({ clinic: clinicOut(found.clinic), me: memberOut(m) });
  });

  // An owner's or admin's device seals the clinic's key to a member who joined.
  app.put<{ Params: { id: string; mid: string }; Body: { version?: unknown; wrapped?: unknown } }>('/api/backbone/clinics/:id/members/:mid/keys', { preHandler: session }, async (req, reply) => {
    const found = await member(req, ['owner', 'admin']);
    if ('error' in found) return refuse(reply, found.error);
    const { version, wrapped } = req.body ?? {};
    if (typeof version !== 'number' || !Number.isInteger(version) || version < 1 || !wrappedOk(wrapped)) return reply.status(400).send({ error: 'a version and the key sealed to the member' });
    // An admin seals keys to doctors and the desk; the owner to anyone. Nothing already sealed is replaced (the store keeps the first).
    const target = (await store().backbone.members(found.clinic.id)).find(m => m.id === req.params.mid && m.state === 'active');
    if (!target || (found.member.role === 'admin' && MANAGERS.includes(target.role))) return reply.status(404).send({ error: 'no such member you may give a key to' });
    if (!(await store().backbone.giveKey(found.clinic.id, target.id, version, wrapped))) return reply.status(409).send({ error: 'that member has this version already, or there is no such version', code: 'has_key' });
    await log(found.clinic.id, found.member.id, 'key_given', { target: target.id });
    return reply.send({ ok: true });
  });

  app.delete<{ Params: { id: string; mid: string } }>('/api/backbone/clinics/:id/members/:mid', { preHandler: session }, async (req, reply) => {
    const found = await member(req, ['owner', 'admin']);
    if ('error' in found) return refuse(reply, found.error);
    const target = (await store().backbone.members(found.clinic.id)).find(m => m.id === req.params.mid && m.state === 'active');
    // An admin removes doctors and the desk; the owner removes anyone but themselves.
    if (!target || target.role === 'owner' || (found.member.role === 'admin' && MANAGERS.includes(target.role))) return reply.status(404).send({ error: 'no such member you may remove' });
    if (!(await store().backbone.remove(found.clinic.id, target.id, new Date().toISOString()))) return reply.status(404).send({ error: 'no such member you may remove' });
    await log(found.clinic.id, found.member.id, 'removed', { target: target.id });
    return reply.send({ ok: true, rotate: true });
  });

  // A new version of the clinic's key, after someone was removed: sealed to every active member and to the recovery key.
  app.post<{ Params: { id: string }; Body: { version?: unknown; wrapped?: unknown; recovery_wrapped?: unknown } }>('/api/backbone/clinics/:id/keys', { preHandler: session }, async (req, reply) => {
    const found = await member(req, ['owner', 'admin']);
    if ('error' in found) return refuse(reply, found.error);
    const { version, wrapped, recovery_wrapped: recovery } = req.body ?? {};
    const list = Array.isArray(wrapped) && wrapped.length <= 500 && wrapped.every(w => w && typeof w.member_id === 'string' && wrappedOk(w.wrapped)) ? wrapped as Array<{ member_id: string; wrapped: string }> : null;
    if (typeof version !== 'number' || !Number.isInteger(version) || !list || !wrappedOk(recovery)) return reply.status(400).send({ error: 'the next version, the key sealed to every active member, and to the recovery key’s public half' });
    const done = await store().backbone.rotate(found.clinic.id, version, list, recovery, new Date().toISOString());
    if (done !== 'ok') return reply.status(409).send({ error: done === 'stale' ? 'not the next version' : 'not every active member, or someone else', code: done });
    await log(found.clinic.id, found.member.id, 'rotated');
    return reply.send({ ok: true, key_version: version });
  });

  // The owner on a new device, after every other was lost: the recovery key opened the clinic's keys there, sealed now to a new key pair.
  app.put<{ Params: { id: string }; Body: { public_key?: unknown; wrapped?: unknown } }>('/api/backbone/clinics/:id/me/key', { preHandler: session, config: { rateLimit: { max: 5, timeWindow: '1 hour' } } }, async (req, reply) => {
    const found = await member(req, ['owner']);
    if ('error' in found) return refuse(reply, found.error);
    const { public_key: pk, wrapped } = req.body ?? {};
    const list = Array.isArray(wrapped) && wrapped.length >= 1 && wrapped.length <= found.clinic.key_version && wrapped.every(w => w && Number.isInteger(w.version) && w.version >= 1 && w.version <= found.clinic.key_version && wrappedOk(w.wrapped)) ? wrapped as Array<{ version: number; wrapped: string }> : null;
    if (typeof pk !== 'string' || !KEY.test(pk) || !list) return reply.status(400).send({ error: 'your new public key and the clinic’s keys sealed to it' });
    await store().backbone.replaceOwnKey(req.backbone!.userId, found.clinic.id, pk, list);
    await log(found.clinic.id, found.member.id, 'recovered');
    return reply.send({ ok: true });
  });

  // ---- Who opens a patient's care file: the owner's choice ----

  app.put<{ Params: { id: string }; Body: { access?: unknown } }>('/api/backbone/clinics/:id/access', { preHandler: session, config: { rateLimit: { max: 10, timeWindow: '1 hour' } } }, async (req, reply) => {
    const found = await member(req, ['owner']);
    if ('error' in found) return refuse(reply, found.error);
    const access = ACCESS.find(a => a === req.body?.access);
    if (!access) return reply.status(400).send({ error: `one of ${ACCESS.join(', ')}` });
    if ((await store().backbone.setAccess(found.clinic.id, access, new Date().toISOString())) !== 'ok') return reply.status(409).send({ error: 'the clinic has care files: each keeps a care team', code: 'care_files' });
    await log(found.clinic.id, found.member.id, 'access_changed', { target: access });
    return reply.send({ ok: true, access });
  });

  // ---- Care files: a patient's file with a key of its own, sealed to its care team ----

  // Any member makes one (the front desk too, for a new patient): the device made its key and sealed it to everyone who opens it and to the recovery
  // key, and need not be one of them.
  app.post<{ Params: { id: string }; Body: { care_team?: unknown; keys?: unknown; recovery_wrapped?: unknown } }>('/api/backbone/clinics/:id/files', { preHandler: session, config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req, reply) => {
    const found = await member(req);
    if ('error' in found) return refuse(reply, found.error);
    if (found.clinic.access === 'everyone') return reply.status(409).send({ error: 'this clinic opens every file to everyone: write to a shared file', code: 'everyone' });
    const { care_team: team, keys, recovery_wrapped: recovery } = req.body ?? {};
    const list = keyList(keys);
    const care = Array.isArray(team) && team.length <= 50 && team.every(t => typeof t === 'string') && new Set(team).size === team.length ? team as string[] : null;
    if (!care || !list || !wrappedOk(recovery)) return reply.status(400).send({ error: 'its care team, its key sealed to each who opens it, and to the recovery key' });
    const active = (await store().backbone.members(found.clinic.id)).filter(m => m.state === 'active');
    if (!care.every(id => active.some(m => m.id === id && CARERS.includes(m.role)))) return reply.status(400).send({ error: 'a care team of the clinic’s doctors, admins or owner (the front desk asks instead)', code: 'care_team' });
    const opening = active.filter(m => care.includes(m.id) || (managersOpen(found.clinic) && MANAGERS.includes(m.role))).map(m => m.id).sort();
    if (opening.length === 0) return reply.status(400).send({ error: 'somebody must open it', code: 'care_team' });
    if (!sameSet(list.map(k => k.member_id), opening)) return reply.status(409).send({ error: 'the key sealed to exactly those who open it', code: 'members', openers: opening });
    // Spine makes a care file's id, at random: nobody can take a patient's id first, and the app keeps it inside the patient's sealed desk file.
    // Made by someone who does not open it (the desk), it is stale at once: its first record waits for a version its maker never knew.
    const fileId = `c${randomBytes(16).toString('base64url')}`;
    const stale = !opening.includes(found.member.id);
    if (!(await store().backbone.createCareFile(found.clinic.id, { file_id: fileId, created_by: found.member.id, care_team: care, keys: list, recovery_wrapped: recovery, stale }, new Date().toISOString()))) return reply.status(409).send({ error: 'try again', code: 'taken' });
    await log(found.clinic.id, found.member.id, 'file_created', { file: fileId });
    return reply.send({ file: { file_id: fileId, kind: 'care', key_version: 1, stale } });
  });

  app.get<{ Params: { id: string; file: string } }>('/api/backbone/clinics/:id/files/:file', { preHandler: session, config: { rateLimit: { max: 300, timeWindow: '1 minute' } } }, async (req, reply) => {
    const found = await member(req);
    if ('error' in found) return refuse(reply, found.error);
    const f = FILE.test(req.params.file) ? await store().backbone.file(found.clinic.id, req.params.file) : null;
    if (!f) return reply.status(404).send({ error: 'no such file' });
    const out = { file_id: f.file_id, kind: f.kind, key_version: f.key_version, stale: f.stale, created_at: f.created_at };
    await log(found.clinic.id, found.member.id, 'list', { file: f.file_id });
    if (f.kind === 'shared') return reply.send({ file: out, access: 'write' });
    const access = await accessTo(found.clinic, found.member, f);
    const team = await store().backbone.careTeam(found.clinic.id, f.file_id);
    // The owner gets each version sealed to the recovery key, as for the clinic's key: with the printed key, the clinic's way back to a care file
    // nobody opens any more (its only doctor left, every device lost).
    const recovery = found.member.role === 'owner' ? { recovery: await store().backbone.fileKeysOf(found.clinic.id, f.file_id, 'recovery') } : {};
    // Who treats the patient is for those who open the file (and the owner): one who does not learns only that it exists, to ask.
    if (!access) return reply.send({ file: out, access: null, ...(found.member.role === 'owner' ? { care_team: team } : {}), ...recovery });
    // Who opens it for good and has no key of its latest version yet (someone added, an admin who joined): one who has it seals it to them.
    const holders = await store().backbone.holders(found.clinic.id, f.file_id, f.key_version);
    return reply.send({
      file: out, access, care_team: team, keys: await store().backbone.fileKeysOf(found.clinic.id, f.file_id, found.member.id), ...recovery,
      missing: (await openers(found.clinic, f.file_id)).filter(id => !holders.includes(id)),
      ...(access === 'read' ? { until: await store().backbone.grantUntil(found.clinic.id, f.file_id, found.member.id, new Date().toISOString()) } : {}),
    });
  });

  // Someone who opens the file seals each version of its key to a person: one added to its care team, or one who opens it and has no key yet. The
  // owner may too, whoever opens it: with the printed recovery key they hold every version (logged as any other).
  app.put<{ Params: { id: string; file: string; mid: string }; Body: { keys?: unknown } }>('/api/backbone/clinics/:id/files/:file/members/:mid', { preHandler: session, config: { rateLimit: { max: 120, timeWindow: '1 hour' } } }, async (req, reply) => {
    const found = await member(req);
    if ('error' in found) return refuse(reply, found.error);
    const f = FILE.test(req.params.file) ? await store().backbone.file(found.clinic.id, req.params.file) : null;
    if (!f || f.kind !== 'care' || !(await keyHolder(found.clinic, found.member, f))) return reply.status(404).send({ error: 'no care file you open' });
    if (f.stale) return reply.status(409).send({ error: 'make a new version of its key first', code: 'rotate' });
    const target = (await store().backbone.members(found.clinic.id)).find(m => m.id === req.params.mid && m.state === 'active');
    if (!target) return reply.status(404).send({ error: 'no such member' });
    const keys = versionList(req.body?.keys, f.key_version);
    if (!keys) return reply.status(400).send({ error: 'every version of the file’s key, once each, sealed to the member' });
    const already = (await openers(found.clinic, f.file_id)).includes(target.id);
    if (!already && !CARERS.includes(target.role)) return reply.status(403).send({ error: 'the front desk asks to open a care file, for some hours', code: 'desk' });
    if (!already) await store().backbone.addToCare(found.clinic.id, f.file_id, target.id, found.member.id, new Date().toISOString());
    const added = await store().backbone.giveFileKeys(found.clinic.id, f.file_id, target.id, keys);
    if (already && added === 0) return reply.status(409).send({ error: 'they have every version already', code: 'has_key' });
    await log(found.clinic.id, found.member.id, already ? 'key_given' : 'care_added', { target: target.id, file: f.file_id });
    return reply.send({ ok: true });
  });

  // Off the care team: by anyone on it, or the owner or an admin. The file is stale until someone who opens it makes a new version of its key.
  app.delete<{ Params: { id: string; file: string; mid: string } }>('/api/backbone/clinics/:id/files/:file/members/:mid', { preHandler: session, config: { rateLimit: { max: 120, timeWindow: '1 hour' } } }, async (req, reply) => {
    const found = await member(req);
    if ('error' in found) return refuse(reply, found.error);
    const f = FILE.test(req.params.file) ? await store().backbone.file(found.clinic.id, req.params.file) : null;
    const team = f?.kind === 'care' ? await store().backbone.careTeam(found.clinic.id, f.file_id) : [];
    if (!f || f.kind !== 'care' || !(team.includes(found.member.id) || MANAGERS.includes(found.member.role))) return reply.status(404).send({ error: 'no care file you may change' });
    if (!team.includes(req.params.mid)) return reply.status(404).send({ error: 'not on its care team' });
    if ((await openers(found.clinic, f.file_id)).filter(id => id !== req.params.mid).length === 0) return reply.status(409).send({ error: 'nobody would open it: add someone first', code: 'last' });
    await store().backbone.removeFromCare(found.clinic.id, f.file_id, req.params.mid);
    await log(found.clinic.id, found.member.id, 'care_removed', { target: req.params.mid, file: f.file_id });
    return reply.send({ ok: true, rotate: true });
  });

  // A new version of a care file's key, sealed to exactly those who open it for good and to the recovery key (by one of them, or the owner).
  app.post<{ Params: { id: string; file: string }; Body: { version?: unknown; keys?: unknown; recovery_wrapped?: unknown } }>('/api/backbone/clinics/:id/files/:file/keys', { preHandler: session, config: { rateLimit: { max: 60, timeWindow: '1 hour' } } }, async (req, reply) => {
    const found = await member(req);
    if ('error' in found) return refuse(reply, found.error);
    const f = FILE.test(req.params.file) ? await store().backbone.file(found.clinic.id, req.params.file) : null;
    if (!f || f.kind !== 'care' || !(await keyHolder(found.clinic, found.member, f))) return reply.status(404).send({ error: 'no care file you open' });
    const { version, keys, recovery_wrapped: recovery } = req.body ?? {};
    const list = keyList(keys);
    if (typeof version !== 'number' || !Number.isInteger(version) || !list || !wrappedOk(recovery)) return reply.status(400).send({ error: 'the next version, sealed to each who opens the file and to the recovery key' });
    // Each version is sealed again to whoever joins the file, in one body: a bound keeps that body small.
    if (version > MAX_FILE_VERSIONS) return reply.status(409).send({ error: `${MAX_FILE_VERSIONS} versions at most: copy the records into a new care file`, code: 'versions' });
    const opening = await openers(found.clinic, f.file_id);
    if (!sameSet(list.map(k => k.member_id), opening)) return reply.status(409).send({ error: 'the key sealed to exactly those who open it', code: 'members', openers: opening });
    if ((await store().backbone.rotateFile(found.clinic.id, f.file_id, version, list, recovery)) !== 'ok') return reply.status(409).send({ error: 'not the next version', code: 'stale' });
    await log(found.clinic.id, found.member.id, 'file_rotated', { file: f.file_id });
    return reply.send({ ok: true, key_version: version });
  });

  // ---- Asking to open a care file, for some hours ----

  app.post<{ Params: { id: string; file: string } }>('/api/backbone/clinics/:id/files/:file/asks', { preHandler: session, config: { rateLimit: { max: 60, timeWindow: '1 hour' } } }, async (req, reply) => {
    const found = await member(req);
    if ('error' in found) return refuse(reply, found.error);
    const f = FILE.test(req.params.file) ? await store().backbone.file(found.clinic.id, req.params.file) : null;
    if (!f || f.kind !== 'care') return reply.status(404).send({ error: 'no such care file' });
    if (await accessTo(found.clinic, found.member, f)) return reply.status(409).send({ error: 'you open it already', code: 'open' });
    const a = await store().backbone.ask({ id: randomBytes(16).toString('base64url'), clinic_id: found.clinic.id, file_id: f.file_id, member_id: found.member.id, created_at: new Date().toISOString() });
    await log(found.clinic.id, found.member.id, 'asked', { file: f.file_id });
    return reply.send({ ask: { id: a.id, file_id: a.file_id, state: a.state, created_at: a.created_at } });
  });

  // The asks waiting on files whose key this member holds, and their own asks of the last day.
  app.get<{ Params: { id: string } }>('/api/backbone/clinics/:id/asks', { preHandler: session, config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req, reply) => {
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
  app.post<{ Params: { id: string; aid: string }; Body: { hours?: unknown; keys?: unknown } }>('/api/backbone/clinics/:id/asks/:aid/give', { preHandler: session, config: { rateLimit: { max: 120, timeWindow: '1 hour' } } }, async (req, reply) => {
    const found = await member(req);
    if ('error' in found) return refuse(reply, found.error);
    const a = ID.test(req.params.aid) ? await store().backbone.askById(found.clinic.id, req.params.aid) : null;
    const f = a ? await store().backbone.file(found.clinic.id, a.file_id) : null;
    if (!a || !f || a.state !== 'waiting' || (await accessTo(found.clinic, found.member, f)) !== 'write') return reply.status(404).send({ error: 'no waiting ask on a file you open' });
    const hours = req.body?.hours;
    const keys = versionList(req.body?.keys, f.key_version);
    if (typeof hours !== 'number' || !Number.isInteger(hours) || hours < 1 || hours > ASK_HOURS || !keys) return reply.status(400).send({ error: `hours (1 to ${ASK_HOURS}) and every version of the file’s key sealed to the one who asked` });
    const now = new Date();
    const until = new Date(now.getTime() + hours * 3_600_000).toISOString();
    if (!(await store().backbone.decide(found.clinic.id, a.id, { state: 'given', by: found.member.id, until, keys }, now.toISOString()))) return reply.status(404).send({ error: 'no waiting ask on a file you open' });
    await log(found.clinic.id, found.member.id, 'ask_given', { target: a.member_id, file: a.file_id });
    return reply.send({ ok: true, until });
  });

  app.post<{ Params: { id: string; aid: string } }>('/api/backbone/clinics/:id/asks/:aid/decline', { preHandler: session, config: { rateLimit: { max: 120, timeWindow: '1 hour' } } }, async (req, reply) => {
    const found = await member(req);
    if ('error' in found) return refuse(reply, found.error);
    const a = ID.test(req.params.aid) ? await store().backbone.askById(found.clinic.id, req.params.aid) : null;
    const f = a ? await store().backbone.file(found.clinic.id, a.file_id) : null;
    if (!a || !f || a.state !== 'waiting' || (await accessTo(found.clinic, found.member, f)) !== 'write') return reply.status(404).send({ error: 'no waiting ask on a file you open' });
    await store().backbone.decide(found.clinic.id, a.id, { state: 'declined', by: found.member.id, until: null, keys: [] }, new Date().toISOString());
    await log(found.clinic.id, found.member.id, 'ask_declined', { target: a.member_id, file: a.file_id });
    return reply.send({ ok: true });
  });

  // ---- Records ----

  await app.register(async scope => {
    scope.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: RECORD_BYTES }, (_req, body, done) => done(null, body));
    // A record, or with `state` the file's new current state: the same checks, the same storage, one more condition.
    const keep = async (req: FastifyRequest<{ Params: { id: string; file: string }; Body: Buffer }>, reply: FastifyReply, state?: { replaces: string | null }) => {
      const found = await member(req);
      if ('error' in found) return refuse(reply, found.error);
      const version = Number(req.headers['x-key-version']);
      if (!FILE.test(req.params.file) || !Buffer.isBuffer(req.body) || req.body.length === 0 || !Number.isInteger(version) || version < 1) {
        return reply.status(400).send({ error: 'a file id, the sealed record, and the key version it is sealed with' });
      }
      // A file the clinic has not got yet is shared (under the clinic's key); a care file takes records from those who open it for good, under the
      // latest version of its own key, and none while it is stale.
      const existing = await store().backbone.file(found.clinic.id, req.params.file);
      if (existing?.kind === 'care') {
        if ((await accessTo(found.clinic, found.member, existing)) !== 'write') return reply.status(403).send({ error: 'you do not write this care file', code: 'ask' });
        if (existing.stale) return reply.status(409).send({ error: 'make a new version of its key first', code: 'rotate' });
        if (version !== existing.key_version) return reply.status(400).send({ error: 'the latest version of the file’s key', code: 'version' });
      } else if (version > found.clinic.key_version) {
        return reply.status(400).send({ error: 'a file id, the sealed record, and the key version it is sealed with' });
      }
      const record = { id: randomBytes(16).toString('base64url'), clinic_id: found.clinic.id, file_id: req.params.file, key_version: version, size: req.body.length, created_by: found.member.id, created_at: new Date().toISOString() };
      // Room is looked at before anything is stored: in the clinic, and on the server's disk (S-56).
      if (!(await store().backbone.hasRoom(found.clinic.id, record.size, maxBytes))) return reply.status(413).send({ error: 'the clinic holds all it may', code: 'full' });
      if (!(await spaceFor(record.size))) return reply.status(507).send({ error: 'the server is short of room just now; try again later', code: 'storage_low' });
      await objects().put(recordKey(found.clinic.id, record.id), req.body);
      const kept = await store().backbone.putRecord(found.clinic.id, record, maxBytes, existing?.kind ?? 'shared', state);
      if (kept !== 'ok') {
        await objects().remove(recordKey(found.clinic.id, record.id));
        if (kept === 'changed') return reply.status(409).send({ error: 'someone saved a newer state: read it, then save yours over it', code: 'changed', state_id: (await store().backbone.stateOf(found.clinic.id, record.file_id))?.id ?? null });
        return kept === 'full' ? reply.status(413).send({ error: 'the clinic holds all it may', code: 'full' }) : reply.status(409).send({ error: 'the file was made a care file just now: send it again', code: 'kind' });
      }
      await log(found.clinic.id, found.member.id, state ? 'state_write' : 'write', { file: record.file_id, record: record.id });
      await countUse(req.log, req.backbone!.appId, { records_written: 1, bytes_written: record.size });
      const out = { id: record.id, file_id: record.file_id, key_version: version, size: record.size, created_at: record.created_at };
      return reply.send(state ? { state: out } : { record: out });
    };
    scope.post<{ Params: { id: string; file: string }; Body: Buffer }>('/api/backbone/clinics/:id/files/:file/records', { preHandler: session, bodyLimit: RECORD_BYTES, config: { rateLimit: { max: 600, timeWindow: '1 minute' } } }, (req, reply) => keep(req, reply));
    // The file's current state, replaced whole: `X-Replaces` names the state it replaces (`none` for the first), so a write made from an older one is refused.
    scope.put<{ Params: { id: string; file: string }; Body: Buffer }>('/api/backbone/clinics/:id/files/:file/state', { preHandler: session, bodyLimit: STATE_BYTES, config: { rateLimit: { max: 600, timeWindow: '1 minute' } } }, async (req, reply) => {
      const replaces = req.headers['x-replaces'];
      if (typeof replaces !== 'string' || !(replaces === 'none' || ID.test(replaces))) return reply.status(400).send({ error: 'X-Replaces: the id of the state you read, or none', code: 'replaces' });
      if (Buffer.isBuffer(req.body) && req.body.length > STATE_BYTES) return reply.status(413).send({ error: 'a state is 256 KB at most: keep larger things as records', code: 'too_big' });
      return keep(req, reply, { replaces: replaces === 'none' ? null : replaces });
    });
  });

  app.get<{ Params: { id: string; file: string } }>('/api/backbone/clinics/:id/files/:file/state', { preHandler: session, config: { rateLimit: { max: 600, timeWindow: '1 minute' } } }, async (req, reply) => {
    const found = await member(req);
    if ('error' in found) return refuse(reply, found.error);
    if (!FILE.test(req.params.file)) return reply.status(400).send({ error: 'a file id' });
    const f = await store().backbone.file(found.clinic.id, req.params.file);
    if (f && !(await accessTo(found.clinic, found.member, f))) return reply.status(403).send({ error: 'ask to open this care file', code: 'ask' });
    const r = f ? await store().backbone.stateOf(found.clinic.id, f.file_id) : null;
    const bytes = r ? await objects().get(recordKey(found.clinic.id, r.id)) : null;
    if (!r || !bytes) return reply.status(404).send({ error: 'the file has no state yet: save one with X-Replaces: none', code: 'none' });
    await log(found.clinic.id, found.member.id, 'read', { file: r.file_id, record: r.id });
    await countUse(req.log, req.backbone!.appId, { records_read: 1, bytes_read: bytes.length });
    return reply.type('application/octet-stream').header('X-Key-Version', String(r.key_version)).header('X-State-Id', r.id).send(bytes);
  });

  app.get<{ Params: { id: string; file: string }; Querystring: { before?: string } }>('/api/backbone/clinics/:id/files/:file/states', { preHandler: session, config: { rateLimit: { max: 300, timeWindow: '1 minute' } } }, async (req, reply) => {
    const found = await member(req);
    if ('error' in found) return refuse(reply, found.error);
    if (!FILE.test(req.params.file)) return reply.status(400).send({ error: 'a file id' });
    const f = await store().backbone.file(found.clinic.id, req.params.file);
    if (f && !(await accessTo(found.clinic, found.member, f))) return reply.status(403).send({ error: 'ask to open this care file', code: 'ask' });
    const before = typeof req.query.before === 'string' && !Number.isNaN(Date.parse(req.query.before)) ? req.query.before : null;
    await log(found.clinic.id, found.member.id, 'list', { file: req.params.file });
    return reply.send({ states: (await store().backbone.states(found.clinic.id, req.params.file, before)).map(r => ({ id: r.id, key_version: r.key_version, size: r.size, created_by: r.created_by, created_at: r.created_at })) });
  });

  app.get<{ Params: { id: string }; Querystring: { after?: string } }>('/api/backbone/clinics/:id/files', { preHandler: session, config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req, reply) => {
    const found = await member(req);
    if ('error' in found) return refuse(reply, found.error);
    const after = typeof req.query.after === 'string' && FILE.test(req.query.after) ? req.query.after : null;
    await log(found.clinic.id, found.member.id, 'list');
    const allCare = managersOpen(found.clinic) && MANAGERS.includes(found.member.role);
    return reply.send({ files: await store().backbone.files(found.clinic.id, { memberId: found.member.id, allCare, now: new Date().toISOString() }, 200, after) });
  });

  app.get<{ Params: { id: string; file: string }; Querystring: { before?: string } }>('/api/backbone/clinics/:id/files/:file/records', { preHandler: session, config: { rateLimit: { max: 300, timeWindow: '1 minute' } } }, async (req, reply) => {
    const found = await member(req);
    if ('error' in found) return refuse(reply, found.error);
    if (!FILE.test(req.params.file)) return reply.status(400).send({ error: 'a file id' });
    const f = await store().backbone.file(found.clinic.id, req.params.file);
    if (f && !(await accessTo(found.clinic, found.member, f))) return reply.status(403).send({ error: 'ask to open this care file', code: 'ask' });
    const before = typeof req.query.before === 'string' && !Number.isNaN(Date.parse(req.query.before)) ? req.query.before : null;
    await log(found.clinic.id, found.member.id, 'list', { file: req.params.file });
    return reply.send({ records: (await store().backbone.records(found.clinic.id, req.params.file, before)).map(r => ({ id: r.id, key_version: r.key_version, size: r.size, created_by: r.created_by, created_at: r.created_at })) });
  });

  app.get<{ Params: { id: string; rid: string } }>('/api/backbone/clinics/:id/records/:rid', { preHandler: session, config: { rateLimit: { max: 600, timeWindow: '1 minute' } } }, async (req, reply) => {
    const found = await member(req);
    if ('error' in found) return refuse(reply, found.error);
    const r = ID.test(req.params.rid) ? await store().backbone.record(found.clinic.id, req.params.rid) : null;
    const bytes = r ? await objects().get(recordKey(found.clinic.id, r.id)) : null;
    if (!r || !bytes) return reply.status(404).send({ error: 'no such record' });
    const f = await store().backbone.file(found.clinic.id, r.file_id);
    if (f && !(await accessTo(found.clinic, found.member, f))) return reply.status(403).send({ error: 'ask to open this care file', code: 'ask' });
    await log(found.clinic.id, found.member.id, 'read', { file: r.file_id, record: r.id });
    await countUse(req.log, req.backbone!.appId, { records_read: 1, bytes_read: bytes.length });
    return reply.type('application/octet-stream').header('X-Key-Version', String(r.key_version)).send(bytes);
  });

  // ---- The log: who opened or wrote what, for the clinic's owner and admins ----

  app.get<{ Params: { id: string }; Querystring: { before?: string } }>('/api/backbone/clinics/:id/log', { preHandler: session }, async (req, reply) => {
    const found = await member(req, ['owner', 'admin']);
    if ('error' in found) return refuse(reply, found.error);
    const before = typeof req.query.before === 'string' && !Number.isNaN(Date.parse(req.query.before)) ? req.query.before : null;
    return reply.send({ log: (await store().backbone.logOf(found.clinic.id, before, 200)).map(e => ({ member_id: e.member_id, action: e.action, target_id: e.target_id, file_id: e.file_id, record_id: e.record_id, at: e.at })) });
  });
}
