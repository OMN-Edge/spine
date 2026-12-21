import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from '../shims/fs';
import { createShareHost, unreadable } from './host';

const made = vi.hoisted(() => ({ images: [] as string[] }));
vi.mock('../native/image-ops', () => ({
  uprightJpeg: async (from: string) => {
    made.images.push(from);
    if (from.endsWith('/0.png')) throw Object.assign(new Error('could not open: wrong key, wrong place or changed bytes'), { name: 'OpenError' });
    await new Promise(resolve => setTimeout(resolve, 5));
    return { jpeg: new Uint8Array([1, 2, 3]) };
  },
}));

/** What the owner's device tells the server about cards, and what it collects from it. The server is a stand-in. */
afterEach(() => vi.unstubAllGlobals());
const host = (store: object = {}, profileId?: string) => createShareHost({ store: () => store as never, mail: () => false, profileId });

describe('an emergency card that another account published', () => {
  const server = (meta: number) => vi.stubGlobal('fetch', async (url: string) => new Response('{}', { status: url.endsWith('/meta') ? meta : 404 }));

  it('is not said to be off, or taken over, while it goes on opening (S-85)', async () => {
    server(200);
    await expect(host().revokeCard('card')).rejects.toThrow();
    await expect(host().takeCard('card')).rejects.toThrow();
    await expect(host().revoke('link')).rejects.toThrow();
  });
  it('is off when the server no longer has it', async () => {
    for (const status of [404, 410]) {
      server(status);
      await expect(host().revokeCard('card')).resolves.toBeUndefined();
      await expect(host().revoke('link')).resolves.toBeUndefined();
    }
  });
});

describe('what visitors did', () => {
  it('is collected for the person whose records are open, and what is another person’s is left (S-89)', async () => {
    const asked: string[] = [];
    const acked: unknown[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      asked.push(url);
      if (url.startsWith('/api/shared/events?')) return Response.json({ requests: [{ id: 'r1', bundleId: 'theirs', visitorKey: 'k', note: null, country: null, requestedAt: 'x' }], opens: [{ id: 7, bundleId: 'my-card', at: 'x', country: null, documentId: null, countView: false }, { id: 8, bundleId: 'their-card', at: 'x', country: null, documentId: null, countView: false }] });
      if (url.endsWith('/ack')) acked.push(JSON.parse(String(init?.body)));
      return Response.json({ calls: [] });
    });
    const scans: unknown[] = [];
    const store = { emergency: { get: async () => ({ card_id: 'my-card' }), addScan: async (_: string, scan: unknown) => { scans.push(scan); } }, shareLinks: { findFor: async () => null, listFor: async () => [] } };
    await host(store, 'profile-one').pull('u');
    expect(asked[0]).toBe('/api/shared/events?profile=profile-one');
    expect(scans).toHaveLength(1);
    expect(acked).toEqual([{ requests: [], opens: [7] }]);
  });
});

describe('a copy under a new key', () => {
  it('says whether the server may have it when sending it fails (S-96)', async () => {
    const store = { slice: async () => ({ changes: [], images: [] }), shareLinks: { keyFor: async () => null } };
    const link = { id: 'link', label: null, overview: null, created_at: '2026-01-01T00:00:00.000Z', expires_at: '2099-01-01T00:00:00.000Z', language: null, allow_chat: false, allow_download: false, include_scans: false, require_approval: true };
    const failing = (at: string, status: number) => {
      vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => `${init?.method} ${url}`.endsWith(at) ? new Response('{}', { status }) : Response.json({ names: [] }));
      return host(store).publish({ link: link as never, userId: 'u', documentIds: [], newKey: true }).then(() => null, (err: { arrived?: boolean }) => err.arrived ?? false);
    };
    expect(await failing('GET /api/shared/link/blobs', 503)).toBe(false);
    expect(await failing('PUT /api/shared/link', 409)).toBe(false);
    expect(await failing('PUT /api/shared/link', 503)).toBe(true);
    expect(await failing('POST /api/shared/link/blobs/keep', 503)).toBe(true);
  });
});

