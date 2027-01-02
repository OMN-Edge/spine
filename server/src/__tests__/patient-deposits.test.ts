import { sealedBody } from './helpers/sealed.js';
import { auth, codeOf, openSession as openStaffSession, redeemClinic } from './helpers/dpop.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createHash, randomBytes, type KeyObject } from 'node:crypto';
import { APP_FEED_KINDS, APP_LOG_KINDS } from 'spine-core/store/types.js';
import { appKeys, assertionOf, dropboxCertificateOf } from './helpers/app-keys.js';
import { getAccountsStore } from 'spine-core/store/index.js';
import { resolveDataDir } from 'spine-core/config.js';
import { deleteAccount } from '../identity/index.js';
import { depositKey, recordKey, sweepDeposits } from '../backbone/erase.js';
import { createFilesystemObjects } from '../objects/filesystem.js';
import { createObjects, objects, useObjects, type ObjectStore } from '../objects/index.js';
import { buildTestApp, loginAs } from './helpers/app.js';
import { createTestUser, giveJob } from './helpers/seed.js';

/**
 * Deposits from patients (docs/clinic-backbone.md, "Deposits from patients"), played from the two sides: a patient of a clinic's app sends a file to the
 * clinic's drop box, and a person of the clinic accepts it into a file or rejects it. Spine reads none of it: the bytes and the header are made up here.
 * The app's server opens each drop-box session with its own key, for one clinic; Spine is told no patient, so a "patient" here is a session.
 */
const BACK = 'https://clinic-app.example/after-spine';
const ORIGIN = 'https://clinic-app.example';
const b64 = (n: number) => randomBytes(n).toString('base64url');
const UNIT = 256 * 1024;
const MB = 1024 * 1024;

