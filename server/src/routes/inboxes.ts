import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { getAccountsStore } from 'spine-core/store/index.js';
import { requireAuth } from 'spine-core/routes/middleware.js';
import type { InboxRecord } from 'spine-core/store/types.js';
import { mailAfter } from '../identity/index.js';
import { recipientOf } from '../mail/i18n.js';
import { inboxMail } from '../practices/mail.js';
import { countUse } from '../apps/usage.js';
import { noteApp } from '../apps/events.js';
import { windowCounter, type WindowLimit } from '../rate-limit.js';
import { bodyHash, keepAnswers, onlyOnce } from '../idempotency.js';
import { historyEnds, inboxLimits, studyLimits, type InboxLimits } from '../config.js';
import { objects } from '../objects/index.js';
import { RangeNotSatisfiable } from '../objects/types.js';
import { rangeAsked, rangeRefused, streamedHeaders } from '../ranges.js';
import { UPLOAD_MS, PIECE_UNIT, registerPieceRoute } from '../uploads/pieces.js';
import { discardStudy, endInbox, studyKey } from '../inbox-studies.js';
import { spaceFor } from '../disk-space.js';
import { logFailure } from '../failure.js';
import { publicUrl } from 'spine-core/config.js';
import { hashOf } from '../apps/tokens.js';
import { readSlots } from '../read-slots.js';
import type { InboxStudyRecord } from 'spine-core/store/types.js';

/**
 * A clinic's software a patient allowed (docs/integrations.md, SECURITY.md **M-60**, **M-61**). When the patient allows a registered app to send them
 * visits ("Sign in with Spine", `routes/apps.ts`), their device makes an inbox: a key pair (its private half sealed under the account key), and a
 * token it seals to the app with the rest of what the app may know. The clinic then sends each visit's
 * documents, or asks for a link for the visit, sealed to the inbox's key, with the token as its only proof: it has no account. The patient's device
 * takes what was sent in, and answers a request with a box only the clinic's key opens. The server keeps the token's hash, sealed bytes and times.
 */
const ID = /^[A-Za-z0-9_-]{16,64}$/;
/** What the patient's device says of a delivery it removes (docs/integrations.md, "What happened"): coarse, and the patient's device's word. */
const OUTCOMES = new Set(['taken', 'partly', 'refused']);
const REFUSALS = new Set(['form', 'signature', 'certificate', 'other']);
const B64 = /^[A-Za-z0-9_-]+$/;
const KEY_BYTES = 64;
const SEALED_KEY_BYTES = 200;
const PIN_BYTES = 400;
/** One delivery: eight megabytes sealed, in base64. */
const DELIVERY_BYTES = 11_200_000;
/** How many inboxes an account may have open: one account cannot fill the server with them. What may wait in them, and in all of one account's, is `inboxLimits` (`config.ts`). */
const OPEN_INBOXES = 10;
/** The most sealed bytes the device is given in one reply when it asks what waits: more is asked for once these are taken in. */
export const REPLY_BODIES = 20_000_000;
const REPLY_BYTES = 4_000;
const MINUTE = 60_000;
/**
 * A clinic's calls to a patient's inbox, counted three ways. The token is checked before any of the body is read, and a call without a good one is
 * counted for the address it came from: sixty an hour, then 429, so no one sends heavy bodies, or tries tokens, without end. A call with a good
 * token is counted for its inbox (sixty deliveries an hour, 120 looks a minute), never for the address, so a clinic's server sending every patient's
 * visits from one address is limited for each patient, not for all of them together, and nobody who knows an inbox's id can use up its count. Each
 * route also has a limit for the address, twenty times the inbox's, against floods. Counted where the server's limits are (`SPINE_LIMITS`, `limits.ts`): in the
 * process, or in the database for every instance.
 */
