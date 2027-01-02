import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { createPublicKey, randomBytes, timingSafeEqual, verify } from 'node:crypto';
import { publicUrl } from 'spine-core/config.js';
import { DROPBOX_CERTIFICATE, dropboxKeyMessage } from 'spine-core/dropbox-certificate.js';
import { getAccountsStore } from 'spine-core/store/index.js';
import type { BackboneClinic, BackboneDeposit, BackboneDepositState, BackboneFile, BackboneMember, BackboneRole } from 'spine-core/store/types.js';
import { appOfAssertion } from '../apps/assertion.js';
import { tellKeyChange } from '../backbone/notify.js';
import { hashOf } from '../apps/tokens.js';
import { countUse } from '../apps/usage.js';
import { depositKey, discardDeposit, liveUpload, logDeposit, receivedOfDeposit, removeDepositBytes } from '../backbone/erase.js';
import type { DepositLimits } from '../config.js';
import { spaceFor } from '../disk-space.js';
import { bodyHash, onlyOnce } from '../idempotency.js';
import { objects } from '../objects/index.js';
import { windowCounter, type WindowLimit } from '../rate-limit.js';
import { PIECE_UNIT, registerPieceRoute } from '../uploads/pieces.js';
import { recordKey } from '../backbone/erase.js';

/**
 * Deposits from patients (docs/clinic-backbone.md, "Deposits from patients"; SECURITY.md **M-62**): a patient of a clinic's app sends it a file from the
 * app, and it waits in the clinic's drop box until a person of the clinic accepts it into a care file or rejects it. The patient is not a member of
 * the clinic and holds none of its keys: their device seals the file under a key of its own and seals that key, with the file's name and type, to the
 * drop box's public key, so Spine reads none of it. The app's server opens the session the patient's browser sends with, proving itself with its own
 * key, for a patient it signed in its own way: Spine is told no account and no patient. What such a session can do is this and nothing else (it opens
 * no route of the clinic's people); what a reviewer's can do is read a deposit, and accept or reject one at a time. Nothing reaches a care file but
 * through a person's accept.
 */
const ID = /^[A-Za-z0-9_-]{16,64}$/;
const FILE = /^[A-Za-z0-9_-]{1,64}$/;
const B64 = /^[A-Za-z0-9_-]+$/;
const KEY = /^[A-Za-z0-9_-]{43}$/;
const WRAPPED = 200;
/** The sealed header of a deposit (its name, type, size, chunk count and key, sealed to the drop box's key): a few hundred bytes. */
const HEADER_MAX = 1200;
/** The small record a care file keeps for an accepted deposit, sealed under the file's key. */
const MANIFEST_BYTES = 64 * 1024;
const SESSION_MS = 2 * 3_600_000;
const MINUTE = 60_000;
const HOUR = 3_600_000;
/** Who may be given the right to review besides the owner, who always may. */
const REVIEW_ROLES: BackboneRole[] = ['admin', 'doctor', 'desk'];
const STATES: BackboneDepositState[] = ['pending', 'accepted', 'rejected', 'expired'];
/** Requests refused for want of a session, from one address: counted before any body is read. */
const REFUSALS: WindowLimit = { max: 60, windowMs: MINUTE };
/** Drop-box sessions one app may open: one for each patient who sends, with room for a busy clinic's morning. */
const SESSIONS_PER_APP: WindowLimit = { max: 600, windowMs: MINUTE };

declare module 'fastify' {
  interface FastifyRequest { deposit?: { appId: string; clinicId: string; tokenHash: string } }
}

type Found = { clinic: BackboneClinic; member: BackboneMember };

export interface DepositContext {
  store: () => ReturnType<typeof getAccountsStore>;
  /** How much a clinic of the app may keep; null where it may add nothing, and that was answered. */
  roomOf: (reply: FastifyReply, appId: string) => Promise<number | null>;
  /** The same, for a deposit that waits already: accepting it is not refused for what is owed. */
  roomLeft: (appId: string) => Promise<number>;
  limits: DepositLimits;
  /** The clinic's people's session (a person of the clinic, scope clinic), checked before any handler. */
  session: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
  member: (req: FastifyRequest<{ Params: { id: string } }>, roles?: BackboneRole[]) => Promise<Found | { error: 404 | 403 }>;
  refuse: (reply: FastifyReply, status: 403 | 404) => FastifyReply;
  log: (clinicId: string, memberId: string, action: string, more?: { target?: string; file?: string; record?: string }) => Promise<unknown>;
  accessTo: (clinic: BackboneClinic, me: BackboneMember, f: BackboneFile) => Promise<'write' | 'read' | null>;
  mayWrite: (clinic: BackboneClinic, me: BackboneMember, fileId: string, version: number) => Promise<{ status: 400 | 403 | 409; body: { error: string; code: string } } | null>;
  sendObject: (req: FastifyRequest, reply: FastifyReply, o: { clinicId: string; key: string; size: number; etag: string; headers: Record<string, string>; logged: () => Promise<unknown> }) => Promise<unknown>;
}

