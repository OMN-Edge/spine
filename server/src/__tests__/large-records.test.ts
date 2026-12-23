import { sealedBody } from './helpers/sealed.js';
import { auth, codeOf, openSession, redeemClinic } from './helpers/dpop.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { deleteAccount } from '../identity/index.js';
import { maxConcurrentReads, readSlots } from '../read-slots.js';
import { createHash, randomBytes } from 'node:crypto';
import { getAccountsStore } from 'spine-core/store/index.js';
import { buildTestApp, loginAs } from './helpers/app.js';
import { createTestUser, giveJob } from './helpers/seed.js';
import { createFilesystemObjects } from '../objects/filesystem.js';
import { objects, useObjects, createObjects, type ObjectStore } from '../objects/index.js';
import { createGcsObjects } from '../objects/gcs.js';
import { sweepUploads, recordKey } from '../backbone/erase.js';
import { resolveDataDir } from 'spine-core/config.js';

/**
 * Large records on the clinic backbone (docs/clinic-backbone.md, "Large records"), played from a clinic app's side: a record of any size is started
 * with its size, sent in `Content-Range` pieces that resume from what the store says it holds, finished, and read back streamed. On a disk Spine takes
 * the pieces (the Pi); on a bucket the app sends them to the bucket's own session, played here by a stand-in. Names and bytes are invented.
 */
const ADMIN = 'admin-lr@example.com';
const BACK = 'https://clinic-app.example/after-spine';
const b64 = (n: number) => randomBytes(n).toString('base64url');
const UNIT = 256 * 1024;

