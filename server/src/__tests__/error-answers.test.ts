import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyRateLimit from '@fastify/rate-limit';
import { answerErrors, rateLimitAnswer } from '../http-host.js';

/**
 * What a request that threw answers on the server (`answerErrors`, `rateLimitAnswer`, set by index.ts and by the tests' app). Fastify's own
 * answer was `{ statusCode, error, message }` with the thrown error's text, which for a failure of the server's can name a table, a file or what a
 * provider said; the rate-limit plugin's was a third shape beside the per-key limiters' `{ error }`.
 */
let app: FastifyInstance;
beforeAll(async () => {
  app = Fastify({ logger: false });
  answerErrors(app);
  await app.register(fastifyRateLimit, { global: false, errorResponseBuilder: rateLimitAnswer });
  await app.register(async scoped => {
    scoped.get('/fails', async () => { throw new Error('SQLITE_CONSTRAINT: UNIQUE constraint failed: users.email at /srv/data/spine.db'); });
    scoped.get('/refuses', async () => { throw Object.assign(new Error('more pages are not part of the account’s plan'), { statusCode: 402, code: 'plan_required' }); });
    scoped.get('/limited', { config: { rateLimit: { max: 1, timeWindow: '1 minute' } } }, async () => ({ ok: true }));
    scoped.post('/json', async req => req.body);
  });
  await app.ready();
});
afterAll(() => app.close());

describe('what a request that threw answers', () => {
  it('a failure of the server answers 500 with no word of its own', async () => {
    const res = await app.inject({ method: 'GET', url: '/fails' });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ error: 'internal error' });
    expect(res.body).not.toMatch(/SQLITE|users\.email|spine\.db/);
  });

  it('a refusal says what it was, with its code', async () => {
    const res = await app.inject({ method: 'GET', url: '/refuses' });
    expect(res.statusCode).toBe(402);
    expect(res.json()).toEqual({ error: 'more pages are not part of the account’s plan', code: 'plan_required' });
  });

  it('a body that is not JSON is a refusal in the same shape', async () => {
    const res = await app.inject({ method: 'POST', url: '/json', headers: { 'content-type': 'application/json' }, payload: '{not json' });
    expect(res.statusCode).toBe(400);
    expect(Object.keys(res.json()).sort()).toEqual(['code', 'error']);
    expect(res.json().code).toMatch(/^FST_/);
  });

  it('a route past its rate limit answers 429 with { error, code: rate_limited }, which a clinic’s app tells from a full inbox', async () => {
    expect((await app.inject({ method: 'GET', url: '/limited' })).statusCode).toBe(200);
    const res = await app.inject({ method: 'GET', url: '/limited' });
    expect(res.statusCode).toBe(429);
    expect(res.json()).toEqual({ error: 'too many requests, try again later', code: 'rate_limited' });
    expect(res.headers['retry-after']).toBeDefined();
  });
});
