import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createObjects, useObjects, objects, OBJECT_ADAPTERS } from '../objects/index.js';
import { createFilesystemObjects } from '../objects/filesystem.js';
import { createGcsObjects } from '../objects/gcs.js';
import { ObjectsConfigError, RangeNotSatisfiable, type ObjectStore } from '../objects/types.js';
import { buildTestApp, loginSession } from './helpers/app.js';
import { fakeAuthValue, fakeVaultKeys } from 'spine-core/testing/vault.js';

/** A bucket in memory that answers the JSON API the adapter speaks, so the adapter's requests are what is checked. */
function fakeBucket(bucketName: string) {
  const objectsHeld = new Map<string, Buffer>();
  const calls: Array<{ method: string; url: string; auth: string | null }> = [];
  let failNext: Array<number | 'network'> = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    calls.push({ method, url: String(input), auth: (init?.headers as Record<string, string>)?.authorization ?? null });
    const fail = failNext.shift();
    if (fail === 'network') throw new Error('socket hang up');
    if (typeof fail === 'number') return new Response('nope', { status: fail });
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (url.pathname === `/upload/storage/v1/b/${bucketName}/o` && method === 'POST') {
      objectsHeld.set(url.searchParams.get('name')!, Buffer.from(init!.body as Buffer));
      return json({ name: url.searchParams.get('name') });
    }
    const one = new RegExp(`^/storage/v1/b/${bucketName}/o/(.+)$`).exec(url.pathname);
    if (one) {
      const name = decodeURIComponent(one[1]);
      if (method === 'GET' && !objectsHeld.has(name)) return json({ error: 'not found' }, 404);
      // The bytes with `alt=media`, the object's metadata without (its size a decimal string, as the API gives it).
      // A media read with a Range answers 206 with Content-Range, or 416 past the end, as the JSON API does.
      const range = (init?.headers as Record<string, string> | undefined)?.Range;
      if (method === 'GET' && url.searchParams.get('alt') === 'media' && range) {
        const all = objectsHeld.get(name)!;
        const m = /^bytes=(\d*)-(\d*)$/.exec(range)!;
        const start = m[1] === '' ? Math.max(0, all.length - Number(m[2])) : Number(m[1]);
        const end = m[1] === '' || m[2] === '' ? all.length - 1 : Math.min(Number(m[2]), all.length - 1);
        if (start >= all.length) return new Response('', { status: 416, headers: { 'content-range': `bytes */${all.length}` } });
        const part = all.subarray(start, end + 1);
        return new Response(new Uint8Array(part), { status: 206, headers: { 'content-range': `bytes ${start}-${end}/${all.length}`, 'content-length': String(part.length) } });
      }
      if (method === 'GET') return url.searchParams.get('alt') === 'media' ? new Response(new Uint8Array(objectsHeld.get(name)!)) : json({ name, size: String(objectsHeld.get(name)!.length) });
      if (method === 'DELETE') return objectsHeld.delete(name) ? new Response(null, { status: 204 }) : json({ error: 'not found' }, 404);
    }
    if (url.pathname === `/storage/v1/b/${bucketName}/o` && method === 'GET') {
      const prefix = url.searchParams.get('prefix') ?? '';
      const all = [...objectsHeld.keys()].filter(k => k.startsWith(prefix)).sort();
      const from = Number(url.searchParams.get('pageToken') ?? 0);
      const page = all.slice(from, from + 2); // two to a page, so paging is exercised
      return json({ items: page.map(name => ({ name })), nextPageToken: from + 2 < all.length ? String(from + 2) : undefined });
    }
    return json({ error: 'unexpected' }, 400);
  }) as typeof fetch;
  return { fetchImpl, objectsHeld, calls, failNext: (...codes: Array<number | 'network'>) => { failNext = codes; } };
}

const bytes = (text: string) => Buffer.from(text);

