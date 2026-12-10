import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { randomBytes, randomUUID } from 'node:crypto';
import { getAccountsStore } from 'spine-core/store/index.js';
import type { BackboneClinic, BackboneMember, BackboneRole } from 'spine-core/store/types.js';
import { hashOf, signerFrom } from '../apps/tokens.js';
import { objects } from '../objects/index.js';
import { recordKey } from '../backbone/erase.js';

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
/** Every version of the clinic's key, sealed to the recovery key: about 60 characters each, for some hundreds of versions. */
const RECOVERY = 40_000;
const SESSION_MS = 12 * 3_600_000;
const INVITE_MS = 7 * 86_400_000;
const RECORD_BYTES = 20 * 1024 * 1024;
const ROLES: BackboneRole[] = ['admin', 'member'];

const wrappedOk = (v: unknown, max = WRAPPED): v is string => typeof v === 'string' && v.length > 0 && v.length <= max && B64.test(v);
const openToApps = (reply: FastifyReply) => reply.header('Access-Control-Allow-Origin', '*').header('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Key-Version').header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS').header('Cache-Control', 'no-store');
const clinicOut = (c: BackboneClinic) => ({ id: c.id, name: c.name, key_version: c.key_version, bytes: c.bytes, created_at: c.created_at });
const memberOut = (m: BackboneMember) => ({ id: m.id, role: m.role, public_key: m.public_key, state: m.state, created_at: m.created_at, removed_at: m.removed_at });