const REFUSED: WindowLimit = { max: 60, windowMs: 60 * MINUTE };
declare module 'fastify' {
  interface FastifyRequest { clinicInbox?: InboxRecord }
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const tokenOf = (req: FastifyRequest): string | null => {
  const header = req.headers.authorization;
  const m = typeof header === 'string' ? /^Bearer ([A-Za-z0-9_-]{32,128})$/.exec(header) : null;
  return m ? m[1] : null;
};
const inboxOut = (i: InboxRecord & { waiting?: number }) => ({
  id: i.id, label: i.label, profile_id: i.profile_id, public_key: i.public_key, sealed_private_key: i.sealed_private_key, clinic_pin: i.clinic_pin, app_id: i.app_id, state: i.state, created_at: i.created_at, ended_at: i.ended_at, last_at: i.last_at, waiting: i.waiting ?? 0,
});

/**
 * An inbox as the patient's device sends it, when they allow a clinic's app to send them visits (`routes/apps.ts`): its id, whose records, its key
 * twice (the private half sealed under the account key), its token's hash, and the app's signing key pinned under the account key. Null when any
 * part is not what it may be.
 */
export function inboxFields(b: Record<string, unknown> | undefined): { id: string; profile_id: string; public_key: string; sealed_private_key: string; token_hash: string; clinic_pin: string } | null {
  if (!b || typeof b.id !== 'string' || !ID.test(b.id) || typeof b.profile_id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(b.profile_id) || typeof b.public_key !== 'string' || !B64.test(b.public_key) || b.public_key.length > KEY_BYTES
    || typeof b.sealed_private_key !== 'string' || !B64.test(b.sealed_private_key) || b.sealed_private_key.length > SEALED_KEY_BYTES || typeof b.token_hash !== 'string' || !/^[0-9a-f]{64}$/.test(b.token_hash)
    || typeof b.clinic_pin !== 'string' || !B64.test(b.clinic_pin) || b.clinic_pin.length > PIN_BYTES) return null;
  return { id: b.id, profile_id: b.profile_id, public_key: b.public_key, sealed_private_key: b.sealed_private_key, token_hash: b.token_hash, clinic_pin: b.clinic_pin };
}

/** How many inboxes an account may have open at once: one account cannot fill the server with them. */
export const OPEN_INBOXES_LIMIT = OPEN_INBOXES;

/** A clinic's software may run in a page of its own origin: its three routes answer any origin, carry no cookie, and say so. */
function openToClinics(reply: FastifyReply): FastifyReply {
  return reply.header('Access-Control-Allow-Origin', '*').header('Access-Control-Allow-Headers', 'Authorization, Content-Type, Content-Range, Idempotency-Key, X-Upload-Token').header('Access-Control-Expose-Headers', 'Idempotent-Replayed, Range').header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS').header('Cache-Control', 'no-store');
}

export async function inboxRoutes(app: FastifyInstance) {
  const limits = inboxLimits();
  /** What this inbox may take: the larger limits for the first hours of its life and for a window its patient opened (a patient is sent their whole history), then the usual. */
  const limitsOf = (inbox: InboxRecord): InboxLimits => (Date.now() < historyEnds(inbox, limits.historyMs) ? limits.history : limits.normal);
  const store = () => getAccountsStore();
  const study = studyLimits();
  // A delivery sent again with its Idempotency-Key answers the first's id, and is not delivered twice (`idempotency.ts`).
  keepAnswers(app);

  // ---- The patient's side ----

  app.get('/api/inboxes', { preHandler: [requireAuth] }, async (req, reply) => {
    return reply.header('Cache-Control', 'no-store').send({ inboxes: (await store().inboxes.list(req.userId)).map(inboxOut) });
  });

  app.post<{ Params: { id: string } }>('/api/inboxes/:id/end', { preHandler: [requireAuth] }, async (req, reply) => {
    const inbox = (await store().inboxes.list(req.userId)).find(i => i.id === req.params.id);
    // What the clinic was sending, and what waits to be taken, goes with it, bytes and rows (`endInbox`).
    const done = await endInbox(req.userId, req.params.id, new Date().toISOString());
    if (done && inbox?.app_id) await noteApp(req.log, req.userId, inbox.app_id, 'inbox_ended', null, inbox.id);
    return done ? reply.send({ ok: true }) : reply.status(404).send({ error: 'no such inbox' });
  });

  app.put<{ Params: { id: string }; Body: { pin?: unknown } }>('/api/inboxes/:id/pin', { preHandler: [requireAuth] }, async (req, reply) => {
    const pin = req.body?.pin;
    if (typeof pin !== 'string' || !B64.test(pin) || pin.length > PIN_BYTES) return reply.status(400).send({ error: 'a sealed pin' });
    // A pin is kept once: a later one would let whoever holds the token swap the clinic's key.
    const done = await store().inboxes.pin(req.userId, req.params.id, pin);
    return done ? reply.send({ ok: true }) : reply.status(409).send({ error: 'this inbox has a pin', code: 'pinned' });
  });

  app.get<{ Params: { id: string } }>('/api/inboxes/:id/deliveries', { preHandler: [requireAuth] }, async (req, reply) => {
    // A reply holds at most `REPLY_BODIES` of sealed bodies (the first that fit, in the order sent) and says `more`: the device takes them out and asks again, so
    // a history of hundreds of megabytes never travels, or is held in memory, in one.
    const { deliveries, more } = await store().inboxes.deliveriesPage(req.userId, req.params.id, REPLY_BODIES);
    return reply.header('Cache-Control', 'no-store').send({ deliveries: deliveries.map(d => ({ id: d.id, body: d.body, created_at: d.created_at })), more });
  });

  // The device removes a delivery it has taken in, taken in part, or refused, and says which (`outcome`, with `reason` for a refusal and `skipped` for what was left
  // out): the app's feed then says what the patient has, not only that the inbox no longer holds it. A device that says nothing (an older one) took it.
  app.delete<{ Params: { id: string; delivery: string }; Querystring: { outcome?: string; reason?: string; skipped?: string } }>('/api/inboxes/:id/deliveries/:delivery', { preHandler: [requireAuth] }, async (req, reply) => {
    const outcome = req.query.outcome ?? 'taken';
    // `reason` is read for a refusal and `skipped` for a visit taken in part, and ignored otherwise: a stray one must not keep a delivery in the inbox.
    const reason = outcome === 'refused' ? (req.query.reason ?? 'other') : 'other';
    const skipped = outcome === 'partly' ? Number(req.query.skipped) : 0;
    if (!OUTCOMES.has(outcome) || !REFUSALS.has(reason) || (outcome === 'partly' && (!Number.isInteger(skipped) || skipped < 1 || skipped > 1000))) return reply.status(400).send({ error: 'outcome: taken, partly (with skipped) or refused (with a reason)', code: 'invalid' });
    const taken = await store().inboxes.take(req.userId, req.params.id, req.params.delivery);
    if (taken) {
      // The app is told its visit arrived, or that it was refused (its feed), by the id it was given when it sent it.
      const inbox = (await store().inboxes.list(req.userId)).find(i => i.id === req.params.id);
      if (inbox?.app_id) {
        if (outcome === 'refused') await noteApp(req.log, req.userId, inbox.app_id, 'refused', req.params.delivery, inbox.id, { reason });
        else await noteApp(req.log, req.userId, inbox.app_id, 'taken', req.params.delivery, inbox.id, outcome === 'partly' ? { skipped } : null);
      }
    }
    return reply.send({ ok: true });
  });

  app.post<{ Params: { id: string }; Body: { body?: unknown } }>('/api/inboxes/:id/replies', { preHandler: [requireAuth], config: { rateLimit: { max: 60, timeWindow: '1 hour' } } }, async (req, reply) => {
    const body = req.body?.body;
    if (typeof body !== 'string' || !B64.test(body) || body.length > REPLY_BYTES) return reply.status(400).send({ error: 'a sealed reply' });
    const done = await store().inboxes.reply(req.userId, req.params.id, { id: randomUUID(), inbox_id: req.params.id, body, created_at: new Date().toISOString() });
    return done ? reply.send({ ok: true }) : reply.status(404).send({ error: 'no such open inbox' });
  });

  // ---- The clinic's software: the inbox's token is its only proof ----

  const clinic = async (req: FastifyRequest<{ Params: { id: string } }>): Promise<InboxRecord | null> => {
    const token = tokenOf(req);
    if (!token || !ID.test(req.params.id)) return null;
    const inbox = await store().inboxes.byToken(req.params.id, sha256(token));
    if (inbox?.state !== 'open') return null;
    // An inbox made for a registered app works only while the app is open: one the support job closed, or that waits after a change, sends nothing.
    if (inbox.app_id && (await store().apps.byId(inbox.app_id))?.state !== 'open') return null;
    return inbox;
  };

  const refused = windowCounter('inbox refused calls');
  const perInbox = windowCounter('inbox calls');
  /** Before the body is read: the inbox the token opens, then that inbox's own count for the route (`limit`). */
  const gate = (limit: WindowLimit | ((inbox: InboxRecord) => WindowLimit)) => async (req: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
    const inbox = await clinic(req);
    if (!inbox) {
      if (await refused.over(`ip:${req.ip}`, REFUSED)) return openToClinics(reply).status(429).send({ error: 'too many requests, try again later', code: 'rate_limited' });
      return openToClinics(reply).status(404).send({ error: 'no such open inbox', code: 'not_found' });
    }
    if (await perInbox.over(`${req.routeOptions.url}:${inbox.id}`, typeof limit === 'function' ? limit(inbox) : limit)) return openToClinics(reply).status(429).send({ error: 'too many requests, try again later', code: 'rate_limited' });
    req.clinicInbox = inbox;
  };

  app.options('/api/inbox/:id', async (_req, reply) => openToClinics(reply).status(204).send());
  app.options('/api/inbox/:id/deliveries', async (_req, reply) => openToClinics(reply).status(204).send());
  app.options('/api/inbox/:id/replies', async (_req, reply) => openToClinics(reply).status(204).send());

  // Whether the inbox is open: a clinic's software asks before it sends, and stops when the patient ended it. A closed or unknown one is one 404.
  app.get<{ Params: { id: string } }>('/api/inbox/:id', { onRequest: gate({ max: 120, windowMs: MINUTE }), config: { rateLimit: { max: 2400, timeWindow: '1 minute' } } }, async (req, reply) => {
    return openToClinics(reply).send({ state: 'open', public_key: req.clinicInbox!.public_key });
  });

  app.post<{ Params: { id: string }; Body: { body?: unknown } }>('/api/inbox/:id/deliveries', {
    bodyLimit: DELIVERY_BYTES + 1_000, onRequest: gate(inbox => ({ max: limitsOf(inbox).perHour, windowMs: 60 * MINUTE })),
    // The address's own limit is twenty times the usual inbox's, or, while the first day of an inbox is on (`SPINE_INBOX_HISTORY_HOURS`), four times a history's hour if that is more: one clinic's server sends every patient's history from one address.
    config: { rateLimit: { max: limits.historyMs > 0 ? Math.max(1200, 4 * limits.history.perHour) : 1200, timeWindow: '1 hour' } },
  }, async (req, reply) => {
    const inbox = req.clinicInbox!;
    const body = req.body?.body;
    if (typeof body !== 'string' || !B64.test(body) || body.length > DELIVERY_BYTES) return openToClinics(reply).status(400).send({ error: 'a sealed delivery, at most eight megabytes' });
    const again = await onlyOnce(req, openToClinics(reply), `inbox:${inbox.id}`, bodyHash(req, body));
    if (again) return reply;
    const at = new Date().toISOString();
    const id = randomUUID();
    const before = (await store().inboxes.list(inbox.user_id)).find(i => i.id === inbox.id)?.waiting ?? 0;
    const may = limitsOf(inbox);
    const done = await store().inboxes.deliver(inbox.id, { id, inbox_id: inbox.id, body, size: body.length, created_at: at }, may.waiting, may.bytes, may.accountBytes, { totalBytes: limits.totalBytes, appBytes: limits.appBytes });
    if (done === 'full') return openToClinics(reply).status(429).send({ error: 'the inbox is full until the patient’s device takes in what waits', code: 'full' });
    if (inbox.app_id) {
      await countUse(req.log, inbox.app_id, { deliveries: 1, delivery_bytes: body.length });
      await noteApp(req.log, inbox.user_id, inbox.app_id, 'sent', id, inbox.id);
    }
    // The patient is told something arrived, once while things wait, with nothing of who sent it or what (SECURITY.md P8).
    if (before === 0) {
      const owner = await store().users.findById(inbox.user_id);
      if (owner) mailAfter(owner.id, inboxMail(recipientOf(owner)), 'inbox_delivery');
    }
    return openToClinics(reply).send({ ok: true, id, at });
  });

  // ---- A large file in a visit: the clinic's side. Started with the inbox's token, sent in pieces (to Spine on a disk, to the bucket's own session
  // on a bucket), finished, and then named in a visit's envelope; the patient's device takes it in from its own side, below. ----

  app.options('/api/inbox/:id/studies', async (_req, reply) => openToClinics(reply).status(204).send());
  app.options('/api/inbox/:id/studies/:sid', async (_req, reply) => openToClinics(reply).status(204).send());
  app.options('/api/inbox/:id/studies/:sid/finish', async (_req, reply) => openToClinics(reply).status(204).send());
  app.options('/api/inbox/studies/:uid', async (_req, reply) => openToClinics(reply).status(204).send());
  // The pieces come from a staff browser straight to Spine: their answers say any origin may read them.
  app.addHook('onRequest', async (req, reply) => { if (req.url.startsWith('/api/inbox/studies/')) openToClinics(reply); });

  const studyOut = (st: InboxStudyRecord, received: number) => ({ id: st.id, size: st.size, received, state: st.state, expires_at: st.expires_at });
  /** How many bytes of a study the store holds; null when it no longer has it (a bucket's session that ended). */
  const studyReceived = async (st: InboxStudyRecord): Promise<number | null> => {
    const r = objects().resumable;
    if (r.kind === 'direct') return st.session ? r.received(st.session, st.size) : null;
    // On a disk, what is staged, or, for a study whose bytes were put in their place and not yet marked ready, the object.
    const staged = await r.received(studyKey(st.inbox_id, st.id));
    return staged > 0 ? staged : ((await objects().size(studyKey(st.inbox_id, st.id))) ?? 0);
  };
  /** This inbox's study, still in its time. */
  const ownStudy = async (inbox: InboxRecord, id: string) => {
    const st = ID.test(id) ? await store().inboxes.study(id) : null;
    return st && st.inbox_id === inbox.id && st.expires_at > new Date().toISOString() ? st : null;
  };
  const gone = (reply: FastifyReply) => openToClinics(reply).status(404).send({ error: 'no such study of this inbox, or its time has passed', code: 'not_found' });

  app.post<{ Params: { id: string }; Body: { size?: unknown } }>('/api/inbox/:id/studies', {
    onRequest: gate({ max: 30, windowMs: 60 * MINUTE }), config: { rateLimit: { max: 600, timeWindow: '1 hour' } },
  }, async (req, reply) => {
    const inbox = req.clinicInbox!;
    const size = Number(req.body?.size);
    if (!Number.isSafeInteger(size) || size < 1) return openToClinics(reply).status(400).send({ error: 'in the body, the size in bytes of the sealed study', code: 'invalid' });
    if (size > study.sealedBytes) return openToClinics(reply).status(413).send({ error: `a study is ${Math.floor(study.sealedBytes / 1024 / 1024)} MB at most, sealed`, code: 'too_big' });
    // Sent again (its answer was lost): the same study, with a new token for a disk's pieces, since a token is kept only as its hash.
    const again = await onlyOnce(req, openToClinics(reply), `inbox:${inbox.id}`, bodyHash(req, 'study', String(size)), async kept => {
      const earlier = await ownStudy(inbox, String((JSON.parse(kept) as { study_id?: unknown }).study_id ?? ''));
      const received = earlier?.state === 'sending' ? await studyReceived(earlier) : null;
      if (!earlier || received === null) { openToClinics(reply).status(404).send({ error: 'the study this request started has ended: start another', code: 'not_found' }); return; }
      let more: { url: string; headers: Record<string, string> };
      if (earlier.session) more = { url: earlier.session, headers: {} };
      else {
        const token = randomBytes(32).toString('base64url');
        await store().inboxes.setStudyToken(earlier.id, hashOf(token));
        more = { url: publicUrl(`/api/inbox/studies/${earlier.id}`), headers: { 'X-Upload-Token': token } };
      }
      openToClinics(reply).send({ study: { ...studyOut(earlier, received), ...more, piece_multiple: PIECE_UNIT } });
    });
    if (again) return reply;
    const resumable = objects().resumable;
    if (resumable.kind === 'pieces' && !(await spaceFor(size))) return openToClinics(reply).status(507).send({ error: 'the server is short of room just now; try again later', code: 'storage_low' });
    const now = new Date();
    const st: InboxStudyRecord = {
      id: randomBytes(16).toString('base64url'), inbox_id: inbox.id, user_id: inbox.user_id, size, session: null, token_hash: null, state: 'sending',
      created_at: now.toISOString(), expires_at: new Date(now.getTime() + UPLOAD_MS).toISOString(),
    };
    let headers: Record<string, string> = {};
    if (resumable.kind === 'pieces') {
      // Spine takes the pieces itself: the token goes in a header, never in the address, so no log line holds it.
      const token = randomBytes(32).toString('base64url');
      st.token_hash = hashOf(token);
      headers = { 'X-Upload-Token': token };
    }
    // Room beside what waits in this inbox and the account's, taken in one statement, before a bucket's session exists to be left behind.
    if (!(await store().inboxes.startStudy(st, study.perInbox, study.accountBytes, study.appBytes))) {
      return openToClinics(reply).status(429).send({ error: 'the inbox, the patient’s inboxes together or the app’s studies together hold all they may until what waits is taken in or its time passes', code: 'full' });
    }
    let url: string;
    if (resumable.kind === 'direct') {
      const origin = typeof req.headers.origin === 'string' && /^https?:\/\/[^/\s]+$/.test(req.headers.origin) ? req.headers.origin : null;
      let session: string | null = null;
      try {
        session = await resumable.start(studyKey(st.inbox_id, st.id), size, origin);
        await store().inboxes.setStudySession(st.id, session);
      } catch (err) {
        // A session whose address could not be kept would be left without a row: it is ended, and the room given back.
        if (session) await resumable.cancel(session).catch(logFailure('ending a bucket upload session whose address could not be kept', { study: st.id }));
        await store().inboxes.endStudy(st.id);
        throw err;
      }
      url = session;
    } else {
      url = publicUrl(`/api/inbox/studies/${st.id}`);
    }
    if (req.idempotency) req.idempotency.keep = JSON.stringify({ study_id: st.id });
    return openToClinics(reply).send({ study: { ...studyOut(st, 0), url, headers, piece_multiple: PIECE_UNIT } });
  });

  app.get<{ Params: { id: string; sid: string } }>('/api/inbox/:id/studies/:sid', { onRequest: gate({ max: 600, windowMs: MINUTE }), config: { rateLimit: { max: 12_000, timeWindow: '1 minute' } } }, async (req, reply) => {
    const st = await ownStudy(req.clinicInbox!, req.params.sid);
    const received = st ? (st.state === 'ready' ? st.size : await studyReceived(st)) : null;
    if (!st || received === null) return gone(reply);
    return openToClinics(reply).send({ study: studyOut(st, received) });
  });

  app.post<{ Params: { id: string; sid: string } }>('/api/inbox/:id/studies/:sid/finish', { onRequest: gate({ max: 120, windowMs: MINUTE }), config: { rateLimit: { max: 2400, timeWindow: '1 minute' } } }, async (req, reply) => {
    const inbox = req.clinicInbox!;
    const done = (st: InboxStudyRecord) => openToClinics(reply).send({ study: studyOut(st, st.size) });
    const seen = await ownStudy(inbox, req.params.sid);
    if (seen?.state === 'ready') return done(seen);
    const received = seen ? await studyReceived(seen) : null;
    if (!seen || received === null) return gone(reply);
    if (received < seen.size) return openToClinics(reply).status(409).send({ error: 'not every byte has come: send the rest, then finish', code: 'incomplete', received, size: seen.size });
    const key = studyKey(seen.inbox_id, seen.id);
    const resumable = objects().resumable;
    // What the store holds is what was declared, or nothing is kept: a bucket may take more bytes than its session was told; this is where that is refused.
    const holds = resumable.kind === 'pieces' ? received : await objects().size(key);
    if (holds !== seen.size) {
      await discardStudy(seen);
      return openToClinics(reply).status(409).send({ error: 'the store does not hold the size that was declared; start again', code: 'size' });
    }
    // The bytes are put in their place first and the row marked after: a finish cut off between them is repaired by the next (the object is there whole and
    // nothing is staged), where the other order left a ready study with no object. Two finishes at the same moment: one renames, the other finds it done.
    if (resumable.kind === 'pieces' && (await resumable.received(key)) > 0) {
      try {
        await resumable.complete(key);
      } catch (err) {
        if ((await objects().size(key)) !== seen.size) throw err;
      }
    }
    // Marked once; the loser of two finishes at the same moment gets the winner's answer.
    if (!(await store().inboxes.finishStudy(seen.id, inbox.id, new Date(Date.now() + study.readyMs).toISOString()))) {
      const again = await ownStudy(inbox, seen.id);
      return again?.state === 'ready' ? done(again) : gone(reply);
    }
    return done((await store().inboxes.study(seen.id))!);
  });

  app.delete<{ Params: { id: string; sid: string } }>('/api/inbox/:id/studies/:sid', { onRequest: gate({ max: 120, windowMs: MINUTE }), config: { rateLimit: { max: 2400, timeWindow: '1 minute' } } }, async (req, reply) => {
    const st = await ownStudy(req.clinicInbox!, req.params.sid);
    if (!st || !(await discardStudy(st))) return gone(reply);
    return openToClinics(reply).send({ ok: true });
  });

  // The pieces on a disk: the same requests a bucket's session takes, with the study's token in `X-Upload-Token` (`uploads/pieces.ts`).
  await registerPieceRoute<InboxStudyRecord>(app, {
    path: '/api/inbox/studies/:uid', name: 'inbox study',
    find: async uid => { const st = await store().inboxes.study(uid); return st?.state === 'sending' ? st : null; },
    stillSending: async st => {
      const inbox = (await store().inboxes.list(st.user_id)).find(i => i.id === st.inbox_id);
      return !!inbox && inbox.state === 'open' && (!inbox.app_id || (await store().apps.byId(inbox.app_id))?.state === 'open');
    },
    discard: st => discardStudy(st),
    keyOf: st => studyKey(st.inbox_id, st.id),
  });

  // ---- The patient's device: what it may take in. A session, the account's own inbox; read in ranges, so a cut-off read goes on from where it stopped. ----

  /** The ready study of one of the account's own open inboxes. */
  const mine = async (userId: string, inboxId: string, studyId: string) => {
    const st = ID.test(studyId) ? await store().inboxes.study(studyId) : null;
    if (!st || st.user_id !== userId || st.inbox_id !== inboxId || st.state !== 'ready' || st.expires_at <= new Date().toISOString()) return null;
    return st;
  };
  app.get<{ Params: { id: string; sid: string } }>('/api/inboxes/:id/studies/:sid', { preHandler: [requireAuth] }, async (req, reply) => {
    const st = await mine(req.userId, req.params.id, req.params.sid);
    if (!st) return reply.status(404).send({ error: 'no such study, or its time has passed', code: 'not_found' });
    return reply.header('Cache-Control', 'no-store').send({ study: { id: st.id, size: st.size, expires_at: st.expires_at } });
  });

  // The sealed bytes, whole or a range (`Range`, `If-Range`): the same read as a vault object, with the account's read slots.
  app.get<{ Params: { id: string; sid: string } }>('/api/inboxes/:id/studies/:sid/object', { preHandler: [requireAuth], config: { rateLimit: { max: 6000, timeWindow: '1 minute' } } }, async (req, reply) => {
    const st = await mine(req.userId, req.params.id, req.params.sid);
    if (!st) return reply.status(404).send({ error: 'no such study, or its time has passed', code: 'not_found' });
    const etag = `"${st.id}"`;
    // Streamed, and no more reads open at once than one account may have (S-58): the study is never held whole in memory.
    const release = readSlots.take(`study:${req.userId}`);
    if (!release) return reply.status(429).send({ error: 'too many reads are open at once; try again in a moment', code: 'too_many_reads' });
    let opened: Awaited<ReturnType<ReturnType<typeof objects>['stream']>>;
    try {
      opened = await objects().stream(studyKey(st.inbox_id, st.id), rangeAsked(req.headers, etag));
    } catch (err) {
      release();
      if (err instanceof RangeNotSatisfiable) return rangeRefused(reply, err.size);
      throw err;
    }
    if (!opened) { release(); return reply.status(404).send({ error: 'no such study, or its time has passed', code: 'not_found' }); }
    opened.body.once('close', release);
    opened.body.on('error', err => req.log.error({ err }, 'a study could not be read to the end'));
    return streamedHeaders(reply, opened, etag).header('content-type', 'application/octet-stream').header('cache-control', 'no-store').send(opened.body);
  });

  // The patient's device has taken the study in, or the person declined it: its bytes and row go. Taken once: a second call finds nothing.
  // The device says which (`outcome`: taken or declined) and, if it knows, the visit's delivery id: the app's feed then says what became of the file.
  app.delete<{ Params: { id: string; sid: string }; Querystring: { outcome?: string; delivery?: string } }>('/api/inboxes/:id/studies/:sid', { preHandler: [requireAuth] }, async (req, reply) => {
    const { outcome, delivery } = req.query;
    if ((outcome !== undefined && outcome !== 'taken' && outcome !== 'declined') || (delivery !== undefined && !ID.test(delivery))) return reply.status(400).send({ error: 'outcome: taken or declined; delivery: the visit’s delivery id', code: 'invalid' });
    const st = await mine(req.userId, req.params.id, req.params.sid);
    if (!st || !(await discardStudy(st))) return reply.status(404).send({ error: 'no such study, or its time has passed', code: 'not_found' });
    if (outcome) {
      const inbox = (await store().inboxes.list(req.userId)).find(i => i.id === st.inbox_id);
      if (inbox?.app_id) await noteApp(req.log, req.userId, inbox.app_id, outcome === 'taken' ? 'study_taken' : 'study_declined', delivery ?? null, inbox.id, { study: st.id });
    }
    return reply.send({ ok: true });
  });

  app.get<{ Params: { id: string } }>('/api/inbox/:id/replies', { onRequest: gate({ max: 120, windowMs: MINUTE }), config: { rateLimit: { max: 2400, timeWindow: '1 minute' } } }, async (req, reply) => {
    const replies = await store().inboxes.takeReplies(req.clinicInbox!.id);
    return openToClinics(reply).send({ replies: replies.map(r => ({ body: r.body, at: r.created_at })) });
  });
}
