import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import { getAccountsStore } from 'spine-core/store/index.js';
import { buildTestApp, loginAs } from './helpers/app.js';
import { createTestUser, giveJob } from './helpers/seed.js';
import { JOBS } from '../jobs.js';
import { objects, useObjects, createObjects } from '../objects/index.js';
import { recordKey } from '../backbone/erase.js';

/**
 * A clinic's app sending a write again after its answer was lost (docs/integrations.md, docs/clinic-backbone.md, "Sending again"): with the same
 * Idempotency-Key it gets the first answer back, and nothing is stored twice; the same key with something else is refused; another caller's same key
 * is its own; a refusal is not kept, so the key can be sent again; and a key is forgotten after a day. And a read cut off goes on with a Range,
 * counting only what it sends. Names, keys and bytes are invented.
 */
const BACK = 'https://clinic-app.example/after-spine';
const b64 = (n: number) => randomBytes(n).toString('base64url');
const TOKEN = 'tok'.repeat(12);
const OTHER = 'tik'.repeat(12);
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

describe('a write sent again', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  const cookies: Record<string, string> = {};
  const sessions: Record<string, string> = {};
  let c = '';
  beforeAll(async () => {
    app = await buildTestApp({ admin: { admins: () => new Set(['admin-rt@example.com']), secondStep: false }, backboneBytes: 2_000_000 });
    for (const who of ['admin', 'dev', 'ana', 'bogdan', 'desk', 'sofia']) await createTestUser(`${who}-rt@example.com`);
    await giveJob('desk-rt@example.com', { support: true }, false);
    for (const who of ['dev', 'ana', 'bogdan', 'desk']) cookies[who] = await loginAs(app, `${who}-rt@example.com`);
    const made = (await app.inject({ method: 'POST', url: '/api/clinic-apps', headers: { cookie: cookies.dev }, payload: { name: 'Clinica Mare', redirect_uris: [BACK], sign_key: b64(32), box_key: b64(32) } })).json();
    await app.inject({ method: 'POST', url: `/api/admin/clinic-apps/${made.app.id}/decision`, headers: { cookie: cookies.desk }, payload: { decision: 'open' } });
    for (const who of ['ana', 'bogdan']) {
      const verifier = b64(48);
      const consent = (await app.inject({ method: 'POST', url: '/api/oauth/consent', headers: { cookie: cookies[who] }, payload: { version: 0, client_id: made.app.id, redirect_uri: BACK, scope: ['openid', 'clinic'], code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', sealed: null } })).json();
      const code = new URL(consent.redirect).searchParams.get('code')!;
      const tokens = (await app.inject({ method: 'POST', url: '/api/oauth/token', headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: made.app.id, redirect_uri: BACK, code_verifier: verifier }).toString() })).json();
      sessions[who] = (await app.inject({ method: 'POST', url: '/api/backbone/sessions', payload: { access_token: tokens.access_token } })).json().session;
    }
    const clinic = (await bb('ana', 'POST', '/api/backbone/clinics', { name: 'Clinica Mare', public_key: b64(32), wrapped: b64(80), recovery_key: b64(32), recovery_wrapped: b64(80) })).json().clinic;
    c = `/api/backbone/clinics/${clinic.id}`;
    const { code } = (await bb('ana', 'POST', `${c}/invites`, { role: 'doctor' })).json();
    const bogdan = (await bb('bogdan', 'POST', '/api/backbone/invites/accept', { code, public_key: b64(32) })).json().me.id;
    await bb('ana', 'PUT', `${c}/members/${bogdan}/keys`, { version: 1, wrapped: b64(80) });
    const sofia = (await getAccountsStore().users.findByEmail('sofia-rt@example.com'))!.id;
    for (const [id, token] of [['inbox-of-sofia-rt01', TOKEN], ['inbox-of-sofia-rt02', OTHER]]) {
      await getAccountsStore().inboxes.create(sofia, { id, label: 'Clinica Mare', profile_id: 'profile-1', public_key: 'pk', sealed_private_key: 'sk', token_hash: sha(token), created_at: new Date().toISOString() });
    }
  });
  afterAll(async () => { await app.close(); });

  function bb(who: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown, headers: Record<string, string> = {}) {
    return app.inject({ method, url, headers: { authorization: `Bearer ${sessions[who]}`, origin: 'https://clinic-app.example', ...headers }, ...(payload !== undefined ? { payload: payload as Record<string, unknown> } : {}) });
  }
  const record = (who: string, file: string, bytes: Buffer, key?: string) =>
    bb(who, 'POST', `${c}/files/${file}/records`, bytes, { 'content-type': 'application/octet-stream', 'x-key-version': '1', ...(key ? { 'idempotency-key': key } : {}) });
  const records = async (file: string) => (await bb('ana', 'GET', `${c}/files/${file}/records`)).json().records as Array<{ id: string }>;
  const clinicBytes = async () => (await bb('ana', 'GET', c)).json().clinic.bytes as number;

  it('keeps a record once when its write is sent again with the same key, and answers the first record', async () => {
    const sealed = randomBytes(5000);
    const before = await clinicBytes();
    const first = await record('ana', 'chart-1', sealed, 'write-chart-1-a');
    expect(first.statusCode).toBe(200);
    const again = await record('ana', 'chart-1', sealed, 'write-chart-1-a');
    expect(again.statusCode).toBe(200);
    expect(again.json()).toEqual(first.json());
    expect(again.headers['idempotent-replayed']).toBe('true');
    expect(await records('chart-1')).toHaveLength(1);
    expect(await clinicBytes()).toBe(before + 5000);
    // Without a key the same bytes are two records, as before.
    await record('ana', 'chart-1', sealed);
    expect(await records('chart-1')).toHaveLength(2);
  });

  it('refuses the same key sent with another record, or to another file', async () => {
    await record('ana', 'chart-2', randomBytes(100), 'write-chart-2');
    const other = await record('ana', 'chart-2', randomBytes(100), 'write-chart-2');
    expect(other.statusCode).toBe(409);
    expect(other.json().code).toBe('idempotency_mismatch');
    expect((await record('ana', 'chart-3', randomBytes(100), 'write-chart-2')).json().code).toBe('idempotency_mismatch');
    expect(await records('chart-2')).toHaveLength(1);
    expect((await record('ana', 'chart-2', randomBytes(10), 'not a key!')).json().code).toBe('idempotency_key');
  });

  it('keeps another member’s same key apart', async () => {
    const sealed = randomBytes(300);
    const ana = await record('ana', 'chart-4', sealed, 'same-key');
    const bogdan = await record('bogdan', 'chart-4', sealed, 'same-key');
    expect(bogdan.statusCode).toBe(200);
    expect(bogdan.json().record.id).not.toBe(ana.json().record.id);
    expect(await records('chart-4')).toHaveLength(2);
  });

  it('keeps no refusal: the same key is tried again with what was wrong put right, and a state sent again answers the first', async () => {
    const firstState = randomBytes(50);
    const put = (bytes: Buffer, version: string, replaces: string, key: string) => bb('ana', 'PUT', `${c}/files/chart-5/state`, bytes, { 'content-type': 'application/octet-stream', 'x-key-version': version, 'x-replaces': replaces, 'idempotency-key': key });
    const first = await put(firstState, '1', 'none', 'state-5');
    expect(first.statusCode).toBe(200);
    // Refused (a key version the clinic has not got): nothing was kept, so the same key goes with the version put right.
    const sealed = randomBytes(60);
    expect((await put(sealed, '9', first.json().state.id, 'state-5b')).statusCode).toBe(400);
    const right = await put(sealed, '1', first.json().state.id, 'state-5b');
    expect(right.statusCode).toBe(200);
    // The first state sent again with its key answers the first state, not "changed" (a newer state is there now).
    const replay = await put(firstState, '1', 'none', 'state-5');
    expect(replay.statusCode).toBe(200);
    expect(replay.json()).toEqual(first.json());
  });

  it('starts one upload when its start is sent again, with a new token for its pieces', async () => {
    const first = await bb('ana', 'POST', `${c}/files/scan-1/uploads`, { size: 1000, key_version: 1 }, { 'idempotency-key': 'start-scan-1' });
    expect(first.statusCode).toBe(200);
    const again = await bb('ana', 'POST', `${c}/files/scan-1/uploads`, { size: 1000, key_version: 1 }, { 'idempotency-key': 'start-scan-1' });
    expect(again.statusCode).toBe(200);
    expect(again.json().upload.id).toBe(first.json().upload.id);
    expect(again.json().upload.url).toBe(first.json().upload.url);
    const told = (u: { headers: Record<string, string> }) => u.headers['X-Upload-Token'];
    expect(told(again.json().upload)).not.toBe(told(first.json().upload));
    // The token given before stops working; the new one sends the record.
    const url = new URL(first.json().upload.url).pathname;
    const send = (token: string) => app.inject({ method: 'PUT', url, headers: { 'x-upload-token': token, 'content-range': 'bytes 0-999/1000', 'content-type': 'application/octet-stream' }, payload: randomBytes(1000) });
    expect((await send(told(first.json().upload))).statusCode).toBe(404);
    expect((await send(told(again.json().upload))).statusCode).toBe(200);
    // The pending room was kept once.
    expect((await bb('ana', 'POST', `${c}/uploads/${first.json().upload.id}/finish`)).statusCode).toBe(200);
    // Started with another size, the same key is refused.
    expect((await bb('ana', 'POST', `${c}/files/scan-1/uploads`, { size: 2000, key_version: 1 }, { 'idempotency-key': 'start-scan-1' })).json().code).toBe('idempotency_mismatch');
    // Sent again after the upload finished: it has ended, and the answer says so.
    expect((await bb('ana', 'POST', `${c}/files/scan-1/uploads`, { size: 1000, key_version: 1 }, { 'idempotency-key': 'start-scan-1' })).json().code).toBe('not_found');
  });

  it('reads part of a record for a range, so a download cut off goes on, counts only those bytes against the session’s hour, and answers 416 past the end', async () => {
    const sealed = randomBytes(600_000);
    const rec = (await record('ana', 'scan-range', sealed)).json().record;
    const read = (range?: string) => bb('bogdan', 'GET', `${c}/records/${rec.id}`, undefined, range ? { range } : {});
    // A megabyte an hour for the session: the whole record twice would pass it, a part of it twice does not.
    process.env.SPINE_BACKBONE_READ_MB_PER_HOUR = '1';
    try {
      const first = await read('bytes=0-399999');
      expect(first.statusCode).toBe(206);
      expect(first.headers['content-range']).toBe('bytes 0-399999/600000');
      expect(first.headers['access-control-expose-headers']).toContain('Content-Range');
      const rest = await read('bytes=400000-');
      expect(rest.statusCode).toBe(206);
      expect(Buffer.concat([first.rawPayload, rest.rawPayload]).equals(sealed)).toBe(true);
      expect((await read('bytes=-100')).rawPayload.equals(sealed.subarray(599_900))).toBe(true);
      const past = await read('bytes=600000-');
      expect(past.statusCode).toBe(416);
      expect(past.json().code).toBe('range');
      expect(past.headers['content-range']).toBe('bytes */600000');
    } finally { delete process.env.SPINE_BACKBONE_READ_MB_PER_HOUR; }
  });

  it('takes the session’s hour from the bytes a read sends, also when the bucket answers a whole object to a range it ignored', async () => {
    const sealed = randomBytes(600_000);
    const rec = (await record('ana', 'scan-ignored', sealed)).json().record;
    const real = objects();
    // A store that ignores the range, as a bucket may: the whole object, with no span.
    useObjects(() => ({ ...real, stream: (key: string) => real.stream(key) }) as typeof real);
    process.env.SPINE_BACKBONE_READ_MB_PER_HOUR = '1';
    try {
      // 600 kB sent for a range of 100 bytes: the second read passes the megabyte, though the bytes asked for are few.
      const first = await bb('ana', 'GET', `${c}/records/${rec.id}`, undefined, { range: 'bytes=0-99' });
      expect(first.statusCode).toBe(200);
      expect(first.rawPayload).toHaveLength(600_000);
      expect((await bb('ana', 'GET', `${c}/records/${rec.id}`, undefined, { range: 'bytes=0-99' })).json().code).toBe('read_budget');
    } finally { delete process.env.SPINE_BACKBONE_READ_MB_PER_HOUR; useObjects(() => createObjects()); }
  });

  it('sends the whole record to a range that is conditional on a version that is not the record’s', async () => {
    const sealed = randomBytes(2000);
    const rec = (await record('ana', 'scan-if-range', sealed)).json().record;
    const read = (headers: Record<string, string>) => bb('ana', 'GET', `${c}/records/${rec.id}`, undefined, headers);
    const first = await read({ range: 'bytes=0-9' });
    const etag = first.headers.etag as string;
    expect(etag).toBe(`"${rec.id}"`);
    expect(first.statusCode).toBe(206);
    expect((await read({ range: 'bytes=10-', 'if-range': etag })).statusCode).toBe(206);
    const other = await read({ range: 'bytes=10-', 'if-range': '"another-version"' });
    expect(other.statusCode).toBe(200);
    expect(other.rawPayload.equals(sealed)).toBe(true);
  });

  it('counts a clinic’s calls in the database for every instance when the limits are shared', async () => {
    process.env.SPINE_LIMITS = 'store';
    try {
      const sent = await app.inject({ method: 'POST', url: '/api/inbox/inbox-of-sofia-rt02/deliveries', headers: { authorization: `Bearer ${OTHER}` }, payload: { body: 'c2VhbGVkAAAA7' } });
      expect(sent.statusCode).toBe(200);
      const counted = await getAccountsStore().maintenance.hitWindow('inbox calls', '/api/inbox/:id/deliveries:inbox-of-sofia-rt02', 3_600_000, Date.now(), 0);
      expect(counted).toBe(1);
      expect((await record('ana', 'chart-limits', randomBytes(20))).statusCode).toBe(200);
      const session = await getAccountsStore().maintenance.hitWindow('backbone session calls', `${createHash('sha256').update(sessions.ana).digest('base64url')}:/api/backbone/clinics/:id/files/:file/records`, 60_000, Date.now(), 0);
      expect(session).toBe(1);
    } finally { delete process.env.SPINE_LIMITS; }
  });

  it('delivers a visit once when it is sent again with the same key, keeps another inbox’s same key apart, and forgets keys after a day', async () => {
    const send = (inbox: string, token: string, body: string, key?: string) => app.inject({ method: 'POST', url: `/api/inbox/${inbox}/deliveries`, headers: { authorization: `Bearer ${token}`, ...(key ? { 'idempotency-key': key } : {}) }, payload: { body } });
    const first = await send('inbox-of-sofia-rt01', TOKEN, 'c2VhbGVkAAAA1', 'visit-9');
    expect(first.statusCode).toBe(200);
    const again = await send('inbox-of-sofia-rt01', TOKEN, 'c2VhbGVkAAAA1', 'visit-9');
    expect(again.json()).toEqual(first.json());
    expect(again.headers['access-control-expose-headers']).toContain('Idempotent-Replayed');
    expect((await send('inbox-of-sofia-rt01', TOKEN, 'c2VhbGVkAAAA2', 'visit-9')).json().code).toBe('idempotency_mismatch');
    expect((await send('inbox-of-sofia-rt02', OTHER, 'c2VhbGVkAAAA1', 'visit-9')).json().id).not.toBe(first.json().id);
    const waiting = async (id: string) => (await getAccountsStore().inboxes.list((await getAccountsStore().users.findByEmail('sofia-rt@example.com'))!.id)).find(i => i.id === id)!.waiting;
    expect(await waiting('inbox-of-sofia-rt01')).toBe(1);

    // A day later the hourly work has forgotten the key: the same key is a new delivery.
    const store = getAccountsStore().maintenance;
    await store.pruneRequests(new Date(Date.now() + 1000).toISOString());
    expect(JOBS.map(j => j.name)).toContain('forgetting the answers kept for retries');
    const later = await send('inbox-of-sofia-rt01', TOKEN, 'c2VhbGVkAAAA1', 'visit-9');
    expect(later.json().id).not.toBe(first.json().id);
    expect(await waiting('inbox-of-sofia-rt01')).toBe(2);
  });
});
