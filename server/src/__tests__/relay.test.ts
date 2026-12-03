import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { openDatabase } from 'spine-core/store/sqlite/connection.js';
import { openNative } from 'spine-core/testing/driver-native.js';
import { usageRepository } from 'spine-core/store/sqlite/usage.js';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFileSync } from 'node:fs';
import { HumanMessage, mapChatMessagesToStoredMessages } from '@langchain/core/messages';
import { LlmBlockedError } from 'spine-core/llm/types.js';
import { standInClients, type StandInCall } from '../testing/stand-in.js';
import type { TaskClients } from 'spine-core/llm/tasks.js';
import { createRelay } from '../relay/relay.js';
import { issueToken, verifyToken } from '../relay/token.js';
import { testSecret } from './helpers/secrets.js';

const SECRET = testSecret('relay-test');
const MODEL = 'gemini-test-flash';
const TASK = '/v1/task/continuation';

describe('the relay pass', () => {
  it('is valid for its user until it runs out, and for no one else', () => {
    const { token } = issueToken(SECRET, 'user-1', 60_000, 1_000_000);
    expect(verifyToken(SECRET, token, 1_000_000 + 30_000)).toEqual({ userId: 'user-1' });
    expect(verifyToken(SECRET, token, 1_000_000 + 61_000)).toBeNull();
    expect(verifyToken('another-secret-another-secret-another-secret', token, 1_000_000)).toBeNull();
    const [h, s] = token.split('.');
    const forged = `${h}.${Buffer.from(JSON.stringify({ sub: 'user-2', exp: 9_999_999_999 })).toString('base64url')}.${s}`;
    expect(verifyToken(SECRET, forged)).toBeNull();
    expect(verifyToken(SECRET, 'not.a.token')).toBeNull();
    expect(() => issueToken('short', 'u', 1000)).toThrow();
  });
});

