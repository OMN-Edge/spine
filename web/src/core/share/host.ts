import fs from '../shims/fs';
import type { Store } from 'spine-core/store/types';
import type { ShareHost } from 'spine-core/share-host';
import { adoptKeptCalls, carryTranslations, type KeptCall } from 'spine-core/translation';
import { isSupportedLanguage } from 'spine-core/languages';
import { mapLimit } from 'spine-core/concurrency';
import { currentOverview, overviewTexts, parseOverview } from 'spine-core/share-overview';
import { sodium } from '../../crypto/sodium';
import { jsonInit, responseError } from '../../http';
import { uprightJpeg } from '../native/image-ops';
import { newShareKey, openKept, sealPart, sharePassCheck, wrapShareKey } from './keys';

/**
 * Where a page's image is inside a share's file system: the name is its sealed file's name at the server. A copy made before images had
 * names numbered them, as `<n>.png`; the recipient's core reads both.
 */
export const SHARE_IMAGE = (name: string) => `/share/pages/${name}.jpg`;
/** Page images sent at once. */
const SENDING = 4;
/**
 * A page image in a share is a JPEG, at most this many pixels on its long side: a page read at 200 DPI keeps its size, a photo larger than
 * that is brought down to it. A PNG of a scanned page is several times larger, and every one is sent to the server and to each reader.
 */
const SHARE_IMAGE_SIDE = 2400;
/**
 * A page served from the vault (SECURITY.md S-160): the link's copy names it so, and carries the key of that one object. Its reader fetches the sealed
 * object through the link, which serves only the objects the owner's device listed for it.
 */
export const VAULT_IMAGE = (objectId: string) => `/share/vault/${objectId}.jpg`;
/** A page's own file is served as it is when it is already a JPEG no larger than this (a page read from a PDF here is one, of some 0.3 to 1.5 MB). */
const SERVED_AS_IS_BYTES = 3 * 1024 * 1024;
/**
 * The link-sized JPEG kept beside a page's file that is not one (a photographed page is a PNG of 10 MB and more), made the first time a link needs it
 * and named after the file it was made from, so a page turned or read again gets a new one. In the page's own folder, so it goes with its upload.
 */
export const linkImagePath = (from: string, hash: string) => `${from.replace(/\.[^./]*$/, '')}.link-${hash.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 16)}.jpg`;
/** Link-sized JPEGs made at once. Each decodes a whole page, which on a phone is tens of megabytes of pixels. */
const MAKING = 2;

/** What a link needs of the vault's files, on a device that has a vault (`boot.ts`). */
export interface PageFiles {
  /** Fetches a file before it is read, so a read never waits on the network synchronously. */
  ensure(path: string): Promise<void>;
  /** Saves what was written, so the vault holds it under the object `savedAs` names. */
  save(): Promise<void>;
  savedAs(path: string): { objectId: string; seq: number; hash: string; size: number } | null;
  /** The keys of these objects; absent where the vault is not the account's own, and the pages are sent as before. */
  dataKeys?: (ids: readonly string[]) => Promise<Map<string, string>>;
}

/**
 * Whether a page's image failed because its file could not be read on this device (it does not open with the records' key, the server says its
 * bytes are damaged, or it is not a picture), not because the server refused or the connection was lost. Only the first leaves the page out.
 */
export function unreadable(err: unknown): boolean {
  const e = err as { name?: string; status?: number; code?: string } | null;
  if (e?.code === 'damaged') return true;
  if (typeof e?.status === 'number') return false;
  return !['TypeError', 'NetworkError', 'AbortError', 'TimeoutError', 'QuotaExceededError'].includes(e?.name ?? '');
}

/** The file a link serves for a page's file: itself where it is a JPEG of a link's size, else its link-sized JPEG. */
const servedFile = (from: string, saved: { hash: string; size: number }) => (/\.jpe?g$/i.test(from) && saved.size <= SERVED_AS_IS_BYTES ? from : linkImagePath(from, saved.hash));

