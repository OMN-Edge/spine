import { LocalApp, type InjectRequest, type InjectResponse } from './local-app';
import { openDeviceStore } from './device-store';
import { jsonInit } from '../http';
import { browserTools } from './native';
import { useNativeTools } from 'spine-core/native-tools';
import { ready as hashingReady, browserDigests } from './native/digests';
import { useDigests } from 'spine-core/digest';
import { memory, browserFiles } from './shims/fs';
import { useFiles } from 'spine-core/files';
import { useSettings } from 'spine-core/config';
import { deviceSettings } from './native/settings';

import { resetStore } from 'spine-core/store/index';
import type { Change } from 'spine-core/store/types';
import { publicShareRoutes } from 'spine-core/routes/public-share';
import { keptLookup, openKept, openPart, openPartNow, pageIsAsSaved, sealKept, sharePassCheck } from './share/keys';
import { openObjectWithDataKeyNow } from '../crypto/keys';
import { useKeptTranslations, type KeptCall } from 'spine-core/translation';
import { useTokenUrl } from './native/relay-auth';
import { useRelayHooks } from 'spine-core/llm/adapters/relay';
import { relayFetch, relayToken } from './native/relay-auth';

/**
 * The core for someone reading a share: the sealed copy is fetched, opened with the key from the link, and the same route files that
 * served a recipient from the server answer from it, in this browser. Nothing is signed in: possession of the key is the access, and
 * the copy holds only what the link shares (core/src/store/sqlite/slice.ts).
 */
export interface ShareCore { inject(request: InjectRequest): Promise<InjectResponse>; lock(): void; /** A share is read-only: nothing to save. */ close(force?: boolean): Promise<void> }