/** What every object store must do; run once for each adapter, so a third is finished when this passes for it. */
function describeObjectStore(name: string, make: () => { store: ObjectStore; cleanup?: () => void }) {
  describe(`the object store contract: ${name}`, () => {
    let store: ObjectStore;
    let cleanup: (() => void) | undefined;
    beforeEach(() => { ({ store, cleanup } = make()); });
    afterEach(() => cleanup?.());

    it('keeps what it is given and answers null for what it has not', async () => {
      expect(await store.get('vault/u1/object-0001')).toBeNull();
      await store.put('vault/u1/object-0001', bytes('sealed'));
      expect((await store.get('vault/u1/object-0001'))?.toString()).toBe('sealed');
    });

    it('streams an object with its size, so a read need not hold it whole, and answers null for what it has not', async () => {
      expect(await store.stream('vault/u1/object-0002')).toBeNull();
      const body = Buffer.alloc(300_000, 7);
      await store.put('vault/u1/object-0002', body);
      const opened = (await store.stream('vault/u1/object-0002'))!;
      expect(opened.size).toBe(body.length);
      const chunks: Buffer[] = [];
      for await (const chunk of opened.body) chunks.push(Buffer.from(chunk));
      expect(Buffer.concat(chunks).equals(body)).toBe(true);
      await expect(store.stream('../x')).rejects.toThrow(/invalid/);
    });

    it('streams part of an object for a range, says which bytes, and refuses a range past the end', async () => {
      const body = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 251));
      await store.put('vault/u1/object-0003', body);
      const read = async (range: Parameters<ObjectStore['stream']>[1]) => {
        const opened = (await store.stream('vault/u1/object-0003', range))!;
        const chunks: Buffer[] = [];
        for await (const chunk of opened.body) chunks.push(Buffer.from(chunk));
        return { size: opened.size, span: opened.span, bytes: Buffer.concat(chunks) };
      };
      expect(await read({ start: 100, end: 199 })).toEqual({ size: 1000, span: { start: 100, end: 199 }, bytes: body.subarray(100, 200) });
      expect(await read({ start: 990 })).toEqual({ size: 1000, span: { start: 990, end: 999 }, bytes: body.subarray(990) });
      expect(await read({ suffix: 5 })).toEqual({ size: 1000, span: { start: 995, end: 999 }, bytes: body.subarray(995) });
      // An end past the last byte stops at it.
      expect((await read({ start: 998, end: 5000 })).bytes).toEqual(body.subarray(998));
      await expect(store.stream('vault/u1/object-0003', { start: 1000 })).rejects.toBeInstanceOf(RangeNotSatisfiable);
      expect(await store.stream('vault/u1/object-0404', { start: 0 })).toBeNull();
    });

    it('says how large an object is without reading it, and null for what it has not', async () => {
      expect(await store.size('shares/s9/blob-a')).toBeNull();
      await store.put('shares/s9/blob-a', Buffer.alloc(12_345, 1));
      expect(await store.size('shares/s9/blob-a')).toBe(12_345);
      await store.put('shares/s9/blob-a', Buffer.alloc(7, 1));
      expect(await store.size('shares/s9/blob-a')).toBe(7);
      await expect(store.size('../x')).rejects.toThrow(/invalid/);
    });

    it('replaces an object whole', async () => {
      await store.put('shares/s1/db', bytes('first'));
      await store.put('shares/s1/db', bytes('second, longer'));
      expect((await store.get('shares/s1/db'))?.toString()).toBe('second, longer');
    });

    it('removes one object, and removing what is not there is not an error', async () => {
      await store.put('vault/u1/a', bytes('1'));
      await store.remove('vault/u1/a');
      await store.remove('vault/u1/a');
      expect(await store.get('vault/u1/a')).toBeNull();
    });

    it('lists by prefix, across pages, within a directory by the start of a name', async () => {
      for (const key of ['shares/s1/db', 'shares/s1/blob-0', 'shares/s1/blob-1', 'shares/s1/blob-2', 'shares/s2/blob-0']) await store.put(key, bytes('x'));
      expect((await store.list('shares/s1/blob-')).sort()).toEqual(['shares/s1/blob-0', 'shares/s1/blob-1', 'shares/s1/blob-2']);
      expect((await store.list('shares/s1/')).sort()).toEqual(['shares/s1/blob-0', 'shares/s1/blob-1', 'shares/s1/blob-2', 'shares/s1/db']);
      expect(await store.list('shares/none/')).toEqual([]);
    });

    it('removes everything under a prefix and nothing beside it', async () => {
      await store.put('vault/u1/a', bytes('1'));
      await store.put('vault/u1/b', bytes('2'));
      await store.put('vault/u10/a', bytes('3'));
      await store.removeAll('vault/u1/');
      expect(await store.get('vault/u1/a')).toBeNull();
      expect(await store.get('vault/u1/b')).toBeNull();
      expect((await store.get('vault/u10/a'))?.toString()).toBe('3');
      await expect(store.removeAll('vault/u1')).rejects.toThrow(/invalid/);
    });

    it('refuses a key that could reach outside its place', async () => {
      for (const key of ['../x', 'vault/../../x', '/etc/passwd', 'vault//a', 'vault/a b', '', 'a/./b']) {
        await expect(store.put(key, bytes('x')), key).rejects.toThrow(/invalid/);
        await expect(store.get(key), key).rejects.toThrow(/invalid/);
      }
      await expect(store.list('../')).rejects.toThrow(/invalid/);
    });
  });
}

