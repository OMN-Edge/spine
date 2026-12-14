import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import { getAccountsStore } from 'spine-core/store/index.js';
import { buildTestApp, loginAs } from './helpers/app.js';
import { createTestUser, giveJob } from './helpers/seed.js';
import { deleteAccount } from '../identity/index.js';
import { objects } from '../objects/index.js';

/**
 * The clinic backbone through the composed app, played from a clinic app's side as docs/clinic-backbone.md tells it (SECURITY.md M-62): a person of the
 * clinic signs in with Spine with the clinic scope and gets a session; the owner makes the clinic with keys their device made; records are kept
 * sealed and read back, each logged; a member joins by an invitation and reads once the clinic's key is sealed to them; a removed member reaches
 * nothing, and the key moves on without them; another app reaches nothing; the clinic's bytes are bounded; the owner's account deleted passes the
 * clinic on. The keys are random bytes: the server never opens them, so it is not told what they are. Names are invented.
 */
const ADMIN = 'admin-bb@example.com';
const BACK = 'https://clinic-app.example/after-spine';
const b64 = (n: number) => randomBytes(n).toString('base64url');
/** A second clinic's people: its owner, two doctors, the front desk and an admin. */
const CARE = ['olga', 'petra', 'radu', 'sara', 'toma'];

