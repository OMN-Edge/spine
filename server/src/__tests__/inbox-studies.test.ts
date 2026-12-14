import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getAccountsStore } from 'spine-core/store/index.js';
import { resolveDataDir } from 'spine-core/config.js';
import { buildTestApp, loginAs } from './helpers/app.js';
import { createTestUser, giveJob } from './helpers/seed.js';
import { createFilesystemObjects } from '../objects/filesystem.js';
import { objects, useObjects, createObjects } from '../objects/index.js';
import { deleteAccount } from '../identity/index.js';
import { studyKey, sweepStudies } from '../inbox-studies.js';

/**
 * A large file in a visit (docs/integrations.md, "A large file in a visit"; SECURITY.md M-60, M-61), played from a clinic app's side and the patient's
 * device's: the app starts a study with the inbox's token, sends the sealed bytes in pieces, finishes it; the device reads it in ranges and has it
 * removed. The server sees sizes only. Names and bytes are invented.
 */
const UNIT = 256 * 1024;
const TOKEN = 'tok'.repeat(12);
const HASH = createHash('sha256').update(TOKEN).digest('hex');
const dir = join(tmpdir(), `spine-studies-${Date.now()}`);
/** The keys of studies with pieces still staged on the disk: nothing else lists them. */
const stagedKeys = () => (objects().resumable as { staged(p: string): Promise<string[]> }).staged('inbox-studies/');

