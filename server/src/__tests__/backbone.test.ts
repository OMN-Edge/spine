import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
    for (const e of [ADMIN, 'dev-bb@example.com', 'ana-bb@example.com', 'bogdan-bb@example.com', 'desk-bb@example.com']) await createTestUser(e);
    await giveJob('desk-bb@example.com', { support: true }, false);
    desk = await loginAs(app, 'desk-bb@example.com');
    for (const who of ['dev', 'ana', 'bogdan']) cookies[who] = await loginAs(app, `${who}-bb@example.com`);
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
    const consent = (await app.inject({ method: 'POST', url: '/api/oauth/consent', headers: { cookie: cookies[who] }, payload: { client_id: apps[appName], redirect_uri: BACK, scope, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', sealed: null } })).json();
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
    expect((await bb('bogdan', 'POST', `/api/backbone/clinics/${clinicId}/invites`, { role: 'member' })).statusCode).toBe(404);
    const { code } = (await bb('ana', 'POST', `/api/backbone/clinics/${clinicId}/invites`, { role: 'member' })).json();
    expect((await bb('anaOther', 'POST', '/api/backbone/invites/accept', { code, public_key: b64(32) })).statusCode).toBe(404);
    const { code: code2 } = (await bb('ana', 'POST', `/api/backbone/clinics/${clinicId}/invites`, { role: 'member' })).json();
    const joined = (await bb('bogdan', 'POST', '/api/backbone/invites/accept', { code: code2, public_key: b64(32) })).json();
    expect(joined.me).toMatchObject({ role: 'member' });
    expect((await bb('bogdan', 'GET', `/api/backbone/clinics/${clinicId}`)).json()).toMatchObject({ keys: [] });
    expect((await bb('ana', 'PUT', `/api/backbone/clinics/${clinicId}/members/${joined.me.id}/keys`, { version: 1, wrapped: b64(80) })).statusCode).toBe(200);
    const mine = (await bb('bogdan', 'GET', `/api/backbone/clinics/${clinicId}`)).json();
    expect(mine.keys).toEqual([{ version: 1, wrapped: expect.any(String) }]);
    expect(mine).not.toHaveProperty('recovery');
    expect(mine).not.toHaveProperty('members');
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