const mayReview = (f: Found) => f.clinic.deposit_roles.includes(f.member.role);
/** Two hashes compared in a time that does not tell how much of them matched. */
const sameHash = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
/** Whether `certificate` is the Ed25519 signature of `message` by the app's registered signing key (`signKey`, its public half in base64url). */
function certifiedBy(signKey: string, message: string, certificate: string): boolean {
  if (!DROPBOX_CERTIFICATE.test(certificate)) return false;
  try {
    return verify(null, Buffer.from(message), createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: signKey }, format: 'jwk' }), Buffer.from(certificate, 'base64url'));
  } catch {
    return false;
  }
}

/**
 * A drop-box key's certificate while the app's current signing key verifies it, and null otherwise: a version made before certificates, or before the app
 * replaced its keys. A patient's device pins the app's current key and spine-client checks with it, so a certificate of the old key is one neither takes,
 * and Spine hands it to nobody as if it were good (the clinic is told it `needs_certificate` instead: a new version, signed with the new key).
 */
export function certificateNow(app: { id: string; sign_key: string } | null, clinicId: string, key: { version: number; public_key: string; certificate: string | null }): string | null {
  return app && key.certificate !== null && certifiedBy(app.sign_key, dropboxKeyMessage({ app: app.id, clinic: clinicId, version: key.version, public_key: key.public_key }), key.certificate) ? key.certificate : null;
}