let dir: string;
describeObjectStore('filesystem', () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spine-objects-'));
  return { store: createFilesystemObjects(() => dir), cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
});
describeObjectStore('gcs', () => ({ store: createGcsObjects({ bucket: 'spine-test', credentials: { headers: async () => ({ authorization: 'Bearer t' }) }, fetchImpl: fakeBucket('spine-test').fetchImpl, retryDelaysMs: [] }) }));

describe('the filesystem adapter', () => {
  it('leaves no half-written file where a reader looks', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spine-objects-'));
    const store = createFilesystemObjects(() => root);
    await store.put('vault/u1/a', bytes('whole'));
    expect(fs.readdirSync(path.join(root, 'vault', 'u1'))).toEqual(['a']);
    fs.writeFileSync(path.join(root, 'vault', 'u1', 'a.1234.part'), 'half');
    expect(await store.list('vault/u1/')).toEqual(['vault/u1/a']);
    fs.rmSync(root, { recursive: true, force: true });
  });
});

describe('the bucket adapter', () => {
  const credentials = { headers: async () => ({ authorization: 'Bearer token-1' }) };

  it('speaks the JSON API with the process’s own credentials, under its prefix', async () => {
    const bucket = fakeBucket('spine-eu');
    const store = createGcsObjects({ bucket: 'spine-eu', prefix: 'staging/', credentials, fetchImpl: bucket.fetchImpl, retryDelaysMs: [] });
    await store.put('vault/u1/a', bytes('x'));
    expect([...bucket.objectsHeld.keys()]).toEqual(['staging/vault/u1/a']);
    expect(await store.list('vault/')).toEqual(['vault/u1/a']);
    expect(bucket.calls.every(c => c.auth === 'Bearer token-1' && c.url.startsWith('https://storage.googleapis.com/'))).toBe(true);
    expect(bucket.calls[0].url).toContain('uploadType=media&name=staging%2Fvault%2Fu1%2Fa');
  });

  it('tries again after a server error, a rate limit or a dropped connection, and then gives up in words', async () => {
    const bucket = fakeBucket('spine-eu');
    const store = createGcsObjects({ bucket: 'spine-eu', credentials, fetchImpl: bucket.fetchImpl, retryDelaysMs: [0, 0, 0] });
    bucket.failNext(503, 429, 'network');
    await store.put('shares/s1/db', bytes('ok'));
    expect(bucket.objectsHeld.get('shares/s1/db')?.toString()).toBe('ok');
    bucket.failNext(500, 500, 500, 500);
    await expect(store.get('shares/s1/db')).rejects.toThrow(/answered 500/);
  });

  it('does not take a refusal for a missing object', async () => {
    const bucket = fakeBucket('spine-eu');
    const store = createGcsObjects({ bucket: 'spine-eu', credentials, fetchImpl: bucket.fetchImpl, retryDelaysMs: [] });
    bucket.failNext(403);
    await expect(store.get('vault/u1/a')).rejects.toThrow(/answered 403/);
    bucket.failNext(401);
    await expect(store.put('vault/u1/a', bytes('x'))).rejects.toThrow(/answered 401/);
  });

  it('refuses a name that is not a bucket', () => {
    expect(() => createGcsObjects({ bucket: 'No Such Bucket!' })).toThrow(ObjectsConfigError);
  });
});

describe('choosing the store', () => {
  it('is files unless the environment says a bucket, and says what is missing', () => {
    expect(createObjects({}).kind).toBe('filesystem');
    expect(createObjects({ SPINE_OBJECTS: 'gcs', SPINE_GCS_BUCKET: 'spine-eu' }).kind).toBe('gcs');
    expect(() => createObjects({ SPINE_OBJECTS: 'gcs' })).toThrow(/SPINE_GCS_BUCKET/);
    expect(() => createObjects({ SPINE_OBJECTS: 's3' })).toThrow(new RegExp(OBJECT_ADAPTERS.join(', ')));
  });

  it('fails at first use, in words, in a process that did not choose one (S3)', () => {
    useObjects(null);
    expect(() => objects()).toThrow(/useObjects/);
    useObjects(() => createObjects());
  });
});