describe('large records', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  let appId = '';
  let otherAppId = '';
  const cookies: Record<string, string> = {};
  const sessions: Record<string, string> = {};
  /** The first test's clinic, for a test that needs one of its own no more than any: a person may set up five clinics an hour. */
  let firstClinic = '';
  let signIn: (who: string, client: string) => Promise<string>;
  beforeAll(async () => {
    app = await buildTestApp({ admin: { admins: () => new Set([ADMIN]), secondStep: false }, backboneBytes: 2_000_000, stateBytes: 4096 });
    for (const who of ['admin', 'dev', 'ana', 'bogdan', 'desk', 'carol', 'erin']) await createTestUser(`${who}-lr@example.com`);
    await giveJob('desk-lr@example.com', { support: true }, false);
    for (const who of ['dev', 'ana', 'bogdan', 'desk', 'carol', 'erin']) cookies[who] = await loginAs(app, `${who}-lr@example.com`);
    for (const name of ['Clinica Mare', 'Alta']) {
      const made = (await app.inject({ method: 'POST', url: '/api/clinic-apps', headers: { cookie: cookies.dev }, payload: { name, redirect_uris: [BACK], sign_key: b64(32), box_key: b64(32) } })).json();
      await app.inject({ method: 'POST', url: `/api/admin/clinic-apps/${made.app.id}/decision`, headers: { cookie: cookies.desk }, payload: { decision: 'open' } });
      if (name === 'Clinica Mare') appId = made.app.id; else otherAppId = made.app.id;
    }
    signIn = async (who: string, client: string) => {
      const verifier = b64(48);
      const consent = (await app.inject({ method: 'POST', url: '/api/oauth/consent', headers: { cookie: cookies[who] }, payload: { version: 0, client_id: client, redirect_uri: BACK, scope: ['openid', 'clinic'], code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', sealed: null } })).json();
      const code = codeOf(consent.redirect);
      const tokens = (await redeemClinic(app, { code, client_id: client, redirect_uri: BACK, code_verifier: verifier })).tokens;
      return (await openSession(app, tokens.access_token)).json().session as string;
    };
    sessions.ana = await signIn('ana', appId);
    sessions.bogdan = await signIn('bogdan', appId);
    sessions.anaOther = await signIn('ana', otherAppId);
    sessions.carol = await signIn('carol', appId);
    sessions.erin = await signIn('erin', appId);
  });
  afterAll(async () => { useObjects(() => createObjects()); await app.close(); });

  const bb = async (who: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown, headers: Record<string, string> = {}) =>
    app.inject({ method, url, headers: { ...auth(sessions[who], method, url), origin: 'https://clinic-app.example', ...headers }, ...(payload !== undefined ? { payload: (await sealedBody(method, url, payload)) as Record<string, unknown> } : {}) });
  /** A clinic of Ana's (or another owner's: a person owns five at most), with Dr. Bogdan in it; its path. */
  const clinic = async (owner = 'ana') => {
    const made = (await bb(owner, 'POST', '/api/backbone/clinics', { name: 'Clinica Mare', public_key: b64(32), wrapped: b64(80), recovery_key: b64(32), recovery_wrapped: b64(80) })).json().clinic;
    const c = `/api/backbone/clinics/${made.id}`;
    const { code } = (await bb(owner, 'POST', `${c}/invites`, { role: 'doctor' })).json();
    const bogdan = (await bb('bogdan', 'POST', '/api/backbone/invites/accept', { code, public_key: b64(32) })).json().me.id;
    await bb(owner, 'PUT', `${c}/members/${bogdan}/keys`, { version: 1, wrapped: b64(80) });
    return { c, id: made.id as string };
  };
  /** A piece sent as the app sends it to the address it was given, with the headers it was given. */
  const piece = (upload: { url: string; headers: Record<string, string> }, range: string, body: Buffer = Buffer.alloc(0), headers: Record<string, string> = {}) =>
    app.inject({ method: 'PUT', url: new URL(upload.url).pathname, headers: { ...upload.headers, 'content-range': range, 'content-type': 'application/octet-stream', ...headers }, payload: body });

  it('takes a state up to the operator’s limit and refuses one past it, naming the limit', async () => {
    const { c } = await clinic('erin');
    const cf = 'desk-state';
    const put = (n: number, replaces: string) => bb('erin', 'PUT', `${c}/files/${cf}/state`, randomBytes(n), { 'content-type': 'application/octet-stream', 'x-key-version': '1', 'x-replaces': replaces });
    const under = await put(4096, 'none');
    expect(under.json()).toHaveProperty('state');
    const over = await put(4097, under.json().state.id);
    expect(over.statusCode).toBe(413);
    expect(over.json()).toMatchObject({ code: 'too_big' });
    expect(over.json().error).toContain('4 KB');
  });

  it('takes a record of any size in pieces on a disk, resumes from what it holds, and reads it back streamed', async () => {
    const { c, id } = await clinic();
    firstClinic = c;
    const sealed = randomBytes(2 * UNIT + 1000);
    const N = sealed.length;
    const started = await bb('ana', 'POST', `${c}/files/scan-36/uploads`, { size: N, key_version: 1 });
    expect(started.statusCode).toBe(200);
    const up = started.json().upload;
    expect(up).toMatchObject({ size: N, received: 0, key_version: 1, file_id: 'scan-36', piece_multiple: UNIT, headers: { 'X-Upload-Token': expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) } });
    // The token is in a header, never in the address.
    expect(up.url).toMatch(new RegExp(`/api/backbone/uploads/${up.id}$`));
    const at = (a: number, b: number) => `bytes ${a}-${b}/${N}`;

    // How far it got: nothing yet. A piece after a gap is not taken; the first is.
    let r = await piece(up, `bytes */${N}`);
    expect([r.statusCode, r.headers.range]).toEqual([308, undefined]);
    r = await piece(up, at(UNIT, 2 * UNIT - 1), sealed.subarray(UNIT, 2 * UNIT));
    expect([r.statusCode, r.json().received]).toEqual([308, 0]);
    r = await piece(up, at(0, UNIT - 1), sealed.subarray(0, UNIT));
    expect([r.statusCode, r.headers.range]).toEqual([308, `bytes=0-${UNIT - 1}`]);
    // The same piece again (a retry) is not written twice; one that overlaps what is held adds only what is new.
    r = await piece(up, at(0, UNIT - 1), sealed.subarray(0, UNIT));
    expect(r.headers.range).toBe(`bytes=0-${UNIT - 1}`);
    r = await piece(up, at(0, 2 * UNIT - 1), sealed.subarray(0, 2 * UNIT));
    expect(r.headers.range).toBe(`bytes=0-${2 * UNIT - 1}`);
    expect(r.headers['access-control-expose-headers']).toContain('Range');

    // Pieces not in Google's form, a wrong total, another's token: refused, and nothing of them kept.
    expect((await piece(up, at(2 * UNIT, 2 * UNIT + 99), sealed.subarray(2 * UNIT, 2 * UNIT + 100))).json().code).toBe('piece');
    expect((await piece(up, `bytes 0-9/${N + 1}`, sealed.subarray(0, 10))).json().code).toBe('range');
    expect((await piece({ ...up, headers: { 'X-Upload-Token': b64(32) } }, `bytes */${N}`)).statusCode).toBe(404);
    expect((await piece({ ...up, headers: {} }, `bytes */${N}`)).statusCode).toBe(404);

    // Finished before the last piece: refused, with what is held; Spine says the same when asked.
    expect((await bb('ana', 'POST', `${c}/uploads/${up.id}/finish`)).json()).toMatchObject({ code: 'incomplete', received: 2 * UNIT, size: N });
    expect((await bb('ana', 'GET', `${c}/uploads/${up.id}`)).json().upload.received).toBe(2 * UNIT);
    // Another app's session, another member: not their upload.
    expect((await bb('anaOther', 'GET', `${c}/uploads/${up.id}`)).statusCode).toBe(404);
    expect((await bb('bogdan', 'GET', `${c}/uploads/${up.id}`)).statusCode).toBe(404);

    r = await piece(up, at(2 * UNIT, N - 1), sealed.subarray(2 * UNIT));
    expect([r.statusCode, r.json().received]).toEqual([200, N]);
    // Not a record until it is finished: the pieces are not an object, and the clinic is not charged for them yet.
    expect(await objects().list(`backbone/${id}/`)).toEqual([]);
    expect((await bb('ana', 'GET', c)).json().clinic.bytes).toBe(0);

    const done = await bb('ana', 'POST', `${c}/uploads/${up.id}/finish`);
    expect(done.json().record).toMatchObject({ id: up.record_id, file_id: 'scan-36', size: N, key_version: 1 });
    expect((await bb('ana', 'GET', c)).json().clinic.bytes).toBe(N);
    expect((await bb('ana', 'GET', `${c}/files/scan-36/records`)).json().records).toEqual([expect.objectContaining({ id: up.record_id, size: N })]);
    const read = await bb('bogdan', 'GET', `${c}/records/${up.record_id}`);
    expect(read.headers['content-length']).toBe(String(N));
    expect(read.rawPayload.equals(sealed)).toBe(true);
    // Finished once: the upload is gone.
    expect((await bb('ana', 'POST', `${c}/uploads/${up.id}/finish`)).statusCode).toBe(404);
    const log = (await bb('ana', 'GET', `${c}/log`)).json().log.map((e: { action: string }) => e.action);
    expect(log).toEqual(expect.arrayContaining(['upload_started', 'write', 'read']));
  });

  it('keeps room for uploads on their way, and refuses one the clinic has no room for', async () => {
    const { c } = await clinic();
    const first = (await bb('ana', 'POST', `${c}/files/scan-a/uploads`, { size: 1_200_000, key_version: 1 })).json().upload;
    expect((await bb('ana', 'POST', `${c}/files/scan-b/uploads`, { size: 1_200_000, key_version: 1 })).json().code).toBe('full');
    expect((await bb('ana', 'DELETE', `${c}/uploads/${first.id}`)).statusCode).toBe(200);
    expect((await bb('ana', 'GET', `${c}/log`)).json().log.map((e: { action: string }) => e.action)).toContain('upload_cancelled');
    expect((await bb('ana', 'POST', `${c}/files/scan-b/uploads`, { size: 1_200_000, key_version: 1 })).statusCode).toBe(200);
    expect((await bb('ana', 'POST', `${c}/files/scan-c/uploads`, { size: 0, key_version: 1 })).json().code).toBe('invalid');
    expect((await bb('ana', 'POST', `${c}/files/scan-c/uploads`, { size: 10, key_version: 9 })).json().code).toBe('version');
  });

  it('refuses a member who does not write the file, and anyone not in the clinic', async () => {
    const { c } = await clinic();
    const anaId = (await bb('ana', 'GET', c)).json().me.id;
    // A care file of Ana's alone: Dr. Bogdan, not on its care team, may not add to it.
    const care = (await bb('ana', 'POST', `${c}/files`, { care_team: [anaId], keys: [{ member_id: anaId, wrapped: b64(80) }], recovery_wrapped: b64(80) })).json().file.file_id;
    expect((await bb('bogdan', 'POST', `${c}/files/${care}/uploads`, { size: 100, key_version: 1 })).json().code).toBe('ask');
    expect((await bb('anaOther', 'POST', `${c}/files/${care}/uploads`, { size: 100, key_version: 1 })).statusCode).toBe(404);
    expect((await bb('ana', 'POST', `${c}/files/${care}/uploads`, { size: 100, key_version: 1 })).statusCode).toBe(200);
  });

  it('counts each person’s calls by their session, so a busy doctor does not stop the front desk behind the same address', async () => {
    const c = firstClinic;
    // Listing the files is 120 a minute: Ana uses hers up; Dr. Bogdan, from the same address, is still answered.
    for (let i = 0; i < 120; i++) await bb('ana', 'GET', `${c}/files`);
    const over = await bb('ana', 'GET', `${c}/files`);
    expect(over.statusCode).toBe(429);
    expect((await bb('bogdan', 'GET', `${c}/files`)).statusCode).toBe(200);
    // Every refusal says what it is, in a code an app can switch on.
    expect((await bb('ana', 'GET', '/api/backbone/clinics/no-such-clinic-0001')).json()).toMatchObject({ code: 'not_found' });
    expect((await bb('bogdan', 'POST', `${c}/invites`, { role: 'doctor' })).json()).toMatchObject({ code: 'role' });
  });

  /** A whole upload sent on a disk: started, every piece, ready to finish. */
  const filled = async (c: string, file: string, who = 'ana', size = UNIT + 500) => {
    const up = (await bb(who, 'POST', `${c}/files/${file}/uploads`, { size, key_version: 1 })).json().upload;
    const body = randomBytes(size);
    for (let at = 0; at < size; at += UNIT) await piece(up, `bytes ${at}-${Math.min(at + UNIT, size) - 1}/${size}`, body.subarray(at, Math.min(at + UNIT, size)));
    return { up, body };
  };
  const disk = () => createFilesystemObjects(() => resolveDataDir()).resumable as { received(k: string): Promise<number> };

  it('keeps no object without its row: a finish that is refused, or fails, removes what came and gives the room back', async () => {
    const { c, id } = await clinic();
    const store = getAccountsStore().backbone;
    for (const outcome of ['kind', 'throws'] as const) {
      const { up } = await filled(c, `scan-${outcome}`);
      const key = recordKey(id, up.record_id);
      const spy = vi.spyOn(store, 'putRecord');
      if (outcome === 'kind') spy.mockResolvedValueOnce('kind'); else spy.mockRejectedValueOnce(new Error('the database went away'));
      const done = await bb('ana', 'POST', `${c}/uploads/${up.id}/finish`);
      spy.mockRestore();
      expect(done.statusCode).toBe(outcome === 'kind' ? 409 : 500);
      expect(await objects().size(key)).toBeNull();
      expect(await disk().received(key)).toBe(0);
      expect(await store.pendingBytes(id)).toBe(0);
    }
    // An owner alone, deleted while sending: the clinic goes, and nothing of the upload is left on the disk.
    const own = (await bb('carol', 'POST', '/api/backbone/clinics', { name: 'Cabinet Carol', public_key: b64(32), wrapped: b64(80), recovery_key: b64(32), recovery_wrapped: b64(80) })).json().clinic;
    const half = (await bb('carol', 'POST', `/api/backbone/clinics/${own.id}/files/scan-c/uploads`, { size: 2 * UNIT, key_version: 1 })).json().upload;
    await piece(half, `bytes 0-${UNIT - 1}/${2 * UNIT}`, randomBytes(UNIT));
    expect(await disk().received(recordKey(own.id, half.record_id))).toBe(UNIT);
    await deleteAccount((await getAccountsStore().users.findByEmail('carol-lr@example.com'))!.id);
    expect(await disk().received(recordKey(own.id, half.record_id))).toBe(0);
    expect(await objects().list(`backbone/${own.id}/`)).toEqual([]);
  });

  it('keeps room for the whole of an upload from its start, in one step: two starts at once cannot both take it, nor a record sent whole', async () => {
    const { c, id } = await clinic();
    const both = await Promise.all([1, 2].map(n => bb('ana', 'POST', `${c}/files/race-${n}/uploads`, { size: 2_000_000, key_version: 1 })));
    expect(both.map(r => r.statusCode).sort()).toEqual([200, 413]);
    expect(await getAccountsStore().backbone.pendingBytes(id)).toBe(2_000_000);
    expect((await bb('ana', 'POST', `${c}/files/whole/records`, randomBytes(100), { 'content-type': 'application/octet-stream', 'x-key-version': '1' })).json().code).toBe('full');
  });

  it('ends a removed member’s uploads: their next piece is refused, and the room is given back', async () => {
    const { c, id } = await clinic('erin');
    const up = (await bb('bogdan', 'POST', `${c}/files/scan-b/uploads`, { size: 2 * UNIT, key_version: 1 })).json().upload;
    expect((await piece(up, `bytes 0-${UNIT - 1}/${2 * UNIT}`, randomBytes(UNIT))).statusCode).toBe(308);
    const bogdanId = (await bb('bogdan', 'GET', c)).json().me.id;
    expect((await bb('erin', 'DELETE', `${c}/members/${bogdanId}`)).statusCode).toBe(200);
    expect((await piece(up, `bytes ${UNIT}-${2 * UNIT - 1}/${2 * UNIT}`, randomBytes(UNIT))).statusCode).toBe(404);
    expect(await getAccountsStore().backbone.pendingBytes(id)).toBe(0);
    expect(await disk().received(recordKey(id, up.record_id))).toBe(0);
    const log = (await bb('erin', 'GET', `${c}/log`)).json().log.map((e: { action: string }) => e.action);
    expect(log).toContain('upload_ended');
  });

  it('settles a piece whose request is cut off, or goes quiet, so the next piece is taken', async () => {
    useObjects(() => createFilesystemObjects(() => resolveDataDir(), { pieceIdleMs: 300 }));
    let after = () => {};
    try {
      const c = firstClinic;
      const size = 2 * UNIT;
      const up = (await bb('ana', 'POST', `${c}/files/scan-cut/uploads`, { size, key_version: 1 })).json().upload;
      const body = randomBytes(size);
      const address = await app.listen({ port: 0, host: '127.0.0.1' });
      const open: http.ClientRequest[] = [];
      after = () => { for (const r of open) r.destroy(); };
      const send = (cut: 'destroy' | 'quiet') => new Promise<void>(resolve => {
        const req = http.request(`${address}${new URL(up.url).pathname}`, { method: 'PUT', headers: { ...up.headers, 'content-range': `bytes 0-${UNIT - 1}/${size}`, 'content-length': String(UNIT), 'content-type': 'application/octet-stream' } });
        open.push(req);
        req.on('error', () => resolve());
        req.on('response', res => { res.resume(); res.on('end', () => { req.destroy(); resolve(); }); });
        req.write(body.subarray(0, UNIT / 2));
        if (cut === 'destroy') setTimeout(() => { req.destroy(); resolve(); }, 50);
      });
      for (const cut of ['destroy', 'quiet'] as const) {
        await send(cut);
        // Nothing of the half piece is kept, and the whole piece sent again is taken at once: the turn of the cut one has ended.
        await new Promise(r => setTimeout(r, 400));
        const again = await piece(up, `bytes 0-${UNIT - 1}/${size}`, body.subarray(0, UNIT));
        expect(again.headers.range).toBe(`bytes=0-${UNIT - 1}`);
        await piece(up, `bytes */${size}`);
        await bb('ana', 'DELETE', `${c}/uploads/${up.id}`);
        if (cut === 'destroy') {
          const next = (await bb('ana', 'POST', `${c}/files/scan-cut/uploads`, { size, key_version: 1 })).json().upload;
          Object.assign(up, next);
        }
      }
    } finally {
      after();
      useObjects(() => createObjects());
    }
  }, 20_000);

  it('never removes a kept record’s bytes when a stale upload names it, and gives each read a slot and the session a budget', async () => {
    const c = firstClinic;
    const id = c.split('/').pop()!;
    const { up, body } = await filled(c, 'scan-kept');
    const rec = (await bb('ana', 'POST', `${c}/uploads/${up.id}/finish`)).json().record;
    // A row left over for the same record (a crash between keeping it and ending the upload), past its day: the sweep must not take the record's bytes.
    const anaMember = (await bb('ana', 'GET', c)).json().me.id;
    await getAccountsStore().backbone.startUpload({ id: b64(16), clinic_id: id, file_id: 'scan-kept', member_id: anaMember, record_id: rec.id, key_version: 1, size: 10, session: null, token_hash: null, created_at: new Date(Date.now() - 2 * 86_400_000).toISOString(), expires_at: new Date(Date.now() - 86_400_000).toISOString() }, 2_000_000);
    await sweepUploads();
    const read = await bb('ana', 'GET', `${c}/records/${rec.id}`);
    expect(read.rawPayload.equals(body)).toBe(true);
    // Every slot of Ana's taken: a read waits its turn.
    const anaUser = (await getAccountsStore().users.findByEmail('ana-lr@example.com'))!.id;
    const n = readSlots.acquireAll(`backbone:${anaUser}`);
    try { expect((await bb('ana', 'GET', `${c}/records/${rec.id}`)).json().code).toBe('too_many_reads'); } finally { readSlots.releaseAll(`backbone:${anaUser}`, n); }
    // A session reads so many bytes an hour: here a megabyte, and the record is more than half of one.
    process.env.SPINE_BACKBONE_READ_MB_PER_HOUR = '1';
    try {
      expect((await bb('bogdan', 'GET', `${c}/records/${rec.id}`)).statusCode).toBe(200);
      expect((await bb('bogdan', 'GET', `${c}/records/${rec.id}`)).json().code).toBe('read_budget');
    } finally { delete process.env.SPINE_BACKBONE_READ_MB_PER_HOUR; }
  });

  it('gives the person their read slot back when a read cannot be written in the clinic’s log', async () => {
    const c = firstClinic;
    const { up } = await filled(c, 'scan-unlogged');
    const rec = (await bb('ana', 'POST', `${c}/uploads/${up.id}/finish`)).json().record;
    const anaUser = (await getAccountsStore().users.findByEmail('ana-lr@example.com'))!.id;
    const failing = vi.spyOn(getAccountsStore().backbone, 'log').mockRejectedValue(new Error('the database went away'));
    try {
      for (let n = 0; n < maxConcurrentReads() + 1; n++) expect((await bb('ana', 'GET', `${c}/records/${rec.id}`)).statusCode).toBe(500);
    } finally { failing.mockRestore(); }
    const free = readSlots.acquireAll(`backbone:${anaUser}`);
    readSlots.releaseAll(`backbone:${anaUser}`, free);
    expect(free).toBe(maxConcurrentReads());
    expect((await bb('ana', 'GET', `${c}/records/${rec.id}`)).statusCode).toBe(200);
  });

  it('removes an upload not finished in its day, and counts it no more', async () => {
    const { c, id } = await clinic('erin');
    const up = (await bb('erin', 'POST', `${c}/files/scan-x/uploads`, { size: 2 * UNIT, key_version: 1 })).json().upload;
    await piece(up, `bytes 0-${UNIT - 1}/${2 * UNIT}`, randomBytes(UNIT));
    expect(await getAccountsStore().backbone.pendingBytes(id)).toBe(2 * UNIT);
    expect(await sweepUploads(new Date(Date.now() + 25 * 3_600_000))).toBeGreaterThanOrEqual(1);
    expect(await getAccountsStore().backbone.pendingBytes(id)).toBe(0);
    expect((await bb('erin', 'GET', `${c}/uploads/${up.id}`)).statusCode).toBe(404);
    expect((await bb('erin', 'GET', `${c}/log`)).json().log.map((e: { action: string }) => e.action)).toContain('upload_expired');
    expect((await piece(up, `bytes */${2 * UNIT}`)).statusCode).toBe(404);
    expect(await createFilesystemObjects(() => resolveDataDir()).resumable.kind).toBe('pieces');
    expect(await (createFilesystemObjects(() => resolveDataDir()).resumable as { received(k: string): Promise<number> }).received(recordKey(id, up.record_id))).toBe(0);
  });

  it('on a bucket, hands the app the bucket’s own session, and files only the size that was declared', async () => {
    const disk = createFilesystemObjects(() => resolveDataDir());
    const cancelled: string[] = [];
    let holds = 0;
    const bucket: ObjectStore = {
      ...disk,
      kind: 'bucket',
      // The bucket's session: it says the object is whole, and the object is whatever was put under its key.
      resumable: {
        kind: 'direct',
        start: async (key, size, origin) => `https://storage.example/upload?upload_id=${b64(12)}&key=${key}&size=${size}&origin=${origin}`,
        received: async (_session, size) => size,
        cancel: async session => { cancelled.push(session); },
      },
      size: async () => holds,
    };
    useObjects(() => bucket);
    try {
      const { c } = await clinic('erin');
      const up = (await bb('erin', 'POST', `${c}/files/scan-g/uploads`, { size: 5000, key_version: 1 })).json().upload;
      expect(up.url).toMatch(/^https:\/\/storage\.example\/upload\?upload_id=/);
      expect(up.url).toContain('origin=https://clinic-app.example');
      expect(up.headers).toEqual({});
      // The bucket holds another size than was declared: nothing is filed, and the session ends.
      holds = 4999;
      expect((await bb('erin', 'POST', `${c}/uploads/${up.id}/finish`)).json().code).toBe('size');
      expect(cancelled).toEqual([up.url]);
      expect((await bb('erin', 'GET', `${c}/files/scan-g/records`)).json().records).toEqual([]);
      // More than was declared (a bucket may take bytes past what its session was told): refused, and the object removed.
      const over = (await bb('erin', 'POST', `${c}/files/scan-g/uploads`, { size: 5000, key_version: 1 })).json().upload;
      holds = 6000;
      await objects().put(recordKey(c.split('/').pop()!, over.record_id), randomBytes(6000));
      expect((await bb('erin', 'POST', `${c}/uploads/${over.id}/finish`)).json().code).toBe('size');
      expect(await disk.size(recordKey(c.split('/').pop()!, over.record_id))).toBeNull();
      // Two finishes at the same moment: one keeps the record, the other is told there is no such upload, and the bytes are counted once.
      const again = (await bb('erin', 'POST', `${c}/files/scan-g/uploads`, { size: 5000, key_version: 1 })).json().upload;
      holds = 5000;
      const both = await Promise.all([1, 2].map(() => bb('erin', 'POST', `${c}/uploads/${again.id}/finish`)));
      expect(both.map(r => r.statusCode).sort()).toEqual([200, 404]);
      expect((await bb('erin', 'GET', c)).json().clinic.bytes).toBe(5000);
    } finally {
      useObjects(() => createObjects());
    }
  });
});

describe('made-up sessions', () => {
  it('are counted for the address before any body is read: past sixty a minute, 429', async () => {
    const app = await buildTestApp({});
    try {
      const codes: number[] = [];
      for (let i = 0; i < 61; i++) codes.push((await app.inject({ method: 'POST', url: '/api/backbone/clinics/some-clinic-00001/files/f/records', headers: { authorization: `Bearer ${b64(32)}`, 'content-type': 'application/octet-stream', 'x-key-version': '1' }, payload: randomBytes(1000) })).statusCode);
      expect(codes.slice(0, 60).every(c => c === 401)).toBe(true);
      expect(codes[60]).toBe(429);
    } finally { await app.close(); }
  });
});

describe('pieces on a disk', () => {
  it('say why a piece failed, even when its file was removed meanwhile', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spine-pieces-'));
    const r = createFilesystemObjects(() => dir).resumable;
    if (r.kind !== 'pieces') throw new Error('a disk takes the pieces');
    // The pieces' file removed while a piece is coming (a cancel at that moment), then the request cut: the cut is what is said.
    let sent = false;
    const broken = new Readable({
      read() {
        if (!sent) { sent = true; this.push(Buffer.alloc(100)); return; }
        setTimeout(() => { fs.rmSync(path.join(dir, 'backbone/c/r.upload'), { force: true }); this.destroy(new Error('the connection was cut')); }, 50);
      },
    });
    await expect(r.append('backbone/c/r', 0, broken, 1000)).rejects.toThrow('the connection was cut');
    expect(await r.received('backbone/c/r')).toBe(0);
  });
});

describe('a bucket’s reads', () => {
  it('reads a body for as long as it keeps coming, past the wait for the answer, and gives up on one that goes quiet', async () => {
    const slow = (gapMs: number, chunks: number) => (async (_url: string, init: RequestInit) => {
      let sent = 0;
      const body = new ReadableStream({
        async pull(ctl) {
          await new Promise(r => setTimeout(r, gapMs));
          if (init.signal?.aborted) return ctl.error(init.signal.reason);
          if (sent++ >= chunks) return ctl.close();
          ctl.enqueue(new Uint8Array(1000));
        },
      });
      return new Response(body, { status: 200, headers: { 'content-length': String(chunks * 1000) } });
    }) as typeof fetch;
    const read = async (gapMs: number, chunks: number) => {
      const bucket = createGcsObjects({ bucket: 'spine-test-bucket', retryDelaysMs: [], timeoutMs: 100, idleMs: 300, credentials: { headers: async () => ({}) }, fetchImpl: slow(gapMs, chunks) });
      const got = (await bucket.stream('backbone/c/r'))!;
      let n = 0;
      for await (const chunk of got.body) n += (chunk as Buffer).length;
      return n;
    };
    // Ten chunks, 60 ms apart: 600 ms in all, past the 100 ms wait for the answer, and never 300 ms quiet.
    expect(await read(60, 10)).toBe(10_000);
    await expect(read(500, 3)).rejects.toThrow(/sent nothing/);
  });
});

describe('a bucket’s resumable session', () => {
  const calls: Array<{ method: string; url: string; headers: Record<string, string> }> = [];
  const answers: Response[] = [];
  const bucket = createGcsObjects({
    bucket: 'spine-test-bucket', prefix: 'staging', retryDelaysMs: [],
    credentials: { headers: async () => ({ authorization: 'Bearer server-identity' }) },
    fetchImpl: (async (url: string, init: RequestInit) => { calls.push({ method: init.method!, url, headers: init.headers as Record<string, string> }); return answers.shift()!; }) as typeof fetch,
  });
  const r = bucket.resumable;

  it('is started by the server for one object and one size, with the browser’s origin, and the address comes back', async () => {
    if (r.kind !== 'direct') throw new Error('a bucket sends straight to its session');
    answers.push(new Response(null, { status: 200, headers: { location: 'https://storage.googleapis.com/upload/storage/v1/b/spine-test-bucket/o?uploadType=resumable&upload_id=XYZ' } }));
    const address = await r.start('backbone/clinic-1/record-1', 734_003_200, 'https://clinic-app.example');
    expect(address).toBe('https://storage.googleapis.com/upload/storage/v1/b/spine-test-bucket/o?uploadType=resumable&upload_id=XYZ');
    expect(calls[0]).toMatchObject({ method: 'POST', url: 'https://storage.googleapis.com/upload/storage/v1/b/spine-test-bucket/o?uploadType=resumable&name=staging%2Fbackbone%2Fclinic-1%2Frecord-1' });
    expect(calls[0]!.headers).toMatchObject({ authorization: 'Bearer server-identity', origin: 'https://clinic-app.example', 'x-upload-content-length': '734003200' });
  });

  it('asks the session how far it got without the server’s credentials, and ends it', async () => {
    if (r.kind !== 'direct') throw new Error('a bucket sends straight to its session');
    calls.length = 0;
    answers.push(new Response(null, { status: 308, headers: { range: 'bytes=0-8388607' } }), new Response(null, { status: 308 }), new Response('{}', { status: 200 }), new Response(null, { status: 410 }));
    expect(await r.received('https://storage.example/s', 20_000_000)).toBe(8_388_608);
    expect(await r.received('https://storage.example/s', 20_000_000)).toBe(0);
    expect(await r.received('https://storage.example/s', 20_000_000)).toBe(20_000_000);
    expect(await r.received('https://storage.example/s', 20_000_000)).toBeNull();
    expect(calls[0]).toMatchObject({ method: 'PUT', url: 'https://storage.example/s', headers: { 'content-range': 'bytes */20000000', 'content-length': '0' } });
    expect(calls.every(c => !('authorization' in c.headers))).toBe(true);
    answers.push(new Response(null, { status: 499 }));
    await r.cancel('https://storage.example/s');
    expect(calls.at(-1)).toMatchObject({ method: 'DELETE', url: 'https://storage.example/s' });
  });
});
