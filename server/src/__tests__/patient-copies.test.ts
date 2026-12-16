import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import { getAccountsStore } from 'spine-core/store/index.js';
import { deleteAccount } from '../identity/index.js';
import { objects } from '../objects/index.js';
import { recordKey } from '../backbone/erase.js';
import { appKeys, assertionOf } from './helpers/app-keys.js';
import { buildTestApp, loginAs } from './helpers/app.js';
import { createTestUser, giveJob } from './helpers/seed.js';

/**
 * A patient's copy of a care file and Spine's half of a patient's key (docs/clinic-backbone.md, "A patient's copy" and "Patients who sign in without a
 * key of their own"), played as a clinic's app would: its care team writes the copy sealed to the patient, the patient's browser reads it by its id with
 * no session, and the app's server asks for Spine's half of the patient's key with its own key. The sealed bytes are made up here: Spine reads none.
 */
const BACK = 'https://clinic-app.example/after-spine';
const b64 = (n: number) => randomBytes(n).toString('base64url');

describe('a patient’s copy of a care file, and Spine’s half of a patient’s key', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  let appId = '';
  let otherAppId = '';
  let issuer = '';
  const keys = { main: appKeys(), other: appKeys() };
  const cookies: Record<string, string> = {};
  const sessions: Record<string, string> = {};
  const WHO = ['dev', 'desk', 'owner', 'doc', 'nurse', 'front'];
  let from = 0;

  const consent = async (who: string, client: string) => {
    const verifier = b64(48);
    const done = (await app.inject({ method: 'POST', url: '/api/oauth/consent', headers: { cookie: cookies[who], 'x-forwarded-for': `10.8.0.${++from}` }, payload: { version: 0, client_id: client, redirect_uri: BACK, scope: ['openid', 'clinic'], code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', sealed: null } })).json();
    const code = new URL(done.redirect).searchParams.get('code')!;
    return (await app.inject({ method: 'POST', url: '/api/oauth/token', headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: client, redirect_uri: BACK, code_verifier: verifier }).toString() })).json().access_token as string;
  };
  const bb = (who: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown, headers: Record<string, string> = {}) =>
    app.inject({ method, url, headers: { authorization: `Bearer ${sessions[who]}`, ...headers }, ...(payload !== undefined ? { payload: payload as Record<string, unknown> } : {}) });
  const sealed = (who: string, method: 'POST' | 'PUT', url: string, body: Buffer, headers: Record<string, string> = {}) =>
    app.inject({ method, url, headers: { authorization: `Bearer ${sessions[who]}`, 'content-type': 'application/octet-stream', ...headers }, payload: body });
  /** The patient's browser: no session, only the copy's id. */
  const read = (url: string, ip = '10.7.0.1') => app.inject({ method: 'GET', url, headers: { 'x-forwarded-for': ip } });

  let c = '';
  let clinicId = '';
  let care = '';
  let shared = '';
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    app = await buildTestApp({ admin: { admins: () => new Set(['desk-cp@example.com']), secondStep: false }, backboneBytes: 10_000_000, stateBytes: 64 * 1024 });
    for (const who of WHO) await createTestUser(`${who}-cp@example.com`);
    await giveJob('desk-cp@example.com', { support: true }, false);
    for (const who of WHO) cookies[who] = await loginAs(app, `${who}-cp@example.com`);
    for (const [name, k] of [['Clinica Dintelui', keys.main], ['Alta', keys.other]] as const) {
      const made = (await app.inject({ method: 'POST', url: '/api/clinic-apps', headers: { cookie: cookies.dev }, payload: { name, redirect_uris: [BACK], sign_key: k.x, box_key: b64(32) } })).json();
      await app.inject({ method: 'POST', url: `/api/admin/clinic-apps/${made.app.id}/decision`, headers: { cookie: cookies.desk }, payload: { decision: 'open' } });
      if (name === 'Alta') otherAppId = made.app.id; else appId = made.app.id;
    }
    issuer = (await app.inject({ method: 'GET', url: '/.well-known/openid-configuration' })).json().issuer;
    for (const who of ['owner', 'doc', 'nurse', 'front']) sessions[who] = (await app.inject({ method: 'POST', url: '/api/backbone/sessions', payload: { access_token: await consent(who, appId) } })).json().session;
    // A clinic whose care files the care team alone opens: Dr. Doc on this patient's care team, a nurse (a doctor's role) who is not, and the front desk.
    const made = (await bb('owner', 'POST', '/api/backbone/clinics', { name: 'Clinica Dintelui', public_key: b64(32), wrapped: b64(80), recovery_key: b64(32), recovery_wrapped: b64(80), access: 'care_team' })).json();
    clinicId = made.clinic.id;
    c = `/api/backbone/clinics/${clinicId}`;
    ids.owner = made.member.id;
    for (const [who, role] of [['doc', 'doctor'], ['nurse', 'doctor'], ['front', 'desk']] as const) {
      const { code } = (await bb('owner', 'POST', `${c}/invites`, { role })).json();
      ids[who] = (await bb(who, 'POST', '/api/backbone/invites/accept', { code, public_key: b64(32) })).json().me.id;
      await bb('owner', 'PUT', `${c}/members/${ids[who]}/keys`, { version: 1, wrapped: b64(80) });
    }
    care = (await bb('doc', 'POST', `${c}/files`, { care_team: [ids.doc], keys: [{ member_id: ids.doc, wrapped: b64(80) }], recovery_wrapped: b64(80) })).json().file.file_id;
    shared = 'desk-file-1';
    expect((await sealed('front', 'POST', `${c}/files/${shared}/records`, randomBytes(100), { 'x-key-version': '1' })).statusCode).toBe(200);
  });
  afterAll(async () => { await app.close(); });

  it('is written by those who write the care file, sealed to the patient, and read by its id alone, with no session', async () => {
    const first = randomBytes(5000);
    const made = await sealed('doc', 'POST', `${c}/files/${care}/copies`, first);
    expect(made.statusCode).toBe(200);
    const copy = made.json().copy;
    expect(copy).toEqual({ id: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/), file_id: care, version_id: expect.any(String), size: 5000, created_at: expect.any(String) });
    // The patient's browser reads it by its id: no session, no cookie.
    const got = await read(`/api/backbone/copies/${copy.id}`);
    expect([got.statusCode, got.headers['x-copy-version'], got.headers['cache-control']]).toEqual([200, copy.version_id, 'no-store']);
    expect(got.rawPayload.equals(first)).toBe(true);
    expect(got.headers['access-control-expose-headers']).toContain('X-Copy-Version');
    // Spine keeps nothing that names the patient: the copy's row is its id, its file, its current version, who wrote it and when.
    expect(Object.keys((await getAccountsStore().backbone.copy(copy.id))!).sort()).toEqual(['clinic_id', 'created_at', 'created_by', 'file_id', 'id', 'version_id']);
    // The next version, from the one its writer read; one saved from an older one is refused with the current one's id.
    const second = randomBytes(6000);
    const next = await sealed('doc', 'PUT', `${c}/files/${care}/copies/${copy.id}`, second, { 'x-replaces': copy.version_id });
    expect(next.statusCode).toBe(200);
    const stale = await sealed('doc', 'PUT', `${c}/files/${care}/copies/${copy.id}`, randomBytes(10), { 'x-replaces': copy.version_id });
    expect([stale.statusCode, stale.json().code, stale.json().version_id]).toEqual([409, 'changed', next.json().copy.version_id]);
    expect((await read(`/api/backbone/copies/${copy.id}`)).rawPayload.equals(second)).toBe(true);
    // Every version is kept and read through the copy, the current one first.
    const versions = (await read(`/api/backbone/copies/${copy.id}/versions`)).json();
    expect(versions.current).toBe(next.json().copy.version_id);
    expect(versions.versions.map((v: { id: string }) => v.id)).toEqual([next.json().copy.version_id, copy.version_id]);
    expect((await read(`/api/backbone/copies/${copy.id}/versions/${copy.version_id}`)).rawPayload.equals(first)).toBe(true);
    // A record of the clinic is not a version of the copy, read through it.
    const record = (await bb('doc', 'GET', `${c}/files/${shared}/records`)).json().records[0].id as string;
    expect((await read(`/api/backbone/copies/${copy.id}/versions/${record}`)).statusCode).toBe(404);
    // It is in neither the file's records nor its states, and counts toward the clinic's room.
    expect((await bb('doc', 'GET', `${c}/files/${care}/records`)).json().records).toEqual([]);
    expect((await bb('doc', 'GET', `${c}/files/${care}/states`)).json().states).toEqual([]);
    expect((await bb('owner', 'GET', c)).json().clinic.bytes).toBe(100 + 5000 + 6000);
    // The care team lists the file's copies.
    expect((await bb('doc', 'GET', `${c}/files/${care}/copies`)).json().copies).toEqual([expect.objectContaining({ id: copy.id, version_id: next.json().copy.version_id })]);
  });

  it('is never written by the front desk or anyone off the care team, nor of a shared file, and is no bigger than a file’s state', async () => {
    const off = await sealed('nurse', 'POST', `${c}/files/${care}/copies`, randomBytes(10));
    expect([off.statusCode, off.json().code]).toEqual([403, 'ask']);
    const desk = await sealed('front', 'POST', `${c}/files/${care}/copies`, randomBytes(10));
    expect([desk.statusCode, desk.json().code]).toEqual([403, 'ask']);
    // The owner does not open care files in this clinic (care team alone), so writes none either.
    expect((await sealed('owner', 'POST', `${c}/files/${care}/copies`, randomBytes(10))).json().code).toBe('ask');
    expect((await sealed('front', 'POST', `${c}/files/${shared}/copies`, randomBytes(10))).json().code).toBe('kind');
    expect((await sealed('doc', 'POST', `${c}/files/no-such-file/copies`, randomBytes(10))).statusCode).toBe(404);
    const big = await sealed('doc', 'POST', `${c}/files/${care}/copies`, randomBytes(64 * 1024 + 1));
    expect([big.statusCode, big.json().code]).toEqual([413, 'too_big']);
    // Those who do not open the file do not list its copies either.
    expect((await bb('nurse', 'GET', `${c}/files/${care}/copies`)).json().code).toBe('ask');
  });

  it('is in the clinic’s log: who made and wrote it, each read by “patient” (Spine does not know whom), and its end', async () => {
    const made = (await sealed('doc', 'POST', `${c}/files/${care}/copies`, randomBytes(50))).json().copy;
    await read(`/api/backbone/copies/${made.id}`);
    expect((await bb('doc', 'DELETE', `${c}/files/${care}/copies/${made.id}`)).statusCode).toBe(200);
    const log = (await bb('owner', 'GET', `${c}/log`)).json().log.filter((e: { target_id: string }) => e.target_id === made.id).map((e: { action: string; member_id: string }) => [e.action, e.member_id]);
    // (Lines of the same millisecond have no order between them.)
    expect(log.sort()).toEqual([['copy_ended', ids.doc], ['copy_made', ids.doc], ['copy_read', 'patient']].sort());
  });

  it('reads nothing once it is ended, gives its room back, and answers an id that is not one the same', async () => {
    const before = (await bb('owner', 'GET', c)).json().clinic.bytes;
    const made = (await sealed('doc', 'POST', `${c}/files/${care}/copies`, randomBytes(700))).json().copy;
    await sealed('doc', 'PUT', `${c}/files/${care}/copies/${made.id}`, randomBytes(300), { 'x-replaces': made.version_id });
    expect((await bb('owner', 'GET', c)).json().clinic.bytes).toBe(before + 1000);
    // Only its writers end it.
    expect((await bb('front', 'DELETE', `${c}/files/${care}/copies/${made.id}`)).statusCode).toBe(403);
    expect((await bb('doc', 'DELETE', `${c}/files/${care}/copies/${made.id}`)).json()).toEqual({ ok: true });
    expect((await bb('owner', 'GET', c)).json().clinic.bytes).toBe(before);
    for (const url of [`/api/backbone/copies/${made.id}`, `/api/backbone/copies/${made.id}/versions`, `/api/backbone/copies/${made.id}/versions/${made.version_id}`]) {
      const r = await read(url, '10.7.1.1');
      expect([r.statusCode, r.json().code], url).toEqual([404, 'not_found']);
    }
    expect((await read(`/api/backbone/copies/${b64(32)}`, '10.7.1.1')).json().code).toBe('not_found');
    expect((await bb('doc', 'DELETE', `${c}/files/${care}/copies/${made.id}`)).statusCode).toBe(404);
  });

  it('is not guessed: reads of copies that do not exist are counted for the address, and stopped', async () => {
    let last = 0;
    for (let n = 0; n < 31; n++) last = (await read(`/api/backbone/copies/${b64(32)}`, '10.7.2.1')).statusCode;
    expect(last).toBe(429);
    // Another address is not held up by it.
    expect((await read(`/api/backbone/copies/${b64(32)}`, '10.7.2.2')).statusCode).toBe(404);
  });

  it('says a version was read once an hour in the clinic’s log, however often it is read, so reads cannot bury the log', async () => {
    const made = (await sealed('doc', 'POST', `${c}/files/${care}/copies`, randomBytes(40))).json().copy;
    for (let n = 0; n < 5; n++) expect((await read(`/api/backbone/copies/${made.id}`, '10.7.3.1')).statusCode).toBe(200);
    const log = (await bb('owner', 'GET', `${c}/log`)).json().log.filter((e: { action: string; target_id: string }) => e.action === 'copy_read' && e.target_id === made.id);
    expect(log).toHaveLength(1);
  });

  it('reads no more bytes an hour from one address than a share’s copy may (S-57)', async () => {
    const made = (await sealed('doc', 'POST', `${c}/files/${care}/copies`, randomBytes(60 * 1024))).json().copy;
    const before = process.env.SPINE_SHARE_READ_MB_PER_HOUR;
    // A megabyte an hour: seventeen reads of 60 KB fit, the eighteenth does not.
    process.env.SPINE_SHARE_READ_MB_PER_HOUR = '1';
    try {
      const codes: number[] = [];
      for (let n = 0; n < 18; n++) codes.push((await read(`/api/backbone/copies/${made.id}`, '10.7.4.1')).statusCode);
      expect(codes).toEqual([...Array(17).fill(200), 429]);
      expect((await read(`/api/backbone/copies/${made.id}`, '10.7.4.2')).statusCode).toBe(200);
    } finally {
      if (before === undefined) delete process.env.SPINE_SHARE_READ_MB_PER_HOUR; else process.env.SPINE_SHARE_READ_MB_PER_HOUR = before;
    }
  });

  it('makes a copy once when its first save is sent again with its key', async () => {
    const key = { 'idempotency-key': b64(12) };
    const body = randomBytes(80);
    const first = await sealed('doc', 'POST', `${c}/files/${care}/copies`, body, key);
    const again = await sealed('doc', 'POST', `${c}/files/${care}/copies`, body, key);
    expect([first.statusCode, again.statusCode, again.headers['idempotent-replayed']]).toEqual([200, 200, 'true']);
    expect(again.json().copy.id).toBe(first.json().copy.id);
  });

  it('is counted for the app: its clinics’ patients (a care file each), and those with anything written to them this month', async () => {
    const now = async () => {
      const { patients, treated } = (await app.inject({ method: 'GET', url: `/api/clinic-apps/${appId}/usage`, headers: { cookie: cookies.dev } })).json().now as { patients: number; treated: number };
      return { patients, treated };
    };
    const before = await now();
    expect(before.patients).toBeGreaterThanOrEqual(before.treated);
    const fresh = (await bb('doc', 'POST', `${c}/files`, { care_team: [ids.doc], keys: [{ member_id: ids.doc, wrapped: b64(80) }], recovery_wrapped: b64(80) })).json().file.file_id;
    // A new patient is on file; treated once something is written to their care file.
    expect(await now()).toEqual({ ...before, patients: before.patients + 1 });
    await sealed('doc', 'POST', `${c}/files/${fresh}/records`, randomBytes(50), { 'x-key-version': '1' });
    expect(await now()).toEqual({ patients: before.patients + 1, treated: before.treated + 1 });
    // A shared file (the front desk's) is no patient; what was written before the month began is not this month's.
    await sealed('front', 'POST', `${c}/files/desk-file-2/records`, randomBytes(50), { 'x-key-version': '1' });
    expect((await now()).patients).toBe(before.patients + 1);
    expect((await getAccountsStore().apps.standing(appId, '9999-01-01T00:00:00.000Z')).treated).toBe(0);
  });

  it('reads nothing once its care file is gone, even if a delete stopped before the copy went', async () => {
    const f = (await bb('doc', 'POST', `${c}/files`, { care_team: [ids.doc], keys: [{ member_id: ids.doc, wrapped: b64(80) }], recovery_wrapped: b64(80) })).json().file.file_id;
    const copy = (await sealed('doc', 'POST', `${c}/files/${f}/copies`, randomBytes(80))).json().copy;
    expect((await read(`/api/backbone/copies/${copy.id}`, '10.7.4.1')).statusCode).toBe(200);
    // Only the file's row went, as when a delete stops after its first statement: the copy's row is still there.
    const store = getAccountsStore().backbone;
    const gone = vi.spyOn(store, 'file').mockImplementation(async () => null);
    const res = await read(`/api/backbone/copies/${copy.id}`, '10.7.4.1');
    gone.mockRestore();
    expect(await store.copy(copy.id)).not.toBeNull();
    expect(res.statusCode).toBe(404);
  });

  it('goes with its care file when the owner or an admin deletes the file, with its records, its room and its log line', async () => {
    const before = (await bb('owner', 'GET', c)).json().clinic.bytes;
    const old = (await bb('doc', 'POST', `${c}/files`, { care_team: [ids.doc], keys: [{ member_id: ids.doc, wrapped: b64(80) }], recovery_wrapped: b64(80) })).json().file.file_id;
    const record = (await sealed('doc', 'POST', `${c}/files/${old}/records`, randomBytes(400), { 'x-key-version': '1' })).json().record.id as string;
    const copy = (await sealed('doc', 'POST', `${c}/files/${old}/copies`, randomBytes(600))).json().copy;
    expect((await bb('owner', 'GET', c)).json().clinic.bytes).toBe(before + 1000);
    expect(await objects().size(recordKey(clinicId, record))).toBe(400);
    // Not by its care team, nor the front desk: by the owner or an admin.
    for (const who of ['doc', 'front']) expect((await bb(who, 'DELETE', `${c}/files/${old}`)).statusCode, who).toBe(403);
    expect((await bb('owner', 'DELETE', `${c}/files/${old}`)).json()).toEqual({ ok: true, records: 2 });
    // Nothing of it is left: the file, its record and its bytes, its copy, its room.
    expect((await bb('doc', 'GET', `${c}/files/${old}`)).statusCode).toBe(404);
    expect(await getAccountsStore().backbone.record(clinicId, record)).toBeNull();
    expect(await objects().size(recordKey(clinicId, record))).toBeNull();
    expect(await objects().size(recordKey(clinicId, copy.version_id))).toBeNull();
    expect((await read(`/api/backbone/copies/${copy.id}`, '10.7.3.1')).statusCode).toBe(404);
    expect((await bb('owner', 'GET', c)).json().clinic.bytes).toBe(before);
    expect(await getAccountsStore().backbone.careTeam(clinicId, old)).toEqual([]);
    // A write sent late to it, from a page that still had it open, is told it was deleted: no file is made again under its id.
    const late = await sealed('doc', 'POST', `${c}/files/${old}/records`, randomBytes(30), { 'x-key-version': '1' });
    expect([late.statusCode, late.json().code]).toEqual([404, 'deleted']);
    const lateCopy = await sealed('doc', 'POST', `${c}/files/${old}/copies`, randomBytes(30));
    expect([lateCopy.statusCode, lateCopy.json().code]).toEqual([404, 'deleted']);
    const lateVersion = await sealed('doc', 'PUT', `${c}/files/${old}/copies/${copy.id}`, randomBytes(30), { 'x-replaces': copy.version_id });
    expect([lateVersion.statusCode, lateVersion.json().code]).toEqual([404, 'deleted']);
    expect((await sealed('doc', 'POST', `${c}/files/never-was-${'a'.repeat(20)}/copies`, randomBytes(30))).json().code).toBe('not_found');
    expect((await bb('doc', 'GET', `${c}/files/${old}`)).statusCode).toBe(404);
    expect((await bb('owner', 'GET', c)).json().clinic.bytes).toBe(before);
    // The log keeps who deleted it; a second delete finds nothing.
    expect((await bb('owner', 'GET', `${c}/log`)).json().log[0]).toMatchObject({ action: 'file_deleted', member_id: ids.owner, file_id: old });
    expect((await bb('owner', 'DELETE', `${c}/files/${old}`)).statusCode).toBe(404);
  });

  // ---- Spine's half of a patient's key ----

  const path = '/api/backbone/key-shares';
  const ask = (label: string, key = keys.main, client = appId, proof = assertionOf(key.privateKey, client, issuer, path)) =>
    app.inject({ method: 'POST', url: path, headers: { authorization: `Bearer ${proof}` }, payload: { label } });

  it('gives the app’s server the share kept under its label, made once, and another for another label or another app', async () => {
    const label = `patient-${b64(24)}`;
    const first = await ask(label);
    expect([first.statusCode, first.headers['cache-control']]).toEqual([200, 'no-store']);
    expect(first.json()).toEqual({ share: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/), made: true });
    expect((await ask(label)).json()).toEqual({ share: first.json().share, made: false });
    expect((await ask(`patient-${b64(24)}`)).json().share).not.toBe(first.json().share);
    // The other app under the same label has a share of its own.
    expect((await ask(label, keys.other, otherAppId)).json().share).not.toBe(first.json().share);
    // Counted for the app, by month, where its builder reads what it used.
    const usage = (await app.inject({ method: 'GET', url: `/api/clinic-apps/${appId}/usage`, headers: { cookie: cookies.dev } })).json();
    expect(usage.months[0].amounts.key_shares).toBeGreaterThanOrEqual(3);
  });

  it('is asked for only by the app’s server with its own key, each proof once, and with a label that says nothing', async () => {
    const proof = assertionOf(keys.main.privateKey, appId, issuer, path);
    expect((await ask(`patient-${b64(24)}`, keys.main, appId, proof)).statusCode).toBe(200);
    expect((await ask(`patient-${b64(24)}`, keys.main, appId, proof)).statusCode).toBe(401);
    expect((await ask(`patient-${b64(24)}`, keys.other, appId)).statusCode).toBe(401);
    expect((await ask(`patient-${b64(24)}`, keys.main, appId, assertionOf(keys.main.privateKey, appId, issuer, '/api/backbone/deposits/sessions'))).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: path, payload: { label: `patient-${b64(24)}` } })).statusCode).toBe(401);
    // A clinic person's session is no app's proof.
    expect((await app.inject({ method: 'POST', url: path, headers: { authorization: `Bearer ${sessions.doc}` }, payload: { label: `patient-${b64(24)}` } })).statusCode).toBe(401);
    for (const label of ['short', 'a'.repeat(129), 'ana.popescu@example.com', undefined]) expect((await ask(label as string)).json().code, String(label)).toBe('invalid');
  });

  it('is answered only from the addresses the app named for its server, so its key copied elsewhere asks for nothing', async () => {
    const from = (ip: string, url = path, label = `patient-${b64(24)}`) =>
      app.inject({ method: 'POST', url, headers: { authorization: `Bearer ${assertionOf(keys.other.privateKey, otherAppId, issuer, url)}`, 'x-forwarded-for': ip }, payload: { label } });
    const name = (addresses: unknown) => app.inject({ method: 'PUT', url: `/api/clinic-apps/${otherAppId}/share-from`, headers: { cookie: cookies.dev }, payload: { addresses } });
    // Named by the app's owner, each one address written one way; a range, a name or more than ten are refused.
    expect((await name(['203.0.113.7', '2001:0DB8:0000::0001', '203.0.113.7'])).json().app.share_from).toEqual(['203.0.113.7', '2001:db8::1']);
    for (const bad of [['10.0.0.0/8'], ['clinic.example'], ['fe80::1%eth0'], Array.from({ length: 11 }, (_, i) => `198.51.100.${i}`), '203.0.113.7']) expect((await name(bad)).statusCode, String(bad)).toBe(400);
    expect((await app.inject({ method: 'PUT', url: `/api/clinic-apps/${otherAppId}/share-from`, headers: { cookie: cookies.owner }, payload: { addresses: [] } })).statusCode).toBe(404);
    // Its own key from another address: refused, for a share and for forgetting one.
    for (const url of [path, `${path}/forget`]) expect([(await from('198.51.100.9', url)).statusCode, (await from('198.51.100.9', url)).json().code], url).toEqual([403, 'address']);
    // From its server, however the address is written.
    for (const ip of ['203.0.113.7', '2001:db8:0::1', '::ffff:203.0.113.7']) expect((await from(ip)).statusCode, ip).toBe(200);
    // An IPv4 address the owner wrote as IPv6, in any spelling, is that IPv4 address, as a request from it is.
    expect((await name(['::ffff:c000:204', '0:0:0:0:0:ffff:192.0.2.4'])).json().app.share_from).toEqual(['192.0.2.4']);
    for (const ip of ['192.0.2.4', '::ffff:192.0.2.4']) expect((await from(ip)).statusCode, ip).toBe(200);
    // None named: any address again.
    expect((await name([])).json().app.share_from).toEqual([]);
    expect((await from('198.51.100.9')).statusCode).toBe(200);
  });

  it('forgets a share on the app’s word: the key it made cannot be made again', async () => {
    const label = `patient-${b64(24)}`;
    const share = (await ask(label)).json().share;
    const forget = (l: string) => app.inject({ method: 'POST', url: `${path}/forget`, headers: { authorization: `Bearer ${assertionOf(keys.main.privateKey, appId, issuer, `${path}/forget`)}` }, payload: { label: l } });
    expect((await forget(label)).json()).toEqual({ forgotten: true });
    expect((await forget(label)).json()).toEqual({ forgotten: false });
    const after = (await ask(label)).json();
    expect(after.made).toBe(true);
    expect(after.share).not.toBe(share);
  });

  it('gives one app no more than its pace: a server that is not its own any more cannot take every patient’s at once', async () => {
    let last = 0;
    for (let n = 0; n < 121 && last !== 429; n++) last = (await ask(`pace-${b64(24)}`, keys.other, otherAppId)).statusCode;
    expect(last).toBe(429);
    // The other app is not held up by it.
    expect((await ask(`patient-${b64(24)}`)).statusCode).toBe(200);
  });

  it('goes, with the app, when the account that registered it is deleted', async () => {
    expect(await getAccountsStore().backbone.keySharesOf(appId)).toBeGreaterThan(0);
    await deleteAccount((await getAccountsStore().users.findByEmail('dev-cp@example.com'))!.id);
    expect(await getAccountsStore().backbone.keySharesOf(appId)).toBe(0);
    expect(await getAccountsStore().backbone.keySharesOf(otherAppId)).toBe(0);
  });
});
