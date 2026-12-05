import type { FastifyInstance } from 'fastify';
import { getAccountsStore } from 'spine-core/store/index.js';
import { requireAuth, requireRecentAuth } from 'spine-core/routes/middleware.js';
import type { SupportKind, SupportMessageRecord, SupportRequestRecord, SupportState } from 'spine-core/store/types.js';
import { logger } from 'spine-core/logger.js';
import { needs, requestJobs, type Doors } from '../staff/jobs.js';
import { pageInfo, pagingOf } from './paging.js';
import { supportEvents } from '../staff/events.js';
import { answerersHours, nextReader } from '../staff/hours.js';
import { listenForRequests } from '../staff/notices.js';
import { answerWaitsMail } from '../staff/mail.js';
import { SHARE_ID } from '../shared-files.js';
import { endRecordsAccess, type RecordsAccess } from '../staff/records-access.js';
import { mailAfter } from '../identity/index.js';
import { logFailure } from '../failure.js';
import { utcDay } from '../plans/window.js';

/**
 * A person's conversation with support, and the desk (SECURITY.md M-58). Everything said is sealed on the person's device or the desk's
 * (`web/src/crypto/support.ts`); these routes carry and keep the sealed bytes, who wrote, when, and the state. The person's side is any signed-in
 * account, for its own requests only; the desk's is the support job's. Limits: one open request an account, 4,000 characters a message (its sealed
 * form is what is measured), twenty messages a day; a request closed a year ago is erased by the hourly work, and the person deletes one when they want.
 */
const MAX_BODY = 12_000; // a 4,000-character message, sealed and in base64, with room for the payload's own words
const MAX_CONTEXT = 16_000;
const MAX_WRAPPED = 400;
const PER_DAY = 20;
/**
 * The day's count of what a person wrote, in a meter that deleting a request does not touch (the messages are deleted with it, so counting them let open, delete,
 * open go on without end: SECURITY.md S-77). Counted before the message is kept, in one step, so twenty sent at once cannot all pass.
 */
const wroteToday = (userId: string) => getAccountsStore().usage.aiAdd(userId, `support:${utcDay(new Date())}`, 1);
const PERSON_KINDS: readonly SupportKind[] = ['text', 'records_grant', 'records_stop'];
const SUPPORT_KINDS: readonly SupportKind[] = ['text', 'records_ask', 'records_open'];
const STATES: readonly SupportState[] = ['waiting', 'answered', 'closed'];
const b64 = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max && /^[A-Za-z0-9_-]+$/.test(v);
const id = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(v);

/** The first name a person who answers signs with ("Ana, Spine"); "Spine" when they gave none. */
const firstNames = async (ids: Array<string | null>) => {
  const store = getAccountsStore();
  const out = new Map<string, string | null>();
  for (const i of new Set(ids.filter((x): x is string => !!x))) {
    const u = await store.users.findById(i);
    out.set(i, u?.display_name?.trim().split(/\s+/)[0] || null);
  }
  return out;
};

const messageOut = (m: SupportMessageRecord, names: Map<string, string | null>) => ({ seq: m.seq, author: m.author, kind: m.kind, body: m.body, at: m.at, name: m.author_id ? names.get(m.author_id) ?? null : null });
/** The records opened to the one who answers, without the account they were opened to. */
const accessOut = (access: string) => { const { link, until, by } = JSON.parse(access) as RecordsAccess; return { link, until, by }; };
const requestOut = (r: SupportRequestRecord) => ({
  id: r.id, key_id: r.key_id, state: r.state, opened_at: r.opened_at, last_at: r.last_at, last_from: r.last_from, closed_at: r.closed_at, person_seen_at: r.person_seen_at,
  access: r.access ? accessOut(r.access) : null,
});

let listeningForEnds = false;

