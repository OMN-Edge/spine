import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { HumanMessage, mapChatMessagesToStoredMessages } from '@langchain/core/messages';
import { OutputParserException } from '@langchain/core/output_parsers';
import { openDatabase } from 'spine-core/store/sqlite/connection.js';
import { openNative } from 'spine-core/testing/driver-native.js';
import { usageRepository } from 'spine-core/store/sqlite/usage.js';
import { loadLlmConfig } from 'spine-core/config.js';
import { LlmConfigError } from 'spine-core/llm/types.js';
import { standInClients } from '../testing/stand-in.js';
import { createRelay } from '../relay/relay.js';
import { CHECK_PATH, OPERATOR_PASS, issueToken } from '../relay/token.js';
import { MODEL_ID, clearModel, isProvider, resolveModel, saveModel, storedModels } from '../relay/ai-models.js';
import { checkProvider } from '../relay/provider-check.js';
import { testSecret } from './helpers/secrets.js';

/** The model each provider answers with, and the relay's answers to the operator's page: what it runs, and whether a provider is configured and answers for a model. */
const SECRET = testSecret('ai-provider');
const base = loadLlmConfig({ SPINE_LLM_PROVIDER: 'vertex', SPINE_LLM_MODEL: 'gemini-3.5-flash', SPINE_LLM_ENDPOINT: 'aiplatform.eu.rep.googleapis.com', SPINE_LLM_REGION: 'eu', SPINE_LLM_PROJECT: 'p-1' });

describe('the model of a provider', () => {
  it('is a provider Spine knows and an id of letters, digits and . _ : @ / -', () => {
    expect(isProvider('vertex') && isProvider('anthropic')).toBe(true);
    expect(isProvider('openai')).toBe(false);
    for (const ok of ['gemini-3.5-flash', 'claude-haiku-4-5-20251001', 'publisher/model@001']) expect(MODEL_ID.test(ok), ok).toBe(true);
    for (const bad of ['', ' x', 'a b', '-x', 'a;b', 'x'.repeat(101)]) expect(MODEL_ID.test(bad), bad).toBe(false);
  });

  it('is the one chosen for the call, the environment’s where none was, and any other name stands to be checked', () => {
    expect(resolveModel(undefined, 'gemini-3.5-flash', 'gemini-3.7-flash')).toBe('gemini-3.7-flash');
    expect(resolveModel(null, 'gemini-3.5-flash', 'gemini-3.7-flash')).toBe('gemini-3.7-flash');
    // A device that started before the change still names the environment's default: it gets the chosen one.
    expect(resolveModel('gemini-3.5-flash', 'gemini-3.5-flash', 'gemini-3.7-flash')).toBe('gemini-3.7-flash');
    expect(resolveModel('gemini-3.7-flash', 'gemini-3.5-flash', 'gemini-3.7-flash')).toBe('gemini-3.7-flash');
    expect(resolveModel('another', 'gemini-3.5-flash', 'gemini-3.7-flash')).toBe('another');
    expect(resolveModel('gemini-3.5-flash', 'gemini-3.5-flash', 'gemini-3.5-flash')).toBe('gemini-3.5-flash');
  });

  it('is kept for each provider, read back, ignored where it is not a model id, and forgotten', async () => {
    const rows = new Map<string, string>();
    const store = { settings: { all: async () => [...rows].map(([key, value]) => ({ key, value, updated_at: 'x' })), set: async (k: string, v: string) => { rows.set(k, v); }, clear: async (k: string) => { rows.delete(k); } } };
    expect(await storedModels(store)).toEqual({});
    await saveModel(store, 'vertex', 'gemini-3.7-flash', 't');
    await saveModel(store, 'anthropic', 'claude-sonnet-5-5', 't');
    expect(await storedModels(store)).toEqual({ vertex: 'gemini-3.7-flash', anthropic: 'claude-sonnet-5-5' });
    rows.set('llm.model.vertex', 'not a model; id');
    expect(await storedModels(store)).toEqual({ anthropic: 'claude-sonnet-5-5' });
    await clearModel(store, 'anthropic');
    expect(await storedModels(store)).toEqual({});
  });
});

describe('whether a provider can answer for a model', () => {
  const answers = (invoke: () => Promise<unknown>) => (() => ({ continuation: { invoke } })) as never;

  it('says the environment is not configured in the provider’s own words, and tries no call', async () => {
    let called = false;
    const build = ((): never => { called = true; throw new LlmConfigError('SPINE_LLM_PROVIDER=anthropic requires ANTHROPIC_API_KEY'); }) as never;
    const got = await checkProvider({ provider: 'anthropic', model: 'claude-sonnet-5-5' }, base, build);
    expect(got).toEqual({ provider: 'anthropic', model: 'claude-sonnet-5-5', configured: false, problems: ['SPINE_LLM_PROVIDER=anthropic requires ANTHROPIC_API_KEY'], reached: null, note: null });
    expect(called).toBe(true);
  });

  it('is configured and reached where the provider answers, and where it answers in a form that cannot be read, which is still an answer', async () => {
    expect(await checkProvider({ provider: 'vertex', model: 'gemini-3.7-flash' }, base, answers(async () => ({ is_continuation: true })))).toMatchObject({ configured: true, reached: true, problems: [] });
    expect(await checkProvider({ provider: 'vertex', model: 'gemini-3.7-flash' }, base, answers(async () => { throw new OutputParserException('not json'); }))).toMatchObject({ configured: true, reached: true });
  });

  it('is configured and not reached where the provider refuses, with its status and never its words, and where nothing answers', async () => {
    const refused = await checkProvider({ provider: 'vertex', model: 'nope-1' }, base, answers(async () => { throw Object.assign(new Error('Publisher Model `nope-1` was not found, with your prompt: SECRET WORDS'), { status: 404 }); }));
    expect(refused).toMatchObject({ configured: true, reached: false, note: expect.stringContaining('status 404') });
    expect(JSON.stringify(refused)).not.toContain('SECRET WORDS');
    const down = await checkProvider({ provider: 'vertex', model: 'gemini-3.7-flash' }, base, answers(async () => { throw new Error('ECONNRESET'); }));
    expect(down).toMatchObject({ configured: true, reached: false, note: 'the provider could not be reached' });
  });

  it('refuses a provider it does not know and a model that is not an id, before asking anything', async () => {
    const never = (() => { throw new Error('asked'); }) as never;
    expect(await checkProvider({ provider: 'openai', model: 'gpt' }, base, never)).toMatchObject({ configured: false, problems: [expect.stringContaining('not one Spine can call')] });
    expect(await checkProvider({ provider: 'vertex', model: 'a b' }, base, never)).toMatchObject({ configured: false, problems: [expect.stringContaining('not a model id')] });
    expect(await checkProvider({ provider: 7, model: {} }, base, never)).toMatchObject({ configured: false });
  });
});

