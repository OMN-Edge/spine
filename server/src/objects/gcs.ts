import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { GoogleAuth } from 'google-auth-library';
import { checkKey, checkPrefix, ObjectsConfigError, RangeNotSatisfiable, type ByteRange, type ObjectStore } from './types.js';
import { logFailure, reasonOf } from '../failure.js';

/** Where requests get their credentials: the server's identity on Google Cloud (Application Default Credentials), or a test's stand-in. */
export interface Credentials { headers(): Promise<Record<string, string>> }

export interface GcsOptions {
  bucket: string;
  /** Under this prefix inside the bucket, so one bucket can hold several instances (`staging/`). */
  prefix?: string;
  credentials?: Credentials;
  fetchImpl?: typeof fetch;
  /** Waits between tries of a request that failed for a reason worth trying again. */
  retryDelaysMs?: number[];
  /** Base address, for a test or an emulator. */
  endpoint?: string;
  /** How long a request may wait for the bucket's answer to begin (60 s); a body read after it has its own, `idleMs`. */
  timeoutMs?: number;
  /** How long a body being read may send nothing (60 s): a read of gigabytes takes as long as it takes, a stalled one does not. */
  idleMs?: number;
}

const adc = (): Credentials => {
  const auth = new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/devstorage.read_write'] });
  return { headers: async () => Object.fromEntries((await (await auth.getClient()).getRequestHeaders()).entries()) };
};

/**
 * Objects in a Google Cloud Storage bucket, through the JSON API with the identity the process runs as (no key file: on Cloud Run it is the
 * service account). The residency of the bytes is the bucket's location, which the operator chooses when making it (an EU region), as
 * for the model endpoint: configuration, not something this code can see. An object is replaced whole by an upload, so a reader gets the
 * old bytes or the new. A request that fails with a server error or a rate limit is tried again a few times; one that fails otherwise,
 * or still fails, throws, so "the bucket could not be reached" is never taken for "there is no such object".
 *
 * Authorisation needs `roles/storage.objectAdmin` on the bucket and no more. Keep the bucket's soft delete on and its versioning off: that, and
 * not this code, is the backup of the sealed bytes (docs/deployment-gcp.md).
 */