export async function supportRoutes(app: FastifyInstance, doors: Doors) {
  // A new request is told to the people who answer, by their own hours and choice (staff/notices.ts).
  listenForRequests(doors.admins);
  const store = () => getAccountsStore();
  const desk = needs(doors, 'support');

  // The support key every device seals a request to, and its holders' first names for the conversation's foot. None until an administrator made it.
  app.get('/api/support/key', { preHandler: [requireAuth] }, async (_req, reply) => {
    const key = await store().staff.supportKey();
    return reply.header('Cache-Control', 'no-store').send({ key: key ? { id: key.id, public_key: key.public_key } : null });
  });

  // Records opened to the one who answers (T-174): the person's device made a share of them, sealed to that person's
  // key; this says which, and until when, so the desk shows it and the server ends it with the request. The share must be this account's own. Said before the share's key is sent (S-119),
  // and one at a time: a share recorded before it is ended. `ask` is the message that asked, whose author is the one it is opened to.
  app.post<{ Params: { id: string }; Body: { link?: unknown; until?: unknown; by?: unknown; ask?: unknown } }>('/api/support/requests/:id/access', { preHandler: [requireAuth] }, async (req, reply) => {
    const { link, until, by, ask } = req.body ?? {};
    if (typeof link !== 'string' || !SHARE_ID.test(link) || typeof until !== 'string' || Number.isNaN(Date.parse(until)) || (by !== null && typeof by !== 'string')) return reply.status(400).send({ error: 'the link, until when and who' });
    const s = store();
    const [bundle, messages] = await Promise.all([s.shared.get(link), s.support.messages(req.userId, req.params.id)]);
    const asks = messages.filter(m => m.author === 'support' && m.kind === 'records_ask');
    const to = (asks.find(m => m.seq === ask) ?? asks.at(-1))?.author_id ?? null;
    const opened = bundle?.userId === req.userId ? await s.support.openAccess(req.userId, req.params.id, JSON.stringify({ link, until, by: typeof by === 'string' ? by.slice(0, 60) : null, to } satisfies RecordsAccess)) : null;
    if (!opened) return reply.status(404).send({ error: 'no such request or link' });
    if (opened.before && (JSON.parse(opened.before) as RecordsAccess).link !== link) await endRecordsAccess({ id: req.params.id, user_id: req.userId, access: opened.before });
    return reply.send({ ok: true });
  });
  app.delete<{ Params: { id: string } }>('/api/support/requests/:id/access', { preHandler: [requireAuth] }, async (req, reply) => {
    const request = await store().support.get(req.userId, req.params.id);
    if (request) await endRecordsAccess(request);
    return reply.send({ ok: true });
  });

  // When a person reads what is written now: someone is within their hours, or the next moment someone's day starts. Times only.
  app.get('/api/support/hours', { preHandler: [requireAuth] }, async (_req, reply) => {
    const { now, next } = nextReader(await answerersHours(doors.admins()), new Date());
    return reply.header('Cache-Control', 'no-store').send({ now, next: next?.toISOString() ?? null });
  });

  // The person's own requests, each with its messages (sealed) and the request's key as their account sealed it.
  app.get('/api/support/requests', { preHandler: [requireAuth] }, async (req, reply) => {
    const s = store();
    const requests = await s.support.ofUser(req.userId);
    const all = await Promise.all(requests.map(async r => ({ r, messages: await s.support.messages(req.userId, r.id) })));
    const names = await firstNames(all.flatMap(x => [...x.messages.map(m => m.author_id), x.r.answered_by]));
    return reply.header('Cache-Control', 'no-store').send({
      requests: all.map(({ r, messages }) => ({ ...requestOut(r), wrapped_user: r.wrapped_user, answered_by: r.answered_by ? names.get(r.answered_by) ?? null : null, messages: messages.map(m => messageOut(m, names)) })),
    });
  });

  app.post<{ Body: { id?: unknown; key_id?: unknown; wrapped_user?: unknown; wrapped_support?: unknown; context?: unknown; body?: unknown } }>('/api/support/requests', { preHandler: [requireAuth], config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const b = req.body ?? {};
    if (!id(b.id) || !id(b.key_id) || !b64(b.wrapped_user, MAX_WRAPPED) || !b64(b.wrapped_support, MAX_WRAPPED) || !b64(b.context, MAX_CONTEXT) || !b64(b.body, MAX_BODY)) {
      return reply.status(400).send({ error: 'a request is its id, the key it is sealed to, its key twice, what came with it and its first message' });
    }
    const s = store();
    const key = await s.staff.supportKey();
    if (!key || key.id !== b.key_id) return reply.status(409).send({ error: 'the support key has changed: fetch it again', code: 'key_changed' });
    const at = new Date().toISOString();
    if ((await wroteToday(req.userId)) > PER_DAY) return reply.status(429).send({ error: 'twenty messages a day', code: 'day_limit' });
    const done = await s.support.open(req.userId, { id: b.id, key_id: b.key_id, wrapped_user: b.wrapped_user, wrapped_support: b.wrapped_support, context: b.context, opened_at: at }, b.body);
    if (done === 'open_exists') return reply.status(409).send({ error: 'one request at a time: write in the one that is open', code: 'open_exists' });
    supportEvents.emit('new', { userId: req.userId, at });
    return reply.send({ ok: true, opened_at: at });
  });

  app.post<{ Params: { id: string }; Body: { kind?: unknown; body?: unknown } }>('/api/support/requests/:id/messages', { preHandler: [requireAuth], config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { kind, body } = req.body ?? {};
    if (!PERSON_KINDS.includes(kind as SupportKind) || !b64(body, MAX_BODY)) return reply.status(400).send({ error: 'a kind and a sealed body are needed' });
    const s = store();
    if ((await wroteToday(req.userId)) > PER_DAY) return reply.status(429).send({ error: 'twenty messages a day', code: 'day_limit' });
    const at = new Date().toISOString();
    const seq = await s.support.addFromPerson(req.userId, req.params.id, kind as SupportKind, body, at);
    if (seq === null) return reply.status(404).send({ error: 'no such request, or another one is open' });
    if (kind === 'text') supportEvents.emit('new', { userId: req.userId, at });
    return reply.send({ seq, at });
  });

  app.post<{ Params: { id: string } }>('/api/support/requests/:id/seen', { preHandler: [requireAuth] }, async (req, reply) => {
    await store().support.seen(req.userId, req.params.id, new Date().toISOString());
    return reply.send({ ok: true });
  });

  // The person deletes a request, for both sides: what was said, what came with it and its keys. Spine keeps one line that it existed (D21).
  app.delete<{ Params: { id: string } }>('/api/support/requests/:id', { preHandler: [requireAuth] }, async (req, reply) => {
    const s = store();
    const gone = await s.support.remove(req.userId, req.params.id);
    if (!gone) return reply.status(404).send({ error: 'no such request' });
    const at = new Date().toISOString();
    await s.staff.log({ at, actor_id: req.userId, subject_id: req.userId, kind: 'support_deleted', detail: JSON.stringify({ opened_at: gone.opened_at, closed_at: gone.closed_at }) });
    supportEvents.emit('deleted', { userId: req.userId, requestId: gone.id, access: gone.access });
    return reply.send({ ok: true });
  });

  // ---- The desk ----

  // The requests by state: who, when, the first message (sealed) and the request's key wrapped to the support key, for the list's topic.
  app.get<{ Querystring: { state?: string; page?: string; limit?: string } }>('/api/desk/requests', { preHandler: [requireAuth, desk] }, async (req, reply) => {
    const state = (req.query.state ?? 'waiting') as SupportState;
    if (!STATES.includes(state)) return reply.status(400).send({ error: 'waiting, answered or closed' });
    const s = store();
    const paging = pagingOf(req.query);
    const [rows, counts] = await Promise.all([s.support.deskList(state, paging.limit, paging.offset), s.support.counts()]);
    const out = await Promise.all(rows.map(async r => {
      const [user, first] = await Promise.all([s.users.findById(r.user_id), s.support.messages(r.user_id, r.id)]);
      return { ...requestOut(r), user_id: r.user_id, email: user?.email ?? null, name: user?.display_name ?? null, language: user?.language ?? null, wrapped_support: r.wrapped_support, first: first[0]?.body ?? null };
    }));
    return reply.header('Cache-Control', 'no-store').send({ requests: out, counts, ...pageInfo(paging, state === 'waiting' ? counts.waiting : state === 'answered' ? counts.answered : out.length + paging.offset) });
  });

  // One person's whole thread: every request, oldest first, with its messages and what came with each.
  app.get<{ Params: { userId: string } }>('/api/desk/people/:userId', { preHandler: [requireAuth, desk] }, async (req, reply) => {
    const s = store();
    const user = await s.users.findById(req.params.userId);
    if (!user) return reply.status(404).send({ error: 'no such account' });
    const thread = await s.support.deskOf(user.id);
    const names = await firstNames(thread.flatMap(r => r.messages.map(m => m.author_id)));
    return reply.header('Cache-Control', 'no-store').send({
      person: { id: user.id, email: user.email, name: user.display_name ?? null, language: user.language ?? null, time_zone: user.time_zone ?? null },
      requests: thread.map(r => ({ ...requestOut(r), wrapped_support: r.wrapped_support, context: r.context, messages: r.messages.map(m => messageOut(m, names)) })),
    });
  });

  app.post<{ Params: { id: string }; Body: { kind?: unknown; body?: unknown } }>('/api/desk/requests/:id/messages', { preHandler: [requireAuth, desk], config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { kind, body } = req.body ?? {};
    if (!SUPPORT_KINDS.includes(kind as SupportKind) || !b64(body, MAX_BODY)) return reply.status(400).send({ error: 'a kind and a sealed body are needed' });
    const seq = await store().support.addFromSupport(req.params.id, req.userId, kind as SupportKind, body, new Date().toISOString());
    if (seq === null) return reply.status(409).send({ error: 'the request is closed or gone' });
    if (kind === 'text' || kind === 'records_ask') {
      supportEvents.emit('answered', { requestId: req.params.id });
      const r = await store().support.request(req.params.id);
      const user = r ? await store().users.findById(r.user_id) : null;
      if (user) mailAfter(user.id, answerWaitsMail(user), 'support answer');
    }
    return reply.send({ seq });
  });

  app.post<{ Params: { id: string } }>('/api/desk/requests/:id/close', { preHandler: [requireAuth, desk] }, async (req, reply) => {
    await store().support.close(req.params.id, req.userId, new Date().toISOString());
    // Read once it is closed, when no access can be recorded any more.
    const r = await store().support.request(req.params.id);
    if (!r) return reply.status(404).send({ error: 'no such request' });
    supportEvents.emit('closed', { userId: r.user_id, requestId: r.id, access: r.access });
    return reply.send({ ok: true });
  });
  app.post<{ Params: { id: string } }>('/api/desk/requests/:id/reopen', { preHandler: [requireAuth, desk] }, async (req, reply) => {
    return (await store().support.reopen(req.params.id, new Date().toISOString())) ? reply.send({ ok: true }) : reply.status(409).send({ error: 'the request is not closed' });
  });

  // ---- The support key ----

  // The records opened to support end with the request: closed on the desk, or deleted by the person (the sealed copy is removed here, at once).
  if (!listeningForEnds) {
    listeningForEnds = true;
    const end = (e: { userId: string; requestId: string; access: string | null }) => { void endRecordsAccess({ id: e.requestId, user_id: e.userId, access: e.access }).catch(logFailure('ending the records opened to support', { request: e.requestId })); };
    supportEvents.on('closed', end);
    supportEvents.on('deleted', end);
  }

  // What the desk needs to open its key: the key, what this person holds of it (sealed, or boxed with the giver's public key), the holders by name.
  app.get('/api/desk/key', { preHandler: [requireAuth, desk] }, async (req, reply) => {
    const s = store();
    const [keys, held] = await Promise.all([s.staff.supportKeys(), s.staff.heldBy(req.userId)]);
    const current = keys.find(k => !k.retired_at) ?? null;
    const mine = await Promise.all(held.map(async h => ({
      key_id: h.key_id, sealed: h.sealed, boxed: h.boxed,
      giver_public_key: h.boxed && h.given_by ? (await s.vault.getKeys(h.given_by))?.public_key ?? null : null,
    })));
    const holders = current ? await Promise.all((await s.staff.holders(current.id)).map(async h => ({ user_id: h.user_id, email: (await s.users.findById(h.user_id))?.email ?? null, opened: !!h.sealed }))) : [];
    return reply.header('Cache-Control', 'no-store').send({
      keys: keys.map(k => ({ id: k.id, public_key: k.public_key, retired_at: k.retired_at })), current: current?.id ?? null, mine, holders,
      can_make: (await requestJobs(req, doors)).admin,
    });
  });

  // An administrator makes the first key, or a new one in place of the current (someone left on bad terms): the public half, and the private half sealed under their own account key.
  app.post<{ Body: { id?: unknown; public_key?: unknown; sealed?: unknown; replacing?: unknown } }>('/api/desk/key', { preHandler: [requireAuth, needs(doors, 'service'), requireRecentAuth] }, async (req, reply) => {
    const { id: keyId, public_key, sealed, replacing } = req.body ?? {};
    if (!id(keyId) || !b64(public_key, 64) || !b64(sealed, MAX_WRAPPED) || !(replacing === null || replacing === undefined || id(replacing))) return reply.status(400).send({ error: 'a key id, its public half and its private half sealed' });
    const s = store();
    const at = new Date().toISOString();
    if (!(await s.staff.makeSupportKey({ id: keyId, public_key, made_by: req.userId, made_at: at }, (replacing as string | null | undefined) ?? null))) return reply.status(409).send({ error: 'the support key was made or changed meanwhile', code: 'key_changed' });
    await s.staff.putHolder({ key_id: keyId, user_id: req.userId, sealed, boxed: null, given_by: req.userId, given_at: at });
    await s.staff.log({ at, actor_id: req.userId, subject_id: req.userId, kind: replacing ? 'support_key_replaced' : 'support_key_made', detail: null });
    logger.info('the support key was made', { event: 'support_key', by: req.userId });
    return reply.send({ ok: true });
  });

  // The account key's public half of a person who answers, for the administrator's screen to show its code before giving them the key.
  app.get<{ Params: { userId: string } }>('/api/desk/key/receiver/:userId', { preHandler: [requireAuth, needs(doors, 'service')] }, async (req, reply) => {
    const s = store();
    const [row, keys] = await Promise.all([s.staff.get(req.params.userId), s.vault.getKeys(req.params.userId)]);
    if (!row?.support || !keys) return reply.status(404).send({ error: 'this person does not hold the support job, or has no keys yet' });
    return reply.header('Cache-Control', 'no-store').send({ public_key: keys.public_key });
  });

  // The administrator gives the key to a person who answers, after both read the same code: a box from the administrator's key pair to theirs.
  app.post<{ Body: { user_id?: unknown; key_id?: unknown; boxed?: unknown } }>('/api/desk/key/holders', { preHandler: [requireAuth, needs(doors, 'service'), requireRecentAuth] }, async (req, reply) => {
    const { user_id, key_id, boxed } = req.body ?? {};
    if (typeof user_id !== 'string' || !id(key_id) || !b64(boxed, MAX_WRAPPED)) return reply.status(400).send({ error: 'who, which key and the box' });
    const s = store();
    const [row, key] = await Promise.all([s.staff.get(user_id), s.staff.supportKey()]);
    if (!row?.support) return reply.status(404).send({ error: 'this person does not hold the support job' });
    if (!key || key.id !== key_id) return reply.status(409).send({ error: 'the support key has changed', code: 'key_changed' });
    const at = new Date().toISOString();
    await s.staff.putHolder({ key_id, user_id, sealed: null, boxed, given_by: req.userId, given_at: at });
    await s.staff.log({ at, actor_id: req.userId, subject_id: user_id, kind: 'support_key_given', detail: null });
    return reply.send({ ok: true });
  });

  // A holder keeps the key sealed under their own account key once they have opened the box (or after a new key's change of hands).
  app.post<{ Body: { key_id?: unknown; sealed?: unknown } }>('/api/desk/key/sealed', { preHandler: [requireAuth, desk] }, async (req, reply) => {
    const { key_id, sealed } = req.body ?? {};
    if (!id(key_id) || !b64(sealed, MAX_WRAPPED)) return reply.status(400).send({ error: 'which key and the sealed private half' });
    const s = store();
    const held = (await s.staff.heldBy(req.userId)).find(h => h.key_id === key_id);
    if (!held) return reply.status(404).send({ error: 'you were not given this key' });
    await s.staff.putHolder({ ...held, sealed, boxed: null });
    return reply.send({ ok: true });
  });

}
