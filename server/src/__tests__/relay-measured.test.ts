import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { HumanMessage, mapChatMessagesToStoredMessages } from '@langchain/core/messages';
import { OutputParserException } from '@langchain/core/output_parsers';
import { openDatabase } from 'spine-core/store/sqlite/connection.js';
import { openNative } from 'spine-core/testing/driver-native.js';
import { usageRepository } from 'spine-core/store/sqlite/usage.js';
import { buildTaskSpecs, type TaskClients } from 'spine-core/llm/tasks.js';
import { loadLlmConfig } from 'spine-core/config.js';
import { createRelayChat, readsHeader, useRelayHooks } from 'spine-core/llm/adapters/relay.js';
import { modelWait } from 'spine-core/llm/availability.js';
import { standInClients } from '../testing/stand-in.js';
import { createRelay, readsOf } from '../relay/relay.js';
import { issueToken } from '../relay/token.js';
import type { RelayCall, RelayGate } from '../plans/gate.js';
import { takeStructured, usageOf } from '../llm/usage.js';
import { testSecret } from './helpers/secrets.js';

/**
 * What the relay measures and says: the tokens the provider counted for a call (not a guess from its size), an answer that did not parse said as `incomplete`
 * (which a device does not wait out), the pages a call reads named for the plan to charge once, and the daily count of calls kept for the passes that have
 * no plan (a share link, a demo) and dropped for an account that has one.
 */
const SECRET = testSecret('relay-measured');
const messages = mapChatMessagesToStoredMessages([new HumanMessage('x')]);

describe('the relay with plans on', () => {
  let server: Server;
  let host = '';
  const settled: Array<{ subject: string; task: string; call: RelayCall }> = [];
  const gate: RelayGate = { admit: async () => null, settle: async (subject, task, _bytes, call = {}) => { settled.push({ subject, task, call }); } };
  const logs: Array<Record<string, unknown>> = [];
  let mode: 'ok' | 'cut' = 'ok';

  beforeAll(async () => {
    const stand = standInClients({ continuation: { is_continuation: true, confidence: 0.9, reasoning: 'same table' } });
    const clients: TaskClients = {
      ...stand.clients,
      translation: { invoke: async () => ({ title: 'x' }) } as never,
      extraction: { invoke: async (_input: unknown, options?: { configurable?: { onUsage?: (u: unknown) => void } }) => {
        options?.configurable?.onUsage?.({ inputTokens: 1500, outputTokens: 200, finish: mode === 'cut' ? 'MAX_TOKENS' : 'STOP' });
        // A long call is kept alive (the relay answers 200 and says a failure in the body): the cut answer comes after the first beat.
        if (mode === 'cut') await new Promise(r => setTimeout(r, 90));
        if (mode === 'cut') throw Object.assign(new OutputParserException('the model answered, but not in a form that could be read'), { finish: 'MAX_TOKENS' });
        return { title: 'Lab report', fields: [] };
      } } as never,
    };
    const handle = createRelay({
      secret: SECRET, allowedOrigin: 'https://app.example', dailyCalls: 1, dailySharedCalls: 1, dailyDemoCalls: 100, dailyDemoTotalCalls: 100, maxBodyBytes: 1_000_000,
      usage: usageRepository(openDatabase(':memory:', openNative, undefined, 'accounts')), clients: () => clients, embedder: () => ({ enabled: false, id: 'none', dims: 0, embed: async () => [] }),
      gate, log: (entry: Record<string, unknown>) => { logs.push(entry); }, keepAliveMs: 30,
    } as never);
    server = createServer((req, res) => void handle(req, res));
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
    useRelayHooks({ tokenProvider: async () => issueToken(SECRET, 'user-1', 600_000).token, fetchImpl: ((url: string, init: RequestInit) => fetch(url.replace('https://', 'http://'), init)) as typeof fetch });
  });
  afterAll(async () => { useRelayHooks({}); await new Promise<void>(r => server.close(() => r())); });

  const post = (task: string, subject: string, headers: Record<string, string> = {}) => fetch(`http://${host}/v1/task/${task}`, {
    method: 'POST', headers: { authorization: `Bearer ${issueToken(SECRET, subject, 600_000).token}`, 'content-type': 'application/json', ...headers }, body: JSON.stringify({ model: 'gemini-3.5-flash', messages }),
  });

  it('does not hold an account that has a plan to a number of calls a day, and still holds a share link to its own', async () => {
    // A daily count of one: an account's second call is let through, because its plan (the pages, the ceiling in euros) is what limits it.
    expect((await post('continuation', 'user-1')).status).toBe(200);
    expect((await post('continuation', 'user-1')).status).toBe(200);
    expect((await post('continuation', 'user-1')).status).toBe(200);
    // A share link has no plan of its own: its count stays.
    expect((await post('translation', 'share:abc')).status).toBe(200);
    expect((await post('translation', 'share:abc')).status).toBe(429);
  });

  it('tells the plan what the provider counted, the model asked for and the pages named, and writes the tokens in the log, never a word of what was sent', async () => {
    mode = 'ok';
    settled.length = 0; logs.length = 0;
    const res = await post('extraction', 'user-1', { 'x-spine-reads': 'upload-0001:1-2,4' });
    expect(res.status).toBe(200);
    const call = settled.find(s => s.task === 'extraction')!.call;
    expect(call).toMatchObject({ usage: { inputTokens: 1500, outputTokens: 200 }, model: 'gemini-3.5-flash', reads: { upload: 'upload-0001', pages: [1, 2, 4] } });
    expect(logs.find(l => l.task === 'extraction')).toMatchObject({ status: 200, tokens_in: 1500, tokens_out: 200, finish: 'STOP' });
  });

  it('says an answer that did not parse is incomplete, charges nothing, and a device reads it as a parse failure and does not wait it out', async () => {
    mode = 'cut';
    settled.length = 0; logs.length = 0;
    const res = await post('extraction', 'user-1');
    expect(res.status).toBe(200); // kept alive: the failure is in the body, with its status
    expect(await res.json()).toMatchObject({ code: 'incomplete', status: 502, finish: 'MAX_TOKENS' });
    expect(settled.filter(s => s.task === 'extraction')).toEqual([]);
    expect(logs.find(l => l.task === 'extraction')).toMatchObject({ status: 502, code: 'incomplete', finish: 'MAX_TOKENS' });
    const tasks = createRelayChat({ ...loadLlmConfig({}), provider: 'relay', endpoint: host, model: 'm' }, buildTaskSpecs(loadLlmConfig({})));
    const failed = await tasks.extraction.invoke([new HumanMessage('x')]).catch((err: unknown) => err);
    expect(failed).toBeInstanceOf(OutputParserException);
    expect((failed as { finish?: string }).finish).toBe('MAX_TOKENS'); // so the device does not ask again for the same cut-off answer
    expect(modelWait(failed)).toBeNull();
  });
});