export function createGcsObjects(options: GcsOptions): ObjectStore {
  if (!/^[a-z0-9][a-z0-9._-]{1,220}[a-z0-9]$/.test(options.bucket)) throw new ObjectsConfigError('SPINE_GCS_BUCKET is not a bucket name');
  const base = (options.endpoint ?? 'https://storage.googleapis.com').replace(/\/$/, '');
  const root = options.prefix ? `${options.prefix.replace(/^\/+|\/+$/g, '')}/` : '';
  const doFetch = options.fetchImpl ?? fetch;
  const delays = options.retryDelaysMs ?? [200, 800, 2000];
  const timeoutMs = options.timeoutMs ?? 60_000;
  const idleMs = options.idleMs ?? 60_000;
  /** A request whose wait ends with its answer's headers: a timer that stayed armed would cut a long body off at the minute (multi-GB reads). */
  const fetchUntilHeaders = async (url: string, init: RequestInit): Promise<Response> => {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(new Error(`no answer in ${timeoutMs / 1000} s`)), timeoutMs);
    try { return await doFetch(url, { ...init, signal: ctl.signal }); } finally { clearTimeout(timer); }
  };
  let credentials = options.credentials;
  const named = (key: string) => `${root}${key}`;
  const bucket = encodeURIComponent(options.bucket);

  async function call(method: string, url: string, body?: Buffer, headers: Record<string, string> = {}): Promise<Response> {
    credentials ??= adc();
    for (let attempt = 0; ; attempt++) {
      let res: Response | null = null;
      try {
        res = await fetchUntilHeaders(url, { method, headers: { ...(await credentials.headers()), ...headers }, body: body as unknown as RequestInit['body'] });
      } catch (err) {
        if (attempt >= delays.length) throw new Error(`the object store could not be reached: ${reasonOf(err)}`);
      }
      if (res && res.status !== 429 && res.status < 500) return res;
      if (attempt >= delays.length) throw new Error(`the object store answered ${res?.status}`);
      await new Promise(resolve => setTimeout(resolve, delays[attempt]));
    }
  }

  const failed = (what: string, res: Response) => new Error(`the object store answered ${res.status} to ${what}`);

  /** A request to a resumable session's own address: the address is the capability, so it carries no credentials of the server's. */
  async function session(method: string, url: string, headers: Record<string, string>): Promise<Response> {
    for (let attempt = 0; ; attempt++) {
      let res: Response | null = null;
      try { res = await fetchUntilHeaders(url, { method, headers }); } catch (err) {
        if (attempt >= delays.length) throw new Error(`the object store could not be reached: ${reasonOf(err)}`);
      }
      if (res && res.status !== 429 && res.status < 500) return res;
      if (attempt >= delays.length) throw new Error(`the object store answered ${res?.status}`);
      await new Promise(resolve => setTimeout(resolve, delays[attempt]));
    }
  }

  return {
    kind: 'gcs',

    // Google's resumable uploads (https://cloud.google.com/storage/docs/performing-resumable-uploads): the server starts a session for one object
    // name and one size, and the client sends the bytes straight to the session's address, which needs no signature and lasts a week at most.
    resumable: {
      kind: 'direct',
      async start(key, size, origin) {
        // A browser's origin is given when the session starts, or the bucket's answers to its pieces carry no CORS headers.
        const res = await call('POST', `${base}/upload/storage/v1/b/${bucket}/o?uploadType=resumable&name=${encodeURIComponent(named(checkKey(key)))}`, undefined, {
          'content-type': 'application/json; charset=UTF-8', 'x-upload-content-type': 'application/octet-stream', 'x-upload-content-length': String(size), ...(origin ? { origin } : {}),
        });
        const address = res.headers.get('location');
        if (!res.ok || !address) throw failed('the start of an upload', res);
        return address;
      },
      async received(address, size) {
        // `bytes */<size>` asks how far it got: 308 with a Range of what it holds (none: nothing yet), 200 or 201 when whole, 404 or 410 when gone.
        const res = await session('PUT', address, { 'content-length': '0', 'content-range': `bytes */${size}` });
        if (res.status === 200 || res.status === 201) return size;
        if (res.status === 404 || res.status === 410) return null;
        if (res.status !== 308) throw failed('a look at an upload', res);
        const range = /^bytes=0-(\d+)$/.exec(res.headers.get('range') ?? '');
        return range ? Number(range[1]) + 1 : 0;
      },
      async cancel(address) {
        // Ended by a DELETE to its address, which answers 499; one already gone answers 404 or 410. Not reached: thrown, for the caller to say.
        await session('DELETE', address, { 'content-length': '0' });
      },
    },

    async put(key, bytes) {
      const res = await call('POST', `${base}/upload/storage/v1/b/${bucket}/o?uploadType=media&name=${encodeURIComponent(named(checkKey(key)))}`, bytes, { 'content-type': 'application/octet-stream' });
      if (!res.ok) throw failed('a write', res);
    },

    async get(key) {
      const res = await call('GET', `${base}/storage/v1/b/${bucket}/o/${encodeURIComponent(named(checkKey(key)))}?alt=media`);
      if (res.status === 404) return null;
      if (!res.ok) throw failed('a read', res);
      return Buffer.from(await res.arrayBuffer());
    },

    async stream(key, range?: ByteRange) {
      // A range is asked of the bucket as asked of Spine; the bucket says in Content-Range which bytes it sent, or sends the whole (it may ignore one).
      const asked = range ? { Range: 'suffix' in range ? `bytes=-${range.suffix}` : `bytes=${range.start}-${range.end ?? ''}` } : undefined;
      const res = await call('GET', `${base}/storage/v1/b/${bucket}/o/${encodeURIComponent(named(checkKey(key)))}?alt=media`, undefined, asked);
      if (res.status === 404) return null;
      if (res.status === 416) {
        await res.body?.cancel().catch(logFailure('letting go of the bucket’s answer to a read'));
        const total = /\/(\d+)$/.exec(res.headers.get('content-range') ?? '');
        throw new RangeNotSatisfiable(total ? Number(total[1]) : NaN);
      }
      if (!res.ok) throw failed('a read', res);
      let span: { start: number; end: number } | undefined;
      let whole: number | undefined;
      if (res.status === 206) {
        const sent = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(res.headers.get('content-range') ?? '');
        if (!sent) { await res.body?.cancel().catch(logFailure('letting go of the bucket’s answer to a read')); throw new Error('the object store sent part of an object without saying which'); }
        span = { start: Number(sent[1]), end: Number(sent[2]) };
        whole = Number(sent[3]);
      }
      const length = res.headers.get('content-length');
      const size = length === null ? NaN : Number(length);
      // A bucket that does not say how long the object is is read whole, as `get` does.
      if (!res.body || !Number.isFinite(size) || size < 0) {
        const all = Buffer.from(await res.arrayBuffer());
        return span && whole !== undefined ? { body: Readable.from([all]), size: whole, span } : { body: Readable.from([all]), size: all.length };
      }
      // Read for as long as it keeps coming; one that sends nothing for `idleMs` ends with an error, and the bucket's answer is let go.
      const source = Readable.fromWeb(res.body as never);
      let timer: NodeJS.Timeout | null = null;
      const body = new Transform({ transform(chunk, _enc, done) { timer?.refresh(); done(null, chunk); } });
      timer = setTimeout(() => body.destroy(new Error(`the object store sent nothing for ${idleMs / 1000} s`)), idleMs);
      body.once('close', () => { if (timer) clearTimeout(timer); });
      // One pipeline: the reader gone, or the bucket's body failed, ends both; its error is said where the reader reads.
      pipeline(source, body).catch(() => body.destroyed || body.destroy());
      return span && whole !== undefined ? { body, size: whole, span } : { body, size };
    },

    async size(key) {
      // The object's metadata (the JSON API without `alt=media`), which says its size as a decimal string.
      const res = await call('GET', `${base}/storage/v1/b/${bucket}/o/${encodeURIComponent(named(checkKey(key)))}`);
      if (res.status === 404) return null;
      if (!res.ok) throw failed('a look at an object', res);
      const size = Number(((await res.json()) as { size?: unknown }).size);
      if (!Number.isInteger(size) || size < 0) throw new Error('the object store did not say how large an object is');
      return size;
    },

    async remove(key) {
      const res = await call('DELETE', `${base}/storage/v1/b/${bucket}/o/${encodeURIComponent(named(checkKey(key)))}`);
      if (!res.ok && res.status !== 404) throw failed('a removal', res);
    },

    async list(prefix) {
      checkPrefix(prefix);
      const keys: string[] = [];
      let token = '';
      do {
        const res = await call('GET', `${base}/storage/v1/b/${bucket}/o?fields=items(name),nextPageToken&prefix=${encodeURIComponent(named(prefix))}${token ? `&pageToken=${encodeURIComponent(token)}` : ''}`);
        if (!res.ok) throw failed('a listing', res);
        const page = (await res.json()) as { items?: Array<{ name: string }>; nextPageToken?: string };
        for (const item of page.items ?? []) keys.push(item.name.slice(root.length));
        token = page.nextPageToken ?? '';
      } while (token);
      return keys;
    },

    async removeAll(prefix) {
      if (!prefix.endsWith('/')) throw new Error('invalid object prefix');
      for (const key of await this.list(prefix)) await this.remove(key);
    },
  };
}
