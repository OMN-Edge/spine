import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { createHash } from 'node:crypto';
import { getAccountsStore } from 'spine-core/store/index.js';

/**
 * Requests an app may send again (docs/integrations.md, docs/clinic-backbone.md): a write whose answer was lost (a dropped connection, a timeout)
 * is sent again with the same `Idempotency-Key`, and the first answer comes back instead of a second record or delivery. The key is the caller's
 * (a clinic's member, an inbox): two callers' same key are two keys. Kept in the database, so every instance of the server answers the same, for a
 * day. Only a 2xx answer is kept: a refusal stored nothing, so sending it again simply tries again.
 */
export const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{1,128}$/;
export const IDEMPOTENCY_MS = 24 * 3_600_000;
/** A request taken and never answered (its instance stopped) is let go after this, so its key can be sent again. */
const ABANDONED_MS = 10 * 60_000;

declare module 'fastify' {
  interface FastifyRequest {
    idempotency?: { scope: string; key: string; /** What to keep instead of the answer sent, when that holds a secret (an upload's token). */ keep?: string };
  }
}

/** What a retried request is compared by: the route, its address and what it sent. */
export function bodyHash(req: FastifyRequest, ...parts: Array<string | Buffer>): string {
  const h = createHash('sha256').update(String(req.routeOptions.url)).update('\0').update(JSON.stringify(req.params ?? {}));
  for (const p of parts) h.update('\0').update(p);
  return h.digest('hex');
}

/**
 * Before a write: no key, or a new one, answers false and the request goes on (the key is taken, and its answer kept when it is sent). A key seen
 * before answers true, the reply made: the first answer again, `409 idempotency_mismatch` when it was sent with something else, or
 * `409 idempotency_in_progress` while the first is still being made. `rebuild` makes the answer again from what was kept, for one whose answer held a
 * secret that is not kept. (A boolean and not the reply: a reply is a promise of its own, which an async function's result would wait on.)
 */
export async function onlyOnce(req: FastifyRequest, reply: FastifyReply, scope: string, hash: string, rebuild?: (kept: string) => Promise<unknown>): Promise<boolean> {
  const header = req.headers['idempotency-key'];
  if (header === undefined) return false;
  if (typeof header !== 'string' || !IDEMPOTENCY_KEY.test(header)) { reply.status(400).send({ error: 'Idempotency-Key: 1 to 128 characters of A-Z, a-z, 0-9, _ and -', code: 'idempotency_key' }); return true; }
  const now = Date.now();
  const found = await getAccountsStore().maintenance.claimRequest(scope, header, hash, new Date(now).toISOString(), new Date(now - ABANDONED_MS).toISOString(), new Date(now - IDEMPOTENCY_MS).toISOString());
  if (found.state === 'new') { req.idempotency = { scope, key: header }; return false; }
  if (found.state === 'mismatch') reply.status(409).send({ error: 'this Idempotency-Key was sent with another request', code: 'idempotency_mismatch' });
  else if (found.state === 'busy') reply.status(409).send({ error: 'a request with this Idempotency-Key is still being made: ask again in a moment', code: 'idempotency_in_progress' });
  else {
    reply.header('Idempotent-Replayed', 'true');
    if (rebuild) await rebuild(found.answer);
    else reply.status(found.status).type('application/json; charset=utf-8').send(found.answer);
  }
  return true;
}

/** Keeps a taken key's answer as it is sent (a 2xx), or lets the key go (anything else), on every route of `app`. */
export function keepAnswers(app: FastifyInstance): void {
  app.addHook('onSend', async (req, reply, payload) => {
    const taken = req.idempotency;
    if (!taken) return payload;
    req.idempotency = undefined;
    const store = getAccountsStore().maintenance;
    const status = reply.statusCode;
    try {
      if (status >= 200 && status < 300 && (taken.keep !== undefined || typeof payload === 'string')) await store.answerRequest(taken.scope, taken.key, status, taken.keep ?? (payload as string));
      else await store.releaseRequest(taken.scope, taken.key);
    } catch (err) {
      // The answer goes out whatever: the key is let go after ten minutes, and the same request sent then is made again.
      req.log.warn({ err }, 'the answer to a request sent with an Idempotency-Key could not be kept');
    }
    return payload;
  });
}
