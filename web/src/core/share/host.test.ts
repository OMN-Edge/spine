import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from '../shims/fs';
import { createShareHost, linkImagePath, unreadable, type PageFiles } from './host';
import { openPart } from './keys';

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
const host = (store: object = {}, profileId?: string, files?: PageFiles) => createShareHost({ store: () => store as never, mail: () => false, profileId, files });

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

describe('pages the vault holds (S-160)', () => {
  const link = { id: 'vault-link', label: null, overview: null, created_at: '2026-01-01T00:00:00.000Z', expires_at: '2099-01-01T00:00:00.000Z', language: null, allow_chat: false, allow_download: false, include_scans: true, require_approval: false };
  const dir = '/data/pages/upload-v';
  // A page read from a PDF (a JPEG), a photographed page (a PNG), and one written but not in the vault yet.
  const images = [{ pageId: 'jpeg', from: `${dir}/page-1.jpg` }, { pageId: 'photo', from: `${dir}/page-2.png` }, { pageId: 'unsaved', from: `${dir}/page-3.png` }];
  const setUp = (opts: { keys?: boolean; photoHash?: string } = {}) => {
    made.images = [];
    if (opts.photoHash === undefined) fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    for (const i of images) fs.writeFileSync(i.from, new Uint8Array([1, 2]));
    const registry = new Map<string, { objectId: string; seq: number; hash: string; size: number }>([
      [`${dir}/page-1.jpg`, { objectId: 'object-jpeg-1', seq: 4, hash: 'hash-jpeg', size: 800_000 }],
      [`${dir}/page-2.png`, { objectId: 'object-photo-1', seq: 5, hash: opts.photoHash ?? 'hash-photo-one', size: 20_000_000 }],
    ]);
    const asked = { ensure: [] as string[], saves: 0, keysFor: [] as string[] };
    const files: PageFiles = {
      ensure: async path => { asked.ensure.push(path); },
      // Saving gives each link-sized JPEG written since an object of its own.
      save: async () => {
        asked.saves++;
        for (const name of fs.readdirSync(dir) as string[]) if (name.includes('.link-') && !registry.has(`${dir}/${name}`)) registry.set(`${dir}/${name}`, { objectId: `object-${name.replace(/[^A-Za-z0-9]/g, '')}`.slice(0, 40), seq: 9, hash: 'h', size: 3 });
      },
      savedAs: path => (fs.existsSync(path) ? registry.get(path) ?? null : null),
      dataKeys: opts.keys === false ? undefined : async ids => { asked.keysFor.push(...ids); return new Map(ids.map(id => [id, `key-of-${id}`])); },
    };
    const copies: Array<Array<{ pageId: string; path: string }>> = [];
    const store = {
      slice: async (o: { imagePathOf: (pageId: string, from: string) => string }) => {
        const named = images.map(i => ({ ...i, to: o.imagePathOf(i.pageId, i.from) })).filter(i => i.to !== '');
        copies.push(named.map(i => ({ pageId: i.pageId, path: i.to })));
        return { changes: [], images: named };
      },
      shareLinks: { keyFor: async () => null },
    };
    return { files, store, copies, asked, registry };
  };
  const server = (known: boolean) => {
    const calls: Array<{ call: string; body?: unknown }> = [];
    let records: Uint8Array | null = null;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push({ call: `${method} ${url.includes('/blob/') ? 'blob' : url}`, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
      if (method === 'PUT' && url === `/api/shared/${link.id}`) records = new Uint8Array(init!.body as Uint8Array);
      if (url.endsWith('/blobs') && method === 'GET') return known ? Response.json({ names: [] }) : new Response('{}', { status: 404 });
      return Response.json({ ok: true });
    });
    return { calls, records: () => records };
  };

  it('are named by the copy and served from the vault with their keys: only what is not in the vault is sealed and sent', async () => {
    const { files, store, copies } = setUp();
    const { calls, records } = server(false);
    const { key } = await host(store, 'profile', files).publish({ link: link as never, userId: 'u', documentIds: [], newKey: true });
    const photoLink = linkImagePath(`${dir}/page-2.png`, 'hash-photo-one');
    const final = copies.at(-1)!;
    expect(final.find(p => p.pageId === 'jpeg')!.path).toBe('/share/vault/object-jpeg-1.jpg');
    expect(final.find(p => p.pageId === 'photo')!.path).toMatch(/^\/share\/vault\/object-/);
    expect(final.find(p => p.pageId === 'unsaved')!.path).toMatch(/^\/share\/pages\//);
    // The photographed page's link-sized JPEG is made from it once, kept beside it; the PDF's page is served as it is.
    expect(fs.existsSync(photoLink)).toBe(true);
    expect(made.images.filter(f => f === `${dir}/page-2.png`)).toHaveLength(1);
    expect(made.images).not.toContain(`${dir}/page-1.jpg`);
    // The copy carries the key of each object it names, and of no other.
    const opened = JSON.parse(new TextDecoder().decode(await openPart(key, link.id, 'records', records()!))) as { keys: Record<string, { k: string; h: string }> };
    const served = final.filter(p => p.path.startsWith('/share/vault/')).map(p => /vault\/(.+)\.jpg$/.exec(p.path)![1]!);
    expect(Object.keys(opened.keys).sort()).toEqual([...served].sort());
    for (const id of served) expect(opened.keys[id]!.k).toBe(`key-of-${id}`);
    // With the hash of what the owner saved, which the reader checks what opens against: the key is held by more than this link.
    expect(opened.keys['object-jpeg-1']!.h).toBe('hash-jpeg');
    // A new link: the copy first (it makes the address), then the objects it serves, then the one page sealed and sent.
    const order = calls.map(c => c.call);
    expect(order.filter(c => c === 'PUT blob')).toHaveLength(1);
    expect(order.indexOf(`PUT /api/shared/${link.id}/objects`)).toBeGreaterThan(order.indexOf(`PUT /api/shared/${link.id}`));
    expect(calls.find(c => c.call === `PUT /api/shared/${link.id}/objects`)!.body).toEqual({ ids: served });
  });

  it('are listed beside the old before a known link’s copy is sent, and exactly after', async () => {
    const { files, store } = setUp();
    const withKey = { ...store, shareLinks: { keyFor: async () => 'A'.repeat(43), copyDigest: async () => 'other' } };
    const { calls } = server(true);
    await host(withKey, 'profile', files).publish({ link: link as never, userId: 'u', documentIds: [], newKey: false });
    const order = calls.map(c => `${c.call}${(c.body as { add?: boolean } | undefined)?.add ? ' add' : ''}`);
    const records = order.indexOf(`PUT /api/shared/${link.id}`);
    expect(order.indexOf(`PUT /api/shared/${link.id}/objects add`)).toBeLessThan(records);
    expect(order.indexOf(`PUT /api/shared/${link.id}/objects`)).toBeGreaterThan(records);
    expect(order.indexOf(`POST /api/shared/${link.id}/blobs/keep`)).toBeGreaterThan(records);
  });

  it('make a page’s link-sized JPEG once, and again only when its file changed, keeping one', async () => {
    const first = setUp();
    server(false);
    await host(first.store, 'profile', first.files).publish({ link: link as never, userId: 'u', documentIds: [], newKey: true });
    await host(first.store, 'profile', first.files).publish({ link: link as never, userId: 'u', documentIds: [], newKey: true });
    expect(made.images.filter(f => f === `${dir}/page-2.png`)).toHaveLength(1);
    // The page turned: its file is another, and so is its link-sized JPEG; the one made of the old goes.
    const turned = setUp({ photoHash: 'hash-photo-two' });
    server(false);
    await host(turned.store, 'profile', turned.files).publish({ link: link as never, userId: 'u', documentIds: [], newKey: true });
    expect(fs.existsSync(linkImagePath(`${dir}/page-2.png`, 'hash-photo-two'))).toBe(true);
    expect(fs.existsSync(linkImagePath(`${dir}/page-2.png`, 'hash-photo-one'))).toBe(false);
  });

  it('are sealed and sent as before when the vault will not take a save, and the link is made; a lost connection fails it', async () => {
    const refused = setUp();
    refused.files.save = async () => { throw new Error('the key of these records is one that was replaced'); };
    const { calls } = server(false);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await host(refused.store, 'profile', refused.files).publish({ link: link as never, userId: 'u', documentIds: [], newKey: true });
    expect(refused.copies.at(-1)!.every(p => p.path.startsWith('/share/pages/'))).toBe(true);
    expect(calls.filter(c => c.call === 'PUT blob')).toHaveLength(3);
    const offline = setUp();
    offline.files.save = async () => { throw new TypeError('Failed to fetch'); };
    server(false);
    await expect(host(offline.store, 'profile', offline.files).publish({ link: link as never, userId: 'u', documentIds: [], newKey: true })).rejects.toThrow('Failed to fetch');
  });

  it('of a copy that would be the same are found so with nothing saved, made or asked for', async () => {
    const first = setUp();
    server(false);
    const made = await host(first.store, 'profile', first.files).publish({ link: link as never, userId: 'u', documentIds: [], newKey: true });
    const { calls } = server(true);
    const saves = first.asked.saves;
    const asked = first.asked.keysFor.length;
    const same = { ...first.store, shareLinks: { keyFor: async () => made.key, copyDigest: async () => made.digest } };
    const again = await host(same, 'profile', first.files).publish({ link: link as never, userId: 'u', documentIds: [], newKey: false, unlessUnchanged: true });
    expect(again.published).toBe(false);
    expect(first.asked.saves).toBe(saves);
    expect(first.asked.keysFor.length).toBe(asked);
    expect(calls.filter(c => c.call !== 'GET /api/shared/vault-link/blobs')).toEqual([]);
  });

  it('are sealed and sent as before where the vault is not the account’s own, each fetched before it is read', async () => {
    const { files, store, copies, asked } = setUp({ keys: false });
    const { calls } = server(false);
    await host(store, 'profile', files).publish({ link: link as never, userId: 'u', documentIds: [], newKey: true });
    expect(copies.at(-1)!.every(p => p.path.startsWith('/share/pages/'))).toBe(true);
    expect(calls.filter(c => c.call === 'PUT blob')).toHaveLength(3);
    expect(calls.some(c => c.call.endsWith('/objects'))).toBe(false);
    expect(asked.ensure.sort()).toEqual(images.map(i => i.from).sort());
  });
});