/**
 * The pages a link can serve from the vault now, by page id, from what this device knows alone (nothing is fetched, made or saved): the object of the
 * file served for each, and its hash, which the reader checks what it opens against. A page whose served file is not in the vault yet is not here.
 */
function vaultPlan(files: PageFiles, images: ReadonlyArray<{ pageId: string; from: string }>): Map<string, { objectId: string; hash: string }> {
  const plan = new Map<string, { objectId: string; hash: string }>();
  for (const { pageId, from } of images) {
    const saved = files.savedAs(from);
    const served = saved && files.savedAs(servedFile(from, saved));
    if (served) plan.set(pageId, { objectId: served.objectId, hash: served.hash });
  }
  return plan;
}

/**
 * Makes what a link needs to serve its pages from the vault: what was written and not saved is saved, the link-sized JPEG of each page that lacks one is
 * made, kept beside its file and saved, and the one made of an earlier state of the file goes. Only files the vault holds as one object; a file that
 * cannot be read here is left to the old path, which leaves its page out.
 */
async function prepareVault(files: PageFiles, images: ReadonlyArray<{ pageId: string; from: string }>): Promise<void> {
  await files.save();
  let made = false;
  await mapLimit([...new Set(images.map(i => i.from))], MAKING, async from => {
    const saved = files.savedAs(from);
    if (!saved) return;
    const link = servedFile(from, saved);
    if (link === from || fs.existsSync(link)) return;
    try {
      await files.ensure(from);
      const { jpeg } = await uprightJpeg(from, { maxSide: SHARE_IMAGE_SIDE, maxPixels: 100_000_000 });
      fs.writeFileSync(link, jpeg);
      made = true;
    } catch (err) {
      if (!unreadable(err)) throw err;
      return;
    }
    const dir = from.slice(0, from.lastIndexOf('/'));
    const stem = link.slice(dir.length + 1, link.lastIndexOf('.link-') + '.link-'.length);
    for (const name of fs.readdirSync(dir) as string[]) if (name.startsWith(stem) && name.endsWith('.jpg') && `${dir}/${name}` !== link) fs.rmSync(`${dir}/${name}`);
  });
  if (made) await files.save();
}

/** A failure of the connection itself, which no other way of sending the pages would get past: the link fails, and says so. */
const connectionLost = (err: unknown) => ['TypeError', 'NetworkError', 'AbortError', 'TimeoutError'].includes((err as { name?: string } | null)?.name ?? '');

/** A request to the server; `json` is sent as JSON. A refusal throws, with the server's words, status and code; `ok404` takes "not found" as an answer. */
async function call(method: string, url: string, init: { headers?: Record<string, string>; body?: BodyInit; json?: unknown; ok404?: boolean } = {}): Promise<Response> {
  const res = await fetch(url, init.json === undefined ? { method, headers: init.headers, body: init.body } : jsonInit(method, init.json));
  if (res.ok || (init.ok404 && res.status === 404)) return res;
  throw await responseError(res);
}

/**
 * "Not found" is what the server says of a link or card that is gone, and of one another account published, which goes on opening. Only the first is done:
 * for the other this fails, so that nobody is told a lost card is off while it is not (SECURITY.md S-85).
 */
async function endedOrDone(id: string, answer: Response): Promise<void> {
  if (answer.status !== 404) return;
  const meta = await fetch(`/api/shared/${encodeURIComponent(id)}/meta`);
  if (meta.status !== 404 && meta.status !== 410) throw new Error('this was published by another account, or could not be checked');
}

/**
 * What the owner's device does for a share: makes the copy (the allow-list slice of its own database), seals it, sends it, collects what
 * visitors did, and answers a browser that asks to be let in. The route files (`routes/share.ts`) call this; nothing here is sent to the
 * server unsealed except the end time and the approval setting.
 */
