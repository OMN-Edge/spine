import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { createHash, randomUUID } from 'node:crypto';
import { getAccountsStore } from 'spine-core/store/index.js';
import { requireAuth } from 'spine-core/routes/middleware.js';
import type { InboxRecord } from 'spine-core/store/types.js';
import { mailAfter } from '../identity/index.js';
import { recipientOf } from '../mail/i18n.js';
import { inboxMail } from '../practices/mail.js';

/**
 * A clinic's software a patient connected at the desk (docs/integrations.md, SECURITY.md **M-60**). The patient's device makes an inbox: a key pair
 * (its private half sealed under the account key), and a token it shows in a code the clinic's software scans. The clinic then sends each visit's
 * documents, or asks for a link for the visit, sealed to the inbox's key, with the token as its only proof: it has no account. The patient's device
 * takes what was sent in, and answers a request with a box only the clinic's key opens. The server keeps the token's hash, sealed bytes and times.
 */
const ID = /^[A-Za-z0-9_-]{16,64}$/;
const B64 = /^[A-Za-z0-9_-]+$/;
const KEY_BYTES = 64;
const SEALED_KEY_BYTES = 200;
const PIN_BYTES = 400;
const LABEL = 80;
/** One delivery: eight megabytes sealed, in base64. */
const DELIVERY_BYTES = 11_200_000;
const WAITING = 30;
const WAITING_BYTES = 80_000_000;
/** What may wait in all of one account's inboxes, and how many it may have open: one account cannot fill the server with inboxes. */
const ACCOUNT_BYTES = 120_000_000;
const OPEN_INBOXES = 10;
const REPLY_BYTES = 4_000;

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const tokenOf = (req: FastifyRequest): string | null => {
  const header = req.headers.authorization;
  const m = typeof header === 'string' ? /^Bearer ([A-Za-z0-9_-]{32,128})$/.exec(header) : null;
  return m ? m[1] : null;
};
const inboxOut = (i: InboxRecord & { waiting?: number }) => ({
  id: i.id, label: i.label, profile_id: i.profile_id, public_key: i.public_key, sealed_private_key: i.sealed_private_key, clinic_pin: i.clinic_pin, state: i.state, created_at: i.created_at, ended_at: i.ended_at, last_at: i.last_at, waiting: i.waiting ?? 0,
});

/** A clinic's software may run in a page of its own origin: its three routes answer any origin, carry no cookie, and say so. */
function openToClinics(reply: FastifyReply): FastifyReply {
  return reply.header('Access-Control-Allow-Origin', '*').header('Access-Control-Allow-Headers', 'Authorization, Content-Type').header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS').header('Cache-Control', 'no-store');
}