/** The clinic's bytes: `SPINE_BACKBONE_CLINIC_MB` megabytes (5 GB unless set). */
export const clinicBytes = (env: NodeJS.ProcessEnv = process.env): number => {
  const mb = Number(env.SPINE_BACKBONE_CLINIC_MB ?? 5120);
  return (Number.isFinite(mb) && mb > 0 ? Math.floor(mb) : 5120) * 1024 * 1024;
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
    if (!s || (await store().apps.byId(s.app_id))?.state !== 'open') return reply.status(401).send({ error: 'sign in again', code: 'session' });
    req.backbone = { userId: s.user_id, appId: s.app_id };
  };
  /** The person's membership of the clinic named in the address, with one of the roles a step needs; 404 for a clinic they are not in. */
  const member = async (req: FastifyRequest<{ Params: { id: string } }>, roles: BackboneRole[] = ['owner', 'admin', 'member']) => {
    const found = ID.test(req.params.id) ? await store().backbone.memberOf(req.backbone!.userId, req.params.id) : null;
    if (!found || found.clinic.app_id !== req.backbone!.appId) return { error: 404 as const };
    if (!roles.includes(found.member.role)) return { error: 403 as const };
    return found;
  };
  const log = (clinicId: string, memberId: string, action: string, fileId: string | null = null, recordId: string | null = null) =>
    store().backbone.log({ id: randomUUID(), clinic_id: clinicId, member_id: memberId, action, file_id: fileId, record_id: recordId, at: new Date().toISOString() });
  const refuse = (reply: FastifyReply, status: 403 | 404) => reply.status(status).send({ error: status === 404 ? 'no such clinic' : 'your role does not allow this' });

  // ---- A session, from a "Sign in with Spine" access token with the clinic scope ----

  app.post<{ Body: { access_token?: unknown } }>('/api/backbone/sessions', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req, reply) => {
    const token = req.body?.access_token;
    const claims = typeof token === 'string' ? signer.verify(token, 'at+jwt') : null;
    const grant = claims && typeof claims.gid === 'string' ? await store().apps.grantById(claims.gid) : null;
    const a = grant ? await store().apps.byId(grant.app_id) : null;
    if (!grant || grant.state !== 'open' || grant.app_id !== claims?.client_id || a?.state !== 'open' || !grant.scopes.includes('clinic')) return reply.status(401).send({ error: 'an access token of an open app, with the clinic scope', code: 'token' });
    const value = randomBytes(32).toString('base64url');
    const now = new Date();
    await store().backbone.putSession(grant.user_id, { token_hash: hashOf(value), app_id: a.id, expires_at: new Date(now.getTime() + SESSION_MS).toISOString(), created_at: now.toISOString() });
    return reply.send({ session: value, expires_at: new Date(now.getTime() + SESSION_MS).toISOString() });
  });

  // ---- Clinics ----

  app.get('/api/backbone/clinics', { preHandler: session }, async (req, reply) => {
    const mine = (await store().backbone.clinicsOf(req.backbone!.userId)).filter(x => x.clinic.app_id === req.backbone!.appId);
    return reply.send({ clinics: mine.map(x => ({ ...clinicOut(x.clinic), me: memberOut(x.member) })) });
  });

  // A new clinic: the person's device made the clinic's key, sealed it to its own new key pair and to a recovery key it showed once.
  app.post<{ Body: { name?: unknown; public_key?: unknown; wrapped?: unknown; recovery_wrapped?: unknown } }>('/api/backbone/clinics', { preHandler: session, config: { rateLimit: { max: 10, timeWindow: '1 hour' } } }, async (req, reply) => {
    const { name, public_key: pk, wrapped, recovery_wrapped: recovery } = req.body ?? {};
    const n = typeof name === 'string' && name.trim().length > 0 && name.length <= 120 && !/[\u0000-\u001f]/.test(name) ? name.trim() : null;
    if (!n || typeof pk !== 'string' || !KEY.test(pk) || !wrappedOk(wrapped) || !wrappedOk(recovery, RECOVERY)) return reply.status(400).send({ error: 'a name, your public key, the clinic’s key sealed to it and to the recovery key' });
    if ((await store().backbone.clinicsOf(req.backbone!.userId)).filter(x => x.member.role === 'owner').length >= 5) return reply.status(409).send({ error: 'five clinics at most', code: 'too_many' });
    const id = randomBytes(16).toString('base64url');
    const memberId = randomBytes(16).toString('base64url');
    await store().backbone.createClinic(req.backbone!.userId, { id, app_id: req.backbone!.appId, name: n, recovery_wrapped: recovery, member: { id: memberId, public_key: pk, wrapped } }, new Date().toISOString());
    await log(id, memberId, 'created');
    return reply.send({ clinic: { id, name: n, key_version: 1 }, member: { id: memberId, role: 'owner' } });
  });

  app.get<{ Params: { id: string } }>('/api/backbone/clinics/:id', { preHandler: session }, async (req, reply) => {
    const found = await member(req);
    if ('error' in found) return refuse(reply, found.error);
    const s = store();
    const manager = found.member.role !== 'member';
    return reply.send({
      clinic: clinicOut(found.clinic), me: memberOut(found.member), keys: await s.backbone.keysOf(found.member.id),
      ...(manager ? { members: (await s.backbone.members(found.clinic.id)).map(memberOut) } : {}),
      ...(found.member.role === 'owner' ? { recovery_wrapped: found.clinic.recovery_wrapped } : {}),
    });
  });

  // ---- People ----

  app.post<{ Params: { id: string }; Body: { role?: unknown } }>('/api/backbone/clinics/:id/invites', { preHandler: session, config: { rateLimit: { max: 30, timeWindow: '1 hour' } } }, async (req, reply) => {
    const found = await member(req, ['owner', 'admin']);
    if ('error' in found) return refuse(reply, found.error);
    const role = req.body?.role as BackboneRole;
    if (!ROLES.includes(role) || (role === 'admin' && found.member.role !== 'owner')) return reply.status(400).send({ error: 'member, or admin (by the owner)' });
    const code = randomBytes(18).toString('base64url');
    const now = new Date();
    await store().backbone.invite(found.clinic.id, { code_hash: hashOf(code), role, created_by: found.member.id, expires_at: new Date(now.getTime() + INVITE_MS).toISOString(), created_at: now.toISOString() });
    await log(found.clinic.id, found.member.id, 'invited');
    return reply.send({ code, expires_at: new Date(now.getTime() + INVITE_MS).toISOString() });
  });

  app.post<{ Body: { code?: unknown; public_key?: unknown } }>('/api/backbone/invites/accept', { preHandler: session, config: { rateLimit: { max: 20, timeWindow: '1 hour' } } }, async (req, reply) => {
    const { code, public_key: pk } = req.body ?? {};
    if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{24}$/.test(code) || typeof pk !== 'string' || !KEY.test(pk)) return reply.status(400).send({ error: 'the invitation’s code and your public key' });
    const m = await store().backbone.accept(req.backbone!.userId, hashOf(code), { id: randomBytes(16).toString('base64url'), public_key: pk }, new Date().toISOString());
    // An invitation of a clinic made through another app is not this app's to accept.
    const found = m ? await store().backbone.memberOf(req.backbone!.userId, m.clinic_id) : null;
    if (!m || !found || found.clinic.app_id !== req.backbone!.appId) {
      if (m) await store().backbone.remove(m.clinic_id, m.id, new Date().toISOString());
      return reply.status(404).send({ error: 'no such invitation, or it ended' });
    }
    await log(m.clinic_id, m.id, 'joined');
    return reply.send({ clinic: clinicOut(found.clinic), me: memberOut(m) });
  });

  // An owner's or admin's device seals the clinic's key to a member who joined.
  app.put<{ Params: { id: string; mid: string }; Body: { version?: unknown; wrapped?: unknown } }>('/api/backbone/clinics/:id/members/:mid/keys', { preHandler: session }, async (req, reply) => {
    const found = await member(req, ['owner', 'admin']);
    if ('error' in found) return refuse(reply, found.error);
    const { version, wrapped } = req.body ?? {};
    if (typeof version !== 'number' || !Number.isInteger(version) || version < 1 || !wrappedOk(wrapped)) return reply.status(400).send({ error: 'a version and the key sealed to the member' });
    if (!(await store().backbone.giveKey(found.clinic.id, req.params.mid, version, wrapped))) return reply.status(404).send({ error: 'no such active member, or no such version' });
    await log(found.clinic.id, found.member.id, 'key_given');
    return reply.send({ ok: true });
  });

  app.delete<{ Params: { id: string; mid: string } }>('/api/backbone/clinics/:id/members/:mid', { preHandler: session }, async (req, reply) => {
    const found = await member(req, ['owner', 'admin']);
    if ('error' in found) return refuse(reply, found.error);
    const target = (await store().backbone.members(found.clinic.id)).find(m => m.id === req.params.mid && m.state === 'active');
    // An admin removes members; the owner removes anyone but themselves.
    if (!target || (found.member.role === 'admin' && target.role !== 'member')) return reply.status(404).send({ error: 'no such member you may remove' });
    await store().backbone.remove(found.clinic.id, target.id, new Date().toISOString());
    await log(found.clinic.id, found.member.id, 'removed');
    return reply.send({ ok: true, rotate: true });
  });

  // A new version of the clinic's key, after someone was removed: sealed to every active member and to the recovery key.
  app.post<{ Params: { id: string }; Body: { version?: unknown; wrapped?: unknown; recovery_wrapped?: unknown } }>('/api/backbone/clinics/:id/keys', { preHandler: session }, async (req, reply) => {
    const found = await member(req, ['owner', 'admin']);
    if ('error' in found) return refuse(reply, found.error);
    const { version, wrapped, recovery_wrapped: recovery } = req.body ?? {};
    const list = Array.isArray(wrapped) && wrapped.length <= 500 && wrapped.every(w => w && typeof w.member_id === 'string' && wrappedOk(w.wrapped)) ? wrapped as Array<{ member_id: string; wrapped: string }> : null;
    if (typeof version !== 'number' || !Number.isInteger(version) || !list || !wrappedOk(recovery, RECOVERY)) return reply.status(400).send({ error: 'the next version, the key sealed to every active member, and to the recovery key' });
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

  // ---- Records ----

  await app.register(async scope => {
    scope.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: RECORD_BYTES }, (_req, body, done) => done(null, body));
    scope.post<{ Params: { id: string; file: string }; Body: Buffer }>('/api/backbone/clinics/:id/files/:file/records', { preHandler: session, bodyLimit: RECORD_BYTES, config: { rateLimit: { max: 600, timeWindow: '1 minute' } } }, async (req, reply) => {
      const found = await member(req);
      if ('error' in found) return refuse(reply, found.error);
      const version = Number(req.headers['x-key-version']);
      if (!FILE.test(req.params.file) || !Buffer.isBuffer(req.body) || req.body.length === 0 || !Number.isInteger(version) || version < 1 || version > found.clinic.key_version) {
        return reply.status(400).send({ error: 'a file id, the sealed record, and the key version it is sealed with' });
      }
      const record = { id: randomBytes(16).toString('base64url'), clinic_id: found.clinic.id, file_id: req.params.file, key_version: version, size: req.body.length, created_by: found.member.id, created_at: new Date().toISOString() };
      await objects().put(recordKey(found.clinic.id, record.id), req.body);
      if ((await store().backbone.putRecord(found.clinic.id, record, maxBytes)) !== 'ok') {
        await objects().remove(recordKey(found.clinic.id, record.id));
        return reply.status(413).send({ error: 'the clinic holds all it may', code: 'full' });
      }
      await log(found.clinic.id, found.member.id, 'write', record.file_id, record.id);
      return reply.send({ record: { id: record.id, file_id: record.file_id, key_version: version, size: record.size, created_at: record.created_at } });
    });
  });

  app.get<{ Params: { id: string }; Querystring: { after?: string } }>('/api/backbone/clinics/:id/files', { preHandler: session }, async (req, reply) => {
    const found = await member(req);
    if ('error' in found) return refuse(reply, found.error);
    const after = typeof req.query.after === 'string' && FILE.test(req.query.after) ? req.query.after : null;
    await log(found.clinic.id, found.member.id, 'list');
    return reply.send({ files: await store().backbone.files(found.clinic.id, 200, after) });
  });

  app.get<{ Params: { id: string; file: string } }>('/api/backbone/clinics/:id/files/:file/records', { preHandler: session }, async (req, reply) => {
    const found = await member(req);
    if ('error' in found) return refuse(reply, found.error);
    if (!FILE.test(req.params.file)) return reply.status(400).send({ error: 'a file id' });
    await log(found.clinic.id, found.member.id, 'list', req.params.file);
    return reply.send({ records: (await store().backbone.records(found.clinic.id, req.params.file)).map(r => ({ id: r.id, key_version: r.key_version, size: r.size, created_by: r.created_by, created_at: r.created_at })) });
  });

  app.get<{ Params: { id: string; rid: string } }>('/api/backbone/clinics/:id/records/:rid', { preHandler: session, config: { rateLimit: { max: 600, timeWindow: '1 minute' } } }, async (req, reply) => {
    const found = await member(req);
    if ('error' in found) return refuse(reply, found.error);
    const r = ID.test(req.params.rid) ? await store().backbone.record(found.clinic.id, req.params.rid) : null;
    const bytes = r ? await objects().get(recordKey(found.clinic.id, r.id)) : null;
    if (!r || !bytes) return reply.status(404).send({ error: 'no such record' });
    await log(found.clinic.id, found.member.id, 'read', r.file_id, r.id);
    return reply.type('application/octet-stream').header('X-Key-Version', String(r.key_version)).send(bytes);
  });

  // ---- The log: who opened or wrote what, for the clinic's owner and admins ----

  app.get<{ Params: { id: string }; Querystring: { before?: string } }>('/api/backbone/clinics/:id/log', { preHandler: session }, async (req, reply) => {
    const found = await member(req, ['owner', 'admin']);
    if ('error' in found) return refuse(reply, found.error);
    const before = typeof req.query.before === 'string' && !Number.isNaN(Date.parse(req.query.before)) ? req.query.before : null;
    return reply.send({ log: (await store().backbone.logOf(found.clinic.id, before, 200)).map(e => ({ member_id: e.member_id, action: e.action, file_id: e.file_id, record_id: e.record_id, at: e.at })) });
  });
}