describe('the clinic backbone', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  let desk: string;
  const apps: Record<string, string> = {};
  const cookies: Record<string, string> = {};
  const sessions: Record<string, string> = {};
  let clinicId = '';
  let recordId = '';
  beforeAll(async () => {
    app = await buildTestApp({ admin: { admins: () => new Set([ADMIN]), secondStep: false }, backboneBytes: 10_000 });
    for (const e of [ADMIN, 'dev-bb@example.com', 'ana-bb@example.com', 'bogdan-bb@example.com', 'desk-bb@example.com', ...CARE.map(w => `${w}-bb@example.com`)]) await createTestUser(e);
    await giveJob('desk-bb@example.com', { support: true }, false);
    desk = await loginAs(app, 'desk-bb@example.com');
    for (const who of ['dev', 'ana', 'bogdan', ...CARE]) cookies[who] = await loginAs(app, `${who}-bb@example.com`);
    for (const name of ['Clinica Exemplu', 'Another app']) {
      const made = (await app.inject({ method: 'POST', url: '/api/clinic-apps', headers: { cookie: cookies.dev }, payload: { name, redirect_uris: [BACK], sign_key: b64(32), box_key: b64(32) } })).json();
      await app.inject({ method: 'POST', url: `/api/admin/clinic-apps/${made.app.id}/decision`, headers: { cookie: desk }, payload: { decision: 'open' } });
      apps[name] = made.app.id;
    }
  });
  afterAll(async () => { await app.close(); });

  /** Signs a person in to an app with Spine, as the app does, and makes a backbone session of the access token. */
  const signIn = async (who: string, appName = 'Clinica Exemplu', scope = ['openid', 'clinic']) => {
    const verifier = b64(48);
    const consent = (await app.inject({ method: 'POST', url: '/api/oauth/consent', headers: { cookie: cookies[who] }, payload: { version: 0, client_id: apps[appName], redirect_uri: BACK, scope, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', sealed: null } })).json();
    const code = new URL(consent.redirect).searchParams.get('code')!;
    const tokens = (await app.inject({ method: 'POST', url: '/api/oauth/token', headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: apps[appName], redirect_uri: BACK, code_verifier: verifier }).toString() })).json();
    return app.inject({ method: 'POST', url: '/api/backbone/sessions', payload: { access_token: tokens.access_token } });
  };
  const bb = (who: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown, headers: Record<string, string> = {}) =>
    app.inject({ method, url, headers: { authorization: `Bearer ${sessions[who]}`, origin: 'https://clinic-app.example', ...headers }, ...(payload !== undefined ? { payload: payload as Record<string, unknown> } : {}) });

  it('makes a session only from an open app’s access token with the clinic scope', async () => {
    expect((await signIn('ana', 'Clinica Exemplu', ['openid'])).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/api/backbone/sessions', payload: { access_token: 'x.y.z' } })).statusCode).toBe(401);
    sessions.ana = (await signIn('ana')).json().session;
    sessions.bogdan = (await signIn('bogdan')).json().session;
    sessions.anaOther = (await signIn('ana', 'Another app')).json().session;
    expect(sessions.ana).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect((await bb('ana', 'GET', '/api/backbone/clinics')).json().clinics).toEqual([]);
    expect((await app.inject({ method: 'GET', url: '/api/backbone/clinics' })).statusCode).toBe(401);
  });

  it('keeps a clinic’s records sealed, as the app sent them, and logs each read and write', async () => {
    const made = (await bb('ana', 'POST', '/api/backbone/clinics', { name: 'Clinica Exemplu', public_key: b64(32), wrapped: b64(80), recovery_key: b64(32), recovery_wrapped: b64(80) })).json();
    clinicId = made.clinic.id;
    const sealed = randomBytes(4000);
    const written = await bb('ana', 'POST', `/api/backbone/clinics/${clinicId}/files/f-7c2a/records`, sealed, { 'content-type': 'application/octet-stream', 'x-key-version': '1' });
    expect(written.headers['access-control-allow-origin']).toBe('*');
    recordId = written.json().record.id;
    expect((await bb('ana', 'POST', `/api/backbone/clinics/${clinicId}/files/f-7c2a/records`, sealed, { 'content-type': 'application/octet-stream', 'x-key-version': '2' })).statusCode).toBe(400);
    expect((await bb('ana', 'GET', `/api/backbone/clinics/${clinicId}/files`)).json().files).toEqual([expect.objectContaining({ file_id: 'f-7c2a', records: 1 })]);
    const read = await bb('ana', 'GET', `/api/backbone/clinics/${clinicId}/records/${recordId}`);
    expect(Buffer.from(read.rawPayload).equals(sealed)).toBe(true);
    expect(read.headers['x-key-version']).toBe('1');
    expect(read.headers['access-control-expose-headers']).toContain('X-Key-Version');
    const view = (await bb('ana', 'GET', `/api/backbone/clinics/${clinicId}`)).json();
    expect(view).toMatchObject({ me: { role: 'owner' }, keys: [{ version: 1 }], recovery: [{ version: 1, wrapped: expect.any(String) }] });
    expect((await bb('ana', 'GET', `/api/backbone/clinics/${clinicId}/log`)).json().log.map((e: { action: string }) => e.action)).toEqual(expect.arrayContaining(['created', 'write', 'read']));
    // The same person through another app, and anyone else, reach nothing of it.
    expect((await bb('anaOther', 'GET', `/api/backbone/clinics/${clinicId}`)).statusCode).toBe(404);
    expect((await bb('bogdan', 'GET', `/api/backbone/clinics/${clinicId}/records/${recordId}`)).statusCode).toBe(404);
    // The clinic's bytes are bounded.
    expect((await bb('ana', 'POST', `/api/backbone/clinics/${clinicId}/files/f-7c2a/records`, randomBytes(7000), { 'content-type': 'application/octet-stream', 'x-key-version': '1' })).json().code).toBe('full');
     // What the app used is counted for its builder (billing later): one record written and one read, the bytes kept, and the clinic; the other app,
    // which has the same person signed in and nothing written, counts nothing of it.
    const used = (await app.inject({ method: 'GET', url: `/api/clinic-apps/${apps['Clinica Exemplu']}/usage`, headers: { cookie: cookies.dev } })).json();
    expect(used.months[0].amounts).toMatchObject({ records_written: 1, bytes_written: 4000, records_read: 1, bytes_read: 4000, people: 2 });
    expect(used.now).toMatchObject({ clinics: 1, stored_bytes: 4000 });
    const other = (await app.inject({ method: 'GET', url: `/api/clinic-apps/${apps['Another app']}/usage`, headers: { cookie: cookies.dev } })).json();
    expect(other.months[0].amounts).toEqual({ sign_ins: 1, people: 1 });
  });

  it('lets a member join by an invitation, read once the key is sealed to them, and reach nothing once removed', async () => {
    expect((await bb('bogdan', 'POST', `/api/backbone/clinics/${clinicId}/invites`, { role: 'doctor' })).statusCode).toBe(404);
    const { code } = (await bb('ana', 'POST', `/api/backbone/clinics/${clinicId}/invites`, { role: 'doctor' })).json();
    expect((await bb('anaOther', 'POST', '/api/backbone/invites/accept', { code, public_key: b64(32) })).statusCode).toBe(404);
    const { code: code2 } = (await bb('ana', 'POST', `/api/backbone/clinics/${clinicId}/invites`, { role: 'doctor' })).json();
    const joined = (await bb('bogdan', 'POST', '/api/backbone/invites/accept', { code: code2, public_key: b64(32) })).json();
    expect(joined.me).toMatchObject({ role: 'doctor' });
    expect((await bb('bogdan', 'GET', `/api/backbone/clinics/${clinicId}`)).json()).toMatchObject({ keys: [] });
    expect((await bb('ana', 'PUT', `/api/backbone/clinics/${clinicId}/members/${joined.me.id}/keys`, { version: 1, wrapped: b64(80) })).statusCode).toBe(200);
    const mine = (await bb('bogdan', 'GET', `/api/backbone/clinics/${clinicId}`)).json();
    expect(mine.keys).toEqual([{ version: 1, wrapped: expect.any(String) }]);
    expect(mine).not.toHaveProperty('recovery');
    // Every member sees who is in the clinic, with their public keys: whoever makes a care file seals its key to them.
    expect(mine.members.map((m: { role: string }) => m.role)).toEqual(['owner', 'doctor']);
    expect((await bb('bogdan', 'GET', `/api/backbone/clinics/${clinicId}/records/${recordId}`)).statusCode).toBe(200);
    expect((await bb('bogdan', 'GET', `/api/backbone/clinics/${clinicId}/log`)).statusCode).toBe(403);
    // Removed, they reach nothing; the key moves on, sealed to exactly those who are left.
    expect((await bb('ana', 'DELETE', `/api/backbone/clinics/${clinicId}/members/${joined.me.id}`)).json()).toMatchObject({ rotate: true });
    expect((await bb('bogdan', 'GET', `/api/backbone/clinics/${clinicId}/records/${recordId}`)).statusCode).toBe(404);
    const owner = (await bb('ana', 'GET', `/api/backbone/clinics/${clinicId}`)).json().me.id;
    expect((await bb('ana', 'POST', `/api/backbone/clinics/${clinicId}/keys`, { version: 2, wrapped: [{ member_id: owner, wrapped: b64(80) }, { member_id: joined.me.id, wrapped: b64(80) }], recovery_wrapped: b64(80) })).json().code).toBe('members');
    expect((await bb('ana', 'POST', `/api/backbone/clinics/${clinicId}/keys`, { version: 2, wrapped: [{ member_id: owner, wrapped: b64(80) }], recovery_wrapped: b64(80) })).json()).toMatchObject({ key_version: 2 });
    expect((await bb('ana', 'GET', `/api/backbone/clinics/${clinicId}`)).json().recovery.map((r: { version: number }) => r.version)).toEqual([1, 2]);
    // The owner cannot remove themselves; the log names whom a step was about.
    expect((await bb('ana', 'DELETE', `/api/backbone/clinics/${clinicId}/members/${owner}`)).statusCode).toBe(404);
    expect((await bb('ana', 'GET', `/api/backbone/clinics/${clinicId}/log`)).json().log).toEqual(expect.arrayContaining([expect.objectContaining({ action: 'removed', target_id: joined.me.id })]));
    // On a new device after every other was lost, the owner seals the keys the recovery key opened to a new key pair.
    expect((await bb('ana', 'PUT', `/api/backbone/clinics/${clinicId}/me/key`, { public_key: b64(32), wrapped: [{ version: 1, wrapped: b64(80) }, { version: 2, wrapped: b64(80) }] })).statusCode).toBe(200);
  });

  it('lets no admin overwrite what was sealed to the owner, and ends the sessions when the person ends what they allowed the app', async () => {
    const { code } = (await bb('ana', 'POST', `/api/backbone/clinics/${clinicId}/invites`, { role: 'admin' })).json();
    const admin = (await bb('bogdan', 'POST', '/api/backbone/invites/accept', { code, public_key: b64(32) })).json().me.id;
    const owner = (await bb('ana', 'GET', `/api/backbone/clinics/${clinicId}`)).json().me.id;
    expect((await bb('bogdan', 'PUT', `/api/backbone/clinics/${clinicId}/members/${owner}/keys`, { version: 1, wrapped: b64(80) })).statusCode).toBe(404);
    expect((await bb('ana', 'PUT', `/api/backbone/clinics/${clinicId}/members/${owner}/keys`, { version: 1, wrapped: b64(80) })).json().code).toBe('has_key');
    expect((await bb('ana', 'PUT', `/api/backbone/clinics/${clinicId}/members/${admin}/keys`, { version: 2, wrapped: b64(80) })).statusCode).toBe(200);
    // Ending the grant under Account ends the backbone session made from it.
    const s2 = (await signIn('ana')).json().session;
    sessions.ana2 = s2;
    expect((await bb('ana2', 'GET', '/api/backbone/clinics')).statusCode).toBe(200);
    const grant = (await app.inject({ method: 'GET', url: '/api/app-grants', headers: { cookie: cookies.ana } })).json().grants.find((g: { app: { name: string } }) => g.app.name === 'Clinica Exemplu');
    await app.inject({ method: 'POST', url: `/api/app-grants/${grant.id}/end`, headers: { cookie: cookies.ana } });
    expect((await bb('ana2', 'GET', '/api/backbone/clinics')).statusCode).toBe(401);
    expect((await bb('ana', 'GET', '/api/backbone/clinics')).statusCode).toBe(401);
    sessions.ana = (await signIn('ana')).json().session;
  });

  it('lets no removed admin back in with an invitation they made before they were removed (S-156)', async () => {
    for (const who of ['vlad', 'zoe']) {
      await createTestUser(`${who}-bb@example.com`);
      cookies[who] = await loginAs(app, `${who}-bb@example.com`);
      sessions[who] = (await signIn(who)).json().session;
    }
    const made = (await bb('vlad', 'POST', '/api/backbone/clinics', { name: 'Cabinet Exemplu', public_key: b64(32), wrapped: b64(80), recovery_key: b64(32), recovery_wrapped: b64(80) })).json();
    const c = `/api/backbone/clinics/${made.clinic.id}`;
    const { code } = (await bb('vlad', 'POST', `${c}/invites`, { role: 'admin' })).json();
    const admin = (await bb('zoe', 'POST', '/api/backbone/invites/accept', { code, public_key: b64(32) })).json().me.id;
    // While an admin, they make an invitation and keep its code; then the owner removes them.
    const kept = (await bb('zoe', 'POST', `${c}/invites`, { role: 'doctor' })).json().code;
    expect(kept).toMatch(/^[A-Za-z0-9_-]{24}$/);
    expect((await bb('vlad', 'DELETE', `${c}/members/${admin}`)).statusCode).toBe(200);
    expect((await bb('zoe', 'GET', c)).statusCode).toBe(404);
    // The code they kept brings them back to nothing.
    expect((await bb('zoe', 'POST', '/api/backbone/invites/accept', { code: kept, public_key: b64(32) })).statusCode).toBe(404);
    expect((await bb('zoe', 'GET', c)).statusCode).toBe(404);
  });

  it('opens a patient’s care file to its care team (and the admins, as the owner chose), and to the front desk only when they ask and are given some hours', async () => {
    for (const who of CARE) sessions[who] = (await signIn(who)).json().session;
    const clinic = (await bb('olga', 'POST', '/api/backbone/clinics', { name: 'Cabinet Probă', public_key: b64(32), wrapped: b64(80), recovery_key: b64(32), recovery_wrapped: b64(80) })).json().clinic;
    expect(clinic.access).toBe('care_team_and_admins');
    const c = `/api/backbone/clinics/${clinic.id}`;
    expect((await bb('olga', 'POST', `${c}/invites`, { role: 'member' })).statusCode).toBe(400);
    const ids: Record<string, string> = { olga: (await bb('olga', 'GET', c)).json().me.id };
    for (const [who, role] of [['petra', 'doctor'], ['radu', 'doctor'], ['sara', 'desk'], ['toma', 'admin']]) {
      const { code } = (await bb('olga', 'POST', `${c}/invites`, { role })).json();
      ids[who] = (await bb(who, 'POST', '/api/backbone/invites/accept', { code, public_key: b64(32) })).json().me.id;
    }
    const raw = (who: string, file: string, version: number, body = randomBytes(300)) => bb(who, 'POST', `${c}/files/${file}/records`, body, { 'content-type': 'application/octet-stream', 'x-key-version': String(version) });
    const sealed = (...who: string[]) => who.map(w => ({ member_id: ids[w], wrapped: b64(80) }));

    // The front desk keeps the patient's desk file (shared), and makes the care file of a new patient for Dr. Petra without opening it after.
    expect((await raw('sara', 'desk-1', 1)).statusCode).toBe(200);
    expect((await bb('sara', 'POST', `${c}/files`, { care_team: [ids.sara], keys: sealed('sara', 'olga', 'toma'), recovery_wrapped: b64(80) })).json().code).toBe('care_team');
    const short = await bb('sara', 'POST', `${c}/files`, { care_team: [ids.petra], keys: sealed('petra'), recovery_wrapped: b64(80) });
    expect(short.json()).toMatchObject({ code: 'members', openers: [ids.petra, ids.olga, ids.toma].sort() });
    // Spine makes the id at random (nobody takes a patient's id first); made by the desk, which knew its first key, it waits for a new one.
    const made = (await bb('sara', 'POST', `${c}/files`, { file_id: 'desk-1', care_team: [ids.petra], keys: sealed('petra', 'olga', 'toma'), recovery_wrapped: b64(80) })).json().file;
    expect(made).toMatchObject({ kind: 'care', key_version: 1, stale: true, file_id: expect.stringMatching(/^c[A-Za-z0-9_-]{22}$/) });
    const cf = made.file_id;
    expect((await raw('petra', cf, 1)).json().code).toBe('rotate');
    expect((await bb('petra', 'POST', `${c}/files/${cf}/keys`, { version: 2, keys: sealed('petra', 'olga', 'toma'), recovery_wrapped: b64(80) })).statusCode).toBe(200);

    // Dr. Petra writes the chart under the file's own key; Dr. Radu, not on its care team, and the desk reach none of it; the admin opens it.
    const rid = (await raw('petra', cf, 2)).json().record.id;
    expect((await raw('petra', cf, 1)).json().code).toBe('version');
    expect((await raw('radu', cf, 2)).json().code).toBe('ask');
    for (const who of ['radu', 'sara']) {
      expect((await bb(who, 'GET', `${c}/records/${rid}`)).json().code).toBe('ask');
      expect((await bb(who, 'GET', `${c}/files/${cf}/records`)).statusCode).toBe(403);
    }
    expect((await bb('toma', 'GET', `${c}/records/${rid}`)).statusCode).toBe(200);
    const names = async (who: string) => (await bb(who, 'GET', `${c}/files`)).json().files.map((f: { file_id: string }) => f.file_id);
    expect(await names('sara')).toEqual(['desk-1']);
    expect(await names('toma')).toEqual([cf, 'desk-1']);
    expect(await names('petra')).toEqual([cf, 'desk-1']);
    // The desk learns only that the care file exists, to ask: not who treats the patient, nor any key.
    const seen = (await bb('sara', 'GET', `${c}/files/${cf}`)).json();
    expect(seen).toMatchObject({ access: null });
    expect(seen).not.toHaveProperty('keys');
    expect(seen).not.toHaveProperty('care_team');

    // The file's current state: read in one call, replaced whole and never over a newer one, the ones it replaced kept as its history, apart from
    // its records, and closed to whoever does not open the file.
    const state = (who: string, file: string, replaces: string, version: number, body = randomBytes(200)) => bb(who, 'PUT', `${c}/files/${file}/state`, body, { 'content-type': 'application/octet-stream', 'x-key-version': String(version), 'x-replaces': replaces });
    const held = async () => (await bb('olga', 'GET', c)).json().clinic.bytes;
    expect((await bb('petra', 'GET', `${c}/files/${cf}/state`)).json().code).toBe('none');
    const first = randomBytes(200);
    const s1 = (await state('petra', cf, 'none', 2, first)).json().state.id;
    const bytes = await held();
    expect((await state('petra', cf, 'none', 2)).json()).toMatchObject({ code: 'changed', state_id: s1 });
    expect(await held()).toBe(bytes);
    const s2 = (await state('petra', cf, s1, 2)).json().state.id;
    expect((await state('petra', cf, s1, 2)).json()).toMatchObject({ code: 'changed', state_id: s2 });
    const current = await bb('petra', 'GET', `${c}/files/${cf}/state`);
    expect(current.headers).toMatchObject({ 'x-state-id': s2, 'x-key-version': '2' });
    expect(current.headers['access-control-expose-headers']).toContain('X-State-Id');
    expect((await bb('petra', 'GET', `${c}/files/${cf}/states`)).json().states.map((x: { id: string }) => x.id)).toEqual([s2, s1]);
    expect(Buffer.from((await bb('petra', 'GET', `${c}/records/${s1}`)).rawPayload).equals(first)).toBe(true);
    expect((await bb('petra', 'GET', `${c}/files/${cf}/records`)).json().records.map((x: { id: string }) => x.id)).toEqual([rid]);
    expect((await bb('petra', 'GET', `${c}/files`)).json().files.find((x: { file_id: string }) => x.file_id === cf)).toMatchObject({ records: 1, state_id: s2 });
    for (const who of ['radu', 'sara']) {
      expect((await bb(who, 'GET', `${c}/files/${cf}/state`)).json().code).toBe('ask');
      expect((await bb(who, 'GET', `${c}/files/${cf}/states`)).statusCode).toBe(403);
      expect((await state(who, cf, s2, 2)).json().code).toBe('ask');
    }
    expect((await state('petra', cf, s2, 1)).json().code).toBe('version');
    expect((await state('petra', cf, 'not-a-state', 2)).json().code).toBe('replaces');
    expect((await state('petra', cf, s2, 2, randomBytes(300 * 1024))).statusCode).toBe(413);
    // A shared file keeps one too, under the clinic's key: the desk's.
    expect((await state('sara', 'desk-1', 'none', 1)).statusCode).toBe(200);
    expect((await bb('olga', 'GET', `${c}/log`)).json().log.map((e: { action: string }) => e.action)).toContain('state_write');

    // The desk asks; Dr. Petra sees it and gives two hours; the desk reads, never writes, and nothing once the hours pass.
    const ask = (await bb('sara', 'POST', `${c}/files/${cf}/asks`)).json().ask;
    expect((await bb('sara', 'POST', `${c}/files/${cf}/asks`)).json().ask.id).toBe(ask.id);
    expect((await bb('petra', 'GET', `${c}/asks`)).json().waiting).toEqual([expect.objectContaining({ id: ask.id, member_id: ids.sara })]);
    expect((await bb('radu', 'GET', `${c}/asks`)).json().waiting).toEqual([]);
    expect((await bb('radu', 'POST', `${c}/asks/${ask.id}/give`, { hours: 2, keys: [{ version: 1, wrapped: b64(80) }, { version: 2, wrapped: b64(80) }] })).statusCode).toBe(404);
    expect((await bb('petra', 'POST', `${c}/asks/${ask.id}/give`, { hours: 13, keys: [{ version: 1, wrapped: b64(80) }, { version: 2, wrapped: b64(80) }] })).statusCode).toBe(400);
    expect((await bb('petra', 'POST', `${c}/asks/${ask.id}/give`, { hours: 2, keys: [{ version: 1, wrapped: b64(80) }, { version: 2, wrapped: b64(80) }] })).statusCode).toBe(200);
    expect((await bb('sara', 'GET', `${c}/records/${rid}`)).statusCode).toBe(200);
    expect((await bb('sara', 'GET', `${c}/files/${cf}`)).json()).toMatchObject({ access: 'read', keys: [{ version: 1 }, { version: 2 }], until: expect.any(String) });
    expect((await raw('sara', cf, 2)).json().code).toBe('ask');
    expect((await bb('sara', 'POST', `${c}/files/${cf}/asks`)).json().code).toBe('open');
    // Reading for some hours, the desk holds the key too, and still answers nobody's ask.
    await bb('radu', 'POST', `${c}/files/${cf}/asks`);
    expect((await bb('sara', 'GET', `${c}/asks`)).json().waiting).toEqual([]);
    expect((await bb('petra', 'GET', `${c}/asks`)).json().waiting.map((a: { member_id: string }) => a.member_id)).toEqual([ids.radu]);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 3 * 3_600_000 });
    try {
      expect((await bb('sara', 'GET', `${c}/records/${rid}`)).statusCode).toBe(403);
      expect(await names('sara')).toEqual(['desk-1']);
    } finally { vi.useRealTimers(); }

    // Dr. Radu joins the care team and opens it; taken off, the file waits for a new key that names exactly those left.
    expect((await bb('petra', 'PUT', `${c}/files/${cf}/members/${ids.sara}`, { keys: [{ version: 1, wrapped: b64(80) }, { version: 2, wrapped: b64(80) }] })).json().code).toBe('desk');
    expect((await bb('petra', 'PUT', `${c}/files/${cf}/members/${ids.radu}`, { keys: [{ version: 1, wrapped: b64(80) }, { version: 2, wrapped: b64(80) }] })).statusCode).toBe(200);
    expect((await bb('radu', 'GET', `${c}/records/${rid}`)).statusCode).toBe(200);
    expect((await bb('petra', 'DELETE', `${c}/files/${cf}/members/${ids.radu}`)).json()).toMatchObject({ rotate: true });
    expect((await bb('radu', 'GET', `${c}/records/${rid}`)).statusCode).toBe(403);
    expect((await raw('petra', cf, 2)).json().code).toBe('rotate');
    expect((await bb('petra', 'POST', `${c}/files/${cf}/keys`, { version: 3, keys: sealed('petra', 'olga', 'toma', 'radu'), recovery_wrapped: b64(80) })).json().code).toBe('members');
    expect((await bb('petra', 'POST', `${c}/files/${cf}/keys`, { version: 3, keys: sealed('petra', 'olga', 'toma'), recovery_wrapped: b64(80) })).json()).toMatchObject({ key_version: 3 });
    expect((await raw('petra', cf, 3)).statusCode).toBe(200);

    // The owner chooses the care team alone: the admin stops opening it, and the file waits for a key without them.
    expect((await bb('toma', 'PUT', `${c}/access`, { access: 'care_team' })).statusCode).toBe(403);
    expect((await bb('olga', 'PUT', `${c}/access`, { access: 'everyone' })).json().code).toBe('care_files');
    expect((await bb('olga', 'PUT', `${c}/access`, { access: 'care_team' })).statusCode).toBe(200);
    expect((await bb('toma', 'GET', `${c}/records/${rid}`)).statusCode).toBe(403);
    expect((await bb('petra', 'GET', `${c}/files/${cf}`)).json().file.stale).toBe(true);
    expect((await bb('petra', 'POST', `${c}/files/${cf}/keys`, { version: 4, keys: sealed('petra'), recovery_wrapped: b64(80) })).statusCode).toBe(200);
    expect((await bb('petra', 'DELETE', `${c}/files/${cf}/members/${ids.petra}`)).json().code).toBe('last');
    // The owner, outside the care team now, still gets each version sealed to the recovery key: the clinic's way back with the printed key.
    expect((await bb('olga', 'GET', `${c}/files/${cf}`)).json()).toMatchObject({ access: null, recovery: [{ version: 1 }, { version: 2 }, { version: 3 }, { version: 4 }] });
    expect((await bb('toma', 'GET', `${c}/files/${cf}`)).json()).not.toHaveProperty('recovery');

    // Back to the admins too: they open it again once someone who has the key seals each version to them.
    expect((await bb('olga', 'PUT', `${c}/access`, { access: 'care_team_and_admins' })).statusCode).toBe(200);
    expect((await bb('petra', 'GET', `${c}/files/${cf}`)).json().missing.sort()).toEqual([ids.olga, ids.toma].sort());
    expect((await bb('petra', 'PUT', `${c}/files/${cf}/members/${ids.toma}`, { keys: [{ version: 1, wrapped: b64(80) }, { version: 2, wrapped: b64(80) }] })).statusCode).toBe(400);
    expect((await bb('petra', 'PUT', `${c}/files/${cf}/members/${ids.toma}`, { keys: [1, 2, 3, 4].map(version => ({ version, wrapped: b64(80) })) })).statusCode).toBe(200);
    expect((await bb('toma', 'GET', `${c}/files/${cf}`)).json().keys.map((k: { version: number }) => k.version)).toEqual([1, 2, 3, 4]);
    // Giving what they have already is refused, and logs nothing.
    expect((await bb('petra', 'PUT', `${c}/files/${cf}/members/${ids.toma}`, { keys: [1, 2, 3, 4].map(version => ({ version, wrapped: b64(80) })) })).json().code).toBe('has_key');
    const actions = (await bb('olga', 'GET', `${c}/log`)).json().log.map((e: { action: string }) => e.action);
    expect(actions).toEqual(expect.arrayContaining(['file_created', 'asked', 'ask_given', 'care_added', 'care_removed', 'file_rotated', 'access_changed']));

    // The admin's account deleted: what was sealed to them goes, and the file waits for a key without them.
    await deleteAccount((await getAccountsStore().users.findByEmail('toma-bb@example.com'))!.id);
    expect((await bb('petra', 'GET', `${c}/files/${cf}`)).json().file.stale).toBe(true);

    // A clinic that opens every file to everyone has no care files.
    const open = (await bb('radu', 'POST', '/api/backbone/clinics', { name: 'Cabinet Deschis', access: 'everyone', public_key: b64(32), wrapped: b64(80), recovery_key: b64(32), recovery_wrapped: b64(80) })).json().clinic;
    expect((await bb('radu', 'POST', `/api/backbone/clinics/${open.id}/files`, { care_team: [], keys: [], recovery_wrapped: b64(80) })).json().code).toBe('everyone');
  });

  it('passes the clinic on when its owner’s account is deleted, and removes one with nobody else in it, with its records', async () => {
    const alone = (await bb('bogdan', 'POST', '/api/backbone/clinics', { name: 'Cabinet Bogdan', public_key: b64(32), wrapped: b64(80), recovery_key: b64(32), recovery_wrapped: b64(80) })).json().clinic.id;
    const r = (await bb('bogdan', 'POST', `/api/backbone/clinics/${alone}/files/f-1/records`, randomBytes(100), { 'content-type': 'application/octet-stream', 'x-key-version': '1' })).json().record.id;
    const s = getAccountsStore();
    await deleteAccount((await s.users.findByEmail('ana-bb@example.com'))!.id);
    const after = (await bb('bogdan', 'GET', `/api/backbone/clinics/${clinicId}`)).json();
    expect(after.me).toMatchObject({ role: 'owner' });
    expect(after.recovery).toBeDefined();
    expect((await bb('bogdan', 'GET', `/api/backbone/clinics/${clinicId}/log`)).json().log.map((e: { action: string }) => e.action)).toEqual(expect.arrayContaining(['owner_changed', 'account_deleted']));
    await deleteAccount((await s.users.findByEmail('bogdan-bb@example.com'))!.id);
    expect(await objects().get(`backbone/${alone}/${r}`)).toBeNull();
    expect(await objects().get(`backbone/${clinicId}/${recordId}`)).toBeNull();
  });
});