describe('what the relay tells the operator’s page', () => {
  let server: Server;
  let host = '';
  const calls: unknown[] = [];
  const settled: Array<{ model?: string | null }> = [];
  beforeAll(async () => {
    const stand = standInClients({ continuation: { is_continuation: true, confidence: 0.9, reasoning: 'x' } });
    const handle = createRelay({
      secret: SECRET, allowedOrigin: 'https://app.example', dailyCalls: 100, dailySharedCalls: 1, dailyDemoCalls: 1, dailyDemoTotalCalls: 1, maxBodyBytes: 1_000_000,
      usage: usageRepository(openDatabase(':memory:', openNative, undefined, 'accounts')), clients: () => stand.clients, embedder: () => ({ enabled: false, id: 'none', dims: 0, embed: async () => [] }),
      operator: async (input: { provider: unknown; model: unknown } | null) => { calls.push(input); return input ? { provider: 'p', ok: true } : { provider: 'vertex', model: 'gemini-3.7-flash', environment_model: 'gemini-3.5-flash', chosen: true }; },
      // As `serve.ts` makes it: the environment's default is `gemini-3.5-flash`, and the page chose `gemini-3.7-flash`.
      modelUsed: (named: string | null) => (named ? resolveModel(named, 'gemini-3.5-flash', 'gemini-3.7-flash') : 'gemini-3.7-flash'),
      gate: { admit: async () => null, settle: async (_s: string, _t: string, _b: number, call: { model?: string | null } = {}) => { settled.push(call); } },
    } as never);
    server = createServer((req, res) => void handle(req, res));
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => { await new Promise<void>(r => server.close(() => r())); });
  const post = (subject: string | null, body: unknown) => fetch(`http://${host}${CHECK_PATH}`, { method: 'POST', headers: { ...(subject ? { authorization: `Bearer ${issueToken(SECRET, subject, 60_000).token}` } : {}), 'content-type': 'application/json' }, body: JSON.stringify(body) });

  it('answers what it runs, or whether a provider is set up for a model, to the server’s own pass only', async () => {
    const info = await post(OPERATOR_PASS, {});
    expect(info.status).toBe(200);
    expect(await info.json()).toEqual({ provider: 'vertex', model: 'gemini-3.7-flash', environment_model: 'gemini-3.5-flash', chosen: true });
    const checked = await post(OPERATOR_PASS, { provider: 'vertex', model: 'gemini-3.7-flash' });
    expect(await checked.json()).toEqual({ provider: 'p', ok: true });
    expect(calls).toEqual([null, { provider: 'vertex', model: 'gemini-3.7-flash' }]);
  });

  it('turns away an account’s pass, a share’s, and a call with none, and counts nothing', async () => {
    expect((await post('user-1', {})).status).toBe(403);
    expect((await post('share:abc', {})).status).toBe(403);
    expect((await post(null, {})).status).toBe(401);
    expect(calls).toHaveLength(2);
  });

  it('is not reached by any other path or a GET, and the operator’s pass runs no task', async () => {
    expect((await fetch(`http://${host}${CHECK_PATH}`)).status).toBe(404);
    const task = await fetch(`http://${host}/v1/task/continuation`, { method: 'POST', headers: { authorization: `Bearer ${issueToken(SECRET, OPERATOR_PASS, 60_000).token}`, 'content-type': 'application/json' }, body: '{}' });
    expect(task.status).toBe(403);
    expect(((await task.json()) as { code?: string }).code).toBe('task_not_for_operator');
  });

  it('prices a call at the model that answered it: the chosen one, whether the device names the environment’s default or none', async () => {
    const messages = mapChatMessagesToStoredMessages([new HumanMessage('x')]);
    const call = (model?: string) => fetch(`http://${host}/v1/task/continuation`, { method: 'POST', headers: { authorization: `Bearer ${issueToken(SECRET, 'user-1', 60_000).token}`, 'content-type': 'application/json' }, body: JSON.stringify({ ...(model ? { model } : {}), messages }) });
    settled.length = 0;
    expect((await call()).status).toBe(200);
    expect((await call('gemini-3.5-flash')).status).toBe(200);
    expect((await call('gemini-3.7-flash')).status).toBe(200);
    expect(settled.map(c => c.model)).toEqual(['gemini-3.7-flash', 'gemini-3.7-flash', 'gemini-3.7-flash']);
  });
});