export async function inboxRoutes(app: FastifyInstance) {
  const store = () => getAccountsStore();

  // ---- The patient's side ----

  app.post<{ Body: { id?: unknown; label?: unknown; profile_id?: unknown; public_key?: unknown; sealed_private_key?: unknown; token_hash?: unknown } }>('/api/inboxes', {
    preHandler: [requireAuth], config: { rateLimit: { max: 20, timeWindow: '1 hour' } },
  }, async (req, reply) => {
    const b = req.body ?? {};
    const label = typeof b.label === 'string' && b.label.length <= LABEL && !/[\u0000-\u001f]/.test(b.label) ? b.label.trim() : null;
    if (typeof b.id !== 'string' || !ID.test(b.id) || label === null || typeof b.profile_id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(b.profile_id) || typeof b.public_key !== 'string' || !B64.test(b.public_key) || b.public_key.length > KEY_BYTES
      || typeof b.sealed_private_key !== 'string' || !B64.test(b.sealed_private_key) || b.sealed_private_key.length > SEALED_KEY_BYTES || typeof b.token_hash !== 'string' || !/^[0-9a-f]{64}$/.test(b.token_hash)) {
      return reply.status(400).send({ error: 'an inbox is its id, a name, whose records, its key twice and its token’s hash' });
    }
    if ((await store().inboxes.list(req.userId)).filter(i => i.state === 'open').length >= OPEN_INBOXES) return reply.status(409).send({ error: 'ten clinics at most: disconnect one first', code: 'too_many' });
    await store().inboxes.create(req.userId, { id: b.id, label, profile_id: b.profile_id, public_key: b.public_key, sealed_private_key: b.sealed_private_key, token_hash: b.token_hash, created_at: new Date().toISOString() });
    return reply.send({ ok: true });
  });

  app.get('/api/inboxes', { preHandler: [requireAuth] }, async (req, reply) => {
    return reply.header('Cache-Control', 'no-store').send({ inboxes: (await store().inboxes.list(req.userId)).map(inboxOut) });
  });

  app.post<{ Params: { id: string } }>('/api/inboxes/:id/end', { preHandler: [requireAuth] }, async (req, reply) => {
    const done = await store().inboxes.end(req.userId, req.params.id, new Date().toISOString());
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
    await store().inboxes.take(req.userId, req.params.id, req.params.delivery);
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
    return inbox?.state === 'open' ? inbox : null;
  };

  app.options('/api/inbox/:id', async (_req, reply) => openToClinics(reply).status(204).send());
  app.options('/api/inbox/:id/deliveries', async (_req, reply) => openToClinics(reply).status(204).send());
  app.options('/api/inbox/:id/replies', async (_req, reply) => openToClinics(reply).status(204).send());

  // Whether the inbox is open: a clinic's software asks before it sends, and stops when the patient ended it. A closed or unknown one is one 404.
  app.get<{ Params: { id: string } }>('/api/inbox/:id', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req, reply) => {
    const inbox = await clinic(req);
    return inbox ? openToClinics(reply).send({ state: 'open', public_key: inbox.public_key }) : openToClinics(reply).status(404).send({ error: 'no such open inbox' });
  });

  app.post<{ Params: { id: string }; Body: { body?: unknown } }>('/api/inbox/:id/deliveries', {
    bodyLimit: DELIVERY_BYTES + 1_000, config: { rateLimit: { max: 60, timeWindow: '1 hour' } },
  }, async (req, reply) => {
    const inbox = await clinic(req);
    if (!inbox) return openToClinics(reply).status(404).send({ error: 'no such open inbox' });
    const body = req.body?.body;
    if (typeof body !== 'string' || !B64.test(body) || body.length > DELIVERY_BYTES) return openToClinics(reply).status(400).send({ error: 'a sealed delivery, at most eight megabytes' });
    const at = new Date().toISOString();
    const before = (await store().inboxes.list(inbox.user_id)).find(i => i.id === inbox.id)?.waiting ?? 0;
    const done = await store().inboxes.deliver(inbox.id, { id: randomUUID(), inbox_id: inbox.id, body, size: body.length, created_at: at }, WAITING, WAITING_BYTES, ACCOUNT_BYTES);
    if (done === 'full') return openToClinics(reply).status(429).send({ error: 'the inbox is full until the patient’s device takes in what waits', code: 'full' });
    // The patient is told something arrived, once while things wait, with nothing of who sent it or what (SECURITY.md P8).
    if (before === 0) {
      const owner = await store().users.findById(inbox.user_id);
      if (owner) mailAfter(owner.id, inboxMail(recipientOf(owner)), 'inbox_delivery');
    }
    return openToClinics(reply).send({ ok: true, at });
  });

  app.get<{ Params: { id: string } }>('/api/inbox/:id/replies', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req, reply) => {
    const inbox = await clinic(req);
    if (!inbox) return openToClinics(reply).status(404).send({ error: 'no such open inbox' });
    const replies = await store().inboxes.takeReplies(inbox.id);
    return openToClinics(reply).send({ replies: replies.map(r => ({ body: r.body, at: r.created_at })) });
  });
}