describe('deposits from patients', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  let appId = '';
  let otherAppId = '';
  const cookies: Record<string, string> = {};
  const sessions: Record<string, string> = {};
  const WHO = ['admin', 'dev', 'desk', 'ana', 'bogdan', 'carol', 'erin', 'dual'];
  const keys = { main: appKeys(), other: appKeys() };
  let issuer = '';

  // The consent route allows thirty an hour from one address: each person comes from an address of their own, as they would.
  let from = 0;
  const consent = async (who: string, client: string, scope: string[]) => {
    const verifier = b64(48);
    const done = (await app.inject({ method: 'POST', url: '/api/oauth/consent', headers: { cookie: cookies[who], 'x-forwarded-for': `10.9.${Math.floor(++from / 250)}.${1 + (from % 250)}` }, payload: { version: 0, client_id: client, redirect_uri: BACK, scope, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', sealed: null } })).json();
    const code = codeOf(done.redirect);
    return (await redeemClinic(app, { code, client_id: client, redirect_uri: BACK, code_verifier: verifier })).tokens.access_token as string;
  };
  const staffSession = async (who: string, client: string) => (await openStaffSession(app, await consent(who, client, ['openid', 'clinic']))).json().session as string;
  /** The app's server opens a drop-box session for one of its clinics, proving itself with its key. */
  const openSession = (clinicId: string, client = appId, key = keys.main, proof = assertionOf(key.privateKey, client, issuer, '/api/backbone/deposits/sessions')) =>
    app.inject({ method: 'POST', url: '/api/backbone/deposits/sessions', headers: { authorization: `Bearer ${proof}` }, payload: { clinic: clinicId } });
  /** A patient's session in a clinic, opened the first time it is needed: each name is another patient, whom Spine knows only as their session. */
  const patients: Record<string, string> = {};
  const sessionOf = async (who: string, clinicId: string) => {
    const k = who === 'patOther' ? who : `${who}@${clinicId}`;
    if (!patients[k]) {
      const opened = await openSession(clinicId);
      if (opened.statusCode !== 200) throw new Error(`no session for ${who}: ${opened.statusCode} ${opened.body}`);
      patients[k] = opened.json().session;
    }
    return patients[k];
  };
  /** The clinic a patient's request is about: in its address, or the clinic of the deposit it names, or the clinic made last. */
  let current = '';
  const clinicIn = async (url: string) => {
    const named = /\/api\/backbone\/deposits\/clinics\/([^/?]+)/.exec(url);
    if (named) return named[1];
    const dep = /\/api\/backbone\/deposits\/([^/?]+)/.exec(url);
    const d = dep ? await getAccountsStore().backbone.deposit(dep[1]) : null;
    return d?.clinic_id ?? current;
  };

  beforeAll(async () => {
    app = await buildTestApp({ admin: { admins: () => new Set(['admin-dep@example.com']), secondStep: false }, backboneBytes: 50_000_000, deposits: { sessionBytes: 3_000_000, sessionCount: 3, clinicBytes: 5_000_000, days: 30 } });
    for (const who of WHO) await createTestUser(`${who}-dep@example.com`);
    await giveJob('desk-dep@example.com', { support: true }, false);
    for (const who of WHO) cookies[who] = await loginAs(app, `${who}-dep@example.com`);
    for (const name of ['Clinica Mare', 'Alta']) {
      const made = (await app.inject({ method: 'POST', url: '/api/clinic-apps', headers: { cookie: cookies.dev }, payload: { name, redirect_uris: [BACK], sign_key: (name === 'Alta' ? keys.other : keys.main).x, box_key: b64(32) } })).json();
      await app.inject({ method: 'POST', url: `/api/admin/clinic-apps/${made.app.id}/decision`, headers: { cookie: cookies.desk }, payload: { decision: 'open' } });
      if (name === 'Clinica Mare') appId = made.app.id; else otherAppId = made.app.id;
      signers[made.app.id] = (name === 'Alta' ? keys.other : keys.main).privateKey;
    }
    issuer = (await app.inject({ method: 'GET', url: '/.well-known/openid-configuration' })).json().issuer;
    for (const who of ['ana', 'bogdan', 'carol', 'erin']) sessions[who] = await staffSession(who, appId);
    // A session the other app opened, for a clinic of its own.
    sessions.alta = await staffSession('dual', otherAppId);
    const theirs = (await bb('alta', 'POST', '/api/backbone/clinics', { name: 'Alta', public_key: b64(32), wrapped: b64(80), recovery_key: b64(32), recovery_wrapped: b64(80) })).json().clinic.id as string;
    patients.patOther = (await openSession(theirs, otherAppId, keys.other)).json().session;
  });
  afterAll(async () => { useObjects(() => createObjects()); await app.close(); });

  /** Each app's signing key, by its id, as its server holds it. */
  const signers: Record<string, KeyObject> = {};
  /** The app's certificate of a drop-box key, as its server signs it for one of its clinics, with its own key. */
  const certify = async (clinicId: string, version: unknown, publicKey: unknown) => {
    const owner = (await getAccountsStore().backbone.clinicById(clinicId))?.app_id ?? appId;
    return dropboxCertificateOf(signers[owner] ?? keys.main.privateKey, owner, clinicId, Number(version), String(publicKey));
  };
  /** A clinic person's call. A new drop-box version carries the app's certificate, made here as the app's server makes it, unless the call names its own. */
  const bb = async (who: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown, headers: Record<string, string> = {}) => {
    const keyed = method === 'POST' && payload && typeof payload === 'object' && !('certificate' in payload) ? /^\/api\/backbone\/clinics\/([^/]+)\/dropbox$/.exec(url) : null;
    if (keyed) payload = { ...(payload as Record<string, unknown>), certificate: await certify(keyed[1], (payload as { version?: unknown }).version, (payload as { public_key?: unknown }).public_key) };
    return app.inject({ method, url, headers: { ...auth(sessions[who], method, url), origin: ORIGIN, ...headers }, ...(payload !== undefined ? { payload: (await sealedBody(method, url, payload)) as Record<string, unknown> } : {}) });
  };
  /** Each deposit's own secret, as the start told it: the patient's browser sends it with every call about the deposit after that. */
  const secrets: Record<string, string> = {};
  /**
   * A patient's call, with their session. A call about a deposit carries its secret, unless the call names its own (an empty one: none); a start's answer
   * is kept, so a deposit started here is followed as the browser that started it follows it.
   */
  const pt = async (who: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown, headers: Record<string, string> = {}) => {
    const dep = /^\/api\/backbone\/deposits\/([A-Za-z0-9_-]{16,64})(\/finish)?$/.exec(url);
    const sent: Record<string, string> = { ...(dep && secrets[dep[1]] ? { 'x-deposit-secret': secrets[dep[1]] } : {}), ...headers };
    if (sent['x-deposit-secret'] === '') delete sent['x-deposit-secret'];
    const res = await app.inject({ method, url, headers: { authorization: `Bearer ${await sessionOf(who, await clinicIn(url))}`, origin: ORIGIN, ...sent }, ...(payload !== undefined ? { payload: payload as Record<string, unknown> } : {}) });
    if (method === 'POST' && url.endsWith('/uploads') && res.statusCode === 200) secrets[res.json().deposit.id] = res.json().secret;
    return res;
  };
  const piece = (upload: { url: string; headers: Record<string, string> }, range: string, body: Buffer = Buffer.alloc(0)) =>
    app.inject({ method: 'PUT', url: new URL(upload.url).pathname, headers: { ...upload.headers, 'content-range': range, 'content-type': 'application/octet-stream' }, payload: body });

  /** A clinic of `owner` with Dr. Bogdan (a doctor) and Carol (the front desk) in it, and its drop box set up: version 1, for those who may review. */
  let owners = 0;
  const clinic = async (named?: string) => {
    // A session may accept twenty invitations an hour: the two who are invited to every clinic here take a new one now and then.
    if (owners > 0 && owners % 12 === 0) for (const who of ['bogdan', 'carol']) sessions[who] = await staffSession(who, appId);
    let owner = named;
    if (!owner) {
      owner = `own${++owners}`;
      await createTestUser(`${owner}-dep@example.com`);
      cookies[owner] = await loginAs(app, `${owner}-dep@example.com`);
      sessions[owner] = await staffSession(owner, appId);
    }
    const madeRes = await bb(owner, 'POST', '/api/backbone/clinics', { name: 'Clinica Mare', public_key: b64(32), wrapped: b64(80), recovery_key: b64(32), recovery_wrapped: b64(80) });
    const made = madeRes.json();
    if (!made.clinic) throw new Error('clinic not made: ' + madeRes.statusCode + ' ' + madeRes.body);
    const c = `/api/backbone/clinics/${made.clinic.id}`;
    const ids: Record<string, string> = { [owner]: made.member.id };
    for (const [who, role] of [['bogdan', 'doctor'], ['carol', 'desk']] as const) {
      const { code } = (await bb(owner, 'POST', `${c}/invites`, { role })).json();
      ids[who] = (await bb(who, 'POST', '/api/backbone/invites/accept', { code, public_key: b64(32) })).json().me.id;
      await bb(owner, 'PUT', `${c}/members/${ids[who]}/keys`, { version: 1, wrapped: b64(80) });
    }
    const dropbox = await bb(owner, 'POST', `${c}/dropbox`, { version: 1, public_key: b64(32), wrapped: [owner, 'bogdan'].map(w => ({ member_id: ids[w], wrapped: b64(80) })) });
    expect(dropbox.json()).toEqual({ ok: true, version: 1 });
    current = made.clinic.id;
    return { c, id: made.clinic.id as string, ids, d: `/api/backbone/deposits/clinics/${made.clinic.id}`, o: owner };
  };
  /** A patient's deposit, sent whole (one piece) and finished; or only started. */
  const start = (who: string, d: string, size: number, version = 1) => pt(who, 'POST', `${d}/uploads`, { size, header: b64(220), dropbox_version: version });
  const deposit = async (who: string, d: string, size: number, bytes = randomBytes(size)) => {
    const started = await start(who, d, size);
    expect(started.statusCode).toBe(200);
    const up = started.json().upload;
    const id = started.json().deposit.id as string;
    expect((await piece(up, `bytes 0-${size - 1}/${size}`, bytes)).statusCode).toBe(200);
    const done = await pt(who, 'POST', `/api/backbone/deposits/${id}/finish`);
    expect(done.statusCode).toBe(200);
    return { id, bytes, header: (await getAccountsStore().backbone.deposit(id))!.header };
  };

  it('keeps a patient’s file in the drop box, not in any care file, and shows the patient only its state', async () => {
    const { c, id, d, o } = await clinic();
    const info = (await pt('pat1', 'GET', d)).json();
    expect(info).toMatchObject({ clinic: { id }, dropbox: { version: 1, stale: false }, limits: { per_session_count: 3 } });
    const started = await start('pat1', d, 4 * UNIT);
    const up = started.json().upload;
    expect(started.json().deposit).toMatchObject({ size: 4 * UNIT, state: 'uploading', received: 0 });
    // The token is in a header, never in the address; the pieces go to Spine on a disk.
    expect(up.url).toMatch(new RegExp(`/api/backbone/deposit-uploads/${started.json().deposit.id}$`));
    expect(up.headers['X-Upload-Token']).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // Not stored yet: the clinic is not charged for it, and nobody of the clinic sees it.
    expect((await bb(o, 'GET', `${c}/deposits`)).json().deposits).toEqual([]);
    const sealed = randomBytes(4 * UNIT);
    expect((await piece(up, `bytes 0-${4 * UNIT - 1}/${4 * UNIT}`, sealed)).statusCode).toBe(200);
    expect((await pt('pat1', 'POST', `/api/backbone/deposits/${started.json().deposit.id}/finish`)).json().deposit).toMatchObject({ state: 'pending' });
    expect((await bb(o, 'GET', c)).json().clinic.bytes).toBe(4 * UNIT);
    // A reviewer lists it with the sealed header (in which the app says whose it is); it names no patient and no account. The bytes are the ones sent.
    const listed = (await bb('bogdan', 'GET', `${c}/deposits`)).json().deposits;
    expect(listed).toEqual([expect.objectContaining({ id: started.json().deposit.id, size: 4 * UNIT, state: 'pending', dropbox_version: 1, header: expect.stringMatching(/^[A-Za-z0-9_-]+$/), file_id: null })]);
    expect(Object.keys(listed[0])).not.toContain('sub');
    expect(Object.keys((await getAccountsStore().backbone.deposit(listed[0].id))!).filter(k => /user|grant|sub/.test(k))).toEqual([]);
    expect(await objects().get(depositKey(id, listed[0].id))).toEqual(sealed);
    const read = await bb('bogdan', 'GET', `${c}/deposits/${listed[0].id}/object`);
    expect([read.statusCode, read.headers['content-length']]).toEqual([200, String(4 * UNIT)]);
    expect(read.rawPayload.equals(sealed)).toBe(true);
    expect((await bb('bogdan', 'GET', `${c}/deposits/${listed[0].id}/object`, undefined, { range: 'bytes=10-19' })).statusCode).toBe(206);
    // No care file or record exists for it; the session sees state and size, nothing else, and lists only what it sent.
    expect((await bb(o, 'GET', `${c}/files`)).json().files).toEqual([]);
    const mine = (await pt('pat1', 'GET', `${d}/mine`)).json().deposits;
    expect(mine).toEqual([expect.objectContaining({ id: listed[0].id, size: 4 * UNIT, state: 'pending' })]);
    expect(JSON.stringify(mine)).not.toContain('header');
    expect((await pt('pat2', 'GET', `${d}/mine`)).json().deposits).toEqual([]);
    // A later session of the same clinic (the first lasts two hours, an upload a day) follows a deposit by its id and its secret, which only the browser
    // that started it was told: its state alone.
    const later = (await pt('pat2', 'GET', `/api/backbone/deposits/${listed[0].id}`)).json().deposit;
    expect(Object.keys(later).sort()).toEqual(['created_at', 'expires_at', 'id', 'size', 'state']);
    // A session of another clinic does not.
    const elsewhere = await clinic();
    current = id;
    expect((await app.inject({ method: 'GET', url: `/api/backbone/deposits/${listed[0].id}`, headers: { authorization: `Bearer ${await sessionOf('pat1', elsewhere.id)}`, 'x-deposit-secret': secrets[listed[0].id] } })).statusCode).toBe(404);
  });

  it('gives a patient’s session this and nothing else, and a clinic person’s session none of it', async () => {
    const { c, d, id, o } = await clinic();
    const made = await deposit('pat1', d, 1000);
    // A patient's session opens no route of the clinic's people.
    for (const [method, url] of [['GET', '/api/backbone/clinics'], ['GET', c], ['GET', `${c}/deposits`], ['GET', `${c}/deposits/${made.id}/object`], ['POST', `${c}/deposits/${made.id}/accept`], ['POST', `${c}/deposits/${made.id}/reject`], ['GET', `${c}/dropbox`], ['GET', `${c}/log`]] as const) {
      expect([method, url, (await pt('pat1', method, url, method === 'POST' ? {} : undefined)).statusCode]).toEqual([method, url, 401]);
    }
    // A person of the clinic's session opens none of the patient's.
    for (const url of [d, `${d}/mine`, `/api/backbone/deposits/${made.id}`]) expect((await bb(o, 'GET', url)).statusCode).toBe(401);
    expect((await bb(o, 'POST', `${d}/uploads`, { size: 10, header: b64(10), dropbox_version: 1 })).statusCode).toBe(401);
    // Nothing without a session, or with a made-up one.
    expect((await app.inject({ method: 'GET', url: d })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: d, headers: { authorization: `Bearer ${b64(32)}` } })).statusCode).toBe(401);
    // A clinic of another app, or one that does not exist, is the same 404 to a patient.
    expect((await pt('patOther', 'GET', d)).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `/api/backbone/deposits/clinics/${b64(16)}`, headers: { authorization: `Bearer ${await sessionOf('pat1', id)}` } })).statusCode).toBe(404);
    expect((await pt('patOther', 'POST', `${d}/uploads`, { size: 10, header: b64(10), dropbox_version: 1 })).statusCode).toBe(404);
    expect(id).toBeTruthy();
  });

  it('opens a drop-box session only for the clinic’s own app’s server, proving itself with its key, each proof once, and for that clinic alone', async () => {
    const { c, d, id } = await clinic();
    const path = '/api/backbone/deposits/sessions';
    const proof = assertionOf(keys.main.privateKey, appId, issuer, path);
    const first = await openSession(id, appId, keys.main, proof);
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual({ session: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/), expires_at: expect.any(String), clinic: { id } });
    // Kept only as its hash (the table's columns, which name no account and no patient, are held by core's backbone-in-place.test.ts).
    expect(await getAccountsStore().backbone.depositSession(first.json().session, new Date().toISOString())).toBeNull();
    expect(await getAccountsStore().backbone.depositSession(createHash('sha256').update(first.json().session).digest('base64url'), new Date().toISOString())).toMatchObject({ app_id: appId, clinic_id: id });
    // The same proof again, a proof for another route, another app's key, or the other app naming this clinic: refused.
    expect((await openSession(id, appId, keys.main, proof)).statusCode).toBe(401);
    expect((await openSession(id, appId, keys.main, assertionOf(keys.main.privateKey, appId, issuer, '/api/apps/events'))).statusCode).toBe(401);
    expect((await openSession(id, appId, keys.main, assertionOf(keys.other.privateKey, appId, issuer, path))).statusCode).toBe(401);
    expect((await openSession(id, otherAppId, keys.other)).statusCode).toBe(404);
    expect((await openSession(b64(16))).statusCode).toBe(404);
    // The way a patient's own sign-in opened one is gone: an access token in the body opens nothing.
    const token = await consent('dual', appId, ['openid', 'clinic']);
    expect((await app.inject({ method: 'POST', url: path, payload: { access_token: token } })).statusCode).toBe(401);
    // The session is the clinic's it was opened for, and none of the clinic's people's routes.
    const session = first.json().session as string;
    const as = (url: string) => app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${session}` } });
    expect((await as(d)).statusCode).toBe(200);
    expect((await as(`${c}/deposits`)).statusCode).toBe(401);
    expect((await as('/api/backbone/clinics')).statusCode).toBe(401);
    const other = await clinic();
    expect((await as(other.d)).statusCode).toBe(404);
    current = id;
  });

  it('lets only those who may review list, read and decide, and says who else is refused', async () => {
    const { c, d, o } = await clinic();
    const made = await deposit('pat1', d, 1000);
    // The front desk's role does not review (the owner and, by default, admins and doctors do); a stranger is not in the clinic.
    for (const [method, url] of [['GET', `${c}/deposits`], ['GET', `${c}/deposits/${made.id}/object`]] as const) expect((await bb('carol', method, url)).statusCode).toBe(403);
    expect((await bb('carol', 'POST', `${c}/deposits/${made.id}/accept`, { file: 'f', key_version: 1, record: b64(20) })).statusCode).toBe(403);
    expect((await bb('carol', 'POST', `${c}/deposits/${made.id}/reject`)).statusCode).toBe(403);
    expect((await bb('erin', 'GET', `${c}/deposits`)).statusCode).toBe(404);
    expect((await bb('erin', 'POST', `${c}/deposits/${made.id}/reject`)).statusCode).toBe(404);
    // The owner gives the front desk the role: it may, and its keys of the drop box are not sealed yet, so the owner moves the drop box on.
    const roles = await bb(o, 'PUT', `${c}/deposits/settings`, { roles: ['admin', 'doctor', 'desk'] });
    expect(roles.json().settings).toMatchObject({ roles: ['owner', 'admin', 'doctor', 'desk'] });
    expect((await bb('carol', 'GET', `${c}/deposits`)).statusCode).toBe(200);
    // A bad setting is refused with what is allowed.
    expect((await bb(o, 'PUT', `${c}/deposits/settings`, { roles: ['owner'] })).json().code).toBe('invalid');
    expect((await bb(o, 'PUT', `${c}/deposits/settings`, { confirm_mb: 0 })).json().code).toBe('invalid');
    expect((await bb('bogdan', 'PUT', `${c}/deposits/settings`, { confirm_mb: 5 })).statusCode).toBe(403);
  });

  it('accepts a deposit into a file as a small record, without reading or rewriting its bytes, and lets the file’s people read it through the deposit', async () => {
    const { c, id, d, ids, o } = await clinic();
    const made = await deposit('pat1', d, 2 * UNIT + 500);
    const manifest = randomBytes(300);
    const spies = (['get', 'stream', 'put'] as const).map(m => vi.spyOn(objects(), m));
    const before = await getAccountsStore().backbone.deposit(made.id);
    const accepted = await bb('bogdan', 'POST', `${c}/deposits/${made.id}/accept`, { file: 'pat-36', key_version: 1, record: manifest.toString('base64url') });
    expect(accepted.statusCode).toBe(200);
    expect(accepted.json()).toMatchObject({ deposit: { id: made.id, state: 'accepted', file_id: 'pat-36' }, record: { file_id: 'pat-36', size: 300 } });
    // The only object written is the small record; nothing was fetched or streamed, so a gigabyte file is as cheap as a small one.
    const [get, stream, put] = spies;
    expect(get).not.toHaveBeenCalled();
    expect(stream).not.toHaveBeenCalled();
    expect(put.mock.calls.map(x => x[0])).toEqual([recordKey(id, accepted.json().record.id)]);
    spies.forEach(s => s.mockRestore());
    expect(await objects().get(depositKey(id, made.id))).toEqual(made.bytes);
    expect(before!.state).toBe('pending');
    // The record is an ordinary one of the file: its sealed bytes are the reviewer's; the clinic is charged for the file's bytes once, and the record's.
    expect((await bb(o, 'GET', `${c}/records/${accepted.json().record.id}`)).rawPayload.equals(manifest)).toBe(true);
    expect((await bb(o, 'GET', c)).json().clinic.bytes).toBe(2 * UNIT + 500 + 300);
    // Read after: by whoever opens the file (a shared file: every member), the way a record is, with ranges.
    const read = await bb('carol', 'GET', `${c}/deposits/${made.id}/object`);
    expect([read.statusCode, read.rawPayload.equals(made.bytes)]).toEqual([200, true]);
    expect((await bb('carol', 'GET', `${c}/deposits/${made.id}/object`, undefined, { range: 'bytes=5-9' })).statusCode).toBe(206);
    // Decided once: a second accept, or a reject, is told so, and makes nothing.
    const second = await bb(o, 'POST', `${c}/deposits/${made.id}/accept`, { file: 'pat-37', key_version: 1, record: manifest.toString('base64url') });
    expect([second.statusCode, second.json().code, second.json().state]).toEqual([409, 'not_pending', 'accepted']);
    expect((await bb(o, 'POST', `${c}/deposits/${made.id}/reject`)).json().code).toBe('not_pending');
    const none = await bb(o, 'GET', `${c}/files/pat-37/records`);
    expect(none.statusCode === 404 || none.json().records.length === 0).toBe(true);
    // The log says who did what, never what was in it.
    const log = (await bb(o, 'GET', `${c}/log`)).json().log as Array<{ member_id: string; action: string; target_id: string | null; file_id: string | null }>;
    expect(log.find(e => e.action === 'deposit_accepted')).toMatchObject({ member_id: ids.bogdan, target_id: made.id, file_id: 'pat-36' });
    expect(log.find(e => e.action === 'deposit_made')?.member_id).toBe('patient');
    // Into a care file the reviewer does not write: refused, and the deposit still waits.
    const other = await deposit('pat2', d, 1000);
    const care = await bb(o, 'POST', `${c}/files`, { care_team: [ids[o]], keys: [{ member_id: ids[o], wrapped: b64(80) }], recovery_wrapped: b64(80) });
    expect(care.statusCode).toBe(200);
    const careFile = care.json().file.file_id as string;
    const refused = await bb('bogdan', 'POST', `${c}/deposits/${other.id}/accept`, { file: careFile, key_version: 1, record: manifest.toString('base64url') });
    expect([refused.statusCode, refused.json().code]).toEqual([403, 'ask']);
    expect((await getAccountsStore().backbone.deposit(other.id))!.state).toBe('pending');
    // The care file's own writer accepts into it; a member who does not open it cannot read the deposit's bytes after.
    expect((await bb(o, 'POST', `${c}/deposits/${other.id}/accept`, { file: careFile, key_version: 1, record: manifest.toString('base64url') })).statusCode).toBe(200);
    expect((await bb('bogdan', 'GET', `${c}/deposits/${other.id}/object`)).json().code).toBe('ask');
    expect((await bb(o, 'GET', `${c}/deposits/${other.id}/object`)).statusCode).toBe(200);
    // The care file deleted by the owner: the deposit filed into it goes with its bytes and its room, as its record does.
    const was = (await bb(o, 'GET', c)).json().clinic.bytes;
    expect((await bb(o, 'DELETE', `${c}/files/${careFile}`)).json()).toEqual({ ok: true, records: 1 });
    expect(await getAccountsStore().backbone.deposit(other.id)).toBeNull();
    expect(await objects().size(depositKey(id, other.id))).toBeNull();
    expect((await bb(o, 'GET', c)).json().clinic.bytes).toBe(was - 1000 - 300);
    // A deposit is not filed into it after: refused, and it waits for another file. Nor is one whose record was written just before the delete.
    const third = await deposit('pat3', d, 500);
    const late = await bb(o, 'POST', `${c}/deposits/${third.id}/accept`, { file: careFile, key_version: 1, record: manifest.toString('base64url') });
    expect([late.statusCode, late.json().code]).toEqual([404, 'deleted']);
    expect(await getAccountsStore().backbone.acceptDeposit(third.id, ids[o], careFile, 'a-record-made-before', new Date().toISOString())).toBe(false);
    expect((await getAccountsStore().backbone.deposit(third.id))!.state).toBe('pending');
  });

  it('files nothing when another decision took the deposit first: the record the accept made goes, and the room is as it was', async () => {
    const { c, id, d, o } = await clinic();
    const made = await deposit('pat1', d, 1000);
    const before = (await bb(o, 'GET', c)).json().clinic.bytes;
    const lost = vi.spyOn(getAccountsStore().backbone, 'acceptDeposit').mockResolvedValueOnce(false);
    const res = await bb('bogdan', 'POST', `${c}/deposits/${made.id}/accept`, { file: 'race-1', key_version: 1, record: b64(40) });
    lost.mockRestore();
    expect([res.statusCode, res.json().code]).toEqual([409, 'not_pending']);
    expect((await bb(o, 'GET', c)).json().clinic.bytes).toBe(before);
    expect(await getAccountsStore().backbone.records(id, 'race-1', null)).toEqual([]);
    expect(await objects().list(`backbone/${id}/`)).toEqual([]);
    expect((await getAccountsStore().backbone.deposit(made.id))!.state).toBe('pending');
    // And at the store, of an accept and a reject at the same moment only one has the deposit.
    const both = await Promise.all([getAccountsStore().backbone.acceptDeposit(made.id, 'x', 'race-1', 'r', new Date().toISOString()), getAccountsStore().backbone.closeDeposit(made.id, 'rejected', 'y', new Date().toISOString())]);
    expect([both[0], both[1] !== null].filter(Boolean)).toHaveLength(1);
  });

  it('does not accept a big file silently: its size is said back, above the clinic’s limit', async () => {
    const { c, d, o } = await clinic();
    expect((await bb(o, 'PUT', `${c}/deposits/settings`, { confirm_mb: 1 })).json().settings.confirm_mb).toBe(1);
    const size = 6 * UNIT;
    expect(size).toBeGreaterThan(MB);
    const big = await deposit('pat1', d, size);
    const record = randomBytes(100).toString('base64url');
    const asked = await bb('bogdan', 'POST', `${c}/deposits/${big.id}/accept`, { file: 'big-1', key_version: 1, record });
    expect([asked.statusCode, asked.json()]).toEqual([409, expect.objectContaining({ code: 'confirm_large', size, confirm_mb: 1 })]);
    expect((await bb('bogdan', 'POST', `${c}/deposits/${big.id}/accept`, { file: 'big-1', key_version: 1, record, confirm_size: size - 1 })).json().code).toBe('confirm_large');
    expect((await bb('bogdan', 'POST', `${c}/deposits/${big.id}/accept`, { file: 'big-1', key_version: 1, record, confirm_size: String(size) })).json().code).toBe('confirm_large');
    expect((await getAccountsStore().backbone.deposit(big.id))!.state).toBe('pending');
    expect((await bb('bogdan', 'POST', `${c}/deposits/${big.id}/accept`, { file: 'big-1', key_version: 1, record, confirm_size: size })).statusCode).toBe(200);
    // A small one needs no confirmation.
    const small = await deposit('pat2', d, 1000);
    expect((await bb('bogdan', 'POST', `${c}/deposits/${small.id}/accept`, { file: 'small-1', key_version: 1, record })).statusCode).toBe(200);
  });

  it('rejects a deposit: its bytes go, the room is given back, and the patient is told its state', async () => {
    const { c, id, d, o } = await clinic();
    const made = await deposit('pat1', d, 3 * UNIT);
    expect((await bb(o, 'GET', c)).json().clinic.bytes).toBe(3 * UNIT);
    const rejected = await bb(o, 'POST', `${c}/deposits/${made.id}/reject`);
    expect(rejected.json().deposit).toEqual({ id: made.id, state: 'rejected' });
    expect(await objects().get(depositKey(id, made.id))).toBeNull();
    expect((await bb(o, 'GET', c)).json().clinic.bytes).toBe(0);
    expect((await pt('pat1', 'GET', `${d}/mine`)).json().deposits[0]).toMatchObject({ id: made.id, state: 'rejected' });
    expect((await bb(o, 'POST', `${c}/deposits/${made.id}/reject`)).json().code).toBe('not_pending');
    expect((await bb(o, 'GET', `${c}/deposits/${made.id}/object`)).statusCode).toBe(404);
    // The header goes with the bytes.
    expect((await getAccountsStore().backbone.deposit(made.id))!.header).toBe('');
    // Two decisions at the same moment: one has it.
    const two = await deposit('pat1', d, 1000);
    const both = await Promise.all([bb(o, 'POST', `${c}/deposits/${two.id}/reject`), bb('bogdan', 'POST', `${c}/deposits/${two.id}/accept`, { file: 'x-1', key_version: 1, record: b64(40) })]);
    expect(both.map(r => r.statusCode).sort()).toEqual([200, 409]);
    expect((await bb(o, 'GET', c)).json().clinic.bytes).toBeLessThan(2000);
  });

  it('bounds what one session and one clinic have waiting, and keeps room for uploads on their way', async () => {
    const { c, d, id, o } = await clinic();
    // Three files at most for one session (the test's limit), and 3 MB of bytes.
    for (let i = 0; i < 3; i++) await deposit('pat3', d, 1000);
    const fourth = await start('pat3', d, 1000);
    expect([fourth.statusCode, fourth.json().code]).toEqual([413, 'deposit_full']);
    const big = await start('pat4', d, 3_000_001);
    expect([big.statusCode, big.json().code]).toEqual([413, 'deposit_full']);
    // Nothing of a refused start is kept, nor its room: what is pending is only what the three waiting files hold, which are stored.
    expect(await getAccountsStore().backbone.pendingBytes(id)).toBe(0);
    // The clinic's own bound on what waits: 5 MB in all.
    const a = await deposit('pat4', d, 2_500_000 - (2_500_000 % UNIT));
    const b = await deposit('pat5', d, 2_300_000 - (2_300_000 % UNIT));
    expect(a.id && b.id).toBeTruthy();
    const over = await start('pat6', d, 600_000);
    expect([over.statusCode, over.json().code]).toEqual([413, 'deposit_full']);
    // The clinic's room itself: an upload on its way keeps it.
    expect(typeof (await start('pat6', d, 1000)).statusCode).toBe('number');
  });

  it('refuses a start for a drop box that is not set up, is changing its key, or is sealed to another version', async () => {
    const made = (await bb('erin', 'POST', '/api/backbone/clinics', { name: 'Fara cutie', public_key: b64(32), wrapped: b64(80), recovery_key: b64(32), recovery_wrapped: b64(80) })).json();
    const d = `/api/backbone/deposits/clinics/${made.clinic.id}`;
    expect((await pt('pat1', 'GET', d)).json().dropbox).toBeNull();
    expect((await start('pat1', d, 1000)).json().code).toBe('no_dropbox');
    const c = `/api/backbone/clinics/${made.clinic.id}`;
    expect((await bb('erin', 'POST', `${c}/dropbox`, { version: 2, public_key: b64(32), wrapped: [{ member_id: made.member.id, wrapped: b64(80) }] })).json().code).toBe('stale');
    expect((await bb('erin', 'POST', `${c}/dropbox`, { version: 1, public_key: b64(32), wrapped: [] })).json().code).toBe('members');
    expect((await bb('erin', 'POST', `${c}/dropbox`, { version: 1, public_key: 'short', wrapped: [] })).json().code).toBe('invalid');
    expect((await bb('erin', 'POST', `${c}/dropbox`, { version: 1, public_key: b64(32), wrapped: [{ member_id: made.member.id, wrapped: b64(80) }] })).statusCode).toBe(200);
    const wrong = await start('pat1', d, 1000, 7);
    expect([wrong.statusCode, wrong.json().code, wrong.json().version]).toEqual([409, 'dropbox_version', 1]);
    expect((await pt('pat1', 'POST', `${d}/uploads`, { size: 0, header: b64(10), dropbox_version: 1 })).json().code).toBe('invalid');
    expect((await pt('pat1', 'POST', `${d}/uploads`, { size: 10, header: 'a'.repeat(1201), dropbox_version: 1 })).json().code).toBe('invalid');
    expect((await pt('pat1', 'POST', `${d}/uploads`, { size: 3 * 1024 ** 3, header: b64(10), dropbox_version: 1 })).json().code).toBe('invalid');
  });

  it('moves the drop box on when a reviewer leaves, and sends no new deposit to the old key', async () => {
    const { c, d, ids, o } = await clinic();
    const waiting = await deposit('pat1', d, 1000);
    expect((await bb('bogdan', 'GET', `${c}/dropbox`)).json().dropbox).toMatchObject({ version: 1, may_review: true, keys: [{ version: 1, wrapped: expect.any(String) }] });
    expect((await bb('carol', 'GET', `${c}/dropbox`)).json().dropbox).toMatchObject({ may_review: false, keys: [] });
    expect((await bb(o, 'DELETE', `${c}/members/${ids.bogdan}`)).json().rotate).toBe(true);
    // He is no member now; his keys of the drop box went, and it takes no new deposit until a new version is made without him.
    expect((await bb('bogdan', 'GET', `${c}/deposits`)).statusCode).toBe(404);
    expect((await bb('bogdan', 'POST', `${c}/deposits/${waiting.id}/reject`)).statusCode).toBe(404);
    expect(await getAccountsStore().backbone.dropboxKeysOf(c.split('/').pop()!, ids.bogdan)).toEqual([]);
    expect((await pt('pat2', 'GET', d)).json().dropbox).toMatchObject({ version: 1, stale: true });
    expect((await start('pat2', d, 1000)).json().code).toBe('dropbox_stale');
    // The owner makes version 2 for those who may review now; the file that waited is still hers to review.
    expect((await bb(o, 'POST', `${c}/dropbox`, { version: 2, public_key: b64(32), wrapped: [{ member_id: ids[o], wrapped: b64(80) }, { member_id: ids.bogdan, wrapped: b64(80) }] })).json().code).toBe('members');
    expect((await bb(o, 'POST', `${c}/dropbox`, { version: 2, public_key: b64(32), wrapped: [{ member_id: ids[o], wrapped: b64(80) }] })).statusCode).toBe(200);
    expect((await start('pat2', d, 1000, 1)).json().code).toBe('dropbox_version');
    expect((await start('pat2', d, 1000, 2)).statusCode).toBe(200);
    expect((await bb(o, 'GET', `${c}/dropbox`)).json().dropbox.keys.map((k: { version: number }) => k.version)).toEqual([1, 2]);
    expect((await bb(o, 'POST', `${c}/deposits/${waiting.id}/reject`)).statusCode).toBe(200);
    // A role taken off does the same: its people's keys go and the drop box waits.
    const second = await clinic('erin');
    expect((await bb('erin', 'PUT', `${second.c}/deposits/settings`, { roles: ['admin'] })).json().settings).toMatchObject({ roles: ['owner', 'admin'], dropbox_stale: true });
    expect((await start('pat3', second.d, 1000)).json().code).toBe('dropbox_stale');
    expect((await bb('bogdan', 'GET', `${second.c}/deposits`)).statusCode).toBe(403);
  });

  it('removes what nobody reviewed in its days, and an upload not finished in its day, each with its room, and tells the patient', async () => {
    const { c, id, d, o } = await clinic();
    const waiting = await deposit('pat1', d, 2 * UNIT);
    const unfinished = (await start('pat2', d, 4 * UNIT)).json();
    await piece(unfinished.upload, `bytes 0-${UNIT - 1}/${4 * UNIT}`, randomBytes(UNIT));
    expect(await getAccountsStore().backbone.pendingBytes(id)).toBe(4 * UNIT);
    // A day on: the unfinished upload goes; the waiting deposit stays.
    expect(await sweepDeposits(new Date(Date.now() + 25 * 3_600_000))).toBeGreaterThanOrEqual(1);
    expect(await getAccountsStore().backbone.pendingBytes(id)).toBe(0);
    expect((await pt('pat2', 'GET', `/api/backbone/deposits/${unfinished.deposit.id}`)).statusCode).toBe(404);
    expect((await piece(unfinished.upload, `bytes */${4 * UNIT}`)).statusCode).toBe(404);
    expect((await getAccountsStore().backbone.deposit(waiting.id))!.state).toBe('pending');
    // Past its days: the file goes, the clinic is not charged for it, the patient sees it expired.
    expect(await sweepDeposits(new Date(Date.now() + 31 * 86_400_000))).toBeGreaterThanOrEqual(1);
    expect(await objects().get(depositKey(id, waiting.id))).toBeNull();
    expect((await bb(o, 'GET', c)).json().clinic.bytes).toBe(0);
    expect((await pt('pat1', 'GET', `${d}/mine`)).json().deposits[0]).toMatchObject({ id: waiting.id, state: 'expired' });
    const log = (await bb(o, 'GET', `${c}/log`)).json().log.map((e: { action: string; member_id: string }) => [e.action, e.member_id]);
    expect(log).toContainEqual(['deposit_expired', 'system']);
    expect(log.map((e: string[]) => e[0])).toContain('deposit_upload_expired');
    // The sweep is idempotent: nothing is left to do.
    expect(await sweepDeposits(new Date(Date.now() + 40 * 86_400_000))).toBe(0);
  });

  it('tells no account anything: no line in a patient’s log under Account or in the app’s feed, and the clinic’s log says only “patient”', async () => {
    for (const kind of ['deposit_made', 'deposit_accepted', 'deposit_rejected', 'deposit_expired']) {
      expect(APP_LOG_KINDS as readonly string[]).not.toContain(kind);
      expect(APP_FEED_KINDS as readonly string[]).not.toContain(kind);
    }
    const { c, d, o } = await clinic();
    const accepted = await deposit('pat8', d, 1000);
    await bb('bogdan', 'POST', `${c}/deposits/${accepted.id}/accept`, { file: 'log-1', key_version: 1, record: b64(40) });
    const cancelled = (await start('pat8', d, 1000)).json();
    expect((await pt('pat8', 'DELETE', `/api/backbone/deposits/${cancelled.deposit.id}`)).statusCode).toBe(200);
    const feed = await getAccountsStore().apps.feed(appId, APP_FEED_KINDS, null, '2000-01-01T00:00:00.000Z', '9999-01-01T00:00:00.000Z', 500);
    expect(feed.filter(e => e.kind.startsWith('deposit_'))).toEqual([]);
    const log = (await bb(o, 'GET', `${c}/log`)).json().log as Array<{ action: string; member_id: string }>;
    const byPatient = log.filter(e => ['deposit_made', 'deposit_upload_cancelled'].includes(e.action));
    expect(byPatient.map(e => e.action).sort()).toEqual(['deposit_made', 'deposit_upload_cancelled']);
    for (const e of byPatient) expect(e.member_id).toBe('patient');
  });

  it('takes no more pieces once the app is closed, and the upload goes with its room; what waits stays the clinic’s', async () => {
    // An app of its own, closed at the end: the others go on.
    const third = appKeys();
    const made = (await app.inject({ method: 'POST', url: '/api/clinic-apps', headers: { cookie: cookies.dev }, payload: { name: 'Trei', redirect_uris: [BACK], sign_key: third.x, box_key: b64(32) } })).json();
    await app.inject({ method: 'POST', url: `/api/admin/clinic-apps/${made.app.id}/decision`, headers: { cookie: cookies.desk }, payload: { decision: 'open' } });
    sessions.trei = await staffSession('erin', made.app.id);
    signers[made.app.id] = third.privateKey;
    const clinicMade = (await bb('trei', 'POST', '/api/backbone/clinics', { name: 'Trei', public_key: b64(32), wrapped: b64(80), recovery_key: b64(32), recovery_wrapped: b64(80) })).json();
    const id = clinicMade.clinic.id as string;
    expect((await bb('trei', 'POST', `/api/backbone/clinics/${id}/dropbox`, { version: 1, public_key: b64(32), wrapped: [{ member_id: clinicMade.member.id, wrapped: b64(80) }] })).statusCode).toBe(200);
    const session = (await openSession(id, made.app.id, third)).json().session as string;
    const as = (method: 'GET' | 'POST', url: string, payload?: Record<string, unknown>) => app.inject({ method, url, headers: { authorization: `Bearer ${session}` }, ...(payload ? { payload } : {}) });
    const d = `/api/backbone/deposits/clinics/${id}`;
    const first = (await as('POST', `${d}/uploads`, { size: 1000, header: b64(220), dropbox_version: 1 })).json();
    expect((await piece(first.upload, 'bytes 0-999/1000', randomBytes(1000))).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: `/api/backbone/deposits/${first.deposit.id}/finish`, headers: { authorization: `Bearer ${session}`, 'x-deposit-secret': first.secret } })).statusCode).toBe(200);
    const going = (await as('POST', `${d}/uploads`, { size: 2 * UNIT, header: b64(220), dropbox_version: 1 })).json();
    expect(await getAccountsStore().backbone.pendingBytes(id)).toBe(2 * UNIT);
    const admin = (await getAccountsStore().users.findByEmail('desk-dep@example.com'))!.id;
    expect(await getAccountsStore().apps.close(made.app.id, 'closed for this test', admin, new Date().toISOString())).toBe(true);
    expect((await as('GET', d)).statusCode).toBe(401);
    expect((await openSession(id, made.app.id, third)).statusCode).toBe(401);
    expect((await piece(going.upload, `bytes 0-${UNIT - 1}/${2 * UNIT}`, randomBytes(UNIT))).statusCode).toBe(404);
    expect(await getAccountsStore().backbone.deposit(going.deposit.id)).toBeNull();
    expect(await getAccountsStore().backbone.pendingBytes(id)).toBe(0);
    expect((await getAccountsStore().backbone.deposit(first.deposit.id))!.state).toBe('pending');
  });

  it('sends a start again with its key and gets the same deposit, not a second', async () => {
    const { d, o } = await clinic();
    const key = { 'idempotency-key': b64(12) };
    const body = { size: 1000, header: b64(220), dropbox_version: 1 };
    // A session of the other app: this clinic is not its app's.
    expect((await pt('patOther', 'POST', `${d}/uploads`, body, key)).statusCode).toBe(404);
    const first = await pt('pat1', 'POST', `${d}/uploads`, body, key);
    const again = await pt('pat1', 'POST', `${d}/uploads`, body, key);
    expect([first.statusCode, again.statusCode, again.headers['idempotent-replayed']]).toEqual([200, 200, 'true']);
    expect(again.json().deposit.id).toBe(first.json().deposit.id);
    // The first token stops working (a token is kept only as its hash); the new one takes the pieces.
    expect((await piece(first.json().upload, 'bytes 0-999/1000', Buffer.alloc(1000))).statusCode).toBe(404);
    expect((await piece(again.json().upload, 'bytes 0-999/1000', Buffer.alloc(1000))).statusCode).toBe(200);
    // So does the secret: the answer sent again carries a new one, and the lost answer's opens nothing.
    const id = first.json().deposit.id as string;
    expect(again.json().secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(again.json().secret).not.toBe(first.json().secret);
    expect((await pt('pat1', 'GET', `/api/backbone/deposits/${id}`, undefined, { 'x-deposit-secret': first.json().secret })).statusCode).toBe(404);
    expect((await pt('pat1', 'POST', `/api/backbone/deposits/${id}/finish`, undefined, { 'x-deposit-secret': again.json().secret })).json().deposit.state).toBe('pending');
    expect((await pt('pat1', 'POST', `${d}/uploads`, { ...body, size: 1001 }, key)).json().code).toBe('idempotency_mismatch');
  });

  it('follows a deposit by its own secret, not by any session of its clinic: without it, or with another, it is not there', async () => {
    const { d } = await clinic();
    const started = await start('pat1', d, UNIT);
    const { deposit: dep, upload, secret } = started.json() as { deposit: { id: string }; upload: { url: string; headers: Record<string, string> }; secret: string };
    // Told once, kept only as its hash.
    expect(secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const row = (await getAccountsStore().backbone.deposit(dep.id))!;
    expect(row.secret_hash).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(row.secret_hash).not.toBe(secret);
    const path = `/api/backbone/deposits/${dep.id}`;
    const other = secrets[(await start('pat2', d, 1000)).json().deposit.id];
    // The session that started it, and another of the same clinic, each without the secret, with another deposit's, or with a wrong one: 404, as for no deposit.
    for (const who of ['pat1', 'pat2']) {
      for (const given of ['', other, b64(32)]) {
        for (const [method, url] of [['GET', path], ['POST', `${path}/finish`], ['DELETE', path]] as const) {
          const r = await pt(who, method, url, undefined, { 'x-deposit-secret': given });
          expect([r.statusCode, r.json().code], `${who} ${method} ${url} ${given ? 'another secret' : 'no secret'}`).toEqual([404, 'not_found']);
        }
      }
    }
    expect((await getAccountsStore().backbone.deposit(dep.id))!.state).toBe('uploading');
    // With it, a later session of the same clinic follows, finishes and reads it.
    expect((await piece(upload, `bytes 0-${UNIT - 1}/${UNIT}`, randomBytes(UNIT))).statusCode).toBe(200);
    expect((await pt('pat2', 'GET', path, undefined, { 'x-deposit-secret': secret })).json().deposit).toMatchObject({ id: dep.id, state: 'uploading', received: UNIT });
    expect((await pt('pat2', 'POST', `${path}/finish`, undefined, { 'x-deposit-secret': secret })).json().deposit.state).toBe('pending');
    // Its secret opens it to no session of another clinic.
    const elsewhere = await clinic();
    expect((await app.inject({ method: 'GET', url: path, headers: { authorization: `Bearer ${await sessionOf('pat1', elsewhere.id)}`, 'x-deposit-secret': secret } })).statusCode).toBe(404);
    // A browser may send the header from any origin.
    expect((await app.inject({ method: 'OPTIONS', url: path, headers: { origin: ORIGIN, 'access-control-request-method': 'GET', 'access-control-request-headers': 'authorization, x-deposit-secret' } })).headers['access-control-allow-headers']).toMatch(/X-Deposit-Secret/);
  });

  it('follows a deposit started before deposits had secrets by its clinic’s sessions, as before, until it goes', async () => {
    const { id } = await clinic();
    const now = new Date();
    const old = { id: `deposit-before-${b64(9)}`, clinic_id: id, opened_by: 'a-session-from-before', size: 1000, state: 'uploading' as const, dropbox_version: 1, header: b64(220), session: null, token_hash: null, file_id: null, record_id: null, decided_by: null, decided_at: null, created_at: now.toISOString(), expires_at: new Date(now.getTime() + 3_600_000).toISOString(), secret_hash: null };
    expect(await getAccountsStore().backbone.startDeposit(old, { maxBytes: 50_000_000, sessionBytes: 3_000_000, sessionCount: 3, clinicBytes: 5_000_000, sessionUploading: 2, uploadingBytes: 1_000_000 })).toBe('ok');
    current = id;
    expect((await pt('pat9', 'GET', `/api/backbone/deposits/${old.id}`)).json().deposit).toMatchObject({ id: old.id, state: 'uploading' });
    expect((await pt('pat9', 'DELETE', `/api/backbone/deposits/${old.id}`)).statusCode).toBe(200);
  });

  it('keeps a drop-box key only with the app’s certificate of it, and gives the certificate with the key to the patient’s side', async () => {
    const { c, id, d, ids, o } = await clinic();
    const key = b64(32);
    const body = (certificate?: string) => ({ version: 2, public_key: key, wrapped: [ids[o], ids.bogdan].map(m => ({ member_id: m, wrapped: b64(80) })), ...(certificate !== undefined ? { certificate } : {}) });
    const refused = async (certificate?: string) => {
      const payload = body(certificate);
      // Sent with no certificate at all: the helper would add a good one, so this one goes as it is.
      const r = certificate === undefined
        ? await app.inject({ method: 'POST', url: `${c}/dropbox`, headers: { ...auth(sessions[o], 'POST', `${c}/dropbox`), origin: ORIGIN }, payload: (await sealedBody('POST', `${c}/dropbox`, payload)) as Record<string, unknown> })
        : await bb(o, 'POST', `${c}/dropbox`, payload);
      return [r.statusCode, r.json().code];
    };
    // None; not base64url of 64 bytes; signed by another app's key; for another version, another clinic, another key, or as another app.
    expect(await refused()).toEqual([400, 'certificate']);
    expect(await refused('not-a-signature')).toEqual([400, 'certificate']);
    expect(await refused(dropboxCertificateOf(keys.other.privateKey, appId, id, 2, key))).toEqual([400, 'certificate']);
    expect(await refused(dropboxCertificateOf(keys.main.privateKey, appId, id, 3, key))).toEqual([400, 'certificate']);
    expect(await refused(dropboxCertificateOf(keys.main.privateKey, appId, 'clinic-of-someone-else', 2, key))).toEqual([400, 'certificate']);
    expect(await refused(dropboxCertificateOf(keys.main.privateKey, appId, id, 2, b64(32)))).toEqual([400, 'certificate']);
    expect(await refused(dropboxCertificateOf(keys.main.privateKey, otherAppId, id, 2, key))).toEqual([400, 'certificate']);
    // Nothing was kept: the drop box is still at version 1.
    expect((await bb(o, 'GET', `${c}/dropbox`)).json().dropbox).toMatchObject({ version: 1, needs_certificate: false });
    const good = dropboxCertificateOf(keys.main.privateKey, appId, id, 2, key);
    expect((await bb(o, 'POST', `${c}/dropbox`, body(good))).json()).toEqual({ ok: true, version: 2 });
    expect((await bb('bogdan', 'GET', `${c}/dropbox`)).json().dropbox).toMatchObject({ version: 2, public_key: key, certificate: good, needs_certificate: false });
    expect((await pt('pat1', 'GET', d)).json().dropbox).toEqual({ version: 2, public_key: key, stale: false, certificate: good });
  });

  it('says a drop box whose key was made before certificates needs a new version, and gives its key with no certificate', async () => {
    const { c, id, d, ids, o } = await clinic();
    const key = b64(32);
    // A version as one made before this change was kept: no certificate.
    expect(await getAccountsStore().backbone.setDropbox(id, 2, key, null, await Promise.all([ids[o], ids.bogdan].sort().map(async m => ({ member_id: m, public_key: (await getAccountsStore().backbone.members(id)).find(x => x.id === m)!.public_key, wrapped: b64(80) }))), ids[o], new Date().toISOString())).toBe('ok');
    expect((await bb(o, 'GET', `${c}/dropbox`)).json().dropbox).toMatchObject({ version: 2, certificate: null, needs_certificate: true });
    expect((await pt('pat1', 'GET', d)).json().dropbox).toMatchObject({ version: 2, public_key: key, certificate: null });
    // The next version, with the app's certificate, ends it.
    expect((await bb(o, 'POST', `${c}/dropbox`, { version: 3, public_key: b64(32), wrapped: [ids[o], ids.bogdan].map(m => ({ member_id: m, wrapped: b64(80) })) })).statusCode).toBe(200);
    expect((await bb(o, 'GET', `${c}/dropbox`)).json().dropbox.needs_certificate).toBe(false);
  });

  it('removes a clinic’s deposits with the clinic, accepted or waiting', async () => {
    // A clinic whose owner leaves with nobody else in it goes, with every deposit's bytes, accepted or waiting.
    await createTestUser('solo-dep@example.com');
    cookies.solo = await loginAs(app, 'solo-dep@example.com');
    sessions.solo = await staffSession('solo', appId);
    const made = (await bb('solo', 'POST', '/api/backbone/clinics', { name: 'Singur', public_key: b64(32), wrapped: b64(80), recovery_key: b64(32), recovery_wrapped: b64(80) })).json();
    const sc = `/api/backbone/clinics/${made.clinic.id}`;
    expect((await bb('solo', 'POST', `${sc}/dropbox`, { version: 1, public_key: b64(32), wrapped: [{ member_id: made.member.id, wrapped: b64(80) }] })).statusCode).toBe(200);
    const sd = `/api/backbone/deposits/clinics/${made.clinic.id}`;
    const kept = await deposit('pat4', sd, 1000);
    const left = await deposit('pat4', sd, 2 * UNIT);
    expect((await bb('solo', 'POST', `${sc}/deposits/${kept.id}/accept`, { file: 'solo-1', key_version: 1, record: b64(40) })).statusCode).toBe(200);
    const solo = await getAccountsStore().users.findByEmail('solo-dep@example.com');
    await deleteAccount(solo!.id);
    expect(await objects().get(depositKey(made.clinic.id, kept.id))).toBeNull();
    expect(await objects().get(depositKey(made.clinic.id, left.id))).toBeNull();
    expect(await getAccountsStore().backbone.depositsIn(made.clinic.id)).toEqual([]);
  });

  /** Another patient: their session is opened when it is first used. */
  const fresh = async (name: string) => name;

  it('keeps uploads that are never filled from holding a clinic’s allowance or its room: two open for a session, and no more on their way than the drop box’s bound (S-158)', async () => {
    const { id, d } = await clinic();
    const greedy = [await fresh('hold1'), await fresh('hold2'), await fresh('hold3'), await fresh('hold4')];
    // Each starts two uploads of a megabyte and sends nothing; a third of one patient is refused, whatever room is left.
    const held: string[] = [];
    for (const who of greedy.slice(0, 2)) for (let n = 0; n < 2; n++) { const r = await start(who, d, 1_000_000); expect(r.statusCode, who).toBe(200); held.push(r.json().deposit.id); }
    const third = await start(greedy[0], d, 1000);
    expect([third.statusCode, third.json().code]).toEqual([409, 'uploads_open']);
    // Those on their way count a quarter of the clinic's 5 MB bound towards what waits, so another patient still sends while four megabytes are declared and none held.
    const real = await fresh('real1');
    const made = await deposit(real, d, 1_000_000 - (1_000_000 % UNIT));
    expect((await getAccountsStore().backbone.deposit(made.id))!.state).toBe('pending');
    // But no more than the drop box's bound is on its way at once: the sixth megabyte is refused, so empty uploads never reach the clinic's own room.
    expect((await start(greedy[2], d, 1_000_000)).statusCode).toBe(200);
    const over = await start(greedy[3], d, 1_000_000);
    expect([over.statusCode, over.json().code]).toEqual([413, 'deposit_full']);
    expect(await getAccountsStore().backbone.hasRoom(id, 30_000_000, 50_000_000)).toBe(true);
    // One given up makes room again.
    expect((await pt(greedy[0], 'DELETE', `/api/backbone/deposits/${held[0]}`)).statusCode).toBe(200);
    expect((await start(greedy[3], d, 1_000_000)).statusCode).toBe(200);
  });

  it('gives back the room of an upload that received nothing after a short time, while one with bytes keeps its day and goes on past that time', async () => {
    const { id, d } = await clinic();
    const who = await fresh('slow1');
    const empty = (await start(who, d, 2 * UNIT)).json();
    const slow = (await start(who, d, 2 * UNIT)).json();
    expect((await piece(slow.upload, `bytes 0-${UNIT - 1}/${2 * UNIT}`, randomBytes(UNIT))).statusCode).toBe(308);
    expect((await start(who, d, 1000)).json().code).toBe('uploads_open');
    expect(await getAccountsStore().backbone.pendingBytes(id)).toBe(4 * UNIT);
    // An hour and a half on (the patient's session lasts two): the empty one has gone with its room; the other is still there, and is finished by its patient.
    const later = new Date(Date.now() + 90 * 60_000);
    expect(await sweepDeposits(later)).toBeGreaterThanOrEqual(1);
    expect(await getAccountsStore().backbone.deposit(empty.deposit.id)).toBeNull();
    expect((await getAccountsStore().backbone.deposit(slow.deposit.id))!.state).toBe('uploading');
    expect(await getAccountsStore().backbone.pendingBytes(id)).toBe(2 * UNIT);
    expect((await start(who, d, 1000)).statusCode).toBe(200);
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(later);
      expect((await piece(slow.upload, `bytes ${UNIT}-${2 * UNIT - 1}/${2 * UNIT}`, randomBytes(UNIT))).statusCode).toBe(200);
      expect((await pt(who, 'POST', `/api/backbone/deposits/${slow.deposit.id}/finish`)).json().deposit.state).toBe('pending');
    } finally { vi.useRealTimers(); }
    // The same with no sweep in between: its pieces are taken after the short time because it has bytes.
    const quick = await fresh('slow4');
    const unswept = (await start(quick, d, 2 * UNIT)).json();
    await piece(unswept.upload, `bytes 0-${UNIT - 1}/${2 * UNIT}`, randomBytes(UNIT));
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(later);
      expect((await piece(unswept.upload, `bytes ${UNIT}-${2 * UNIT - 1}/${2 * UNIT}`, randomBytes(UNIT))).statusCode).toBe(200);
    } finally { vi.useRealTimers(); }
    // One that never sent a byte lives an hour; one with bytes is removed at the end of its day.
    const none = (await start(await fresh('slow2'), d, UNIT)).json();
    expect(none.deposit.expires_at < new Date(Date.now() + 61 * 60_000).toISOString()).toBe(true);
    const day = (await start(await fresh('slow3'), d, 2 * UNIT)).json();
    await piece(day.upload, `bytes 0-${UNIT - 1}/${2 * UNIT}`, randomBytes(UNIT));
    await sweepDeposits(later);
    expect((await getAccountsStore().backbone.deposit(day.deposit.id))!.state).toBe('uploading');
    expect(await sweepDeposits(new Date(Date.now() + 25 * 3_600_000))).toBeGreaterThanOrEqual(1);
    expect(await getAccountsStore().backbone.deposit(day.deposit.id)).toBeNull();
  });

  it('files an accepted deposit without its sealed header, and shows a member who may not open the care file neither what it said nor where it went', async () => {
    const { c, d, ids, o } = await clinic();
    const made = await deposit('pat1', d, 1000);
    const care = (await bb(o, 'POST', `${c}/files`, { care_team: [ids[o]], keys: [{ member_id: ids[o], wrapped: b64(80) }], recovery_wrapped: b64(80) })).json().file.file_id as string;
    expect((await bb(o, 'POST', `${c}/deposits/${made.id}/accept`, { file: care, key_version: 1, record: b64(40) })).statusCode).toBe(200);
    expect((await getAccountsStore().backbone.deposit(made.id))!.header).toBe('');
    const mine = (await bb(o, 'GET', `${c}/deposits?state=accepted`)).json().deposits[0];
    expect(mine).toMatchObject({ id: made.id, header: '', file_id: care });
    const theirs = (await bb('bogdan', 'GET', `${c}/deposits?state=accepted`)).json().deposits[0];
    expect(theirs).toMatchObject({ id: made.id, state: 'accepted', header: '', file_id: null, record_id: null });
  });

  it('keeps a member who became a reviewer later from deciding or reading a deposit sealed for those who held a key, and says the drop box needs a key for them', async () => {
    const { c, d, ids, o } = await clinic();
    const waiting = await deposit('pat1', d, 1000);
    // The front desk is given the right to review: it holds no key of the drop box, which waits for a new version made for it.
    expect((await bb(o, 'PUT', `${c}/deposits/settings`, { roles: ['admin', 'doctor', 'desk'] })).json().settings).toMatchObject({ dropbox_stale: true });
    expect((await bb('carol', 'GET', `${c}/dropbox`)).json().dropbox).toMatchObject({ may_review: true, needs_key: true, keys: [] });
    expect((await bb('bogdan', 'GET', `${c}/dropbox`)).json().dropbox.needs_key).toBe(false);
    expect((await start('pat2', d, 1000)).json().code).toBe('dropbox_stale');
    for (const [method, url, body] of [['GET', `${c}/deposits/${waiting.id}/object`, undefined], ['POST', `${c}/deposits/${waiting.id}/reject`, undefined], ['POST', `${c}/deposits/${waiting.id}/accept`, { file: 'k-1', key_version: 1, record: b64(40) }]] as const) {
      const r = await bb('carol', method, url, body);
      expect([r.statusCode, r.json().code], url).toEqual([409, 'no_key']);
    }
    expect((await getAccountsStore().backbone.deposit(waiting.id))!.state).toBe('pending');
    // Once a version is made for all who review, the drop box takes deposits again; an invitation to a reviewing role leaves it waiting again.
    expect((await bb(o, 'POST', `${c}/dropbox`, { version: 2, public_key: b64(32), wrapped: [ids[o], ids.bogdan, ids.carol].map(m => ({ member_id: m, wrapped: b64(80) })) })).statusCode).toBe(200);
    expect((await bb(o, 'GET', `${c}/dropbox`)).json().dropbox.stale).toBe(false);
    const { code } = (await bb(o, 'POST', `${c}/invites`, { role: 'doctor' })).json();
    expect((await bb('ana', 'POST', '/api/backbone/invites/accept', { code, public_key: b64(32) })).statusCode).toBe(200);
    expect((await bb(o, 'GET', `${c}/dropbox`)).json().dropbox.stale).toBe(true);
  });

  it('leaves the drop box at its version when setting up a new one stops half-way, and takes the next attempt', async () => {
    const { c, id, d, ids, o } = await clinic();
    const before = await getAccountsStore().backbone.dropboxKey(id);
    const members = [ids[o], ids.bogdan];
    const keyNow = new Map((await getAccountsStore().backbone.members(id)).map(m => [m.id, m.public_key]));
    const half = members.map((m, n) => ({ member_id: m, public_key: keyNow.get(m)!, wrapped: n === 1 ? (null as unknown as string) : b64(80) })).sort((a, b) => a.member_id.localeCompare(b.member_id));
    await expect(getAccountsStore().backbone.setDropbox(id, 2, b64(32), b64(64), half, ids[o], new Date().toISOString())).rejects.toThrow();
    // Nothing of version 2 is seen: the key patients seal to is still version 1, and the clinic is not left waiting.
    expect(await getAccountsStore().backbone.dropboxKey(id)).toEqual(before);
    expect((await pt('pat1', 'GET', d)).json().dropbox).toMatchObject({ version: 1, public_key: before!.public_key, stale: false });
    const key = b64(32);
    expect((await bb(o, 'POST', `${c}/dropbox`, { version: 2, public_key: key, wrapped: members.map(m => ({ member_id: m, wrapped: b64(80) })) })).statusCode).toBe(200);
    expect(await getAccountsStore().backbone.dropboxKey(id)).toEqual({ version: 2, public_key: key, certificate: await certify(id, 2, key) });
  });

  it('keeps a finish whose bytes could not be put in place a deposit still uploading, and never one waiting with its bytes not whole', async () => {
    const { id, d, o } = await clinic();
    const who = await fresh('fin1');
    const started = (await start(who, d, UNIT)).json();
    expect((await piece(started.upload, `bytes 0-${UNIT - 1}/${UNIT}`, randomBytes(UNIT))).statusCode).toBe(200);
    const spy = vi.spyOn(objects().resumable as unknown as { complete: (k: string) => Promise<void> }, 'complete').mockRejectedValueOnce(new Error('the disk said no'));
    expect((await pt(who, 'POST', `/api/backbone/deposits/${started.deposit.id}/finish`)).statusCode).toBe(500);
    spy.mockRestore();
    expect((await getAccountsStore().backbone.deposit(started.deposit.id))!.state).toBe('uploading');
    expect((await bb(o, 'GET', `/api/backbone/clinics/${id}/deposits`)).json().deposits).toEqual([]);
    // Finishing again works, and a finish sent again after that is told the same, not "no such upload".
    const done = await pt(who, 'POST', `/api/backbone/deposits/${started.deposit.id}/finish`);
    expect([done.statusCode, done.json().deposit.state]).toEqual([200, 'pending']);
    const again = await pt(who, 'POST', `/api/backbone/deposits/${started.deposit.id}/finish`);
    expect([again.statusCode, again.json().deposit.state]).toEqual([200, 'pending']);
    // Another session of the clinic is told the same: a deposit is followed by its id and its secret.
    expect((await pt('pat2', 'POST', `/api/backbone/deposits/${started.deposit.id}/finish`)).json().deposit.state).toBe('pending');
  });

  it('gives a patient who let the app ask for links the drop box key of the app’s clinic an appointment link is for, and nothing of another app’s clinic (M-61)', async () => {
    const { c, id, o } = await clinic();
    const url = (client: string, cid: string) => `/api/oauth/apps/${client}/clinics/${cid}`;
    const ask = (who: string, client: string, cid: string) => app.inject({ method: 'GET', url: url(client, cid), headers: { cookie: cookies[who] } });
    // Ana has not let the app ask for links: nothing, whatever she names.
    expect((await ask('ana', appId, id)).json().code).toBe('links');
    // She allows it, with the inbox links need.
    const verifier = b64(48);
    const inbox = { id: `inbox-links-${b64(8)}`, profile_id: 'profile-1', public_key: b64(32), sealed_private_key: b64(80), token_hash: createHash('sha256').update(b64(32)).digest('hex'), clinic_pin: b64(80) };
    const allowed = await app.inject({ method: 'POST', url: '/api/oauth/consent', headers: { cookie: cookies.ana, 'x-forwarded-for': '10.8.0.9' }, payload: { version: 0, client_id: appId, redirect_uri: BACK, scope: ['openid', 'links'], code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', sealed: null, inbox } });
    expect(allowed.statusCode).toBe(200);
    const key = await getAccountsStore().backbone.dropboxKey(id);
    const found = await ask('ana', appId, id);
    expect(found.json()).toEqual({ clinic: { id, name: 'Clinica Mare' }, dropbox: { version: 1, public_key: key!.public_key, certificate: key!.certificate } });
    expect(key!.certificate).toBe(await certify(id, 1, key!.public_key));
    expect(found.headers['cache-control']).toBe('no-store');
    // A clinic of another app, or one that does not exist, is one this app does not have; and an app she did not allow gives nothing.
    const theirs = (await bb('alta', 'GET', '/api/backbone/clinics')).json().clinics[0].id as string;
    expect((await ask('ana', appId, theirs)).json().code).toBe('clinic');
    expect((await ask('ana', appId, 'clinic-that-is-not-there')).statusCode).toBe(404);
    expect((await ask('ana', otherAppId, theirs)).json().code).toBe('links');
    // The app changed since she allowed it as a patient: nothing until she does again, whatever she allowed as staff meanwhile.
    const store = getAccountsStore();
    const real = store.apps.grantOf.bind(store.apps);
    const older = vi.spyOn(store.apps, 'grantOf').mockImplementation(async (u, a) => { const g = await real(u, a); return g ? { ...g, approved_version: Number(g.approved_version) - 1 } : g; });
    expect((await ask('ana', appId, id)).json().code).toBe('links');
    older.mockRestore();
    // A drop box that waits for a new version after a reviewer left takes no link: null, so the device refuses before the window.
    expect((await bb(o, 'PUT', `${c}/deposits/settings`, { roles: ['admin'] })).statusCode).toBe(200);
    expect((await ask('ana', appId, id)).json()).toEqual({ clinic: { id, name: 'Clinica Mare' }, dropbox: null });
    expect((await app.inject({ method: 'GET', url: url(appId, id) })).statusCode).toBe(401);
  });

  it('goes on past a deposit that cannot be removed, and takes its bytes away at the next pass', async () => {
    const { id, d } = await clinic();
    const a = await deposit('pat1', d, 1000), b = await deposit('pat2', d, 1000);
    const stuck = depositKey(id, a.id);
    const real = objects().remove.bind(objects());
    const spy = vi.spyOn(objects(), 'remove').mockImplementation(async key => { if (key === stuck) throw new Error('the bucket said no'); return real(key); });
    expect(await sweepDeposits(new Date(Date.now() + 31 * 86_400_000))).toBeGreaterThanOrEqual(1);
    spy.mockRestore();
    expect(await getAccountsStore().backbone.deposit(b.id)).toMatchObject({ state: 'expired' });
    expect(await objects().get(depositKey(id, b.id))).toBeNull();
    expect(await objects().get(stuck)).not.toBeNull();
    await sweepDeposits(new Date(Date.now() + 3_600_000));
    expect(await objects().get(stuck)).toBeNull();
  });

  it('refuses a finish after the upload’s time, and an accept after the deposit’s days, and keeps an accepted deposit through the sweep', async () => {
    const { c, id, d, o } = await clinic();
    const who = await fresh('late1');
    const started = (await start(who, d, UNIT)).json();
    await piece(started.upload, `bytes 0-${UNIT - 1}/${UNIT}`, randomBytes(UNIT));
    const long = new Date(Date.now() + 25 * 3_600_000).toISOString();
    expect(await getAccountsStore().backbone.finishDeposit(started.deposit.id, long, long)).toBeNull();
    expect((await getAccountsStore().backbone.deposit(started.deposit.id))!.state).toBe('uploading');
    // A deposit that waited its days is not accepted, though the sweep has not reached it yet.
    const waiting = await deposit(await fresh('late2'), d, 1000);
    const real = getAccountsStore().backbone.deposit.bind(getAccountsStore().backbone);
    const spy = vi.spyOn(getAccountsStore().backbone, 'deposit').mockImplementation(async dep => { const r = await real(dep); return r && r.id === waiting.id ? { ...r, expires_at: new Date(Date.now() - 1000).toISOString() } : r; });
    const late = await bb(o, 'POST', `${c}/deposits/${waiting.id}/accept`, { file: 'late-1', key_version: 1, record: b64(40) });
    spy.mockRestore();
    expect([late.statusCode, late.json().code]).toEqual([409, 'expired']);
    // One accepted stays through the sweep, its object where it was and readable.
    const kept = await deposit(await fresh('late3'), d, 1000);
    expect((await bb(o, 'POST', `${c}/deposits/${kept.id}/accept`, { file: 'late-2', key_version: 1, record: b64(40) })).statusCode).toBe(200);
    await sweepDeposits(new Date(Date.now() + 31 * 86_400_000));
    expect((await getAccountsStore().backbone.deposit(kept.id))!.state).toBe('accepted');
    expect(await objects().get(depositKey(id, kept.id))).toEqual(kept.bytes);
    expect((await bb(o, 'GET', `${c}/deposits/${kept.id}/object`)).statusCode).toBe(200);
  });

  it('lets only one of two accepts at the same moment have a deposit', async () => {
    const { c, d, o } = await clinic();
    const made = await deposit(await fresh('race1'), d, 1000);
    // A deposit is filed only into a file that is there: both are.
    for (const f of ['f-1', 'f-2']) expect((await bb(o, 'POST', `${c}/files/${f}/records`, randomBytes(10), { 'content-type': 'application/octet-stream', 'x-key-version': '1' })).statusCode).toBe(200);
    const both = await Promise.all([getAccountsStore().backbone.acceptDeposit(made.id, 'a', 'f-1', 'r-1', new Date().toISOString()), getAccountsStore().backbone.acceptDeposit(made.id, 'b', 'f-2', 'r-2', new Date().toISOString())]);
    expect(both.filter(Boolean)).toHaveLength(1);
    const other = await deposit(await fresh('race2'), d, 1000);
    const routes = await Promise.all([bb(o, 'POST', `${c}/deposits/${other.id}/accept`, { file: 'two-1', key_version: 1, record: b64(40) }), bb('bogdan', 'POST', `${c}/deposits/${other.id}/accept`, { file: 'two-2', key_version: 1, record: b64(40) })]);
    expect(routes.map(r => r.statusCode).sort()).toEqual([200, 409]);
  });

  it('on a bucket, starts the session for the browser’s origin and files only the size that was declared', async () => {
    const disk = createFilesystemObjects(() => resolveDataDir());
    const cancelled: string[] = [];
    let holds = 0;
    const bucket: ObjectStore = {
      ...disk,
      kind: 'bucket',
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
      const { d, id, o } = await clinic();
      const up = (await start('pat1', d, 5000)).json();
      expect(up.upload.url).toContain('origin=https://clinic-app.example');
      expect(up.upload.url).toContain(`key=${depositKey(id, up.deposit.id)}`);
      expect(up.upload.headers).toEqual({});
      // The bucket holds another size than was declared: nothing is kept, and the session ends.
      holds = 4999;
      expect((await pt('pat1', 'POST', `/api/backbone/deposits/${up.deposit.id}/finish`)).json().code).toBe('size');
      expect(cancelled).toEqual([up.upload.url]);
      expect((await getAccountsStore().backbone.deposit(up.deposit.id))).toBeNull();
      expect(await getAccountsStore().backbone.pendingBytes(id)).toBe(0);
      // The right size is kept, once: of two finishes at the same moment only one has it.
      const ok = (await start('pat1', d, 5000)).json();
      holds = 5000;
      const both = await Promise.all([1, 2].map(() => pt('pat1', 'POST', `/api/backbone/deposits/${ok.deposit.id}/finish`)));
      expect(both.map(r => r.statusCode).sort()).toEqual([200, 404]);
      expect((await getAccountsStore().backbone.deposit(ok.deposit.id))!.state).toBe('pending');
    } finally {
      useObjects(() => createObjects());
    }
  });

  it('finishes a deposit whose bytes were put in place when the finish before could not write its row, instead of asking for every byte again', async () => {
    const { id, d } = await clinic();
    const who = await fresh('retry1');
    const size = 2 * UNIT;
    const bytes = randomBytes(size);
    const up = (await start(who, d, size)).json();
    expect((await piece(up.upload, `bytes 0-${size - 1}/${size}`, bytes)).statusCode).toBe(200);
    const failing = vi.spyOn(getAccountsStore().backbone, 'finishDeposit').mockRejectedValueOnce(new Error('the database went away'));
    try {
      expect((await pt(who, 'POST', `/api/backbone/deposits/${up.deposit.id}/finish`)).statusCode).toBe(500);
    } finally { failing.mockRestore(); }
    expect((await pt(who, 'GET', `/api/backbone/deposits/${up.deposit.id}`)).json().deposit).toMatchObject({ state: 'uploading', received: size });
    const again = await pt(who, 'POST', `/api/backbone/deposits/${up.deposit.id}/finish`);
    expect(again.statusCode).toBe(200);
    expect(again.json().deposit.state).toBe('pending');
    expect(await objects().get(depositKey(id, up.deposit.id))).toEqual(bytes);
  });

  it('leaves an upload for the next sweep when the store cannot say what it received, rather than end it as if it had nothing', async () => {
    const { d } = await clinic();
    const who = await fresh('unsure1');
    const up = (await start(who, d, 2 * UNIT)).json();
    expect((await piece(up.upload, `bytes 0-${UNIT - 1}/${2 * UNIT}`, randomBytes(UNIT))).statusCode).toBe(308);
    const resumable = objects().resumable;
    if (resumable.kind !== 'pieces') throw new Error('the tests run on a disk');
    const unsure = vi.spyOn(resumable, 'received').mockRejectedValue(new Error('the disk did not answer'));
    try {
      await sweepDeposits(new Date(Date.now() + 90 * 60_000));
    } finally { unsure.mockRestore(); }
    expect((await getAccountsStore().backbone.deposit(up.deposit.id))!.state).toBe('uploading');
    // Once the store answers again, the upload is looked at as before: it has bytes, so it keeps its day.
    await sweepDeposits(new Date(Date.now() + 90 * 60_000));
    expect((await getAccountsStore().backbone.deposit(up.deposit.id))!.state).toBe('uploading');
  });

  // Last: replacing the keys moves the app's version on, which the consents above name as it was (0).
  it('is refused while the app’s clinics have been owed for too long, and still read (docs/billing.md, "Clinics")', async () => {
    const { clinicBilling } = getAccountsStore();
    const long = new Date(Date.now() - 31 * 86_400_000).toISOString();
    const { c, d, o } = await clinic();
    const waiting = (await deposit('pat-owed', d, 1000)).id;
    vi.stubEnv('SPINE_BILLING', 'on');
    await clinicBilling.start(appId, long);
    await clinicBilling.setUnpaid(appId, long);
    try {
      const r = await start('pat-owed', d, 1000);
      expect([r.statusCode, r.json().code]).toEqual([402, 'unpaid']);
      // One that waits already is read and accepted: the patient sent it.
      expect((await bb(o, 'GET', `${c}/deposits/${waiting}/object`)).statusCode).toBe(200);
      expect((await bb(o, 'POST', `${c}/deposits/${waiting}/accept`, { file: 'f-owed', key_version: 1, record: b64(200) })).statusCode).toBe(200);
    } finally { await clinicBilling.setUnpaid(appId, null); vi.unstubAllEnvs(); }
  });

  it('says a drop box needs a new version once the app’s keys are replaced, and hands no patient the certificate of the old key', async () => {
    const { c, id, d, ids, o } = await clinic();
    const s = getAccountsStore();
    const dev = (await s.users.findByEmail('dev-dep@example.com'))!.id;
    const desk = (await s.users.findByEmail('desk-dep@example.com'))!.id;
    // The app's builder replaces its keys, and a person opens it again: its server now signs with the new key, which patients' devices pin.
    const [first, fresh] = [keys.main, appKeys()];
    const rekey = async (k: { privateKey: KeyObject; x: string }) => {
      expect(await s.apps.replaceKeys(dev, appId, { sign_key: k.x, box_key: b64(32) }, new Date().toISOString())).toBe(true);
      expect(await s.apps.decide(appId, 'open', null, desk, new Date().toISOString())).toBe(true);
      keys.main = k;
      signers[appId] = k.privateKey;
    };
    await rekey(fresh);
    try {
      const old = (await s.backbone.dropboxKey(id))!;
      expect(old.certificate).not.toBeNull();
      // The clinic is told to make a new version; the patient's side and an appointment link's device are given the key with no certificate, as one made before certificates.
      expect((await bb(o, 'GET', `${c}/dropbox`)).json().dropbox).toMatchObject({ version: 1, certificate: null, needs_certificate: true });
      expect((await pt('pat1', 'GET', d)).json().dropbox).toMatchObject({ version: 1, public_key: old.public_key, certificate: null });
      const verifier = b64(48);
      const inbox = { id: `inbox-rekey-${b64(8)}`, profile_id: 'profile-1', public_key: b64(32), sealed_private_key: b64(80), token_hash: createHash('sha256').update(b64(32)).digest('hex'), clinic_pin: b64(80) };
      const allowed = await app.inject({ method: 'POST', url: '/api/oauth/consent', headers: { cookie: cookies.erin, 'x-forwarded-for': '10.8.0.19' }, payload: { version: (await s.apps.byId(appId))!.version, client_id: appId, redirect_uri: BACK, scope: ['openid', 'links'], code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', sealed: null, inbox } });
      expect(allowed.statusCode).toBe(200);
      const link = await app.inject({ method: 'GET', url: `/api/oauth/apps/${appId}/clinics/${id}`, headers: { cookie: cookies.erin } });
      expect(link.json().dropbox).toEqual({ version: 1, public_key: old.public_key, certificate: null });
      // A new version, certified with the new key, ends it, and its certificate is handed out again.
      const key = b64(32);
      expect((await bb(o, 'POST', `${c}/dropbox`, { version: 2, public_key: key, wrapped: [ids[o], ids.bogdan].map(m => ({ member_id: m, wrapped: b64(80) })) })).statusCode).toBe(200);
      const good = dropboxCertificateOf(fresh.privateKey, appId, id, 2, key);
      expect((await bb(o, 'GET', `${c}/dropbox`)).json().dropbox).toMatchObject({ version: 2, certificate: good, needs_certificate: false });
      expect((await pt('pat1', 'GET', d)).json().dropbox).toMatchObject({ version: 2, certificate: good });
      expect((await app.inject({ method: 'GET', url: `/api/oauth/apps/${appId}/clinics/${id}`, headers: { cookie: cookies.erin } })).json().dropbox.certificate).toBe(good);
    } finally {
      // The other tests' clinics were certified with the first key.
      await rekey(first);
    }
  });
});