export function createShareHost(deps: { store: () => Store; mail: () => boolean; profileId?: string; files?: PageFiles }): ShareHost {
  /**
   * What readers of the owner's live links had translated (SECURITY.md M-56): opened with each link's key, checked against these records (the
   * relay's receipt, for the link's pass, for this text and model), and kept in the profile's translations, so the owner never pays for it again.
   * Collected once, whether it passed or not: what does not pass now never will.
   */
  const takeKept = async (userId: string): Promise<void> => {
    const store = deps.store();
    const links = (await store.shareLinks.listFor(userId)).filter(l => !l.revoked && Date.parse(l.expires_at) > Date.now()).map(l => l.id);
    if (links.length === 0) return;
    const { calls } = (await (await call('GET', `/api/shared/translations/inbox?links=${links.slice(0, 100).map(encodeURIComponent).join(',')}`)).json()) as { calls: Array<{ link: string; name: string; kept: { receipt?: unknown; sealed?: unknown } }> };
    for (const c of calls) {
      const key = await store.shareLinks.keyFor(userId, c.link);
      const lookup = c.name.split('.')[0]!;
      const plain = key && typeof c.kept?.sealed === 'string' ? ((await openKept(key, c.link, lookup, c.kept.sealed)) as Omit<KeptCall, 'receipt'> | null) : null;
      if (plain && typeof plain.document === 'string' && isSupportedLanguage(plain.language)) {
        await adoptKeptCalls(userId, plain.document, plain.language, [{ ...plain, receipt: c.kept.receipt }], `share:${c.link}`, store).catch(() => 0);
      }
    }
    if (calls.length > 0) await call('POST', '/api/shared/translations/inbox/ack', { json: { taken: calls.map(c => ({ link: c.link, name: c.name })) } });
  };

  return {
    async publish({ link, userId, documentIds, newKey, unlessUnchanged }) {
      const store = deps.store();
      const have = newKey ? null : await store.shareLinks.keyFor(userId, link.id);
      // A link that follows the records only ever uses the key it was made with: a new one would stop the address opening.
      if (unlessUnchanged && !have) return { key: '', published: false, digest: '' };
      const key = have ?? (await newShareKey());

      let digest = '';
      const s = await sodium();
      const keyBytes = s.from_base64(key, s.base64_variants.URLSAFE_NO_PADDING);
      // A page image is named after the page and what its file is (its size changes when it is turned or read again), keyed with the share's
      // key: a copy made again names an unchanged image the same, so it is not sent again, and the name says nothing to the server.
      const names = new Map<string, string>();
      const nameOf = (pageId: string, from: string) =>
        s.to_base64(s.crypto_generichash(16, new TextEncoder().encode(`jpeg-${SHARE_IMAGE_SIDE}:${pageId}:${fs.statSync(from).size}`), keyBytes), s.base64_variants.URLSAFE_NO_PADDING);
      // The copy is built by the store, in a store of its own, and leaves it as changes: the form in which records travel, not a database file.
      // `without`: pages whose image is left out because their file could not be read here; they go without one.
      const overview = await currentOverview(store, userId, link.overview ?? null);
      // Each copy names its images afresh: a page the vault now serves is not also sealed and sent.
      const makeCopy = (without: ReadonlySet<string>) => (names.clear(), store.slice({
        userId, documentIds, includeText: link.allow_chat, includeScans: link.include_scans,
        link: { id: link.id, label: link.label, createdAt: link.created_at, expiresAt: link.expires_at, language: link.language, allowChat: link.allow_chat, allowDownload: link.allow_download, overview, overviewTexts: overviewTexts(parseOverview(overview)) },
        imagePathOf: (pageId, from) => {
          if (without.has(pageId)) return '';
          const served = inVault.get(pageId);
          if (served) return VAULT_IMAGE(served);
          const name = nameOf(pageId, from);
          names.set(pageId, name);
          return SHARE_IMAGE(name);
        },
        // What the owner already had translated goes with it, so a reader in that language is not kept waiting for the model again.
        finish: copy => carryTranslations(userId, documentIds, copy),
      }));
      // The pages the vault serves, by page: the object, whose key and hash the copy carries (SECURITY.md S-160). First as this device knows them
      // alone, so a copy that would be the same is found so with nothing fetched, made or saved; then, for a copy that is sent, the link-sized JPEGs
      // that are missing are made and the keys are found, and the copy is made again naming what was found. A page not found is sealed and sent with
      // the link as before; and so is every page when the vault cannot be asked for a reason other than the connection (a save it refuses, say).
      const inVault = new Map<string, string>();
      const objectKeys = new Map<string, { k: string; h: string }>();
      const vaultFiles = deps.files?.dataKeys ? deps.files : undefined;
      const digestOf = (made: typeof result) => {
        const canonical = made.changes.map(c => JSON.stringify([c.t, c.k, c.r])).sort().join('\n') + '\n' + made.images.map(i => `${i.pageId}:${fs.statSync(i.from).size}`).sort().join(',') + `\n${link.label}|${link.expires_at}|${link.language}|${link.allow_chat}|${link.include_scans}|${link.require_approval}`;
        return s.to_base64(s.crypto_generichash(24, new TextEncoder().encode(canonical), keyBytes), s.base64_variants.URLSAFE_NO_PADDING);
      };
      let result = await makeCopy(new Set());
      if (vaultFiles && result.images.length > 0) {
        for (const [pageId, { objectId }] of vaultPlan(vaultFiles, result.images)) inVault.set(pageId, objectId);
        if (inVault.size > 0) result = await makeCopy(new Set());
      }
      // A keyed hash of what the copy holds (without the clocks, which differ every time it is made), so that a copy that would be the
      // same is not sent again. The key makes it useless to anyone who sees it beside the sealed copy.
      digest = digestOf(result);
      if (unlessUnchanged && !newKey && have && (await store.shareLinks.copyDigest(userId, link.id)) === digest) return { key, published: false, digest };
      if (vaultFiles && result.images.length > 0) {
        inVault.clear();
        try {
          await prepareVault(vaultFiles, result.images);
          const plan = vaultPlan(vaultFiles, result.images);
          const keys = await vaultFiles.dataKeys!([...new Set([...plan.values()].map(p => p.objectId))]);
          for (const [pageId, { objectId, hash }] of plan) {
            const k = keys.get(objectId);
            if (!k) continue;
            inVault.set(pageId, objectId);
            objectKeys.set(objectId, { k, h: hash });
          }
        } catch (err) {
          if (connectionLost(err)) throw err;
          console.warn('the pages of a link are sealed and sent with it: the vault could not serve them', (err as Error)?.name, (err as Error)?.message);
          inVault.clear();
          objectKeys.clear();
        }
        result = await makeCopy(new Set());
        digest = digestOf(result);
      }
      const changes = result.changes;

      const at = `/api/shared/${encodeURIComponent(link.id)}`;
      // `keys`: the data key of each vault object the copy names, and of no other, with the hash of what it holds, which its reader checks.
      const keys = Object.fromEntries(objectKeys);
      const sealRecords = (copy: typeof changes) => sealPart(key, link.id, 'records', new TextEncoder().encode(JSON.stringify({ v: 1, owner: userId, changes: copy, ...(objectKeys.size > 0 ? { keys } : {}) })));
      let sealed = await sealRecords(changes);
      const passCheck = await sharePassCheck(key, link.id);
      // Whether the server may have the copy: it was sent, and not refused.
      let arrived = false;
      const sendRecords = async () => {
        arrived = true;
        await call('PUT', at, {
          headers: { 'content-type': 'application/octet-stream', 'x-spine-expires': new Date(link.expires_at).toISOString(), ...(link.opens_at ? { 'x-spine-opens': new Date(link.opens_at).toISOString() } : {}), 'x-spine-approval': link.require_approval ? '1' : '0', ...(deps.profileId ? { 'x-spine-profile': deps.profileId } : {}), 'x-spine-keep-images': '1', 'x-spine-pass-check': passCheck, ...(newKey ? { 'x-spine-new-key': '1' } : {}) },
          body: sealed as BodyInit,
        }).catch(err => { arrived = !(err.status < 500); throw err; });
      };
      // The images the server holds already (none for a new link): only the others are sent.
      const held = await call('GET', `${at}/blobs`, { ok404: true });
      const known = held.status === 404 ? null : new Set(((await held.json()) as { names: string[] }).names);
      // A link that follows the records is only ever sent again: one the server does not hold was never published from here, whoever wrote it into them (S-105).
      if (unlessUnchanged && !known) return { key, published: false, digest };
      const wanted = [...new Map(result.images.filter(i => names.has(i.pageId)).map(i => [names.get(i.pageId)!, i.from])).entries()];
      // Which vault objects the link may serve: added before the copy that names them is sent, and set to exactly these after, so a reader never has a
      // copy that names an object the link does not serve, and an object the copy no longer names is served no more.
      const objectIds = [...objectKeys.keys()];
      const serveObjects = (add: boolean) => call('PUT', `${at}/objects`, { json: { ids: objectIds, ...(add ? { add: true } : {}) } });
      // A page whose image cannot be read here (its file does not open, is damaged, or is not a picture) is left out, and the rest of the link
      // is made: one damaged file must not stop every link. A refusal of the server or a lost connection still stops it, as the publish failed.
      const leftOut = new Set<string>();
      const unreadableNames = new Set<string>();
      // The first send that fails stops the rest: the publish has failed, and the images left would be sealed and sent for nothing.
      const sendImages = () => mapLimit(wanted.filter(([name]) => !known?.has(name)), SENDING, async ([name, from]) => {
        let jpeg: Buffer;
        try {
          // Fetched before it is read: a read of a file not here yet would wait on the network synchronously, holding up the core, and a connection
          // lost meanwhile would fail it in a way a browser does not report as one.
          await deps.files?.ensure(from);
          ({ jpeg } = await uprightJpeg(from, { maxSide: SHARE_IMAGE_SIDE, maxPixels: 100_000_000 }));
        } catch (err) {
          if (!unreadable(err)) throw err;
          unreadableNames.add(name);
          for (const [pageId, n] of names) if (n === name) leftOut.add(pageId);
          console.warn('a page image could not be read and is left out of the link:', (err as Error).name, (err as Error).message);
          return;
        }
        await call('PUT', `${at}/blob/${name}`, { headers: { 'content-type': 'application/octet-stream' }, body: (await sealPart(key, link.id, `blob-${name}`, new Uint8Array(jpeg))) as BodyInit });
      });
      // The copy again, naming no image that was left out, so a reader is never sent to an image the server does not have.
      const withoutLeftOut = async () => { if (leftOut.size > 0) sealed = await sealRecords((await makeCopy(leftOut)).changes); };
      try {
        if (known) {
          // A link that is open somewhere: the new images first, then the records that name them, then the images nothing names any more, so a
          // reader never has a copy that names an image the server does not have.
          if (objectIds.length > 0) await serveObjects(true);
          await sendImages();
          await withoutLeftOut();
          await sendRecords();
          await serveObjects(false);
          await call('POST', `${at}/blobs/keep`, { json: { names: wanted.map(([name]) => name).filter(name => !unreadableNames.has(name)) } });
        } else {
          // A new link has no address yet: the server takes images only for a copy it holds. A copy that names an image left out is replaced at once.
          await sendRecords();
          if (objectIds.length > 0) await serveObjects(false);
          await sendImages();
          if (leftOut.size > 0) { await withoutLeftOut(); await sendRecords(); }
        }
      } catch (err) {
        throw Object.assign(err as Error, { arrived });
      }
      // A copy with pages left out is not taken for the whole one: the next refresh makes it again and tries them.
      return leftOut.size > 0 ? { key, published: true, digest: '', leftOut: [...leftOut] } : { key, published: true, digest };
    },

    async update(link) {
      await call('PATCH', `/api/shared/${encodeURIComponent(link.id)}`, { json: { expires_at: new Date(link.expiresAt).toISOString(), require_approval: link.requireApproval } });
    },

    async revoke(linkId) {
      await endedOrDone(linkId, await call('DELETE', `/api/shared/${encodeURIComponent(linkId)}`, { ok404: true }));
    },

    async pull(userId) {
      const store = deps.store();
      const events = (await (await call('GET', `/api/shared/events${deps.profileId ? `?profile=${encodeURIComponent(deps.profileId)}` : ''}`)).json()) as {
        requests: Array<{ id: string; bundleId: string; visitorKey: string; note: string | null; country: string | null; requestedAt: string }>;
        opens: Array<{ id: number; bundleId: string; at: string; country: string | null; documentId: string | null; countView: boolean }>;
      };
      // Only what these records take is said to be collected: what is of another person's link or card waits until theirs are open (S-89).
      const taken = { requests: [] as string[], opens: [] as number[] };
      for (const r of events.requests) {
        if (!(await store.shareLinks.findFor(userId, r.bundleId))) continue;
        taken.requests.push(r.id);
        // The visitor's key stands in for the cookie's digest.
        await store.shareLinks.createRequest(r.bundleId, { id: r.id, visitorHash: r.visitorKey, note: r.note, ipAddress: r.country, userAgent: null, requestedAt: r.requestedAt }, 50);
      }
      const card = await store.emergency.get(userId);
      for (const o of events.opens) {
        // The emergency card is opened without a link of the owner's: each opening of it is a scan, kept with the card.
        if (card?.card_id === o.bundleId) {
          taken.opens.push(o.id);
          if (!o.countView) await store.emergency.addScan(userId, { id: `scan-${o.id}-${o.bundleId.slice(0, 8)}`, at: o.at, country: o.country });
          continue;
        }
        if (!(await store.shareLinks.findFor(userId, o.bundleId))) continue;
        taken.opens.push(o.id);
        await store.shareLinks.logAccess(o.bundleId, o.at, null, o.countView, { country: o.country, documentId: o.documentId });
      }
      if (taken.requests.length > 0 || taken.opens.length > 0) {
        await call('POST', '/api/shared/events/ack', { json: taken });
      }
      await takeKept(userId).catch(() => undefined);
    },

    async answer(_userId, request, decision, shareKey) {
      const approved = decision === 'approve';
      await call('POST', `/api/shared/requests/${encodeURIComponent(request.id)}/decision`, {
        json: approved ? { decision: 'approved', wrapped_key: await wrapShareKey(shareKey!, request.visitorKey) } : { decision: 'denied' },
      });
    },

    async publishCard({ id, key, content }) {
      const cardId = id ?? crypto.randomUUID();
      const cardKey = key ?? (await newShareKey());
      // Sealed under a key of its own that only the owner's device and the address it hands out hold; the server stores bytes it cannot open.
      const sealed = await sealPart(cardKey, cardId, 'card', new TextEncoder().encode(content));
      await call('PUT', `/api/shared/${encodeURIComponent(cardId)}`, { headers: { 'content-type': 'application/octet-stream', 'x-spine-kind': 'card', ...(deps.profileId ? { 'x-spine-profile': deps.profileId } : {}), 'x-spine-pass-check': await sharePassCheck(cardKey, cardId) }, body: sealed as BodyInit });
      return { id: cardId, key: cardKey };
    },

    async takeCard(id) {
      await endedOrDone(id, await call('POST', `/api/shared/${encodeURIComponent(id)}/take`, { ok404: true }));
    },

    async reviewCard(id) {
      await call('POST', `/api/shared/${encodeURIComponent(id)}/review`, { ok404: true });
    },

    async revokeCard(id) {
      await endedOrDone(id, await call('DELETE', `/api/shared/${encodeURIComponent(id)}`, { ok404: true }));
    },

    mailsOwner: deps.mail,
    addressOf: (linkId, key) => `${self.location.origin}/share/${linkId}${key ? `#${key}` : ''}`,
  };
}