export async function depositRoutes(app: FastifyInstance, c: DepositContext): Promise<void> {
  const { store, limits } = c;
  const refusals = windowCounter('deposit refused calls');
  const perSession = windowCounter('deposit session calls');
  const resumable = () => objects().resumable;

  const opened = windowCounter('deposit sessions of an app');

  // ---- A drop-box session: opened by the app's server for one of its clinics, for two hours, good for this and nothing else ----

  const patient = async (req: FastifyRequest, reply: FastifyReply) => {
    const m = typeof req.headers.authorization === 'string' ? /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization) : null;
    const s = m ? await store().backbone.depositSession(hashOf(m[1]), new Date().toISOString()) : null;
    const state = s ? (await store().apps.byId(s.app_id))?.state : undefined;
    if (!s || state !== 'open') {
      // Counted for the address, before any body is read: made-up sessions cannot send bodies, nor be tried without end.
      if (await refusals.over(`ip:${req.ip}`, REFUSALS)) return reply.status(429).send({ error: 'too many requests, try again later', code: 'rate_limited' });
      return reply.status(401).send({ error: 'ask the app for a new session', code: 'session' });
    }
    req.deposit = { appId: s.app_id, clinicId: s.clinic_id, tokenHash: hashOf(m![1]) };
    const limit = req.routeOptions.config?.perSession;
    if (limit && (await perSession.over(`${req.deposit.tokenHash}:${req.routeOptions.url}`, limit))) return reply.status(429).send({ error: 'too many requests, try again later', code: 'rate_limited' });
  };

  // The app's server proves itself with an assertion signed by its own key (as for its feed), and names one of its clinics. It says nothing of the patient:
  // which patient may send to which clinic, and how much over time, is the app's to decide (it signed them in, and Spine does not know them).
  app.post<{ Body: { clinic?: unknown } }>('/api/backbone/deposits/sessions', { config: { rateLimit: { max: 600, timeWindow: '1 minute' } } }, async (req, reply) => {
    const a = await appOfAssertion(req, '/api/backbone/deposits/sessions');
    if (!a) return reply.status(401).header('WWW-Authenticate', 'Bearer error="invalid_client"').send({ error: 'an assertion of an open app, signed with its key', code: 'invalid_client' });
    const cid = req.body?.clinic;
    const clinic = typeof cid === 'string' && ID.test(cid) ? await store().backbone.clinicById(cid) : null;
    if (!clinic || clinic.app_id !== a.id) return reply.status(404).send({ error: 'no such clinic of this app', code: 'not_found' });
    if (await opened.over(`app:${a.id}`, SESSIONS_PER_APP)) return reply.status(429).send({ error: 'too many sessions opened, try again later', code: 'rate_limited' });
    const value = randomBytes(32).toString('base64url');
    const now = new Date();
    const expires = new Date(now.getTime() + SESSION_MS).toISOString();
    await store().backbone.putDepositSession({ token_hash: hashOf(value), app_id: a.id, clinic_id: clinic.id, expires_at: expires, created_at: now.toISOString() });
    return reply.send({ session: value, expires_at: expires, clinic: { id: clinic.id } });
  });

  /** The clinic a patient names, when it is the one their session was opened for: 404 otherwise, the same for a clinic that does not exist. */
  const clinicOf = async (req: FastifyRequest<{ Params: { cid: string } }>) => {
    const clinic = req.params.cid === req.deposit!.clinicId ? await store().backbone.clinicById(req.params.cid) : null;
    return clinic && clinic.app_id === req.deposit!.appId ? clinic : null;
  };
  const gone = (reply: FastifyReply) => reply.status(404).send({ error: 'no such clinic', code: 'not_found' });

  app.get<{ Params: { cid: string } }>('/api/backbone/deposits/clinics/:cid', { onRequest: patient, config: { rateLimit: { max: 3000, timeWindow: '1 minute' }, perSession: { max: 60, windowMs: MINUTE } } }, async (req, reply) => {
    const clinic = await clinicOf(req);
    if (!clinic) return gone(reply);
    const key = await store().backbone.dropboxKey(clinic.id);
    const certificate = key ? certificateNow(await store().apps.byId(clinic.app_id), clinic.id, key) : null;
    return reply.send({
      clinic: { id: clinic.id, name: clinic.name },
      // The app's certificate of the key goes with it: the app's page checks it with the app's own key before it seals anything to the key (null: made before
      // certificates, or before the app's keys were replaced).
      dropbox: key && clinic.dropbox_version > 0 ? { version: key.version, public_key: key.public_key, stale: clinic.dropbox_stale, certificate } : null,
      limits: { max_bytes: limits.maxBytes, per_session_bytes: limits.sessionBytes, per_session_count: limits.sessionCount, days: limits.days },
    });
  });

  const out = (d: BackboneDeposit, received?: number) => ({ id: d.id, size: d.size, state: d.state, created_at: d.created_at, expires_at: d.expires_at, ...(received !== undefined ? { received } : {}) });
  /** How many bytes of an unfinished deposit the store holds; null when it no longer has it (a bucket's session that ended). */
  const receivedOf = receivedOfDeposit;
  /** The drop box's key of the version a deposit was sealed to, held by this member: a reviewer made one after it was set up has none until a new version is made. */
  const holdsKey = async (found: Found, d: BackboneDeposit) => (await store().backbone.dropboxKeysOf(found.clinic.id, found.member.id)).some(k => k.version === d.dropbox_version);

  app.get<{ Params: { cid: string } }>('/api/backbone/deposits/clinics/:cid/mine', { onRequest: patient, config: { rateLimit: { max: 3000, timeWindow: '1 minute' }, perSession: { max: 60, windowMs: MINUTE } } }, async (req, reply) => {
    const clinic = await clinicOf(req);
    if (!clinic) return gone(reply);
    return reply.send({ deposits: (await store().backbone.depositsMine(clinic.id, req.deposit!.tokenHash, 100)).map(d => out(d)) });
  });

  app.post<{ Params: { cid: string }; Body: { size?: unknown; header?: unknown; dropbox_version?: unknown } }>('/api/backbone/deposits/clinics/:cid/uploads', { onRequest: patient, config: { rateLimit: { max: 1200, timeWindow: '1 minute' }, perSession: { max: 30, windowMs: MINUTE } } }, async (req, reply) => {
    const clinic = await clinicOf(req);
    if (!clinic) return gone(reply);
    const size = Number(req.body?.size), version = Number(req.body?.dropbox_version), header = req.body?.header;
    if (!Number.isSafeInteger(size) || size < 1 || size > limits.maxBytes || !Number.isInteger(version) || version < 1 || typeof header !== 'string' || header.length === 0 || header.length > HEADER_MAX || !B64.test(header)) {
      return reply.status(400).send({ error: `the file's size in bytes (at most ${limits.maxBytes}), the drop box's key version, and the sealed header`, code: 'invalid' });
    }
    // Sent again (its answer was lost): the same deposit, with a new secret and a new token for a disk's pieces, since each is kept only as its hash; the
    // ones the lost answer carried stop working. Only the session that started it, with the same key and body, gets this.
    const again = await onlyOnce(req, reply, `deposit:${clinic.id}:${req.deposit!.tokenHash}`, bodyHash(req, String(size), String(version), header), async kept => {
      const earlier = await store().backbone.deposit(String((JSON.parse(kept) as { deposit_id?: unknown }).deposit_id ?? ''));
      const received = earlier && earlier.opened_by === req.deposit!.tokenHash && earlier.state === 'uploading' && earlier.expires_at > new Date().toISOString() ? await receivedOf(earlier) : null;
      if (!earlier || received === null) { reply.status(404).send({ error: 'the upload this request started has ended: start another', code: 'not_found' }); return; }
      const secret = randomBytes(32).toString('base64url');
      // Finished or ended since it was read: the secret before still follows it, and this one would not.
      if (!(await store().backbone.setDepositSecret(earlier.id, hashOf(secret)))) { reply.status(404).send({ error: 'the upload this request started has ended: start another', code: 'not_found' }); return; }
      let more: { url: string; headers: Record<string, string> };
      if (earlier.session) more = { url: earlier.session, headers: {} };
      else {
        const token = randomBytes(32).toString('base64url');
        await store().backbone.setDepositToken(earlier.id, hashOf(token));
        more = { url: publicUrl(`/api/backbone/deposit-uploads/${earlier.id}`), headers: { 'X-Upload-Token': token } };
      }
      reply.send({ deposit: out(earlier, received), upload: { ...more, piece_multiple: PIECE_UNIT }, secret });
    });
    if (again) return reply;
    if (clinic.dropbox_version < 1) return reply.status(409).send({ error: 'this clinic has not set its drop box up', code: 'no_dropbox' });
    if (clinic.dropbox_stale) return reply.status(409).send({ error: 'the clinic is changing its drop box key: try again later', code: 'dropbox_stale' });
    if (version !== clinic.dropbox_version) return reply.status(409).send({ error: 'seal the header to the latest version of the drop box key', code: 'dropbox_version', version: clinic.dropbox_version });
    const maxBytes = await c.roomOf(reply, clinic.app_id);
    if (maxBytes === null) return reply;
    if (resumable().kind === 'pieces' && !(await spaceFor(size))) return reply.status(507).send({ error: 'the server is short of room just now; try again later', code: 'storage_low' });
    const now = new Date();
    // The deposit's own secret, told once to whoever started it: what follows the deposit after this, never a session alone (Spine keeps its hash).
    const secret = randomBytes(32).toString('base64url');
    const d: BackboneDeposit = {
      id: randomBytes(16).toString('base64url'), clinic_id: clinic.id, opened_by: req.deposit!.tokenHash, size, state: 'uploading', dropbox_version: version, header, session: null, token_hash: null, file_id: null, record_id: null, decided_by: null, decided_at: null,
      created_at: now.toISOString(), expires_at: new Date(now.getTime() + limits.emptyMs).toISOString(), secret_hash: hashOf(secret),
    };
    let headers: Record<string, string> = {};
    if (resumable().kind === 'pieces') {
      // Spine takes the pieces itself: the token goes in a header, never in the address, so no log line holds it.
      const token = randomBytes(32).toString('base64url');
      d.token_hash = hashOf(token);
      headers = { 'X-Upload-Token': token };
    }
    // The room first (beside what is kept and on its way), then this patient's and the clinic's bounds on what waits; nothing is kept when one refuses.
    const started = await store().backbone.startDeposit(d, { maxBytes, sessionBytes: limits.sessionBytes, sessionCount: limits.sessionCount, clinicBytes: limits.clinicBytes, sessionUploading: limits.sessionUploading, uploadingBytes: Math.floor(limits.clinicBytes * limits.uploadingShare) });
    if (started === 'room') return reply.status(413).send({ error: 'the clinic holds all it may', code: 'full' });
    if (started === 'uploads') return reply.status(409).send({ error: 'this session has uploads open already: finish or cancel one before starting another', code: 'uploads_open' });
    if (started === 'caps') return reply.status(413).send({ error: 'too much of what was sent waits for review: wait for the clinic to answer, or send less', code: 'deposit_full' });
    let url: string;
    const r = resumable();
    if (r.kind === 'direct') {
      const origin = typeof req.headers.origin === 'string' && /^https?:\/\/[^/\s]+$/.test(req.headers.origin) ? req.headers.origin : null;
      try {
        url = await r.start(depositKey(d.clinic_id, d.id), size, origin);
      } catch (err) {
        await store().backbone.endDeposit(d.id);
        throw err;
      }
      await store().backbone.setDepositSession(d.id, url);
    } else {
      url = publicUrl(`/api/backbone/deposit-uploads/${d.id}`);
    }
    // What a retry gets back is made again from the row: its token is not kept, nor a bucket's address twice.
    if (req.idempotency) req.idempotency.keep = JSON.stringify({ deposit_id: d.id });
    return reply.send({ deposit: out(d, 0), upload: { url, headers, piece_multiple: PIECE_UNIT }, secret });
  });

  /**
   * A deposit sent to the clinic this session was opened for, by its id and its own secret (`X-Deposit-Secret`, told once to whoever started it): a session
   * of that clinic with the secret follows it, so a deposit whose session ended (they last two hours, an upload a day) is still finished or followed, and
   * one without it, whoever opened it, is told the deposit is not there. A deposit started before secrets (none kept) is followed by the clinic's sessions alone,
   * as it was, until it goes.
   */
  const ownDeposit = async (req: FastifyRequest<{ Params: { dep: string } }>) => {
    const d = ID.test(req.params.dep) ? await store().backbone.deposit(req.params.dep) : null;
    if (!d || d.clinic_id !== req.deposit!.clinicId) return null;
    if (d.secret_hash === null) return d;
    const given = req.headers['x-deposit-secret'];
    return typeof given === 'string' && sameHash(hashOf(given), d.secret_hash) ? d : null;
  };

  app.get<{ Params: { dep: string } }>('/api/backbone/deposits/:dep', { onRequest: patient, config: { rateLimit: { max: 6000, timeWindow: '1 minute' }, perSession: { max: 120, windowMs: MINUTE } } }, async (req, reply) => {
    const d = await ownDeposit(req);
    if (!d) return reply.status(404).send({ error: 'no such deposit', code: 'not_found' });
    const live = d.state === 'uploading' ? await liveUpload(d, new Date()) : null;
    const received = live && live.expires_at > new Date().toISOString() ? await receivedOf(live) : undefined;
    return reply.send({ deposit: out(d, received ?? undefined) });
  });

  app.post<{ Params: { dep: string } }>('/api/backbone/deposits/:dep/finish', { onRequest: patient, config: { rateLimit: { max: 1200, timeWindow: '1 minute' }, perSession: { max: 60, windowMs: MINUTE } } }, async (req, reply) => {
    const found = await ownDeposit(req);
    // Finished already (the answer was lost): the same answer again.
    if (found?.state === 'pending') return reply.send({ deposit: out(found) });
    const seen = found?.state === 'uploading' ? await liveUpload(found, new Date()) : null;
    if (!seen || seen.expires_at <= new Date().toISOString()) return reply.status(404).send({ error: 'no such upload, or its time has passed', code: 'not_found' });
    const received = await receivedOf(seen);
    if (received === null) return reply.status(404).send({ error: 'no such upload, or its time has passed', code: 'not_found' });
    if (received < seen.size) return reply.status(409).send({ error: 'not every byte has come: send the rest, then finish', code: 'incomplete', received, size: seen.size });
    const key = depositKey(seen.clinic_id, seen.id);
    const r = resumable();
    // What the store holds is what was declared, or it is not kept: the size the clinic is charged for is the size kept (a bucket may take more than it was told).
    const holds = r.kind === 'pieces' ? received : await objects().size(key);
    if (holds !== seen.size) {
      if (await store().backbone.endDeposit(seen.id)) await removeDepositBytes(seen);
      await logDeposit(seen, 'patient', 'deposit_upload_ended');
      return reply.status(409).send({ error: 'the store does not hold the size that was declared; start again', code: 'size' });
    }
    // The bytes are put in their place first: a deposit is never waiting for review (nor open to an accept) with its bytes not whole. If this fails the
    // deposit is as it was, still uploading, and the patient finishes again; if the row's write below fails, the next finish finds the object whole and
    // nothing staged, and only marks the row. Two finishes at the same moment: one renames, the other finds it done.
    if (r.kind === 'pieces' && (await r.received(key)) > 0) {
      try {
        await r.complete(key);
      } catch (err) {
        if ((await objects().size(key)) !== seen.size) throw err;
      }
    }
    const now = new Date();
    // Taken once, in one statement: it waits for review from now, for the clinic's days.
    const d = await store().backbone.finishDeposit(seen.id, now.toISOString(), new Date(now.getTime() + limits.days * 86_400_000).toISOString());
    if (!d) return reply.status(404).send({ error: 'no such upload, or its time has passed', code: 'not_found' });
    await logDeposit(d, 'patient', 'deposit_made');
    await countUse(req.log, req.deposit!.appId, { records_written: 1, bytes_written: d.size });
    return reply.send({ deposit: out(d) });
  });

  app.delete<{ Params: { dep: string } }>('/api/backbone/deposits/:dep', { onRequest: patient, config: { rateLimit: { max: 1200, timeWindow: '1 minute' }, perSession: { max: 60, windowMs: MINUTE } } }, async (req, reply) => {
    const d = await ownDeposit(req);
    if (!d || d.state !== 'uploading' || !(await discardDeposit(d, 'cancelled'))) return reply.status(404).send({ error: 'no such upload, or its time has passed', code: 'not_found' });
    return reply.send({ ok: true });
  });

  // The pieces, on a store that is a disk: the same requests a bucket's session takes, with the upload's token in `X-Upload-Token` (`uploads/pieces.ts`).
  await registerPieceRoute<BackboneDeposit>(app, {
    path: '/api/backbone/deposit-uploads/:uid', name: 'deposit',
    find: async uid => { const d = await store().backbone.deposit(uid); return d && d.state === 'uploading' ? ((await liveUpload(d, new Date())) ?? d) : null; },
    // The token proves the upload, not the person: an app that is not open, or a clinic that is gone, takes nothing more.
    stillSending: async d => {
      const clinic = await store().backbone.clinicById(d.clinic_id);
      return !!clinic && (await store().apps.byId(clinic.app_id))?.state === 'open';
    },
    discard: d => discardDeposit(d, 'ended'),
    keyOf: d => depositKey(d.clinic_id, d.id),
  });

  // ---- The clinic's side: who may review, the drop box's keys, and the review itself ----

  app.put<{ Params: { id: string }; Body: { roles?: unknown; confirm_mb?: unknown } }>('/api/backbone/clinics/:id/deposits/settings', { onRequest: c.session, config: { rateLimit: { max: 200, timeWindow: '1 hour' }, perSession: { max: 30, windowMs: HOUR } } }, async (req, reply) => {
    const found = await c.member(req, ['owner', 'admin']);
    if ('error' in found) return c.refuse(reply, found.error);
    const { roles, confirm_mb: confirm } = req.body ?? {};
    const rolesOk = roles === undefined || (Array.isArray(roles) && roles.length <= 3 && roles.every(r => REVIEW_ROLES.includes(r as BackboneRole)));
    const confirmOk = confirm === undefined || (typeof confirm === 'number' && Number.isInteger(confirm) && confirm >= 1 && confirm <= 2048);
    if (!rolesOk || !confirmOk || (roles === undefined && confirm === undefined)) return reply.status(400).send({ error: 'roles (admin, doctor, desk: who may review besides the owner) and/or confirm_mb (1 to 2048)', code: 'invalid' });
    await store().backbone.setDepositSettings(found.clinic.id, { roles: roles as BackboneRole[] | undefined, confirm_mb: confirm as number | undefined }, new Date().toISOString());
    await c.log(found.clinic.id, found.member.id, 'deposit_settings');
    const now = (await store().backbone.clinicById(found.clinic.id))!;
    return reply.send({ settings: { roles: now.deposit_roles, confirm_mb: now.deposit_confirm_mb, dropbox_stale: now.dropbox_stale } });
  });

  // The drop box's key pair of a new version (or the first), made on a reviewer's device: its public half for patients, its private half sealed to each who may review.
  app.post<{ Params: { id: string }; Body: { version?: unknown; public_key?: unknown; certificate?: unknown; wrapped?: unknown } }>('/api/backbone/clinics/:id/dropbox', { onRequest: c.session, config: { rateLimit: { max: 100, timeWindow: '1 hour' }, perSession: { max: 20, windowMs: HOUR } } }, async (req, reply) => {
    const found = await c.member(req, ['owner', 'admin']);
    if ('error' in found) return c.refuse(reply, found.error);
    const { version, public_key: pk, certificate, wrapped } = req.body ?? {};
    const list = Array.isArray(wrapped) && wrapped.length <= 500 && wrapped.every(w => w && typeof w.member_id === 'string' && typeof w.public_key === 'string' && KEY.test(w.public_key) && typeof w.wrapped === 'string' && w.wrapped.length > 0 && w.wrapped.length <= WRAPPED && B64.test(w.wrapped)) ? wrapped as Array<{ member_id: string; public_key: string; wrapped: string }> : null;
    if (typeof version !== 'number' || !Number.isInteger(version) || version < 1 || typeof pk !== 'string' || !KEY.test(pk) || !list) {
      return reply.status(400).send({ error: 'the next version, the drop box’s public key, and its private key sealed to every member who may review, with the public key each was sealed to', code: 'invalid' });
    }
    // The app vouches for the key with its registered signing key, which a patient's device pinned: a key the app did not sign is not one a patient's device seals to,
    // so none is kept (M-62). The app's server signs; the person's page, which made the key, sends it.
    const owner = await store().apps.byId(found.clinic.app_id);
    if (typeof certificate !== 'string' || !owner || !certifiedBy(owner.sign_key, dropboxKeyMessage({ app: owner.id, clinic: found.clinic.id, version, public_key: pk }), certificate)) {
      return reply.status(400).send({ error: 'the app’s certificate of this key: its signature, with the key it registered, over the app, the clinic, the version and the key', code: 'certificate' });
    }
    const done = await store().backbone.setDropbox(found.clinic.id, version, pk, certificate, list, found.member.id, new Date().toISOString());
    if (done === 'changed') return reply.status(409).send({ error: 'a reviewer’s public key is not the one this was sealed to: read the clinic again, check their new key with them, and seal to it', code: 'changed' });
    if (done !== 'ok') return reply.status(409).send({ error: done === 'stale' ? 'not the next version' : 'not every member who may review, or someone else', code: done });
    await c.log(found.clinic.id, found.member.id, 'dropbox_keyed');
    // Told to the owner and to everyone it was sealed to, by Spine and not the app: a key someone keeps for themselves is seen (M-62).
    await tellKeyChange(req.log, 'dropbox_keyed', found.clinic, req.backbone!.personId, list.map(w => w.member_id));
    return reply.send({ ok: true, version });
  });

  app.get<{ Params: { id: string } }>('/api/backbone/clinics/:id/dropbox', { onRequest: c.session, config: { rateLimit: { max: 3000, timeWindow: '1 minute' }, perSession: { max: 60, windowMs: MINUTE } } }, async (req, reply) => {
    const found = await c.member(req);
    if ('error' in found) return c.refuse(reply, found.error);
    const key = await store().backbone.dropboxKey(found.clinic.id);
    const review = mayReview(found);
    const mine = review ? await store().backbone.dropboxKeysOf(found.clinic.id, found.member.id) : [];
    const certificate = key ? certificateNow(await store().apps.byId(found.clinic.app_id), found.clinic.id, key) : null;
    return reply.send({ dropbox: {
      version: found.clinic.dropbox_version, public_key: key?.public_key ?? null, certificate, stale: found.clinic.dropbox_stale, roles: found.clinic.deposit_roles, confirm_mb: found.clinic.deposit_confirm_mb,
      // A version made before the app certified its keys, or whose certificate the app's current key does not verify (its keys were replaced since): a patient's
      // device gives it no link, so the owner or an admin makes the next version, with a certificate of the app's current key.
      needs_certificate: !!key && certificate === null,
      may_review: review, keys: mine,
      // A reviewer who holds no key of the current version waits for a new version made for them.
      needs_key: review && found.clinic.dropbox_version > 0 && !mine.some(k => k.version === found.clinic.dropbox_version),
    } });
  });

  /** The deposit named in the address, of this clinic. */
  const depositOf = async (found: Found, id: string) => {
    const d = ID.test(id) ? await store().backbone.deposit(id) : null;
    return d && d.clinic_id === found.clinic.id ? d : null;
  };
  const row = (d: BackboneDeposit) => ({ id: d.id, size: d.size, state: d.state, dropbox_version: d.dropbox_version, header: d.header, created_at: d.created_at, expires_at: d.expires_at, file_id: d.file_id, record_id: d.record_id });

  app.get<{ Params: { id: string }; Querystring: { state?: string; after?: string } }>('/api/backbone/clinics/:id/deposits', { onRequest: c.session, config: { rateLimit: { max: 3000, timeWindow: '1 minute' }, perSession: { max: 120, windowMs: MINUTE } } }, async (req, reply) => {
    const found = await c.member(req);
    if ('error' in found) return c.refuse(reply, found.error);
    if (!mayReview(found)) return reply.status(403).send({ error: 'your role does not review deposits', code: 'role' });
    const states = (typeof req.query.state === 'string' ? req.query.state.split(',') : ['pending']).filter((x): x is BackboneDepositState => (STATES as string[]).includes(x));
    const m = typeof req.query.after === 'string' ? /^(\d{4}-[^~\s]{1,40})~([A-Za-z0-9_-]{16,64})$/.exec(req.query.after) : null;
    if (states.length === 0 || (req.query.after !== undefined && !m)) return reply.status(400).send({ error: 'state: pending, accepted, rejected or expired (a comma between several); after: the `next` of the page before', code: 'invalid' });
    const rows = await store().backbone.depositsOf(found.clinic.id, states, m ? { at: m[1], id: m[2] } : null, 100);
    const last = rows.at(-1);
    // A deposit filed into a care file is that file's now: a member who may not open the file is told neither what it said nor where it went.
    const opens = new Map<string, boolean>();
    const mayOpen = async (fileId: string | null) => {
      if (!fileId) return false;
      if (!opens.has(fileId)) { const f = await store().backbone.file(found.clinic.id, fileId); opens.set(fileId, !!f && !!(await c.accessTo(found.clinic, found.member, f))); }
      return opens.get(fileId)!;
    };
    const shown = [];
    for (const d of rows) shown.push(d.state !== 'accepted' || await mayOpen(d.file_id) ? row(d) : { ...row(d), header: '', file_id: null, record_id: null });
    return reply.send({ deposits: shown, next: rows.length === 100 && last ? `${last.created_at}~${last.id}` : null });
  });

  // The deposit's bytes, streamed and Range-capable, as a record's are: a reviewer reads one that waits; once accepted it is read by whoever opens the care file.
  app.get<{ Params: { id: string; dep: string } }>('/api/backbone/clinics/:id/deposits/:dep/object', { onRequest: c.session, config: { rateLimit: { max: 6000, timeWindow: '1 minute' }, perSession: { max: 600, windowMs: MINUTE } } }, async (req, reply) => {
    const found = await c.member(req);
    if ('error' in found) return c.refuse(reply, found.error);
    const d = await depositOf(found, req.params.dep);
    if (!d || (d.state !== 'pending' && d.state !== 'accepted')) return reply.status(404).send({ error: 'no such deposit', code: 'not_found' });
    let action = 'deposit_read';
    if (d.state === 'pending') {
      if (!mayReview(found)) return reply.status(403).send({ error: 'your role does not review deposits', code: 'role' });
      if (!(await holdsKey(found, d))) return reply.status(409).send({ error: 'you hold no key of the drop box for this deposit: ask for it to be set up again', code: 'no_key' });
    } else {
      const f = d.file_id ? await store().backbone.file(found.clinic.id, d.file_id) : null;
      if (!f || !(await c.accessTo(found.clinic, found.member, f))) return reply.status(403).send({ error: 'ask to open this care file', code: 'ask' });
      action = 'read';
    }
    return c.sendObject(req, reply, {
      clinicId: d.clinic_id, key: depositKey(d.clinic_id, d.id), size: d.size, etag: `"dep-${d.id}"`, headers: {},
      logged: () => c.log(found.clinic.id, found.member.id, action, { target: d.id, ...(d.file_id ? { file: d.file_id } : {}), ...(d.record_id ? { record: d.record_id } : {}) }),
    });
  });

  // Accepting files a deposit into a care file (or a shared one) as a small record the reviewer's device sealed under the file's key, which holds the deposit's
  // key and its name and type; the bytes stay where they are, and the care file's people read them through the deposit. One deposit a call, never bulk.
  app.post<{ Params: { id: string; dep: string }; Body: { file?: unknown; key_version?: unknown; record?: unknown; confirm_size?: unknown } }>('/api/backbone/clinics/:id/deposits/:dep/accept', { onRequest: c.session, config: { rateLimit: { max: 1200, timeWindow: '1 minute' }, perSession: { max: 60, windowMs: MINUTE } } }, async (req, reply) => {
    const found = await c.member(req);
    if ('error' in found) return c.refuse(reply, found.error);
    if (!mayReview(found)) return reply.status(403).send({ error: 'your role does not review deposits', code: 'role' });
    const { file, key_version: kv, record, confirm_size: confirm } = req.body ?? {};
    const version = Number(kv);
    if (typeof file !== 'string' || !FILE.test(file) || !Number.isInteger(version) || version < 1 || typeof record !== 'string' || record.length === 0 || !B64.test(record) || record.length > Math.ceil(MANIFEST_BYTES * 4 / 3) + 4) {
      return reply.status(400).send({ error: 'the care file’s id, the key version, and the record the deposit becomes in it, sealed (64 KB at most)', code: 'invalid' });
    }
    const bytes = Buffer.from(record, 'base64url');
    if (bytes.length === 0 || bytes.length > MANIFEST_BYTES) return reply.status(400).send({ error: 'the sealed record is 64 KB at most', code: 'invalid' });
    const again = await onlyOnce(req, reply, `backbone:${found.clinic.id}:${found.member.id}`, bodyHash(req, file, String(version), record, String(confirm ?? '')));
    if (again) return reply;
    const d = await depositOf(found, req.params.dep);
    if (!d) return reply.status(404).send({ error: 'no such deposit', code: 'not_found' });
    if (d.state !== 'pending') return reply.status(409).send({ error: 'this deposit has been decided', code: 'not_pending', state: d.state });
    if (d.expires_at <= new Date().toISOString()) return reply.status(409).send({ error: 'the days this deposit waited have passed; it is removed', code: 'expired' });
    if (!(await holdsKey(found, d))) return reply.status(409).send({ error: 'you hold no key of the drop box for this deposit: ask for it to be set up again', code: 'no_key' });
    // A big one is not accepted silently: its size is said back, as the person's own word, above the clinic's limit.
    if (d.size > found.clinic.deposit_confirm_mb * 1024 * 1024 && confirm !== d.size) {
      return reply.status(409).send({ error: `this file is ${d.size} bytes; send confirm_size with that number to accept it`, code: 'confirm_large', size: d.size, confirm_mb: found.clinic.deposit_confirm_mb });
    }
    const refused = await c.mayWrite(found.clinic, found.member, file, version);
    if (refused) return reply.status(refused.status).send(refused.body);
    const existing = await store().backbone.file(found.clinic.id, file);
    const rec = { id: randomBytes(16).toString('base64url'), clinic_id: found.clinic.id, file_id: file, key_version: version, size: bytes.length, created_by: found.member.id, created_at: new Date().toISOString() };
    const maxBytes = await c.roomLeft(found.clinic.app_id);
    if (!(await store().backbone.hasRoom(found.clinic.id, rec.size, maxBytes))) return reply.status(413).send({ error: 'the clinic holds all it may', code: 'full' });
    if (!(await spaceFor(rec.size))) return reply.status(507).send({ error: 'the server is short of room just now; try again later', code: 'storage_low' });
    await objects().put(recordKey(found.clinic.id, rec.id), bytes);
    const kept = await store().backbone.putRecord(found.clinic.id, rec, maxBytes, existing?.kind ?? 'shared');
    if (kept !== 'ok') {
      await objects().remove(recordKey(found.clinic.id, rec.id));
      if (kept === 'gone') return reply.status(404).send({ error: 'the file was deleted', code: 'deleted' });
      if (kept === 'left') return reply.status(404).send({ error: 'no such clinic', code: 'not_found' });
      return kept === 'full' ? reply.status(413).send({ error: 'the clinic holds all it may', code: 'full' }) : reply.status(409).send({ error: 'the file was made a care file just now: send it again', code: 'kind' });
    }
    // The deposit is taken once: of two accepts (or an accept and a reject) at the same moment, only one has it, and the record the other made goes.
    if (!(await store().backbone.acceptDeposit(d.id, found.member.id, file, rec.id, new Date().toISOString()))) {
      await store().backbone.dropRecord(found.clinic.id, rec.id);
      await objects().remove(recordKey(found.clinic.id, rec.id));
      // The file deleted between its record and the accept: the deposit waits for another.
      if (!(await store().backbone.file(found.clinic.id, file))) return reply.status(404).send({ error: 'the file was deleted', code: 'deleted' });
      return reply.status(409).send({ error: 'this deposit has been decided', code: 'not_pending' });
    }
    await c.log(found.clinic.id, found.member.id, 'deposit_accepted', { target: d.id, file, record: rec.id });
    return reply.send({ deposit: { id: d.id, state: 'accepted', file_id: file, record_id: rec.id }, record: { id: rec.id, file_id: file, key_version: version, size: rec.size, created_at: rec.created_at } });
  });

  app.post<{ Params: { id: string; dep: string } }>('/api/backbone/clinics/:id/deposits/:dep/reject', { onRequest: c.session, config: { rateLimit: { max: 1200, timeWindow: '1 minute' }, perSession: { max: 60, windowMs: MINUTE } } }, async (req, reply) => {
    const found = await c.member(req);
    if ('error' in found) return c.refuse(reply, found.error);
    if (!mayReview(found)) return reply.status(403).send({ error: 'your role does not review deposits', code: 'role' });
    const again = await onlyOnce(req, reply, `backbone:${found.clinic.id}:${found.member.id}`, bodyHash(req, req.params.dep));
    if (again) return reply;
    const d = await depositOf(found, req.params.dep);
    if (!d) return reply.status(404).send({ error: 'no such deposit', code: 'not_found' });
    if (d.state === 'pending' && !(await holdsKey(found, d))) return reply.status(409).send({ error: 'you hold no key of the drop box for this deposit: ask for it to be set up again', code: 'no_key' });
    // Taken once, in one statement; its bytes leave the clinic's count in it, and go from the store after.
    const closed = await store().backbone.closeDeposit(d.id, 'rejected', found.member.id, new Date().toISOString());
    if (!closed) return reply.status(409).send({ error: 'this deposit has been decided', code: 'not_pending', state: d.state });
    await removeDepositBytes(closed);
    await c.log(found.clinic.id, found.member.id, 'deposit_rejected', { target: d.id });
    return reply.send({ deposit: { id: d.id, state: 'rejected' } });
  });
}
