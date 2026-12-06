import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { openDatabase } from 'spine-core/store/sqlite/connection.js';
import { openNative } from 'spine-core/testing/driver-native.js';
import { usageRepository } from 'spine-core/store/sqlite/usage.js';
import { AIMessageChunk, HumanMessage, mapChatMessagesToStoredMessages } from '@langchain/core/messages';
import { buildTaskSpecs, type TaskClients } from 'spine-core/llm/tasks.js';
import { loadLlmConfig } from 'spine-core/config.js';
import { createRelayChat, useRelayHooks } from 'spine-core/llm/adapters/relay.js';
import { modelWait } from 'spine-core/llm/availability.js';
import { standInClients } from '../testing/stand-in.js';
import { createRelay } from '../relay/relay.js';
import { issueToken } from '../relay/token.js';
import { testSecret } from './helpers/secrets.js';

/**
 * A long model call through the relay. Safari drops a request that has received nothing for about a minute, and reading a document can take
 * longer, so the relay answers a call still running after a while with 200 at once and a space now and then, and the answer (or the failure,
 * with its status) after. The device reads both as it read the plain answers: the result, or an error it knows to wait out.
 */
const SECRET = testSecret('relay-keepalive');
const slow = <T>(value: () => T, ms = 120) => ({ invoke: () => new Promise((resolve, reject) => setTimeout(() => { try { resolve(value()); } catch (err) { reject(err); } }, ms)) });

describe('a long call through the relay', () => {
  let server: Server;
  let host = '';
  beforeAll(async () => {
    const clients: TaskClients = {
      ...standInClients().clients,
      extraction: slow(() => ({ title: 'Lab report', fields: [] })) as never,
      // A model that thinks before its first piece.
      agent: { stream: async function* () { await new Promise(r => setTimeout(r, 120)); yield new AIMessageChunk('thought'); }, } as never,
      // The provider gives up after the relay has already said 200: the failure goes in the body.
      linking: slow(() => { throw Object.assign(new Error('Resource exhausted'), { status: 429 }); }) as never,
    };
    const handle = createRelay({
      secret: SECRET, allowedOrigin: 'https://app.example', dailyCalls: 100, dailySharedCalls: 100, dailyDemoCalls: 100, dailyDemoTotalCalls: 100, maxBodyBytes: 1_000_000,
      usage: usageRepository(openDatabase(':memory:', openNative, undefined, 'accounts')), clients: () => clients, embedder: () => ({ enabled: false, id: 'none', dims: 0, embed: async () => [] }), keepAliveMs: 30,
    } as never);
    server = createServer((req, res) => void handle(req, res));
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
    useRelayHooks({ tokenProvider: async () => issueToken(SECRET, 'user-1', 600_000).token, fetchImpl: ((url: string, init: RequestInit) => fetch(url.replace('https://', 'http://'), init)) as typeof fetch });
  });
  afterAll(async () => { useRelayHooks({}); await new Promise<void>(r => server.close(() => r())); });

  it('is answered 200 at once, kept alive with spaces, and ends with the answer', async () => {
    const token = issueToken(SECRET, 'user-1', 600_000).token;
    const res = await fetch(`http://${host}/v1/task/extraction`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ messages: mapChatMessagesToStoredMessages([new HumanMessage('x')]) }) });
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toMatch(/^ +\{/);
    expect(JSON.parse(text)).toEqual({ result: { title: 'Lab report', fields: [] } });
  });

  it('sends a streamed answer’s first line at once and empty ones until the model speaks, which the device passes over', async () => {
    const token = issueToken(SECRET, 'user-1', 600_000).token;
    const res = await fetch(`http://${host}/v1/task/agent`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ messages: mapChatMessagesToStoredMessages([new HumanMessage('x')]), stream: true }) });
    expect(await res.text()).toMatch(/^\n{3,}\{"chunk":\{"content":"thought"/);
  });

  it('reaches the device as the plain answer did, and a failure after the 200 as one to wait out', async () => {
    const tasks = createRelayChat({ ...loadLlmConfig({}), provider: 'relay', endpoint: host, model: 'm' }, buildTaskSpecs(loadLlmConfig({})));
    expect(await tasks.extraction.invoke([new HumanMessage('x')])).toEqual({ title: 'Lab report', fields: [] });
    const failed = await tasks.linking.invoke([new HumanMessage('x')]).catch((err: unknown) => err);
    expect(failed).toMatchObject({ status: 503, code: 'unavailable' });
    expect(modelWait(failed)).toEqual({ reason: 'unavailable' });
  });
});