describe('when the bucket cannot be written', () => {
  it('takes the object’s row back and says so, so the device refetches instead of finding an object that cannot be read', async () => {
    const failing: ObjectStore = { ...createFilesystemObjects(() => os.tmpdir()), kind: 'failing', put: async () => { throw new Error('the object store answered 503'); } };
    useObjects(() => failing);
    try {
      const app = await buildTestApp();
      const cookie = await loginSession(app);
      await app.inject({ method: 'PUT', url: '/api/vault/keys', headers: { cookie }, payload: { auth_value: fakeAuthValue(), keys: fakeVaultKeys() } });
      const put = await app.inject({
        method: 'PUT', url: '/api/vault/objects/object-0001', headers: { cookie, 'content-type': 'application/octet-stream', 'x-spine-profile': 'profile-0001', 'x-spine-kind': 'bundle', 'x-spine-wrapped-key': 'k'.repeat(100), 'x-spine-base-seq': '0' },
        payload: Buffer.from('sealed'),
      });
      expect(put.statusCode).toBe(503);
      expect(put.json().code).toBe('storage');
      const listed = await app.inject({ method: 'GET', url: '/api/vault/objects', headers: { cookie } });
      expect(listed.json().objects.every((o: { deleted: boolean }) => o.deleted)).toBe(true);
      await app.close();
    } finally {
      useObjects(() => createObjects());
    }
  });
});

describe('reading part of a vault object', () => {
  it('answers 206 with the bytes asked for, so a download cut off goes on from where it stopped, and 416 past the end', async () => {
    const app = await buildTestApp();
    try {
      const cookie = await loginSession(app);
      await app.inject({ method: 'PUT', url: '/api/vault/keys', headers: { cookie }, payload: { auth_value: fakeAuthValue(), keys: fakeVaultKeys() } });
      const sealed = Buffer.from(Array.from({ length: 5000 }, (_, i) => i % 253));
      const put = await app.inject({
        method: 'PUT', url: '/api/vault/objects/object-0009', headers: { cookie, 'content-type': 'application/octet-stream', 'x-spine-profile': 'profile-0001', 'x-spine-kind': 'blob', 'x-spine-wrapped-key': 'k'.repeat(100), 'x-spine-base-seq': '0' },
        payload: sealed,
      });
      expect(put.statusCode).toBe(200);
      const whole = await app.inject({ method: 'GET', url: '/api/vault/objects/object-0009', headers: { cookie } });
      expect(whole.statusCode).toBe(200);
      expect(whole.headers['accept-ranges']).toBe('bytes');
      const part = await app.inject({ method: 'GET', url: '/api/vault/objects/object-0009', headers: { cookie, range: 'bytes=4000-' } });
      expect(part.statusCode).toBe(206);
      expect(part.headers['content-range']).toBe('bytes 4000-4999/5000');
      expect(part.headers['content-length']).toBe('1000');
      expect(part.rawPayload.equals(sealed.subarray(4000))).toBe(true);
      expect(part.headers['x-spine-kind']).toBe('blob');
      const past = await app.inject({ method: 'GET', url: '/api/vault/objects/object-0009', headers: { cookie, range: 'bytes=5000-' } });
      expect(past.statusCode).toBe(416);
      expect(past.headers['content-range']).toBe('bytes */5000');
      // Conditional on a version: the object's sequence, which a resumed read sends back; another one (the object was saved again) reads it whole.
      const seq = whole.headers['x-spine-seq'] as string;
      expect(whole.headers.etag).toBe(`"${seq}"`);
      expect((await app.inject({ method: 'GET', url: '/api/vault/objects/object-0009', headers: { cookie, range: 'bytes=4000-', 'if-range': `"${seq}"` } })).statusCode).toBe(206);
      const replaced = await app.inject({ method: 'GET', url: '/api/vault/objects/object-0009', headers: { cookie, range: 'bytes=4000-', 'if-range': '"0"' } });
      expect(replaced.statusCode).toBe(200);
      expect(replaced.rawPayload.equals(sealed)).toBe(true);
      // A range this does not read (several of them) is ignored: the whole object.
      expect((await app.inject({ method: 'GET', url: '/api/vault/objects/object-0009', headers: { cookie, range: 'bytes=0-1,5-9' } })).statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });
});
