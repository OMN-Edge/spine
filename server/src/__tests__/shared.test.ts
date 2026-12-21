import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { existsSync, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { randomBytes } from 'crypto';
import { buildTestApp, loginAs, loginSession } from './helpers/app.js';
import { createTestUser } from './helpers/seed.js';
import { getAccountsStore } from 'spine-core/store/index.js';
import { verifyToken } from '../relay/token.js';
import { sweepShares } from '../routes/shared.js';
import { testSecret } from './helpers/secrets.js';
import { resetMailer, type MailMessage } from '../mail/index.js';
import { digestOf, writeObject } from '../vault-files.js';

const SECRET = testSecret('shared');
const id = () => randomBytes(16).toString('base64url');
const inHours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
const visitorKey = () => randomBytes(32).toString('base64url');
const wrapped = () => randomBytes(80).toString('base64url');

describe('sealed shares on the server', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  let owner: string;
  let other: string;
  const saved = { ...process.env };
  const dir = mkdtempSync(path.join(tmpdir(), 'spine-shared-'));

  beforeAll(async () => {
    process.env.DATA_DIR = dir;
    app = await buildTestApp();
    owner = await loginSession(app);
    await createTestUser('other@spine.test');
    other = await loginAs(app, 'other@spine.test');
  });
  afterEach(() => { process.env = { ...saved, DATA_DIR: dir }; vi.useRealTimers(); });

  const publish = (share: string, bytes: Buffer, cookie = owner, headers: Record<string, string> = {}) =>
    app.inject({ method: 'PUT', url: `/api/shared/${share}`, headers: { cookie, 'content-type': 'application/octet-stream', 'x-spine-pass-check': 'c'.repeat(43), 'x-spine-expires': inHours(24), ...headers }, payload: bytes });
  const get = (url: string, cookie?: string) => app.inject({ method: 'GET', url, headers: { 'x-spine-check': 'c'.repeat(43), ...(cookie ? { cookie } : {}) } });
  const post = (url: string, payload?: unknown, cookie?: string) => app.inject({ method: 'POST', url, headers: cookie ? { cookie } : {}, payload: payload as object | undefined });

  it('takes a sealed copy from its owner and gives the same bytes to anyone with the id, and says what it is', async () => {
    const share = id();
    const bytes = randomBytes(5000);
    expect((await publish(share, bytes)).statusCode).toBe(201);
    const meta = (await get(`/api/shared/${share}/meta`)).json();
    expect(meta).toMatchObject({ approval: false, size: 5000, blobs: 0 });
    const res = await get(`/api/shared/${share}/bundle`);
    expect(Buffer.from(res.rawPayload).equals(bytes)).toBe(true);
    expect(res.headers['x-robots-tag']).toContain('noindex');
    expect((await get(`/api/shared/${id()}/meta`)).statusCode).toBe(404);
    expect((await get('/api/shared/short/meta')).statusCode).toBe(404);
  });

  it('gives nothing of a link for an appointment before its opening time, and says when it opens', async () => {
    const share = id();
    expect((await publish(share, randomBytes(10), owner, { 'x-spine-opens': inHours(30) })).statusCode).toBe(400);
    expect((await publish(share, randomBytes(10), owner, { 'x-spine-opens': inHours(2) })).statusCode).toBe(201);
    const meta = await get(`/api/shared/${share}/meta`);
    expect(meta.statusCode).toBe(403);
    expect(meta.json()).toMatchObject({ code: 'not_yet', opens_at: expect.stringMatching(/^\d{4}-/) });
    expect((await get(`/api/shared/${share}/bundle`)).statusCode).toBe(403);
    // Sent again by a device that does not send the opening time, it keeps it.
    expect((await publish(share, randomBytes(10), owner)).statusCode).toBe(201);
    expect((await get(`/api/shared/${share}/meta`)).statusCode).toBe(403);
    // Its end cannot be moved before its opening.
    expect((await app.inject({ method: 'PATCH', url: `/api/shared/${share}`, headers: { cookie: owner }, payload: { expires_at: inHours(1) } })).json().code).toBe('ends_before_it_opens');
    // Sent again with an opening time already passed, it opens.
    expect((await publish(share, randomBytes(10), owner, { 'x-spine-opens': new Date(Date.now() - 60_000).toISOString() })).statusCode).toBe(201);
    expect((await get(`/api/shared/${share}/meta`)).statusCode).toBe(200);
  });

  it('is for signed-in owners, and one owner cannot touch another’s', async () => {
    const share = id();
    expect((await publish(share, randomBytes(10), '')).statusCode).toBe(401);
    await publish(share, randomBytes(10));
    expect((await publish(share, randomBytes(10), other)).statusCode).toBe(404);
    expect((await app.inject({ method: 'DELETE', url: `/api/shared/${share}`, headers: { cookie: other } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'PATCH', url: `/api/shared/${share}`, headers: { cookie: other }, payload: { require_approval: true } })).statusCode).toBe(404);
    expect((await get(`/api/shared/${share}/meta`)).statusCode).toBe(200);
  });

  it('refuses a copy with no end, an end in the past, one too far off, or nothing in it', async () => {
    const share = id();
    expect((await publish(share, randomBytes(10), owner, { 'x-spine-expires': '' })).statusCode).toBe(400);
    expect((await publish(share, randomBytes(10), owner, { 'x-spine-expires': new Date(Date.now() - 1000).toISOString() })).statusCode).toBe(400);
    expect((await publish(share, randomBytes(10), owner, { 'x-spine-expires': inHours(24 * 40) })).statusCode).toBe(400);
    expect((await publish(share, Buffer.alloc(0))).statusCode).toBe(400);
  });

  it('keeps page images beside the copy, and replaces them when it is published again', async () => {
    const share = id();
    await publish(share, randomBytes(100));
    const blob = randomBytes(2000);
    expect((await app.inject({ method: 'PUT', url: `/api/shared/${share}/blob/0`, headers: { cookie: owner, 'content-type': 'application/octet-stream' }, payload: blob })).statusCode).toBe(201);
    expect((await get(`/api/shared/${share}/meta`)).json().blobs).toBe(1);
    expect(Buffer.from((await get(`/api/shared/${share}/blob/0`)).rawPayload).equals(blob)).toBe(true);
    expect((await app.inject({ method: 'PUT', url: `/api/shared/${share}/blob/0`, headers: { cookie: other, 'content-type': 'application/octet-stream' }, payload: blob })).statusCode).toBe(404);
    await publish(share, randomBytes(100));
    expect((await get(`/api/shared/${share}/meta`)).json().blobs).toBe(0);
    expect((await get(`/api/shared/${share}/blob/0`)).statusCode).toBe(404);
  });

  it('keeps the images a copy sent again still names, so a reader is never left with pages the server lacks', async () => {
    // Nov 4: every change to the records sent a link's copy again, which removed all its page images first and sent them back one at a
    // time: for a minute a reader had the records and no pages.
    const share = id();
    const putBlob = (name: string, bytes: Buffer, cookie = owner) => app.inject({ method: 'PUT', url: `/api/shared/${share}/blob/${name}`, headers: { cookie, 'content-type': 'application/octet-stream' }, payload: bytes });
    const names = async (cookie = owner) => (await get(`/api/shared/${share}/blobs`, cookie));
    expect((await names()).statusCode).toBe(404); // a new link: nothing held yet
    await publish(share, randomBytes(100), owner, { 'x-spine-keep-images': '1' });
    const first = randomBytes(1000), second = randomBytes(3000), third = randomBytes(500);
    expect((await putBlob('page-A_1', first)).statusCode).toBe(201);
    expect((await putBlob('page-B_2', second)).statusCode).toBe(201);
    expect((await names()).json().names.sort()).toEqual(['page-A_1', 'page-B_2']);
    expect((await names(other)).statusCode).toBe(404);

    // Sent again: the new image first, then the records, keeping what is there; then what the new copy does not name goes.
    expect((await putBlob('page-C_3', third)).statusCode).toBe(201);
    await publish(share, randomBytes(200), owner, { 'x-spine-keep-images': '1' });
    expect(Buffer.from((await get(`/api/shared/${share}/blob/page-B_2`)).rawPayload).equals(second)).toBe(true);
    expect((await post(`/api/shared/${share}/blobs/keep`, { names: ['page-B_2', 'page-C_3'] }, other)).statusCode).toBe(404);
    expect((await post(`/api/shared/${share}/blobs/keep`, { names: ['page-B_2', 'page-C_3'] }, owner)).json()).toEqual({ removed: 1 });
    expect((await get(`/api/shared/${share}/blob/page-A_1`)).statusCode).toBe(404);
    expect((await get(`/api/shared/${share}/meta`)).json()).toMatchObject({ size: 200, blobs: 2 });
    expect((await getAccountsStore().shared.get(share))!.blobBytes).toBe(3500);

    // The same name sent twice is counted once; a name the server would not use as a key is refused.
    expect((await putBlob('page-C_3', randomBytes(700))).statusCode).toBe(201);
    expect((await getAccountsStore().shared.get(share))!).toMatchObject({ blobs: 2, blobBytes: 3700 });
    for (const bad of ['..', 'a.b', 'x'.repeat(65)]) expect((await putBlob(bad, third)).statusCode).not.toBe(201);
    expect((await post(`/api/shared/${share}/blobs/keep`, { names: ['../db'] }, owner)).statusCode).toBe(400);
  });

  it('serves a link’s reader the vault objects its owner listed for it, and nothing else of the vault (S-160)', async () => {
    const store = getAccountsStore();
    const ownerId = (await store.users.findByEmail('owner@spine.test'))!.id;
    const otherId = (await store.users.findByEmail('other@spine.test'))!.id;
    const now = new Date().toISOString();
    const keys = { kdf_salt: 's', kdf_params: '{}', wrapped_by_master: 'm', wrapped_by_recovery: 'r', wrapped_private_key: 'w' };
    await store.vault.putKeys(ownerId, { ...keys, public_key: 'pk-owner' }, now);
    await store.vault.putKeys(otherId, { ...keys, public_key: 'pk-other' }, now);
    const object = async (userId: string, objectId: string, kind = 'blob', profileId = 'profile-page-1', baseSeq = 0) => {
      const bytes = randomBytes(300);
      await store.vault.put(userId, { id: objectId, profileId, kind, size: bytes.length, wrappedKey: 'k', digest: digestOf(bytes), baseSeq }, now, 1 << 20);
      await writeObject(userId, objectId, bytes);
      return bytes;
    };
    const page = await object(ownerId, 'page-object-1');
    await object(ownerId, 'page-object-2');
    const third = await object(ownerId, 'page-object-3');
    await object(ownerId, 'records-object', 'bundle');
    await object(ownerId, 'someone-elses-page', 'blob', 'profile-other-1');
    await object(otherId, 'their-page-object');
    const share = id();
    await publish(share, randomBytes(100), owner, { 'x-spine-profile': 'profile-page-1' });
    const serve = (ids: unknown, cookie = owner, add?: boolean, link = share) => app.inject({ method: 'PUT', url: `/api/shared/${link}/objects`, headers: { cookie }, payload: { ids, ...(add ? { add } : {}) } });
    const read = (objectId: string, check = 'c'.repeat(43), link = share) => app.inject({ method: 'GET', url: `/api/shared/${link}/object/${objectId}`, headers: { 'x-spine-check': check } });

    // Not listed yet: nothing.
    expect((await read('page-object-1')).statusCode).toBe(404);
    expect((await serve(['page-object-1'])).statusCode).toBe(200);
    const res = await read('page-object-1');
    expect(res.statusCode).toBe(200);
    expect(Buffer.from(res.rawPayload).equals(page)).toBe(true);
    // Only with what the link's key makes; only what is listed.
    expect((await read('page-object-1', 'd'.repeat(43))).statusCode).toBe(403);
    expect((await read('page-object-2')).statusCode).toBe(404);
    // The owner's alone to list, and only files of their own vault, of the person the link is of: the records themselves, another person's page or
    // another account's object refuses the whole list, and the list stays as it was.
    expect((await serve(['page-object-2'], other)).statusCode).toBe(404);
    for (const bad of ['records-object', 'someone-elses-page', 'their-page-object', 'no-such-object']) {
      const refused = await serve(['page-object-2', bad]);
      expect(refused.statusCode, bad).toBe(409);
      expect(refused.json()).toMatchObject({ code: 'objects_refused', refused: [bad] });
    }
    expect((await read('page-object-2')).statusCode).toBe(404);
    for (const bad of ['../db', 'short', 5]) expect((await serve([bad])).statusCode).toBe(400);
    // A link that does not say whose records it is of lists nothing.
    const nobody = id();
    await publish(nobody, randomBytes(100));
    expect((await serve(['page-object-1'], owner, false, nobody)).statusCode).toBe(409);
    // Added beside, then set to exactly what the new copy names.
    expect((await serve(['page-object-2'], owner, true)).json()).toMatchObject({ objects: 2 });
    expect((await read('page-object-1')).statusCode).toBe(200);
    expect((await serve(['page-object-2', 'page-object-3'])).json()).toMatchObject({ objects: 2 });
    expect((await read('page-object-1')).statusCode).toBe(404);
    expect((await read('page-object-2')).statusCode).toBe(200);

    // Written again under its id since it was listed: not served in its place.
    const before = await store.vault.get(ownerId, 'page-object-2');
    await object(ownerId, 'page-object-2', 'blob', 'profile-page-1', before!.seq);
    expect((await read('page-object-2')).statusCode).toBe(404);

    // Removed from the vault by the owner's device (a page turned or deleted): the link keeps it as it was listed, until a new list no longer names it.
    const listed = await store.vault.get(ownerId, 'page-object-3');
    expect((await app.inject({ method: 'DELETE', url: `/api/vault/objects/page-object-3?base=${listed!.seq}`, headers: { cookie: owner } })).statusCode).toBe(200);
    const kept = await read('page-object-3');
    expect(kept.statusCode).toBe(200);
    expect(Buffer.from(kept.rawPayload).equals(third)).toBe(true);
    await serve(['page-object-1']);
    expect((await read('page-object-3')).statusCode).toBe(404);

    // Bytes changed on the disk since they were stored are not sent (S-159).
    await writeObject(ownerId, 'page-object-1', randomBytes(300));
    expect((await read('page-object-1')).json()).toMatchObject({ code: 'damaged' });
    await writeObject(ownerId, 'page-object-1', page);

    // An ended link serves nothing, and its list goes with it.
    expect((await app.inject({ method: 'DELETE', url: `/api/shared/${share}`, headers: { cookie: owner } })).statusCode).toBe(200);
    expect((await read('page-object-1')).statusCode).toBe(410);
  });

  it('ends a share when it is revoked, and deletes what it held', async () => {
    const share = id();
    await publish(share, randomBytes(100));
    const file = path.join(dir, 'shares', share, 'db');
    expect(existsSync(file)).toBe(true);
    expect((await app.inject({ method: 'DELETE', url: `/api/shared/${share}`, headers: { cookie: owner } })).statusCode).toBe(200);
    expect(existsSync(file)).toBe(false);
    const meta = await get(`/api/shared/${share}/meta`);
    expect(meta.statusCode).toBe(410);
    expect((await get(`/api/shared/${share}/bundle`)).statusCode).toBe(410);
    expect((await publish(share, randomBytes(100))).statusCode).toBe(409);
    // Every route of a reader says it ended in one answer, where some of them left `ended` out.
    const ended = { error: 'this link is no longer active', ended: true };
    for (const url of ['meta', 'bundle', 'blob/page-A_1', 'config', 'translations?lookup=x']) expect((await get(`/api/shared/${share}/${url}`)).json(), url).toEqual(ended);
    for (const url of ['opened', 'relay-token', 'translations', 'access-request']) expect((await post(`/api/shared/${share}/${url}`, { check: 'c'.repeat(43) })).json(), url).toEqual(ended);
  });

  it('ends a share at its time, deletes the files, and the keys of any approval with them', async () => {
    const share = id();
    await publish(share, randomBytes(100), owner, { 'x-spine-approval': '1' });
    const req = (await post(`/api/shared/${share}/access-request`, { key: visitorKey() })).json();
    await post(`/api/shared/requests/${req.request_id}/decision`, { decision: 'approved', wrapped_key: wrapped() }, owner);
    expect((await get(`/api/shared/${share}/access-request/${req.request_id}`)).json().wrapped_key).toBeTruthy();

    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 25 * 3_600_000);
    expect((await get(`/api/shared/${share}/meta`)).statusCode).toBe(410);
    await sweepShares();
    expect(existsSync(path.join(dir, 'shares', share))).toBe(false);
    const row = (await getAccountsStore().shared.pendingRequests((await getAccountsStore().users.findByEmail('owner@spine.test'))!.id)).find(r => r.id === req.request_id);
    expect(row?.wrappedKey ?? null).toBeNull();
  });

  it('lets an owner change the end and the approval of a live share', async () => {
    const share = id();
    await publish(share, randomBytes(10));
    expect((await app.inject({ method: 'PATCH', url: `/api/shared/${share}`, headers: { cookie: owner }, payload: { require_approval: true, expires_at: inHours(48) } })).statusCode).toBe(200);
    expect((await get(`/api/shared/${share}/meta`)).json().approval).toBe(true);
    expect((await app.inject({ method: 'PATCH', url: `/api/shared/${share}`, headers: { cookie: owner }, payload: { expires_at: new Date(Date.now() - 5000).toISOString() } })).statusCode).toBe(400);
  });

  it('sends nothing of a link to a browser that has only its address, and counts nothing for it (S-91)', async () => {
    const share = id();
    await publish(share, randomBytes(50));
    await app.inject({ method: 'PUT', url: `/api/shared/${share}/blob/a`, headers: { cookie: owner, 'content-type': 'application/octet-stream' }, payload: randomBytes(50) });
    for (const what of ['bundle', 'blob/a']) {
      expect((await app.inject({ method: 'GET', url: `/api/shared/${share}/${what}` })).statusCode).toBe(403);
      expect((await app.inject({ method: 'GET', url: `/api/shared/${share}/${what}`, headers: { 'x-spine-check': 'd'.repeat(43) } })).statusCode).toBe(403);
      expect((await get(`/api/shared/${share}/${what}`)).statusCode).toBe(200);
    }
  });

  it('gives a card no page images, and never turns a share into a card, which has no end (S-84)', async () => {
    const blob = (of: string) => app.inject({ method: 'PUT', url: `/api/shared/${of}/blob/a`, headers: { cookie: owner, 'content-type': 'application/octet-stream' }, payload: randomBytes(50) });
    const [share, card] = [id(), id()];
    await publish(share, randomBytes(10));
    expect((await blob(share)).statusCode).toBe(201);
    expect((await publish(card, randomBytes(10), owner, { 'x-spine-kind': 'card' })).statusCode).toBe(201);
    expect((await blob(card)).statusCode).toBe(404);
    expect((await publish(share, randomBytes(10), owner, { 'x-spine-kind': 'card' })).statusCode).toBe(404);
    expect((await publish(card, randomBytes(10))).statusCode).toBe(404);
    expect(Date.parse((await getAccountsStore().shared.get(share))!.expiresAt)).toBeLessThan(Date.now() + 25 * 3_600_000);
  });

  it('mails a card’s owner of the first opening in a quarter of an hour, not of every one', async () => {
    const sent: MailMessage[] = [];
    resetMailer({ enabled: true, async send(m) { sent.push(m); } });
    try {
      const card = id();
      expect((await publish(card, randomBytes(10), owner, { 'x-spine-kind': 'card' })).statusCode).toBe(201);
      vi.useFakeTimers({ toFake: ['Date'] });
      for (let i = 0; i < 3; i++) expect((await post(`/api/shared/${card}/opened`, { check: 'c'.repeat(43) })).statusCode).toBe(204);
      await vi.waitFor(() => expect(sent).toHaveLength(1));
      vi.setSystemTime(Date.now() + 16 * 60_000);
      expect((await post(`/api/shared/${card}/opened`, { check: 'c'.repeat(43) })).statusCode).toBe(204);
      await vi.waitFor(() => expect(sent).toHaveLength(2));
    } finally { vi.useRealTimers(); resetMailer(null); }
  });

  it('counts a link past its end among the live ones again when it is sent again or given a new end (S-84)', async () => {
    const userId = (await getAccountsStore().users.findByEmail('other@spine.test'))!.id;
    process.env.SPINE_SHARE_MAX_LIVE = '1';
    const [a, b] = [id(), id()];
    expect((await publish(a, randomBytes(10), other)).statusCode).toBe(201);
    await getAccountsStore().shared.update(userId, a, { expiresAt: new Date(Date.now() - 1000).toISOString() });
    expect((await publish(b, randomBytes(10), other)).statusCode).toBe(201);
    expect((await publish(a, randomBytes(10), other)).statusCode).toBe(409);
    expect((await app.inject({ method: 'PATCH', url: `/api/shared/${a}`, headers: { cookie: other }, payload: { expires_at: inHours(2) } })).statusCode).toBe(409);
  });

  it('never publishes under an address that ended, however long ago, whoever asks (S-90)', async () => {
    const share = id();
    await publish(share, randomBytes(10));
    await app.inject({ method: 'DELETE', url: `/api/shared/${share}`, headers: { cookie: owner } });
    await getAccountsStore().shared.forgetEnded(new Date(Date.now() + 1000).toISOString(), 0);
    expect(await getAccountsStore().shared.get(share)).toBeNull();
    for (const who of [owner, other]) expect((await publish(share, randomBytes(10), who, { 'x-spine-kind': 'card' })).statusCode).toBe(409);
  });

  it('hands a device what happened to the links of the person it names, and leaves the rest for when theirs are open (S-89)', async () => {
    const links = { one: id(), two: id() };
    for (const [person, share] of Object.entries(links)) {
      await publish(share, randomBytes(10), owner, { 'x-spine-profile': `profile-${person}-0000000000` });
      await post(`/api/shared/${share}/opened`, { check: 'c'.repeat(43) });
    }
    const opened = async (query: string) => (await get(`/api/shared/events${query}`, owner)).json<{ opens: Array<{ bundleId: string }> }>().opens.map(o => o.bundleId).filter(b => Object.values(links).includes(b));
    expect(await opened('?profile=profile-one-0000000000')).toEqual([links.one]);
    expect(await opened('')).toEqual([links.one, links.two]);
  });

  describe('approval', () => {
    it('hands the owner each browser’s request once, and the browser the key the owner wrapped for it, and nothing before', async () => {
      const share = id();
      await publish(share, randomBytes(10), owner, { 'x-spine-approval': '1' });
      const key = visitorKey();
      const asked = await post(`/api/shared/${share}/access-request`, { key, note: 'Dr. Example\u0007' });
      expect(asked.statusCode).toBe(202);
      const rid = asked.json().request_id as string;
      expect((await get(`/api/shared/${share}/access-request/${rid}`)).json()).toEqual({ status: 'pending', wrapped_key: null });

      const events = (await get('/api/shared/events', owner)).json<{ requests: Array<{ id: string; bundleId: string; visitorKey: string; note: string }> }>();
      expect(events.requests.filter(r => r.bundleId === share).map(r => [r.id, r.visitorKey, r.note])).toEqual([[rid, key, 'Dr. Example']]);
      expect((await get('/api/shared/events', other)).json().requests).toEqual([]);

      const key80 = wrapped();
      expect((await post(`/api/shared/requests/${rid}/decision`, { decision: 'approved', wrapped_key: key80 }, other)).statusCode).toBe(404);
      expect((await post(`/api/shared/requests/${rid}/decision`, { decision: 'approved' }, owner)).statusCode).toBe(400);
      expect((await post(`/api/shared/requests/${rid}/decision`, { decision: 'approved', wrapped_key: key80 }, owner)).statusCode).toBe(200);
      expect((await get(`/api/shared/${share}/access-request/${rid}`)).json()).toEqual({ status: 'approved', wrapped_key: key80 });
      expect((await post(`/api/shared/requests/${rid}/decision`, { decision: 'approved', wrapped_key: wrapped() }, other)).statusCode).toBe(404);
      // Withdrawn: the key is gone from the server, and one denied is not let in again (S-92).
      expect((await post(`/api/shared/requests/${rid}/decision`, { decision: 'denied' }, owner)).statusCode).toBe(200);
      expect((await get(`/api/shared/${share}/access-request/${rid}`)).json()).toEqual({ status: 'denied', wrapped_key: null });
      expect((await post(`/api/shared/requests/${rid}/decision`, { decision: 'approved', wrapped_key: key80 }, owner)).statusCode).toBe(404);

      await post('/api/shared/events/ack', { requests: [rid], opens: [] }, owner);
      expect((await get('/api/shared/events', owner)).json<{ requests: Array<{ id: string }> }>().requests.some(r => r.id === rid)).toBe(false);
    });

    it('answers a second ask from the same browser with its first, and refuses a link that needs no approval, a bad key, or a crowd', async () => {
      const share = id();
      await publish(share, randomBytes(10), owner, { 'x-spine-approval': '1' });
      const key = visitorKey();
      const first = (await post(`/api/shared/${share}/access-request`, { key })).json();
      const again = await post(`/api/shared/${share}/access-request`, { key });
      expect(again.json()).toMatchObject({ request_id: first.request_id, known: true });
      expect((await post(`/api/shared/${share}/access-request`, { key: 'not-a-key' })).statusCode).toBe(400);
      for (let i = 0; i < 4; i++) await post(`/api/shared/${share}/access-request`, { key: visitorKey() });
      expect((await post(`/api/shared/${share}/access-request`, { key: visitorKey() })).statusCode).toBe(429);

      const open = id();
      await publish(open, randomBytes(10));
      expect((await post(`/api/shared/${open}/access-request`, { key: visitorKey() })).statusCode).toBe(409);
    });

    it('mails the owner that someone is waiting, with the code to compare and nothing of the note or the address', async () => {
      const sent: MailMessage[] = [];
      resetMailer({ enabled: true, async send(m) { sent.push(m); } });
      try {
        const share = id();
        await publish(share, randomBytes(10), owner, { 'x-spine-approval': '1' });
        expect((await post(`/api/shared/${share}/access-request`, { key: visitorKey(), note: 'Dr. Example' })).statusCode).toBe(202);
        await vi.waitFor(() => expect(sent).toHaveLength(1));
        expect(sent[0].subject).toBe('Someone opened your share link and is waiting');
        expect(sent[0].text).toContain('ask them for the code on their screen');
        expect(sent[0].text).not.toMatch(/Dr\. Example|127\.0\.0\.1|IP address/);
      } finally { resetMailer(null); }
    });
  });

  it('notes that a link was opened, with only a time and a place, for the owner’s device to collect once', async () => {
    const share = id();
    await publish(share, randomBytes(10));
    const doc = 'a1b2c3d4-0000-4000-8000-000000000000';
    expect((await post(`/api/shared/${share}/opened`, { document_id: doc, check: 'c'.repeat(43) })).statusCode).toBe(204);
    expect((await post(`/api/shared/${share}/opened`, { check: 'c'.repeat(43) })).statusCode).toBe(204);
    expect((await post(`/api/shared/${share}/opened`, { document_id: 'a b/../c', check: 'c'.repeat(43) })).statusCode).toBe(400);
    const { opens } = (await get('/api/shared/events', owner)).json<{ opens: Array<{ id: number; documentId: string | null; countView: boolean; country: string | null }> }>();
    expect(opens.filter(o => o.documentId === doc)).toHaveLength(1);
    expect(JSON.stringify(opens)).not.toMatch(/127\.0\.0\.1|"(ip|address)"/i);
    await post('/api/shared/events/ack', { requests: [], opens: opens.map(o => o.id) }, owner);
    expect((await get('/api/shared/events', owner)).json().opens).toEqual([]);
    expect((await get('/api/shared/events', other)).json().opens).toEqual([]);
  });

  it('tells a recipient where the footer leads whether or not the instance has a relay', async () => {
    const share = id();
    await publish(share, randomBytes(10), owner);
    expect((await get(`/api/shared/${share}/config`)).json().env).toEqual({});
    process.env.SPINE_LANDING_URL = 'https://spine.example.com';
    try {
      expect((await get(`/api/shared/${share}/config`)).json().env).toEqual({ SPINE_LANDING_URL: 'https://spine.example.com' });
    } finally {
      delete process.env.SPINE_LANDING_URL;
    }
  });

  it('gives a recipient a short pass for model calls, never longer than the share, and none once it is revoked', async () => {
    const share = id();
    await publish(share, randomBytes(10), owner);
    expect((await post(`/api/shared/${share}/relay-token`, { check: 'c'.repeat(43) })).statusCode).toBe(503);
    Object.assign(process.env, { SPINE_RELAY_URL: 'https://relay.example.run.app', SPINE_RELAY_SECRET: SECRET });
    const res = (await post(`/api/shared/${share}/relay-token`, { check: 'c'.repeat(43) })).json<{ token: string; expires_at: number }>();
    expect(verifyToken(SECRET, res.token)).toEqual({ userId: `share:${share}` });
    // Short, because the relay cannot ask whether the link was revoked: a pass handed out works until it ends.
    expect(res.expires_at - Date.now()).toBeLessThanOrEqual(2 * 60 * 1000);

    // Revoked: the page that asks for its next pass is refused one.
    expect((await app.inject({ method: 'DELETE', url: `/api/shared/${share}`, headers: { cookie: owner } })).statusCode).toBe(200);
    expect((await post(`/api/shared/${share}/relay-token`, { check: 'c'.repeat(43) })).statusCode).toBe(410);
    expect((await app.inject({ method: 'GET', url: `/api/shared/${share}/meta` })).statusCode).toBe(410);

    const short = id();
    await publish(short, randomBytes(10), owner, { 'x-spine-expires': new Date(Date.now() + 90_000).toISOString() });
    const brief = (await post(`/api/shared/${short}/relay-token`, { check: 'c'.repeat(43) })).json<{ expires_at: number }>();
    expect(brief.expires_at - Date.now()).toBeLessThanOrEqual(90_000);
  });

  it('limits how many shares are live and how many bytes they hold', async () => {
    process.env.SPINE_SHARE_MAX_LIVE = '1';
    const user = await createTestUser('limited@spine.test');
    const cookie = await loginAs(app, user.email);
    expect((await publish(id(), randomBytes(10), cookie)).statusCode).toBe(201);
    expect((await publish(id(), randomBytes(10), cookie)).statusCode).toBe(409);
    delete process.env.SPINE_SHARE_MAX_LIVE;
  });

  it('refuses a call on the owner’s side of a share or the vault without an acting user, rather than matching nothing quietly (P12)', async () => {
    const store = getAccountsStore();
    await expect(store.shared.revoke('', id(), new Date().toISOString())).rejects.toThrow(/acting user/);
    await expect(store.shared.pendingOpens('', 10)).rejects.toThrow(/acting user/);
    await expect(store.shared.eraseFor('')).rejects.toThrow(/acting user/);
    await expect(store.vault.getKeys('')).rejects.toThrow(/acting user/);
    await expect(store.vault.list('', 0)).rejects.toThrow(/acting user/);
  });

  afterAll(() => { rmSync(dir, { recursive: true, force: true }); });
});