describe('the page images of a copy', () => {
  const link = { id: 'link', label: null, overview: null, created_at: '2026-01-01T00:00:00.000Z', expires_at: '2099-01-01T00:00:00.000Z', language: null, allow_chat: false, allow_download: false, include_scans: true, require_approval: false };
  const setUp = (count: number) => {
    made.images = [];
    const images = Array.from({ length: count }, (_, i) => ({ pageId: `p${i}`, from: `/scratch/share-images/${i}.png` }));
    fs.mkdirSync('/scratch/share-images', { recursive: true });
    for (const i of images) fs.writeFileSync(i.from, new Uint8Array([1]));
    const copies: string[][] = [];
    const store = {
      // The copy names an image for each page the publish does not leave out, as the store's slice does.
      slice: async (o: { imagePathOf: (pageId: string, from: string) => string }) => {
        const named = images.filter(i => o.imagePathOf(i.pageId, i.from) !== '');
        copies.push(named.map(i => i.pageId));
        return { changes: [], images: named };
      },
      shareLinks: { keyFor: async () => null },
    };
    return { store, copies };
  };

  it('stop being made and sent at the first that the server refuses', async () => {
    const { store } = setUp(12);
    const sent: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (init?.method === 'PUT' && url.includes('/blob/')) { sent.push(url); return new Response('{}', { status: 503 }); }
      return Response.json({ names: [] });
    });
    await expect(host(store).publish({ link: link as never, userId: 'u', documentIds: [], newKey: true })).rejects.toMatchObject({ status: 503 });
    // The lanes already at work finish their image; none starts another, then or later.
    await new Promise(resolve => setTimeout(resolve, 100));
    // (the page that does not open fails at once and frees its lane, so one more is made)
    expect(made.images.length).toBeLessThanOrEqual(5);
    expect(sent.length).toBeLessThanOrEqual(4);
  });

  it('leave out a page whose file does not open, and make the link with the rest', async () => {
    const { store, copies } = setUp(5);
    const calls: string[] = [];
    let kept: unknown = null;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${url.includes('/blob/') ? 'blob' : url}`);
      if (url.endsWith('/blobs/keep')) kept = JSON.parse(String(init?.body));
      return url.endsWith('/blobs') && (init?.method ?? 'GET') === 'GET' ? new Response('{}', { status: 404 }) : Response.json({ names: [] });
    });
    const result = await host(store).publish({ link: link as never, userId: 'u', documentIds: [], newKey: true });
    expect(result.leftOut).toEqual(['p0']);
    // Not taken for the whole copy, so the next refresh tries the page again.
    expect(result.digest).toBe('');
    // The four that open are sent; the copy is made again without the one left out and sent again, so no reader is sent to an image the server lacks.
    expect(calls.filter(c => c === 'PUT blob')).toHaveLength(4);
    expect(calls.filter(c => c === 'PUT /api/shared/link')).toHaveLength(2);
    expect(copies.at(-1)).toEqual(['p1', 'p2', 'p3', 'p4']);
    expect(kept).toBeNull();
  });

  it('of a link that is open somewhere keep only those that were sent', async () => {
    const { store, copies } = setUp(3);
    const order: string[] = [];
    let kept: { names: string[] } | null = null;
    const withKey = { ...store, shareLinks: { keyFor: async () => 'A'.repeat(43), copyDigest: async () => 'other' } };
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      order.push(`${init?.method ?? 'GET'} ${url.includes('/blob/') ? 'blob' : url}`);
      if (url.endsWith('/blobs/keep')) kept = JSON.parse(String(init?.body));
      return Response.json({ names: [] });
    });
    const result = await host(withKey).publish({ link: link as never, userId: 'u', documentIds: [], newKey: false });
    expect(result.leftOut).toEqual(['p0']);
    expect(copies.at(-1)).toEqual(['p1', 'p2']);
    expect(kept!.names).toHaveLength(2);
    // The records go once, after the images and before the keep: a reader never has a copy that names an image the server does not have.
    expect(order.filter(c => c === 'PUT /api/shared/link')).toHaveLength(1);
    expect(order.indexOf('PUT /api/shared/link')).toBeGreaterThan(order.lastIndexOf('PUT blob'));
  });
});

describe('an image that cannot be read', () => {
  it('is told from a refusal of the server or a lost connection', () => {
    expect(unreadable(Object.assign(new Error('x'), { name: 'OpenError' }))).toBe(true);
    expect(unreadable(Object.assign(new Error('x'), { status: 500, code: 'damaged' }))).toBe(true);
    expect(unreadable(new DOMException('x', 'EncodingError'))).toBe(true);
    expect(unreadable(Object.assign(new Error('x'), { status: 503 }))).toBe(false);
    expect(unreadable(new TypeError('Failed to fetch'))).toBe(false);
    expect(unreadable(new DOMException('x', 'NetworkError'))).toBe(false);
  });
});
