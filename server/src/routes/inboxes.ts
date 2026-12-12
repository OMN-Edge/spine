import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { createHash, randomUUID } from 'node:crypto';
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
import { inboxLimits, type InboxLimits } from '../config.js';

/**
 * A clinic's software a patient allowed (docs/integrations.md, SECURITY.md **M-60**, **M-61**). When the patient allows a registered app to send them
 * visits ("Sign in with Spine", `routes/apps.ts`), their device makes an inbox: a key pair (its private half sealed under the account key), and a
 * token it seals to the app with the rest of what the app may know. The clinic then sends each visit's
 * documents, or asks for a link for the visit, sealed to the inbox's key, with the token as its only proof: it has no account. The patient's device
 * takes what was sent in, and answers a request with a box only the clinic's key opens. The server keeps the token's hash, sealed bytes and times.
 */
const ID = /^[A-Za-z0-9_-]{16,64}$/;
const B64 = /^[A-Za-z0-9_-]+$/;
const KEY_BYTES = 64;
const SEALED_KEY_BYTES = 200;
const PIN_BYTES = 400;
/** One delivery: eight megabytes sealed, in base64. */
const DELIVERY_BYTES = 11_200_000;
/** How many inboxes an account may have open: one account cannot fill the server with them. What may wait in them, and in all of one account's, is `inboxLimits` (`config.ts`). */
const OPEN_INBOXES = 10;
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
  return reply.header('Access-Control-Allow-Origin', '*').header('Access-Control-Allow-Headers', 'Authorization, Content-Type, Idempotency-Key').header('Access-Control-Expose-Headers', 'Idempotent-Replayed').header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS').header('Cache-Control', 'no-store');
}

export async function inboxRoutes(app: FastifyInstance) {
  const limits = inboxLimits();
  /** What this inbox may take: the larger limits for the first hours of its life (a patient who has just connected is sent their whole history), then the usual. */
  const limitsOf = (inbox: InboxRecord): InboxLimits => (Date.now() - Date.parse(inbox.created_at) < limits.historyMs ? limits.history : limits.normal);
  const store = () => getAccountsStore();
  // A delivery sent again with its Idempotency-Key answers the first's id, and is not delivered twice (`idempotency.ts`).
  keepAnswers(app);

  // ---- The patient's side ----

  app.get('/api/inboxes', { preHandler: [requireAuth] }, async (req, reply) => {
    return reply.header('Cache-Control', 'no-store').send({ inboxes: (await store().inboxes.list(req.userId)).map(inboxOut) });
  });

  app.post<{ Params: { id: string } }>('/api/inboxes/:id/end', { preHandler: [requireAuth] }, async (req, reply) => {
    const inbox = (await store().inboxes.list(req.userId)).find(i => i.id === req.params.id);
    const done = await store().inboxes.end(req.userId, req.params.id, new Date().toISOString());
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
    const deliveries = await store().inboxes.deliveries(req.userId, req.params.id);
    return reply.header('Cache-Control', 'no-store').send({ deliveries: deliveries.map(d => ({ id: d.id, body: d.body, created_at: d.created_at })) });
  });

  app.delete<{ Params: { id: string; delivery: string } }>('/api/inboxes/:id/deliveries/:delivery', { preHandler: [requireAuth] }, async (req, reply) => {
    const taken = await store().inboxes.take(req.userId, req.params.id, req.params.delivery);
    if (taken) {
      // The app is told its visit arrived (its feed), by the id it was given when it sent it.
      const inbox = (await store().inboxes.list(req.userId)).find(i => i.id === req.params.id);
      if (inbox?.app_id) await noteApp(req.log, req.userId, inbox.app_id, 'taken', req.params.delivery, inbox.id);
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
    // The address's own limit stays at twenty times the usual inbox's, or four times a history's hour, whichever is more: one clinic's server sends every patient's history from one address.
    config: { rateLimit: { max: Math.max(1200, 4 * limits.history.perHour), timeWindow: '1 hour' } },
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
    const done = await store().inboxes.deliver(inbox.id, { id, inbox_id: inbox.id, body, size: body.length, created_at: at }, may.waiting, may.bytes, may.accountBytes);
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

  app.get<{ Params: { id: string } }>('/api/inbox/:id/replies', { onRequest: gate({ max: 120, windowMs: MINUTE }), config: { rateLimit: { max: 2400, timeWindow: '1 minute' } } }, async (req, reply) => {
    const replies = await store().inboxes.takeReplies(req.clinicInbox!.id);
    return openToClinics(reply).send({ replies: replies.map(r => ({ body: r.body, at: r.created_at })) });
  });
}