describe('a large file in a visit', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  let sofia = '', sofiaId = '', radu = '';
  const store = () => getAccountsStore();
  const clinic = (token = TOKEN) => ({ authorization: `Bearer ${token}`, origin: 'https://clinic-app.example' });
  const inboxes = ['inbox-of-sofia-st01', 'inbox-of-sofia-st02', 'inbox-of-sofia-st03', 'inbox-of-sofia-st04', 'inbox-of-sofia-st05'];
  const open = (id: string, token = TOKEN) => store().inboxes.create(sofiaId, { id, label: 'Clinica Albastră', profile_id: 'profile-1', public_key: 'pk', sealed_private_key: 'sk', token_hash: createHash('sha256').update(token).digest('hex'), created_at: new Date().toISOString() });
  beforeAll(async () => {
    mkdirSync(dir, { recursive: true });
    process.env.DATA_DIR = dir;
    useObjects(() => createFilesystemObjects(() => resolveDataDir()));
    app = await buildTestApp();
    await createTestUser('sofia-st@example.com');
    await createTestUser('radu-st@example.com');
    sofiaId = (await store().users.findByEmail('sofia-st@example.com'))!.id;
    [sofia, radu] = await Promise.all(['sofia-st@example.com', 'radu-st@example.com'].map(e => loginAs(app, e)));
    await open(inboxes[0]);
  });
  afterAll(async () => { useObjects(() => createObjects()); await app.close(); rmSync(dir, { recursive: true, force: true }); });

  const start = (inbox: string, size: number, headers: Record<string, string> = {}, token = TOKEN) => app.inject({ method: 'POST', url: `/api/inbox/${inbox}/studies`, headers: { ...clinic(token), ...headers }, payload: { size } });
  const piece = (study: { url: string; headers: Record<string, string> }, range: string, body: Buffer = Buffer.alloc(0)) =>
    app.inject({ method: 'PUT', url: new URL(study.url, 'http://x').pathname, headers: { ...study.headers, 'content-range': range, 'content-type': 'application/octet-stream' }, payload: body });
  const finish = (inbox: string, id: string) => app.inject({ method: 'POST', url: `/api/inbox/${inbox}/studies/${id}/finish`, headers: clinic() });
  const read = (inbox: string, id: string, headers: Record<string, string> = {}, who = sofia) => app.inject({ method: 'GET', url: `/api/inboxes/${inbox}/studies/${id}/object`, headers: { cookie: who, ...headers } });

  it('takes the sealed bytes in pieces, resumes from what is held, finishes, and gives the device the bytes whole and in ranges', async () => {
    const sealed = randomBytes(3 * UNIT + 5000);
    const N = sealed.length;
    const started = await start(inboxes[0], N);
    expect(started.statusCode).toBe(200);
    const up = started.json().study;
    expect(up).toMatchObject({ size: N, received: 0, state: 'sending', piece_multiple: UNIT, headers: { 'X-Upload-Token': expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) } });
    // The token is in a header, never in the address.
    expect(up.url).toMatch(new RegExp(`/api/inbox/studies/${up.id}$`));
    const at = (a: number, b: number) => `bytes ${a}-${b}/${N}`;
    // Not finished with bytes missing, and not readable by the patient before it is finished.
    expect((await finish(inboxes[0], up.id)).json()).toMatchObject({ code: 'incomplete', received: 0 });
    expect((await read(inboxes[0], up.id)).statusCode).toBe(404);

    expect((await piece(up, at(0, UNIT - 1), sealed.subarray(0, UNIT))).headers.range).toBe(`bytes=0-${UNIT - 1}`);
    // Cut off here (a reload): the app asks how far it got and sends the rest from there; the piece it sent again is not written twice.
    expect((await piece(up, `bytes */${N}`)).headers.range).toBe(`bytes=0-${UNIT - 1}`);
    expect((await piece(up, at(0, UNIT - 1), sealed.subarray(0, UNIT))).headers.range).toBe(`bytes=0-${UNIT - 1}`);
    expect((await piece(up, at(UNIT, 3 * UNIT - 1), sealed.subarray(UNIT, 3 * UNIT))).headers.range).toBe(`bytes=0-${3 * UNIT - 1}`);
    const last = await piece(up, at(3 * UNIT, N - 1), sealed.subarray(3 * UNIT));
    expect([last.statusCode, last.json()]).toEqual([200, { received: N, size: N }]);
    // The clinic's browser reads the answer: the page may be any origin.
    expect(last.headers['access-control-allow-origin']).toBe('*');

    const done = await finish(inboxes[0], up.id);
    expect(done.json().study).toMatchObject({ id: up.id, size: N, state: 'ready' });
    expect((await finish(inboxes[0], up.id)).statusCode).toBe(200);

    // The device: the study's size, then the whole of it, then a range (what a viewer or a resume asks for).
    expect((await app.inject({ method: 'GET', url: `/api/inboxes/${inboxes[0]}/studies/${up.id}`, headers: { cookie: sofia } })).json().study).toMatchObject({ id: up.id, size: N });
    const whole = await read(inboxes[0], up.id);
    expect(whole.statusCode).toBe(200);
    expect(whole.rawPayload.equals(sealed)).toBe(true);
    expect(whole.headers).toMatchObject({ 'accept-ranges': 'bytes', 'content-length': String(N) });
    const part = await read(inboxes[0], up.id, { range: `bytes=${UNIT + 7}-${UNIT + 99}` });
    expect(part.statusCode).toBe(206);
    expect(part.rawPayload.equals(sealed.subarray(UNIT + 7, UNIT + 100))).toBe(true);
    expect(part.headers['content-range']).toBe(`bytes ${UNIT + 7}-${UNIT + 99}/${N}`);
    expect((await read(inboxes[0], up.id, { range: `bytes=${N + 10}-` })).statusCode).toBe(416);

    // Another patient reads nothing of it; the one it is for has it removed once taken, and a second call finds nothing.
    expect((await read(inboxes[0], up.id, {}, radu)).statusCode).toBe(404);
    expect((await app.inject({ method: 'DELETE', url: `/api/inboxes/${inboxes[0]}/studies/${up.id}`, headers: { cookie: radu } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'DELETE', url: `/api/inboxes/${inboxes[0]}/studies/${up.id}`, headers: { cookie: sofia } })).json()).toEqual({ ok: true });
    expect((await app.inject({ method: 'DELETE', url: `/api/inboxes/${inboxes[0]}/studies/${up.id}`, headers: { cookie: sofia } })).statusCode).toBe(404);
    expect(await objects().get(studyKey(inboxes[0], up.id))).toBeNull();
    expect(await store().inboxes.study(up.id)).toBeNull();
  });

  it('refuses a piece without the study’s token, in a form that is not Google’s, and a study past the limit', async () => {
    const up = (await start(inboxes[0], 2 * UNIT)).json().study;
    expect((await piece({ url: up.url, headers: {} }, `bytes 0-${UNIT - 1}/${2 * UNIT}`, randomBytes(UNIT))).statusCode).toBe(404);
    expect((await piece({ url: up.url, headers: { 'X-Upload-Token': 'x'.repeat(43) } }, `bytes 0-${UNIT - 1}/${2 * UNIT}`, randomBytes(UNIT))).statusCode).toBe(404);
    expect((await piece(up, `bytes 0-99/${2 * UNIT}`, randomBytes(100))).json().code).toBe('piece');
    expect((await piece(up, `bytes 0-${UNIT - 1}/999`, randomBytes(UNIT))).json().code).toBe('range');
    expect((await start(inboxes[0], 0)).json().code).toBe('invalid');
    expect((await start(inboxes[0], 2057 * 1024 * 1024)).json().code).toBe('too_big');
    // Not a clinic's token, or an inbox that is not there: one 404.
    expect((await start(inboxes[0], UNIT, {}, 'bad'.repeat(12))).statusCode).toBe(404);
    expect((await start('inbox-of-nobody-0001', UNIT)).statusCode).toBe(404);
    await app.inject({ method: 'DELETE', url: `/api/inbox/${inboxes[0]}/studies/${up.id}`, headers: clinic() });
  });

  it('holds how many may wait in an inbox, and what waits in all of an account’s together', async () => {
    const id = inboxes[1];
    await open(id, 'tkb'.repeat(12));
    const tb = 'tkb'.repeat(12);
    const made: string[] = [];
    for (let i = 0; i < 5; i++) { const r = await start(id, UNIT, {}, tb); expect(r.statusCode).toBe(200); made.push(r.json().study.id); }
    expect((await start(id, UNIT, {}, tb)).json()).toMatchObject({ code: 'full' });
    // One taken or cancelled leaves room.
    expect((await app.inject({ method: 'DELETE', url: `/api/inbox/${id}/studies/${made[0]}`, headers: clinic(tb) })).json()).toEqual({ ok: true });
    expect((await start(id, UNIT, {}, tb)).statusCode).toBe(200);
    for (const s of (await store().inboxes.studiesOfInbox(sofiaId, id))) await app.inject({ method: 'DELETE', url: `/api/inbox/${id}/studies/${s.id}`, headers: clinic(tb) });
    // The account's bytes: a study that would pass what waits for the whole account is refused, whatever inbox it is for.
    const limit = 8192 * 1024 * 1024;
    const other = inboxes[2];
    await open(other, 'tkc'.repeat(12));
    const big = await start(other, 2056 * 1024 * 1024, {}, 'tkc'.repeat(12));
    expect(big.statusCode).toBe(200);
    const again = [];
    for (let i = 0; i < 4; i++) again.push((await start(id, 2056 * 1024 * 1024, {}, tb)).statusCode);
    expect(again.filter(c => c === 200).length * 2056 * 1024 * 1024 + 2056 * 1024 * 1024).toBeLessThanOrEqual(limit);
    expect(again).toContain(429);
    for (const s of (await store().inboxes.studiesOfUser(sofiaId))) await app.inject({ method: 'DELETE', url: `/api/inbox/${s.inbox_id}/studies/${s.id}`, headers: clinic(s.inbox_id === other ? 'tkc'.repeat(12) : tb) });
  });

  it('sends a study again with the same Idempotency-Key and gets the same one, with a new token and the old one dead', async () => {
    const first = await start(inboxes[0], 2 * UNIT, { 'idempotency-key': 'study-nine' });
    const again = await start(inboxes[0], 2 * UNIT, { 'idempotency-key': 'study-nine' });
    expect(again.headers['idempotent-replayed']).toBe('true');
    expect(again.json().study.id).toBe(first.json().study.id);
    expect(again.json().study.headers['X-Upload-Token']).not.toBe(first.json().study.headers['X-Upload-Token']);
    expect((await piece(first.json().study, `bytes */${2 * UNIT}`)).statusCode).toBe(404);
    expect((await piece(again.json().study, `bytes */${2 * UNIT}`)).statusCode).toBe(308);
    expect((await start(inboxes[0], 3 * UNIT, { 'idempotency-key': 'study-nine' })).json().code).toBe('idempotency_mismatch');
    expect((await store().inboxes.studiesOfInbox(sofiaId, inboxes[0])).length).toBe(1);
    await app.inject({ method: 'DELETE', url: `/api/inbox/${inboxes[0]}/studies/${first.json().study.id}`, headers: clinic() });
  });

  it('removes a study that was not finished in its day and one the patient did not take, and bytes no row names', async () => {
    const sealed = randomBytes(UNIT);
    const unfinished = (await start(inboxes[0], 2 * UNIT)).json().study;
    await piece(unfinished, `bytes 0-${UNIT - 1}/${2 * UNIT}`, sealed);
    const waiting = (await start(inboxes[0], UNIT)).json().study;
    await piece(waiting, `bytes 0-${UNIT - 1}/${UNIT}`, sealed);
    await finish(inboxes[0], waiting.id);
    // Bytes no row names: what a crash between a row and its bytes would leave, whole, and a piece still staged (which `list` does not show).
    await objects().put(studyKey(inboxes[0], 'orphan-0123456789abcd'), sealed);
    const staged = (await start(inboxes[0], 2 * UNIT)).json().study;
    await piece(staged, `bytes 0-${UNIT - 1}/${2 * UNIT}`, sealed);
    await store().inboxes.endStudy(staged.id);
    const stagedKey = studyKey(inboxes[0], staged.id);
    expect(await stagedKeys()).toContain(stagedKey);
    expect(await sweepStudies(new Date())).toBe(2);
    expect(await objects().get(studyKey(inboxes[0], 'orphan-0123456789abcd'))).toBeNull();
    expect(await stagedKeys()).not.toContain(stagedKey);
    expect((await store().inboxes.studiesOfInbox(sofiaId, inboxes[0])).map(s => s.state).sort()).toEqual(['ready', 'sending']);
    // A day later the unfinished one goes; thirty days later, the one nobody took.
    expect(await sweepStudies(new Date(Date.now() + 25 * 3_600_000))).toBe(1);
    expect((await store().inboxes.studiesOfInbox(sofiaId, inboxes[0])).map(s => s.state)).toEqual(['ready']);
    expect(await sweepStudies(new Date(Date.now() + 31 * 86_400_000))).toBe(1);
    expect(await store().inboxes.studiesOfInbox(sofiaId, inboxes[0])).toEqual([]);
    expect(await objects().get(studyKey(inboxes[0], waiting.id))).toBeNull();
    expect(await objects().get(studyKey(inboxes[0], unfinished.id))).toBeNull();
  });

  it('puts the bytes in place before marking the study ready, so a finish cut off at either step is repaired by the next, and two at once both succeed', async () => {
    const sealed = randomBytes(UNIT);
    const begin = async () => { const st = (await start(inboxes[0], UNIT)).json().study; await piece(st, `bytes 0-${UNIT - 1}/${UNIT}`, sealed); return st; };
    // The rename fails once: nothing is marked ready, the study is not lost, and the next finish makes it ready.
    const a = await begin();
    const complete = vi.spyOn(objects().resumable as { complete(k: string): Promise<void> }, 'complete').mockRejectedValueOnce(new Error('the disk was away'));
    expect((await finish(inboxes[0], a.id)).statusCode).toBe(500);
    complete.mockRestore();
    expect((await store().inboxes.study(a.id))!.state).toBe('sending');
    expect((await finish(inboxes[0], a.id)).json().study).toMatchObject({ state: 'ready', size: UNIT });
    expect((await objects().get(studyKey(inboxes[0], a.id)))!.equals(sealed)).toBe(true);
    // The row cannot be marked after the rename: the object is there whole and nothing is staged, and the next finish still makes it ready.
    const b = await begin();
    const mark = vi.spyOn(store().inboxes, 'finishStudy').mockRejectedValueOnce(new Error('the database was away'));
    expect((await finish(inboxes[0], b.id)).statusCode).toBe(500);
    mark.mockRestore();
    expect((await store().inboxes.study(b.id))!.state).toBe('sending');
    expect((await finish(inboxes[0], b.id)).json().study).toMatchObject({ state: 'ready' });
    // Two finishes at the same moment: the same answer from both.
    const c = await begin();
    const both = await Promise.all([finish(inboxes[0], c.id), finish(inboxes[0], c.id)]);
    expect(both.map(r => r.statusCode)).toEqual([200, 200]);
    expect(both.map(r => r.json().study.state)).toEqual(['ready', 'ready']);
    for (const id of [a.id, b.id, c.id]) await app.inject({ method: 'DELETE', url: `/api/inbox/${inboxes[0]}/studies/${id}`, headers: clinic() });
  });

  it('does not count a study past its time that the sweep has not removed, and ends a bucket session whose address could not be kept', async () => {
    const id = 'inbox-of-sofia-st09';
    await open(id, 'tke'.repeat(12));
    const old = { id: 'study-expired-0123456789', inbox_id: id, user_id: sofiaId, size: 1000, session: null, token_hash: null, state: 'sending' as const, created_at: new Date(Date.now() - 2 * 86_400_000).toISOString(), expires_at: new Date(Date.now() - 86_400_000).toISOString() };
    expect(await store().inboxes.startStudy(old, 5, 1e12)).toBe(true);
    // One at most in the inbox, and the one that is there is past its time: a new one starts.
    const fresh = { ...old, id: 'study-fresh-0123456789a', created_at: new Date().toISOString(), expires_at: new Date(Date.now() + 86_400_000).toISOString() };
    expect(await store().inboxes.startStudy(fresh, 1, 1e12)).toBe(true);
    expect(await store().inboxes.startStudy({ ...fresh, id: 'study-second-0123456789' }, 1, 1e12)).toBe(false);
    await store().inboxes.endStudy(old.id); await store().inboxes.endStudy(fresh.id);

    // A bucket: its session is made, its address cannot be kept, so it is ended and no row is left.
    const cancelled: string[] = [];
    const bucket = { ...createFilesystemObjects(() => resolveDataDir()), resumable: { kind: 'direct' as const, start: async () => 'https://bucket.example/session-1', received: async () => 0, cancel: async (a: string) => { cancelled.push(a); } } };
    useObjects(() => bucket);
    try {
      const keep = vi.spyOn(store().inboxes, 'setStudySession').mockRejectedValueOnce(new Error('the database was away'));
      expect((await start(id, UNIT, {}, 'tke'.repeat(12))).statusCode).toBe(500);
      keep.mockRestore();
      expect(cancelled).toEqual(['https://bucket.example/session-1']);
      expect(await store().inboxes.studiesOfInbox(sofiaId, id)).toEqual([]);
    } finally { useObjects(() => createFilesystemObjects(() => resolveDataDir())); }
  });

  it('gives the device at most about twenty megabytes of waiting visits in a reply, and the rest after it takes those', async () => {
    const id = 'inbox-of-sofia-st08';
    await open(id, 'tkf'.repeat(12));
    const tf = 'tkf'.repeat(12);
    const big = (n: number) => `c2VhbGVk${'A'.repeat(7_000_000)}${n}`;
    for (let i = 0; i < 8; i++) expect((await app.inject({ method: 'POST', url: `/api/inbox/${id}/deliveries`, headers: clinic(tf), payload: { body: big(i) } })).statusCode).toBe(200);
    const seen: string[] = [];
    let replies = 0;
    for (;;) {
      const r = await app.inject({ method: 'GET', url: `/api/inboxes/${id}/deliveries`, headers: { cookie: sofia } });
      expect(r.rawPayload.length).toBeLessThan(25_000_000);
      const page = r.json() as { deliveries: Array<{ id: string }>; more: boolean };
      replies++;
      for (const d of page.deliveries) { seen.push(d.id); await app.inject({ method: 'DELETE', url: `/api/inboxes/${id}/deliveries/${d.id}`, headers: { cookie: sofia } }); }
      if (!page.more) break;
    }
    expect(seen).toHaveLength(8);
    expect(replies).toBeGreaterThan(2);
  });

  it('removes what waits, bytes and rows, when the patient ends the inbox, and when the account is deleted', async () => {
    const sealed = randomBytes(UNIT);
    const mk = async (inbox: string, token: string) => {
      const st = (await start(inbox, UNIT, {}, token)).json().study;
      await piece(st, `bytes 0-${UNIT - 1}/${UNIT}`, sealed);
      await app.inject({ method: 'POST', url: `/api/inbox/${inbox}/studies/${st.id}/finish`, headers: clinic(token) });
      return st.id as string;
    };
    const ending = await mk(inboxes[0], TOKEN);
    expect(await objects().get(studyKey(inboxes[0], ending))).not.toBeNull();
    // Someone else naming her inbox ends nothing of it, and removes nothing that waits in it (S-157): an inbox id is in every call the clinic makes.
    expect((await app.inject({ method: 'POST', url: `/api/inboxes/${inboxes[0]}/end`, headers: { cookie: radu } })).statusCode).toBe(404);
    expect(await objects().get(studyKey(inboxes[0], ending))).not.toBeNull();
    expect(await store().inboxes.study(ending)).not.toBeNull();
    expect((await read(inboxes[0], ending)).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: `/api/inboxes/${inboxes[0]}/end`, headers: { cookie: sofia } })).statusCode).toBe(200);
    expect(await objects().get(studyKey(inboxes[0], ending))).toBeNull();
    expect(await store().inboxes.study(ending)).toBeNull();
    // An ended inbox takes none.
    expect((await start(inboxes[0], UNIT)).statusCode).toBe(404);

    await open(inboxes[3], 'tkd'.repeat(12));
    const kept = await mk(inboxes[3], 'tkd'.repeat(12));
    expect(await objects().get(studyKey(inboxes[3], kept))).not.toBeNull();
    await deleteAccount(sofiaId);
    expect(await objects().get(studyKey(inboxes[3], kept))).toBeNull();
    expect(await store().inboxes.study(kept)).toBeNull();
  });
});