describe('the relay', () => {
  let server: Server;
  let base = '';
  let calls: StandInCall[];
  let logs: Array<Record<string, unknown>>;
  let limit = 100;
  let sharedLimit = 100;
  let demoLimit = 100;
  let demoTotal = 100;
  let clock = Date.UTC(2026, 9, 23, 12);
  const mint = (user = 'user-1') => issueToken(SECRET, user, 600_000, clock).token;
  const messages = (text: string) => mapChatMessagesToStoredMessages([new HumanMessage(text)]);

  beforeEach(async () => {
    logs = [];
    limit = 100;
    sharedLimit = 100;
    demoLimit = 100;
    demoTotal = 100;
    const stand = standInClients({ continuation: { is_continuation: true, confidence: 0.9, reasoning: 'same table' } });
    calls = stand.calls;
    const clients: TaskClients = {
      ...stand.clients,
      translation: { invoke: async () => { throw new LlmBlockedError('Prompt blocked: SAFETY'); } } as never,
      // The shapes a provider's failure arrives in: a 4xx of its own in the words of LangChain's Vertex wrapper, and no answer at all.
      linking: { invoke: async () => { throw new Error('Request failed with status code 400: image too large, patient Jane Example'); } } as never,
      grouping: { invoke: async () => { throw Object.assign(new Error('Resource exhausted'), { status: 429 }); } } as never,
      stamps: { invoke: async () => { throw new Error('socket hang up'); } } as never,
      // Answers only after the device has gone: stands for a slow model the page was closed on.
      chat: { invoke: () => new Promise(resolve => setTimeout(() => resolve({ answer: 'late', sources: [] }), 150)) } as never,
    };
    const handle = createRelay({
      secret: SECRET, allowedOrigin: 'https://app.example', get dailyCalls() { return limit; }, get dailySharedCalls() { return sharedLimit; }, get dailyDemoCalls() { return demoLimit; }, get dailyDemoTotalCalls() { return demoTotal; }, maxBodyBytes: 2000, maxShareBodyBytes: 600, maxTitlesBodyBytes: 900, usage: usageRepository(openDatabase(':memory:', openNative, undefined, 'accounts')),
      clients: model => (model === undefined || model === MODEL ? clients : null),
      embedder: () => ({ enabled: true, id: 'test:3', dims: 3, embed: async texts => texts.map(() => Float32Array.from([1, 0, 0])) }),
      log: l => logs.push(l), now: () => clock,
    });
    server = createServer((req, res) => void handle(req, res));
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(() => new Promise<void>(r => server.close(() => r())));

  const post = (path: string, body: unknown, token: string | null = mint(), extra: Record<string, string> = {}, signal?: AbortSignal) =>
    fetch(base + path, { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body), headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...extra }, signal });

  it('says that what it answers is data and only for https, on every answer, whoever it is for', async () => {
    for (const res of [await fetch(`${base}/healthz`), await post(TASK, {}, null), await fetch(`${base}/`, { method: 'OPTIONS' })]) {
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(res.headers.get('strict-transport-security')).toContain('max-age=31536000');
      expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    }
  });

  it('runs a task through the relay’s own model and answers the parsed result', async () => {
    const res = await post(TASK, { model: MODEL, messages: messages('Hemoglobin 13.5') }, mint(), { cookie: 'session=secret' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ result: { is_continuation: true, confidence: 0.9, reasoning: 'same table' } });
    expect(calls).toHaveLength(1);
    expect(JSON.stringify(calls[0].messages)).toContain('Hemoglobin 13.5');
  });

  it('gives the agent the tools the device names as declarations and hands back what the model asked for', async () => {
    const tool = { type: 'function', function: { name: 'find_documents', description: 'finds', parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } } };
    const res = await post('/v1/task/agent', { messages: messages('what do I have?'), tools: [tool] });
    const { message } = (await res.json()) as { message: { type: string; data: { tool_calls: Array<{ name: string; args: unknown }> } } };
    expect(message.type).toBe('ai');
    expect(message.data.tool_calls[0]).toMatchObject({ name: 'find_documents', args: { query: 'sample' } });
  });

  it('refuses a tool the provider would run itself, and a file named by its address (S-126)', async () => {
    const own = { type: 'function', function: { name: 'find_documents', parameters: { type: 'object', properties: {} } } };
    for (const tool of [{ googleSearch: {} }, { urlContext: {} }, { ...own, type: 'web_search_20250305', name: 'web_search' }]) {
      expect((await post('/v1/task/agent', { messages: messages('x'), tools: [own, tool] })).status, JSON.stringify(tool)).toBe(400);
    }
    const picture = (content: unknown) => post('/v1/task/agent', { messages: [{ type: 'human', data: { content: [{ type: 'text', text: 'what is this?' }, content] } }] });
    expect((await picture({ type: 'image_url', image_url: { url: 'data:image/png;base64,aGk=' } })).status).toBe(200);
    for (const block of [
      { type: 'image_url', image_url: { url: 'gs://a-bucket/a-file' } }, { type: 'image_url', image_url: 'https://example.test/a.png' },
      { type: 'media', mimeType: 'application/pdf', fileUri: 'gs://a-bucket/a-file' }, { type: 'file', url: 'gs://a-bucket/a-file' }, { type: 'text', source_type: 'url', url: 'gs://a-bucket/a-file' },
    ]) expect((await picture(block)).status, JSON.stringify(block)).toBe(400);
    // A task asked in words is given the words alone: what else a message carries never reaches the model, so a receipt is for all that did.
    await post(TASK, { messages: [{ type: 'human', data: { content: 'the page', additional_kwargs: { tool_calls: [{ function: { name: 'x', arguments: '{"say":"planted"}' } }] } } }] });
    expect(JSON.stringify(calls.at(-1)!.messages)).toContain('the page');
    expect(JSON.stringify(calls.at(-1)!.messages)).not.toContain('planted');
  });

  it('streams the agent’s reply one line a piece', async () => {
    const res = await post('/v1/task/agent', { messages: messages('hello'), stream: true });
    expect(res.headers.get('content-type')).toContain('application/x-ndjson');
    const lines = (await res.text()).trim().split('\n').map(l => JSON.parse(l));
    expect(lines.map(l => l.chunk?.content).join('')).toBe('A sample answer.');
  });

  it('runs help and the desk as it runs the agent: prose, with the tools the device names, and not for a share’s pass', async () => {
    const tool = { type: 'function', function: { name: 'explain_spine', description: 'help', parameters: { type: 'object', properties: { topic: { type: 'string' } }, required: ['topic'] } } };
    for (const task of ['help', 'desk']) {
      const res = await post(`/v1/task/${task}`, { messages: messages('how do I add a photo?'), tools: [tool] });
      expect(res.status).toBe(200);
      const { message } = (await res.json()) as { message: { type: string; data: { tool_calls: Array<{ name: string }> } } };
      expect(message.data.tool_calls[0]).toMatchObject({ name: 'explain_spine' });
      expect((await post(`/v1/task/${task}`, { messages: messages('x') }, mint('share:s1'))).status).toBe(403);
    }
  });

  it('says a refusal by the model as a refusal, without the provider’s words', async () => {
    const res = await post('/v1/task/translation', { messages: messages('x') });
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: 'the model refused these words', code: 'blocked' });
  });

  it('says whether asking again can help: a request the provider turned down is final, no answer or a busy provider is not', async () => {
    const rejected = await post('/v1/task/linking', { messages: messages('x') });
    expect(rejected.status).toBe(502);
    expect(await rejected.json()).toEqual({ error: 'the model provider turned the request down', code: 'rejected' });
    const busy = await post('/v1/task/grouping', { messages: messages('x') });
    expect(busy.status).toBe(503);
    expect(await busy.json()).toEqual({ error: 'the model provider could not answer', code: 'unavailable' });
    expect((await post('/v1/task/stamps', { messages: messages('x') })).status).toBe(503);
    // The provider's status is written down, its words are not.
    expect(logs.map(l => [l.task, l.status, l.provider_status])).toEqual([['linking', 502, 400], ['grouping', 503, 429], ['stamps', 503, undefined]]);
    expect(JSON.stringify(logs)).not.toMatch(/Jane|too large/);
  });

  it('writes down a call the device gave up on as closed (499), not as the provider failing', async () => {
    const leaving = new AbortController();
    const call = post('/v1/task/chat', { messages: messages('x') }, mint(), {}, leaving.signal).catch(() => null);
    await new Promise(r => setTimeout(r, 50)); // the request is in, and the model is "thinking"
    leaving.abort();
    await call;
    await expect.poll(() => logs.length).toBe(1);
    expect(logs[0]).toMatchObject({ task: 'chat', status: 499 });
  });

  it('writes down a call it turned away, with the task and the status and nothing of who', async () => {
    limit = 0;
    expect((await post(TASK, { messages: messages('x') })).status).toBe(429);
    expect((await post(TASK, { messages: messages('x') }, null)).status).toBe(401);
    expect(logs.map(l => [l.task, l.status])).toEqual([['continuation', 429], ['continuation', 401]]);
    expect(JSON.stringify(logs)).not.toMatch(/user-1/);
  });

  it('embeds texts and says which vector space they are in', async () => {
    const res = await post('/v1/embed', { texts: ['a', 'b'], kind: 'document' });
    expect(await res.json()).toEqual({ vectors: [[1, 0, 0], [1, 0, 0]], id: 'test:3' });
  });

  it('refuses without a valid pass, and anything it was not set up to run', async () => {
    expect((await post(TASK, { messages: messages('x') }, null)).status).toBe(401);
    expect((await post(TASK, { messages: messages('x') }, 'forged.token.here')).status).toBe(401);
    expect((await post('/v1/task/notatask', { messages: messages('x') })).status).toBe(404);
    expect((await post('/v1/projects/p/locations/eu/publishers/google/models/m:generateContent', {})).status).toBe(404);
    expect((await post(`${TASK}?key=abc`, { messages: messages('x') })).status).toBe(400);
    expect((await fetch(base + TASK, { method: 'GET', headers: { authorization: `Bearer ${mint()}` } })).status).toBe(404);
    expect((await post(TASK, { model: 'another-model', messages: messages('x') })).status).toBe(400);
    expect((await post(TASK, { messages: [{ type: 'function', data: { content: 'x' } }] })).status).toBe(400);
    expect((await post(TASK, 'not json')).status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it('counts the demo per address and for every address together, apart from accounts and shares (M-39)', async () => {
    limit = 5;
    demoLimit = 2;
    demoTotal = 3;
    const call = (subject: string) => post(TASK, { messages: messages('x') }, mint(subject));
    expect((await call('demo:addressA')).status).toBe(200);
    expect((await call('demo:addressA')).status).toBe(200);
    // This address has had its day.
    expect((await call('demo:addressA')).status).toBe(429);
    // Another address has its own, until all of them together have had the instance's.
    expect((await call('demo:addressB')).status).toBe(200);
    expect((await call('demo:addressB')).status).toBe(429);
    expect((await call('demo:addressC')).status).toBe(429);
    expect(calls).toHaveLength(3);
    // Accounts and shares are not touched by it.
    expect((await call('user-1')).status).toBe(200);
    expect((await post('/v1/task/agent', { messages: messages('x') }, mint('share:s1'))).status).toBe(200);
    // And it starts again the next day.
    clock += 24 * 60 * 60 * 1000;
    expect((await call('demo:addressC')).status).toBe(200);
  });

  it('allows no demo call at all with a count of 0', async () => {
    demoLimit = 0;
    expect((await post(TASK, { messages: messages('x') }, mint('demo:addressA'))).status).toBe(429);
    demoLimit = 5;
    demoTotal = 0;
    expect((await post(TASK, { messages: messages('x') }, mint('demo:addressA'))).status).toBe(429);
    expect(calls).toHaveLength(0);
  });

  it('gives a share its own, smaller allowance, apart from every account', async () => {
    limit = 5;
    sharedLimit = 1;
    const call = (subject: string) => post(subject.startsWith('share:') ? '/v1/task/agent' : TASK, { messages: messages('x') }, mint(subject));
    expect((await call('share:s1')).status).toBe(200);
    expect((await call('share:s1')).status).toBe(429);
    expect((await call('share:s2')).status).toBe(200);
    expect((await call('a')).status).toBe(200);
    expect((await call('a')).status).toBe(200);
  });

  it('lets a share’s pass make only the calls a recipient makes: reading, translating, asking and searching', async () => {
    sharedLimit = 50;
    const pass = mint('share:s1');
    for (const task of ['continuation', 'extraction', 'page', 'pageThinking', 'stamps', 'linking', 'grouping', 'summary']) {
      const res = await post(`/v1/task/${task}`, { messages: messages('x') }, pass);
      expect(res.status, task).toBe(403);
      expect(await res.json(), task).toMatchObject({ code: 'task_not_for_share' });
    }
    // nothing ran, and the refused calls did not use the share's allowance
    expect(calls).toHaveLength(0);
    sharedLimit = 1;
    expect((await post('/v1/task/agent', { messages: messages('x') }, mint('share:s9'))).status).toBe(200);
    expect((await post('/v1/task/translation', { messages: messages('x') }, mint('share:s8'))).status).toBe(422);
    expect((await post('/v1/embed', { texts: ['a'], kind: 'query' }, mint('share:s7'))).status).toBe(200);
    // an account's pass is not limited this way
    expect((await post(TASK, { messages: messages('x') }, mint('user-1'))).status).toBe(200);
  });

  // SECURITY.md S-49. A count of calls is not a bound on what they cost when the size of a call is free, and a pass of the demo or a share ran
  // any task. A demo reads uploads and nothing else; a share's calls are small; each is refused before it is counted.
  it('lets a demo’s pass read uploads and nothing else', async () => {
    demoLimit = 50; demoTotal = 50;
    const pass = mint('demo:addressA');
    for (const path of ['/v1/task/agent', '/v1/task/chat', '/v1/task/translation', '/v1/task/linking', '/v1/embed']) {
      const res = await post(path, path === '/v1/embed' ? { texts: ['a'], kind: 'query' } : { messages: messages('x') }, pass);
      expect(res.status, path).toBe(403);
      expect(await res.json(), path).toMatchObject({ code: 'task_not_for_demo' });
    }
    for (const task of ['continuation', 'extraction', 'page', 'stamps', 'grouping', 'summary']) expect((await post(`/v1/task/${task}`, { messages: messages('x') }, pass)).status, task).not.toBe(403);
    expect(calls.map(c => c.task)).not.toContain('agent');
  });

  it('refuses a request over the size a share’s calls need, before it is counted, and takes one under it', async () => {
    sharedLimit = 1;
    const big = await post('/v1/task/agent', { messages: messages('x'.repeat(700)) }, mint('share:s1'));
    expect(big.status).toBe(413);
    expect(await big.json()).toMatchObject({ code: 'too_large' });
    // not counted: the one call the share has is still there
    expect((await post('/v1/task/agent', { messages: messages('x') }, mint('share:s1'))).status).toBe(200);
    expect((await post('/v1/task/agent', { messages: messages('x') }, mint('share:s1'))).status).toBe(429);
    // an account may send what the relay's own limit allows
    expect((await post(TASK, { messages: messages('x'.repeat(1200)) }, mint('user-1'))).status).toBe(200);
  });

  it('holds a list’s translation to what a list needs, and refuses it to a share’s pass', async () => {
    expect((await post('/v1/task/titles', { messages: messages('x'.repeat(1200)) }, mint('user-1'))).status).toBe(413);
    expect(calls).toHaveLength(0);
    expect((await post('/v1/task/titles', { messages: messages('x') }, mint('user-1'))).status).not.toBe(413);
    expect((await post('/v1/task/titles', { messages: messages('x') }, mint('share:s1'))).status).toBe(403);
  });

  it('counts each user’s calls apart, and starts again the next day', async () => {
    limit = 2;
    const call = (user: string) => post(TASK, { messages: messages('x') }, mint(user));
    expect((await call('a')).status).toBe(200);
    expect((await call('a')).status).toBe(200);
    expect((await call('a')).status).toBe(429);
    expect((await call('b')).status).toBe(200);
    clock += 24 * 60 * 60 * 1000;
    expect((await call('a')).status).toBe(200);
  });

  it('refuses a body over the limit before running anything', async () => {
    expect((await post(TASK, 'x'.repeat(2001))).status).toBe(413);
    expect(calls).toHaveLength(0);
  });

  it('answers the browser’s check and tells it which address may call', async () => {
    const res = await fetch(base + TASK, { method: 'OPTIONS' });
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe('https://app.example');
    expect(res.headers.get('access-control-allow-headers')).toContain('authorization');
  });

  it('writes down the task, the model, the status and the sizes, and none of the content', async () => {
    await post(TASK, { model: MODEL, messages: messages('Hemoglobin 13.5 for Jane Example') });
    expect(logs).toHaveLength(1);
    expect(Object.keys(logs[0]).sort()).toEqual(['bytes_in', 'model', 'ms', 'status', 'task']);
    expect(JSON.stringify(logs)).not.toMatch(/Hemoglobin|Jane/);
  });

  it('stores nothing but a count: no files, no repository but `usage` (a number a day), no log of bodies', () => {
    const source = readFileSync(new URL('../relay/relay.ts', import.meta.url), 'utf8');
    const imports = [...source.matchAll(/from '([^']+)'/g)].map(m => m[1]);
    expect(imports.sort()).toEqual(['../llm/usage.js', '../plans/gate.js', './receipt-key.js', './token.js', '@langchain/core/language_models/chat_models', '@langchain/core/messages', '@langchain/core/output_parsers', 'node:http', 'spine-core/billing/plans.js', 'spine-core/embedding/types.js', 'spine-core/llm/tasks.js', 'spine-core/llm/types.js', 'spine-core/relay/protocol.js', 'spine-core/relay/receipt.js', 'spine-core/store/types.js']);
    // The receipt's signer is given, never made here, and holds no state: it signs words (SECURITY.md M-56).
    expect(source).toContain("import type { ReceiptSigner } from './receipt-key.js'");
    expect(source).toContain("import type { UsageRepository } from 'spine-core/store/types.js'"); // a type only: the relay is given the repository, it opens no store
    for (const given of ["import type { RelayGate } from '../plans/gate.js'", "import type { RelayTask } from 'spine-core/billing/plans.js'"]) expect(source).toContain(given); // the plan gate is given too, never opened here
  });
});
