import { beforeEach, describe, expect, it, vi } from 'vitest';

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock('../core/client', () => ({ appFetch: fetchMock }));

import { practiceApi, readHead } from './practices';

/**
 * A range of a sealed study read from Spine (docs/integrations.md, "A large file in a visit"): a proxy that drops the `Range` header sends the whole study,
 * and the device never reads all of it. Invented bytes.
 */
const stream = (chunks: Uint8Array[], onCancel: () => void) => new ReadableStream<Uint8Array>({ pull(c) { const next = chunks.shift(); if (next) c.enqueue(next); else c.close(); }, cancel: onCancel });

describe('reading a range of a study', () => {
  beforeEach(() => fetchMock.mockReset());

  it('takes the answer of a server that honours the range', async () => {
    fetchMock.mockResolvedValue(new Response(new Uint8Array([5, 6, 7]), { status: 206 }));
    expect([...await practiceApi.inboxes.studyRange('inbox-of-sofia-0001', 'study-0123456789abcdef', 5, 7)]).toEqual([5, 6, 7]);
  });

  it('reads no more than was asked from a whole body that starts at the start, and leaves the rest', async () => {
    let cancelled = false;
    const parts = [new Uint8Array([1, 2]), new Uint8Array([3, 4]), new Uint8Array([5, 6]), new Uint8Array([7, 8])];
    fetchMock.mockResolvedValue({ status: 200, ok: true, body: stream(parts, () => { cancelled = true; }) });
    expect([...await practiceApi.inboxes.studyRange('inbox-of-sofia-0001', 'study-0123456789abcdef', 0, 4)]).toEqual([1, 2, 3, 4, 5]);
    expect(cancelled).toBe(true);
  });

  it('refuses a whole body for a range that starts anywhere else, without reading any of it', async () => {
    let cancelled = false;
    const parts = [new Uint8Array([1, 2])];
    fetchMock.mockResolvedValue({ status: 200, ok: true, body: stream(parts, () => { cancelled = true; }) });
    await expect(practiceApi.inboxes.studyRange('inbox-of-sofia-0001', 'study-0123456789abcdef', 1000, 1999)).rejects.toMatchObject({ code: 'range' });
    expect(cancelled).toBe(true);
  });

  it('reads a body shorter than asked as far as it goes', async () => {
    expect([...await readHead(stream([new Uint8Array([9, 9])], () => undefined), 10)]).toEqual([9, 9]);
  });
});