export async function startShareCore(shareId: string, key: string): Promise<ShareCore> {
  await hashingReady();
  const id = encodeURIComponent(shareId);

  // What only the key makes: the server sends nothing of a link to a browser that has only its address (S-91).
  const check = await sharePassCheck(key, shareId);
  const bundle = await fetch(`/api/shared/${id}/bundle`, { headers: { 'x-spine-check': check } });
  if (!bundle.ok) {
    // A link past the plan's limit (the free plan's) says so; one past a fair-use ceiling is only said to be unavailable, with no reason and no time.
    const { code } = (await bundle.json().catch(() => ({}))) as { code?: string };
    throw Object.assign(new Error(bundle.status === 410 ? 'this link is no longer active' : bundle.status === 429 ? 'this link is not available just now' : 'this link could not be opened'), { status: bundle.status, code });
  }
  // A wrong key is the same failure as a changed copy: it does not open.
  const copy = JSON.parse(new TextDecoder().decode(await openPart(key, shareId, 'records', new Uint8Array(await bundle.arrayBuffer())))) as { v: number; owner: string; changes: Change[]; keys?: Record<string, { k?: unknown; h?: unknown }> };
  if (copy.v !== 1) throw new Error('this link was made by a newer version of Spine');
  // The keys of the pages the vault holds, each of one object and no other, with the hash of what the owner saved (SECURITY.md S-160): the key is held
  // by more than this link (its other readers, the owner's devices), so what opens with it is checked against what the copy, sealed under this link's
  // own key, says the page is.
  const objectKeys = new Map(Object.entries(copy.keys ?? {}).filter((e): e is [string, { k: string; h: string }] => typeof e[1]?.k === 'string' && typeof e[1]?.h === 'string'));

  // The page images are sealed files beside the copy, fetched when one is asked for: the copy names each (`<name>.jpg`, or `<n>.png` in a
  // copy made before images had names).
  // A page the vault holds is `/share/vault/<object>.jpg`, served through the link and opened with that object's key from the copy.
  const image = /^\/share\/pages\/([A-Za-z0-9_-]{1,64})\.(?:jpg|png)$/;
  const inVault = /^\/share\/vault\/([A-Za-z0-9_-]{8,64})\.jpg$/;
  for (const c of copy.changes) {
    const path = c.t === 'pages' ? c.r?.image_path : null;
    if (typeof path === 'string' && (image.test(path) || (inVault.test(path) && objectKeys.has(inVault.exec(path)![1]!)))) memory.known(path, 0);
  }
  const read = (url: string): Uint8Array => {
    const xhr = new XMLHttpRequest();
    xhr.open('GET', url, false);
    xhr.setRequestHeader('x-spine-check', check);
    xhr.responseType = 'arraybuffer';
    xhr.send();
    if (xhr.status !== 200) throw Object.assign(new Error(`could not read a page of the share (${xhr.status})`), { code: 'EIO' });
    return new Uint8Array(xhr.response as ArrayBuffer);
  };
  memory.useLoader(path => {
    const object = inVault.exec(path)?.[1];
    const objectKey = object ? objectKeys.get(object) : undefined;
    if (object && objectKey) {
      const page = openObjectWithDataKeyNow(objectKey.k, 'blob', object, read(`/api/shared/${id}/object/${object}`));
      if (!pageIsAsSaved(page, objectKey.h)) throw Object.assign(new Error('a page of the share is not what its owner saved'), { code: 'EIO' });
      return page;
    }
    const name = image.exec(path)?.[1];
    if (!name) throw Object.assign(new Error('not a file of this share'), { code: 'ENOENT' });
    return openPartNow(key, shareId, `blob-${name}`, read(`/api/shared/${id}/blob/${name}`));
  });

  // Model calls (translating, a question) go through the relay with a pass for this share alone.
  useTokenUrl(`/api/shared/${id}/relay-token`, 'POST', { check });
  const config = (await (await fetch(`/api/shared/${id}/config`)).json().catch(() => ({ env: {} }))) as { env: Record<string, string> };
  Object.assign(deviceSettings, config.env);
  useRelayHooks({ tokenProvider: relayToken, fetchImpl: relayFetch });

  useNativeTools(browserTools);
  useDigests(browserDigests);
  useFiles(browserFiles);
  useSettings(deviceSettings);
  const store = openDeviceStore();
  resetStore(store);
  // Nobody is signed in here; the copy's rows name the owner, who needs a row to be found by.
  const now = new Date().toISOString();
  await store.users.create({ id: copy.owner, email: 'shared@invalid.example', passwordHash: 'x', createdAt: now, verifiedAt: now, starterTags: false });
  await store.changes.apply(copy.changes);

  // A translation this page causes is kept for the link, sealed with its key and with the relay's receipt, and one an earlier reader caused is read
  // back and checked against this copy's text before the model is asked (SECURITY.md M-56). Neither failing stops the page: it translates as before.
  useKeptTranslations({
    subject: `share:${shareId}`,
    async fetch(documentId, language) {
      const lookup = await keptLookup(key, shareId, documentId, language);
      const res = await fetch(`/api/shared/${id}/translations?lookup=${lookup}`, { headers: { 'x-spine-check': check } });
      if (!res.ok) return [];
      const { calls } = (await res.json()) as { calls: Array<{ receipt?: unknown; sealed?: unknown }> };
      const opened = await Promise.all(calls.map(async c => (typeof c.sealed === 'string' ? { kept: await openKept(key, shareId, lookup, c.sealed), receipt: c.receipt } : null)));
      return opened.filter(o => o?.kept && typeof o.kept === 'object').map(o => ({ ...(o!.kept as Omit<KeptCall, 'receipt'>), receipt: o!.receipt }));
    },
    keep(call) {
      void (async () => {
        const lookup = await keptLookup(key, shareId, call.document, call.language);
        const { receipt, ...plain } = call;
        await fetch(`/api/shared/${id}/translations`, jsonInit('POST', { check, lookup, receipt, sealed: await sealKept(key, shareId, lookup, plain) }));
      })().catch(() => undefined);
    },
  });

  const local = new LocalApp();
  await publicShareRoutes(local);
  const lock = () => { memory.useLoader(null); memory.clear(); resetStore(null); useKeptTranslations(null); };
  return {
    inject: request => local.inject(request),
    lock,
    async close() { lock(); },
  };
}
