import { afterEach, describe, expect, it } from 'vitest';
import { HumanMessage } from '@langchain/core/messages';
import { createRelayChat, useRelayHooks } from '../llm/adapters/relay.js';
import { ModelUnreachableError } from '../llm/availability.js';
import type { TaskSpecs } from '../llm/tasks.js';
import type { ChatLlmConfig } from '../llm/types.js';

/**
 * The device reads the relay's streamed reply in whatever browser it runs in. Safari's response bodies have a reader but cannot be iterated
 * with `for await` (Chrome's and Node's can), and reading them that way failed every streamed call on an iPhone: the owner's chat fell back to
 * answering without tools and a share's recipient got no answer. The body here is shaped like Safari's.
 */
afterEach(() => useRelayHooks({}));

function safariBody(lines: string[]): ReadableStream<Uint8Array> {
  const real = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      // Split across pieces mid-line, as a network delivers it.
      const all = encoder.encode(lines.map(l => `${l}\n`).join(''));
      controller.enqueue(all.slice(0, 7));
      controller.enqueue(all.slice(7));
      controller.close();
    },
  });
  return { getReader: () => real.getReader() } as unknown as ReadableStream<Uint8Array>;
}

describe('the relay agent on the device', () => {
  it('reads a streamed reply from a body that has only a reader', async () => {
    useRelayHooks({
      tokenProvider: async () => 'pass',
      fetchImpl: (async () => ({ ok: true, status: 200, body: safariBody([JSON.stringify({ chunk: { content: 'Hello ' } }), JSON.stringify({ chunk: { content: 'there' } })]) })) as unknown as typeof fetch,
    });
    const agent = createRelayChat({ endpoint: 'relay.test', model: 'm' } as ChatLlmConfig, { agent: { name: 'agent' } } as unknown as TaskSpecs).agent as unknown as { stream(m: HumanMessage[]): Promise<AsyncIterable<{ content: unknown }>> };
    let text = '';
    for await (const chunk of await agent.stream([new HumanMessage('hi')])) text += String(chunk.content);
    expect(text).toBe('Hello there');
  });

  it('waits for as long as anything comes, and takes silence for a lost connection', async () => {
    const encoder = new TextEncoder();
    const body = (beats: number, ends: boolean) => new ReadableStream<Uint8Array>({
      async start(controller) {
        for (let i = 0; i < beats; i++) { controller.enqueue(encoder.encode('\n')); await new Promise(r => setTimeout(r, 20)); }
        if (ends) { controller.enqueue(encoder.encode(`${JSON.stringify({ chunk: { content: 'at last' } })}\n`)); controller.close(); }
      },
    });
    const say = async (beats: number, ends: boolean) => {
      useRelayHooks({ tokenProvider: async () => 'pass', silentMs: 80, fetchImpl: (async () => ({ ok: true, status: 200, body: body(beats, ends) })) as unknown as typeof fetch });
      const agent = createRelayChat({ endpoint: 'relay.test', model: 'm' } as ChatLlmConfig, { agent: { name: 'agent' } } as unknown as TaskSpecs).agent as unknown as { stream(m: HumanMessage[]): Promise<AsyncIterable<{ content: unknown }>> };
      let text = '';
      for await (const chunk of await agent.stream([new HumanMessage('hi')])) text += String(chunk.content);
      return text;
    };
    expect(await say(12, true)).toBe('at last'); // three times longer than the silence allowed
    await expect(say(1, false)).rejects.toBeInstanceOf(ModelUnreachableError);
  });

  it('takes silence for a lost connection on a call answered at once too, before its headers or in its body, and not the relay\'s keep-alive spaces', async () => {
    const encoder = new TextEncoder();
    const held = (beats: number, ends: boolean) => new ReadableStream<Uint8Array>({
      async start(controller) {
        for (let i = 0; i < beats; i++) { controller.enqueue(encoder.encode(' ')); await new Promise(r => setTimeout(r, 20)); }
        if (ends) { controller.enqueue(encoder.encode(JSON.stringify({ result: { title: 'Read' } }))); controller.close(); }
      },
    });
    const ask = (fetchImpl: typeof fetch) => {
      useRelayHooks({ tokenProvider: async () => 'pass', silentMs: 80, fetchImpl });
      const client = createRelayChat({ endpoint: 'relay.test', model: 'm' } as ChatLlmConfig, { extraction: { name: 'extraction' } } as unknown as TaskSpecs).extraction as unknown as { invoke(m: HumanMessage[]): Promise<unknown> };
      return client.invoke([new HumanMessage('read this')]);
    };
    const answered = (beats: number, ends: boolean) => (async () => new Response(held(beats, ends), { status: 200 })) as unknown as typeof fetch;
    expect(await ask(answered(12, true))).toEqual({ title: 'Read' }); // held three times longer than the silence allowed, a space at a time
    await expect(ask(answered(1, false))).rejects.toBeInstanceOf(ModelUnreachableError);
    await expect(ask((() => new Promise(() => undefined)) as unknown as typeof fetch)).rejects.toBeInstanceOf(ModelUnreachableError);
  });

  it('passes on an error the relay wrote into the stream', async () => {
    useRelayHooks({
      tokenProvider: async () => 'pass',
      fetchImpl: (async () => ({ ok: true, status: 200, body: safariBody([JSON.stringify({ error: 'the provider failed' })]) })) as unknown as typeof fetch,
    });
    const agent = createRelayChat({ endpoint: 'relay.test', model: 'm' } as ChatLlmConfig, { agent: { name: 'agent' } } as unknown as TaskSpecs).agent as unknown as { stream(m: HumanMessage[]): Promise<AsyncIterable<unknown>> };
    await expect((async () => { for await (const _ of await agent.stream([new HumanMessage('hi')])) void _; })()).rejects.toThrow('the provider failed');
  });
});