/** The one place an inbox is ended: whatever ends it, the study's bytes go with it, including pieces still staged, and its room is given back. */
describe('ending an inbox, whatever ends it', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  const cookies: Record<string, string> = {};
  let appId = '';
  const store = () => getAccountsStore();
  const b64 = (n: number) => randomBytes(n).toString('base64url');
  const REDIRECT = 'https://clinic-app.example/after-spine';
  beforeAll(async () => {
    mkdirSync(dir, { recursive: true });
    process.env.DATA_DIR = dir;
    useObjects(() => createFilesystemObjects(() => resolveDataDir()));
    app = await buildTestApp({ admin: { admins: () => new Set(), secondStep: false } });
    for (const who of ['dev', 'desk', 'pat']) await createTestUser(`${who}-end@example.com`);
    await giveJob('desk-end@example.com', { support: true }, false);
    for (const who of ['dev', 'desk', 'pat']) cookies[who] = await loginAs(app, `${who}-end@example.com`);
    const made = (await app.inject({ method: 'POST', url: '/api/clinic-apps', headers: { cookie: cookies.dev }, payload: { name: 'Clinica Mare', redirect_uris: [REDIRECT], sign_key: b64(32), box_key: b64(32) } })).json();
    appId = made.app.id;
    await app.inject({ method: 'POST', url: `/api/admin/clinic-apps/${appId}/decision`, headers: { cookie: cookies.desk }, payload: { decision: 'open' } });
  });
  afterAll(async () => { useObjects(() => createObjects()); await app.close(); });

  /** The patient allows the app: an inbox with a token only this test knows. */
  const allow = async () => {
    const token = b64(32);
    const inbox = b64(18);
    const verifier = b64(48);
    const consent = await app.inject({ method: 'POST', url: '/api/oauth/consent', headers: { cookie: cookies.pat }, payload: {
      version: 0, client_id: appId, redirect_uri: REDIRECT, scope: ['openid', 'visits'], code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', sealed: null,
      inbox: { id: inbox, profile_id: 'profile-1', public_key: b64(32), sealed_private_key: b64(40), token_hash: createHash('sha256').update(token).digest('hex'), clinic_pin: b64(32) },
    } });
    expect(consent.statusCode).toBe(200);
    return { inbox, token };
  };
  const sending = async (inbox: string, token: string) => {
    const sealed = randomBytes(UNIT);
    const st = (await app.inject({ method: 'POST', url: `/api/inbox/${inbox}/studies`, headers: { authorization: `Bearer ${token}` }, payload: { size: 2 * UNIT } })).json().study;
    const put = await app.inject({ method: 'PUT', url: new URL(st.url, 'http://x').pathname, headers: { ...st.headers, 'content-range': `bytes 0-${UNIT - 1}/${2 * UNIT}`, 'content-type': 'application/octet-stream' }, payload: sealed });
    expect(put.statusCode).toBe(308);
    const key = studyKey(inbox, st.id);
    expect(await stagedKeys()).toContain(key);
    return { id: st.id as string, key };
  };
  const nothingLeft = async (id: string, key: string) => {
    expect(await stagedKeys()).not.toContain(key);
    expect(await objects().get(key)).toBeNull();
    expect(await store().inboxes.study(id)).toBeNull();
  };

  it('removes the staged pieces and gives the room back when the patient ends what they allowed', async () => {
    const { inbox, token } = await allow();
    const { id, key } = await sending(inbox, token);
    const grant = (await app.inject({ method: 'GET', url: '/api/app-grants', headers: { cookie: cookies.pat } })).json().grants.find((g: { app: { id: string } | null; state: string }) => g.app?.id === appId && g.state === "open");
    expect((await app.inject({ method: 'POST', url: `/api/app-grants/${grant.id}/end`, headers: { cookie: cookies.pat } })).statusCode).toBe(200);
    await nothingLeft(id, key);
    const patId = (await store().users.findByEmail('pat-end@example.com'))!.id;
    expect(await store().inboxes.studiesOfUser(patId)).toEqual([]);
  });

  it('removes them too when the patient allows the app again, which replaces the inbox, and when they end the inbox itself', async () => {
    const first = await allow();
    const a = await sending(first.inbox, first.token);
    const second = await allow();
    await nothingLeft(a.id, a.key);
    const b = await sending(second.inbox, second.token);
    expect((await app.inject({ method: 'POST', url: `/api/inboxes/${second.inbox}/end`, headers: { cookie: cookies.pat } })).statusCode).toBe(200);
    await nothingLeft(b.id, b.key);
  });
});
