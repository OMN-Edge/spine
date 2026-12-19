import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { HumanMessage, mapChatMessagesToStoredMessages } from '@langchain/core/messages';
import { RunnableLambda } from '@langchain/core/runnables';
import { OutputParserException } from '@langchain/core/output_parsers';
import { openDatabase } from 'spine-core/store/sqlite/connection.js';
import { openNative } from 'spine-core/testing/driver-native.js';
import { usageRepository } from 'spine-core/store/sqlite/usage.js';
import { buildTaskSpecs, type TaskClients } from 'spine-core/llm/tasks.js';
import { loadLlmConfig } from 'spine-core/config.js';
import { createRelayChat, readsHeader, useRelayHooks } from 'spine-core/llm/adapters/relay.js';
import { modelWait } from 'spine-core/llm/availability.js';
import { standInClients } from '../testing/stand-in.js';
import { createRelay, IN_FLIGHT, readsOf } from '../relay/relay.js';
import { issueToken } from '../relay/token.js';
import type { RelayCall, RelayGate } from '../plans/gate.js';
import { capOf, longestText, takeStructured, usageOf } from '../llm/usage.js';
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
  let owners: string | null = null;
  let running = 0, most = 0, asksOfStamps = 0;
  const gate: RelayGate = { ownerOf: async () => owners, admit: async () => null, settle: async (subject, task, _bytes, call = {}) => { settled.push({ subject, task, call }); } };
  const logs: Array<Record<string, unknown>> = [];
  let mode: 'ok' | 'cut' = 'ok';
  // While set, a cut call waits for it before it ends: a burst is all in flight at once however slowly the machine sends it.
  let hold: Promise<void> | null = null;
  const asked: Array<Record<string, unknown> | undefined> = [];

  beforeAll(async () => {
    const stand = standInClients({ continuation: { is_continuation: true, confidence: 0.9, reasoning: 'same table' } });
    const clients: TaskClients = {
      ...stand.clients,
      translation: { invoke: async () => { if (owners) await new Promise(r => setTimeout(r, 60)); return { title: 'x' }; } } as never,
      // As the providers' adapters are: a runnable that gives up at once when its signal does, over a provider that works on and bills.
      stamps: RunnableLambda.from(async (_: unknown, options?: { configurable?: { onUsage?: (u: unknown) => void } }) => {
        asksOfStamps++; most = Math.max(most, ++running);
        await new Promise(r => setTimeout(r, 400));
        running--;
        options?.configurable?.onUsage?.({ inputTokens: 50, outputTokens: 60_000 });
        return { doctors: [] };
      }) as never,
      linking: RunnableLambda.from(() => new Promise(() => undefined)) as never,
      extraction: { invoke: async (_input: unknown, options?: { configurable?: { onUsage?: (u: unknown) => void } }) => {
        asked.push(options?.configurable);
        options?.configurable?.onUsage?.({ inputTokens: 1500, outputTokens: 200, finish: mode === 'cut' ? 'MAX_TOKENS' : 'STOP' });
        // A long call is kept alive (the relay answers 200 and says a failure in the body): the cut answer comes after the first beat.
        if (mode === 'cut') await new Promise(r => setTimeout(r, 90));
        if (mode === 'cut' && hold) await hold;
        if (mode === 'cut') throw Object.assign(new OutputParserException('the model answered, but not in a form that could be read'), { finish: 'MAX_TOKENS', longest: 41_250.9 });
        return { title: 'Lab report', fields: [] };
      } } as never,
    };
    const handle = createRelay({
      secret: SECRET, allowedOrigin: 'https://app.example', dailyCalls: 1, dailySharedCalls: 1, dailyDemoCalls: 100, dailyDemoTotalCalls: 100, maxBodyBytes: 1_000_000,
      usage: usageRepository(openDatabase(':memory:', openNative, undefined, 'accounts')), clients: () => clients, embedder: () => ({ enabled: false, id: 'none', dims: 0, embed: async () => [] }),
      gate, log: (entry: Record<string, unknown>) => { logs.push(entry); }, keepAliveMs: 30, longestMs: 1000,
    } as never);
    server = createServer((req, res) => void handle(req, res));
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
    useRelayHooks({ tokenProvider: async () => issueToken(SECRET, 'user-1', 600_000).token, fetchImpl: ((url: string, init: RequestInit) => fetch(url.replace('https://', 'http://'), init)) as typeof fetch });
  });
  afterAll(async () => { useRelayHooks({}); await new Promise<void>(r => server.close(() => r())); });

  const post = (task: string, subject: string, headers: Record<string, string> = {}, more: Record<string, unknown> = {}, signal?: AbortSignal) => fetch(`http://${host}/v1/task/${task}`, {
    method: 'POST', signal, headers: { authorization: `Bearer ${issueToken(SECRET, subject, 600_000).token}`, 'content-type': 'application/json', ...headers }, body: JSON.stringify({ model: 'gemini-3.5-flash', messages, ...more }),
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

  it('says an answer that did not parse is incomplete, charges what the provider counted and no page, and a device reads it as a parse failure and does not wait it out', async () => {
    mode = 'cut';
    settled.length = 0; logs.length = 0;
    const res = await post('extraction', 'user-1', { 'x-spine-reads': 'upload-0002:1' });
    expect(res.status).toBe(200); // kept alive: the failure is in the body, with its status
    expect(await res.json()).toMatchObject({ code: 'incomplete', status: 502, finish: 'MAX_TOKENS' });
    // The provider billed it, so it is charged what it cost, marked failed so it adds no page (S-73).
    expect(settled.filter(s => s.task === 'extraction').map(s => s.call)).toEqual([expect.objectContaining({ failed: true, usage: { inputTokens: 1500, outputTokens: 200 } })]);
    expect(logs.find(l => l.task === 'extraction')).toMatchObject({ status: 502, code: 'incomplete', finish: 'MAX_TOKENS' });
    const tasks = createRelayChat({ ...loadLlmConfig({}), provider: 'relay', endpoint: host, model: 'm' }, buildTaskSpecs(loadLlmConfig({})));
    const failed = await tasks.extraction.invoke([new HumanMessage('x')]).catch((err: unknown) => err);
    expect(failed).toBeInstanceOf(OutputParserException);
    expect((failed as { finish?: string }).finish).toBe('MAX_TOKENS'); // so the device does not ask again for the same cut-off answer
    expect(modelWait(failed)).toBeNull();
  });

  it('holds a pass to a number of calls running at once, so a burst cannot each pass the plan’s check before any is charged', async () => {
    mode = 'cut';
    let release = () => {};
    hold = new Promise<void>(r => { release = r; });
    // The admitted calls answer 200 at once and keep the line alive, so every answer's status is known while they are all still held.
    const answers = await Promise.all(Array.from({ length: IN_FLIGHT + 6 }, () => post('extraction', 'user-burst')));
    release(); hold = null;
    const refused = answers.filter(r => r.status === 429);
    expect(refused).toHaveLength(6);
    expect(await refused[0].json()).toMatchObject({ code: 'too_many_at_once' });
    await Promise.all(answers.filter(r => r.status !== 429).map(r => r.text()));
    // Once they have ended, the pass may call again.
    const again = await post('extraction', 'user-burst');
    expect(again.status).toBe(200);
    await again.text();
  });

  it('lets a call whose caller left run to its end, keeps its place until then and charges what the provider counted, and no page (S-122)', async () => {
    settled.length = 0;
    running = 0; most = 0;
    const leave = async () => { await post('stamps', 'user-left', {}, {}, AbortSignal.timeout(40)).catch(() => null); };
    for (let round = 0; round < 3; round++) await Promise.all(Array.from({ length: 20 }, leave));
    expect(most).toBe(IN_FLIGHT); // not one more at the provider than the cap, however fast they are closed
    await expect.poll(() => running).toBe(0);
    await expect.poll(() => settled.length).toBe(asksOfStamps);
    for (const s of settled) expect(s.call).toMatchObject({ failed: true, usage: { inputTokens: 50, outputTokens: 60_000 } });
  });

  it('ends a call a provider never answers, so that it does not hold its place for ever (S-122)', async () => {
    const res = await post('linking', 'user-stuck');
    expect(((await res.json()) as { code: string }).code).toBe('unavailable');
    expect(settled.at(-1)).toMatchObject({ subject: 'user-stuck', call: { failed: true } });
  });

  it('gives the links of one owner one set of places, apart from the owner’s own (S-124)', async () => {
    owners = 'owner-1';
    mode = 'ok';
    const many = await Promise.all(Array.from({ length: IN_FLIGHT + 4 }, (_, i) => post('translation', `share:link-${i}`)));
    expect(many.filter(r => r.status === 429)).toHaveLength(4);
    expect(settled.filter(s => s.subject.startsWith('share:link-')).every(s => s.call.owner === 'owner-1')).toBe(true);
    owners = null;
  });

  it('gives the provider the room a device asked for, and says of a cut answer how long its longest text was: a number, in the body and the log', async () => {
    mode = 'ok';
    asked.length = 0;
    expect((await post('extraction', 'user-1', {}, { max_tokens: 22_000 })).status).toBe(200);
    expect((await post('extraction', 'user-1')).status).toBe(200);
    expect(asked.map(a => a?.maxTokens)).toEqual([22_000, undefined]);
    // Not a number a call can be made with: refused before anything is asked.
    for (const bad of [12, 22_000.5, '22000', -1]) expect((await post('extraction', 'user-1', {}, { max_tokens: bad })).status, String(bad)).toBe(400);
    expect(asked).toHaveLength(2);

    mode = 'cut';
    logs.length = 0;
    const res = await post('extraction', 'user-1', {}, { max_tokens: 22_000 });
    expect(await res.json()).toEqual({ error: 'the model answered, but not in a form that could be read', code: 'incomplete', status: 502, finish: 'MAX_TOKENS', longest: 41_250 });
    expect(logs.find(l => l.task === 'extraction')).toMatchObject({ status: 502, code: 'incomplete', finish: 'MAX_TOKENS', longest: 41_250, max_tokens: 22_000 });
    // What a device makes of it: the two things it tells a runaway from a long answer by.
    const tasks = createRelayChat({ ...loadLlmConfig({}), provider: 'relay', endpoint: host, model: 'm' }, buildTaskSpecs(loadLlmConfig({})));
    const failed = await tasks.extraction.invoke([new HumanMessage('x')], { configurable: { maxTokens: 22_000 } }).catch((err: unknown) => err);
    expect(failed).toMatchObject({ finish: 'MAX_TOKENS', longest: 41_250 });
    expect(asked.at(-1)?.maxTokens).toBe(22_000);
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

  it('runs a call with the cap the device asked for only when that is lower than the task’s', () => {
    const cap = (maxTokens: unknown) => capOf({ configurable: { maxTokens } }, 65_536);
    expect(cap(22_000)).toBe(22_000);
    expect(cap(22_000.9)).toBe(22_000);
    expect(cap(200_000)).toBe(65_536);
    for (const none of [undefined, null, 0, -5, Number.NaN, Number.POSITIVE_INFINITY, '22000']) expect(cap(none), String(none)).toBe(65_536);
    expect(capOf(undefined, 4096)).toBe(4096);
  });

  it('measures the longest piece of text in an answer that was cut, wherever the provider’s library left it, and gives a number', () => {
    const repeated = 'Control in 6 months. '.repeat(400);
    // Gemini writes the JSON as text: the string that never closed is measured to where it was cut, an escape as one character.
    const cut = `{"title":"Letter","fields":[{"label":"Advice","value":"rest"}],"follow_ups":[{"text":"Control","source_snippet":"${repeated}`;
    expect(longestText({ content: cut })).toBe(repeated.length);
    const escaped = 'one\ntwo "three" \\ four';
    expect(longestText({ content: JSON.stringify({ a: escaped, b: 'x' }) })).toBe(escaped.length);
    expect(longestText({ content: String.raw`{"a":"\u0103\u0219\u021b","b":"xy"}` })).toBe(3);
    expect(longestText({ content: [{ type: 'text', text: cut }] })).toBe(repeated.length);
    // Claude answers through a tool call: its arguments, parsed, or the text of them when they did not parse.
    expect(longestText({ content: '', tool_calls: [{ args: { title: 'Letter', fields: [{ value: 'rest' }, { value: ['a', repeated] }] } }] })).toBe(repeated.length);
    expect(longestText({ content: '', invalid_tool_calls: [{ args: cut }] })).toBe(repeated.length);
    expect(longestText({ content: [{ type: 'tool_use', input: { summary: 'short', note: repeated } }] })).toBe(repeated.length);
    // An answer that was only long has nothing in it longer than a word or a sentence of the document.
    expect(longestText({ content: `{"measurements":[${Array.from({ length: 140 }, (_, i) => `{"name":"Test ${i}","value":"${i}.5"}`).join(',')},{"name":"Te` })).toBe('measurements'.length); // in text a key is counted like any string: a few characters, never a document's worth
    for (const nothing of [null, undefined, {}, { content: 12 }, { content: '' }]) expect(longestText(nothing)).toBe(0);
  });
});
