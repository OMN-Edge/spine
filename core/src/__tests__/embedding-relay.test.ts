import { describe, it, expect, afterEach } from 'vitest';
import { useRelayHooks } from '../llm/adapters/relay.js';
import { createRelayEmbedder } from '../embedding/adapters/relay.js';
import { ModelUnreachableError } from '../llm/availability.js';

/** The relay embedder reads what the relay answered, and an answer of another shape says what is wrong with it. */
afterEach(() => useRelayHooks({}));

function answering(answer: (req: { texts: string[] }) => unknown, seen: Array<{ texts: string[] }> = []): void {
  useRelayHooks({
    tokenProvider: async () => 'pass',
    fetchImpl: (async (_url: string, init: { body: string }) => {
      const req = JSON.parse(init.body) as { texts: string[] };
      seen.push(req);
      return new Response(JSON.stringify(answer(req)), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof fetch,
  });
}

const embedder = () => createRelayEmbedder({ adapter: 'relay', model: 'm', dims: 2, endpoint: 'relay.example' });

describe('the relay embedder', () => {
  it('sends the texts in batches of its own and returns a vector for each, in order', async () => {
    const seen: Array<{ texts: string[] }> = [];
    answering(req => ({ vectors: req.texts.map(t => [t.length, 1]) }), seen);
    const texts = Array.from({ length: 20 }, (_, i) => 'x'.repeat(i + 1));
    const vectors = await embedder().embed(texts, 'document');
    expect(seen.map(r => r.texts.length)).toEqual([16, 4]);
    expect(vectors.map(v => v[0])).toEqual(texts.map(t => t.length));
  });

  it('says the answer had no vectors when it has none, not that something is not iterable', async () => {
    answering(() => ({ error: 'something else' }));
    await expect(embedder().embed(['a'], 'document')).rejects.toThrow('the embedding service answered without vectors');
    answering(() => null);
    await expect(embedder().embed(['a'], 'document')).rejects.toThrow('the embedding service answered without vectors');
  });

  it('gives up on a relay that goes quiet, before its answer starts or in the middle of it, as a model call does, rather than wait for ever', async () => {
    // Nothing comes back at all: not even the headers.
    useRelayHooks({ tokenProvider: async () => 'pass', silentMs: 30, fetchImpl: (() => new Promise(() => {})) as unknown as typeof fetch });
    await expect(embedder().embed(['a'], 'document')).rejects.toBeInstanceOf(ModelUnreachableError);
    // The headers, a piece of the body, and then nothing.
    useRelayHooks({
      tokenProvider: async () => 'pass', silentMs: 30,
      fetchImpl: (async () => new Response(new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new TextEncoder().encode('{"vectors":[[1,')); } }), { status: 200 })) as unknown as typeof fetch,
    });
    await expect(embedder().embed(['a'], 'document')).rejects.toBeInstanceOf(ModelUnreachableError);
  });
});
