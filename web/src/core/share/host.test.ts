import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from '../shims/fs';
import { createShareHost } from './host';

const made = vi.hoisted(() => ({ images: [] as string[] }));
vi.mock('../native/image-ops', () => ({
  uprightJpeg: async (from: string) => {
    made.images.push(from);
    if (from.endsWith('/0.png')) throw new Error('this image does not open');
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
  it('stop being made and sent at the first that fails', async () => {
    made.images = [];
    const images = Array.from({ length: 12 }, (_, i) => ({ pageId: `p${i}`, from: `/scratch/share-images/${i}.png` }));
    fs.mkdirSync('/scratch/share-images', { recursive: true });
    for (const i of images) fs.writeFileSync(i.from, new Uint8Array([1]));
    const store = {
      slice: async (o: { imagePathOf: (pageId: string, from: string) => string }) => { for (const i of images) o.imagePathOf(i.pageId, i.from); return { changes: [], images }; },
      shareLinks: { keyFor: async () => null },
    };
    const sent: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => { if (init?.method === 'PUT' && url.includes('/blob/')) sent.push(url); return Response.json({ names: [] }); });
    const link = { id: 'link', label: null, overview: null, created_at: '2026-01-01T00:00:00.000Z', expires_at: '2099-01-01T00:00:00.000Z', language: null, allow_chat: false, allow_download: false, include_scans: true, require_approval: false };
    await expect(host(store).publish({ link: link as never, userId: 'u', documentIds: [], newKey: true })).rejects.toThrow('does not open');
    // The lanes already at work finish their image; none starts another, then or later.
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(made.images.length).toBeLessThanOrEqual(4);
    expect(sent.length).toBeLessThanOrEqual(3);
  });
});
