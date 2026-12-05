import { describe, it, expect, afterEach } from 'vitest';
import { useRelayHooks } from '../llm/adapters/relay.js';
import { createRelayEmbedder } from '../embedding/adapters/relay.js';

/** The relay embedder reads what the relay answered, and an answer of another shape says what is wrong with it. */
afterEach(() => useRelayHooks({}));

function answering(answer: (req: { texts: string[] }) => unknown, seen: Array<{ texts: string[] }> = []): void {
  useRelayHooks({
    tokenProvider: async () => 'pass',
    fetchImpl: (async (_url: string, init: { body: string }) => {
      const req = JSON.parse(init.body) as { texts: string[] };
      seen.push(req);
      return { ok: true, status: 200, json: async () => answer(req) };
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
});