describe('the pages a call names', () => {
  it('are read from the header as ranges, and anything that is not that is ignored', () => {
    expect(readsOf('upload-0001:1-3,5')).toEqual({ upload: 'upload-0001', pages: [1, 2, 3, 5] });
    expect(readsOf('4f1c7a52-0d1e-4c43-9a7e-1a2b3c4d5e6f-rmx1y2z:12')).toEqual({ upload: '4f1c7a52-0d1e-4c43-9a7e-1a2b3c4d5e6f-rmx1y2z', pages: [12] });
    for (const bad of ['', 'short:1', 'upload-0001:', 'upload-0001:0', 'upload-0001:3-1', 'upload-0001:1-5000', 'upload-0001:a', 'upload 0001:1', 'upload-0001:1,'.repeat(3)]) expect(readsOf(bad), bad).toBeNull();
  });

  it('are written by the device in the same form: ranges, in order, once each, and none where there are too many to name', () => {
    expect(readsHeader({ upload: 'upload-0001', pages: [5, 1, 2, 3, 2] })).toBe('upload-0001:1-3,5');
    expect(readsHeader({ upload: 'upload-0001', pages: [] })).toBeNull();
    expect(readsHeader({ upload: 'x', pages: [1] })).toBeNull();
    expect(readsHeader({ upload: 'upload-0001', pages: Array.from({ length: 450 }, (_, i) => i * 2 + 1) })).toBeNull();
    expect(readsOf(readsHeader({ upload: 'upload-0001', pages: [2, 3, 4, 9] })!)).toEqual({ upload: 'upload-0001', pages: [2, 3, 4, 9] });
  });
});

describe('what an adapter reports of an answer', () => {
  it('gives the tokens and why it ended, and throws an answer that did not parse as the parse failure it is, with why it ended', () => {
    const raw = { usage_metadata: { input_tokens: 10, output_tokens: 5 }, response_metadata: { finishReason: 'MAX_TOKENS' } };
    expect(usageOf(raw)).toEqual({ inputTokens: 10, outputTokens: 5, finish: 'MAX_TOKENS' });
    expect(usageOf({ response_metadata: {} })).toBeNull();
    const seen: unknown[] = [];
    expect(takeStructured({ raw, parsed: { a: 1 } }, u => seen.push(u))).toEqual({ a: 1 });
    expect(seen).toEqual([{ inputTokens: 10, outputTokens: 5, finish: 'MAX_TOKENS' }]);
    let thrown: unknown;
    try { takeStructured({ raw, parsed: null }, u => seen.push(u)); } catch (err) { thrown = err; }
    expect(thrown).toBeInstanceOf(OutputParserException);
    expect((thrown as { finish?: string }).finish).toBe('MAX_TOKENS');
    expect(seen).toHaveLength(2); // what the model used is reported even when the answer was no use: it was paid for
  });
});
