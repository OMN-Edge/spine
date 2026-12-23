import { sealedBody } from './helpers/sealed.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import { getAccountsStore } from 'spine-core/store/index.js';
import { buildTestApp, loginAs } from './helpers/app.js';
import { createTestUser, giveJob } from './helpers/seed.js';
import { appKeys, assertionOf, dropboxCertificateOf } from './helpers/app-keys.js';
import { auth, codeOf, openSession, redeemClinic } from './helpers/dpop.js';
import { deleteAccount } from '../identity/index.js';
import { resetMailer, type Mailer, type MailMessage } from '../mail/index.js';

/**
 * Who works at an app's clinics, told to the app's server by Spine (SECURITY.md M-62, docs/integrations.md step 8, docs/clinic-backbone.md "People"):
 * the `spine_clinics` claim of a clinic sign-in's ID token, the feed's `member_added`, `member_role` and `member_removed`, and the members route the app
 * reads with its own key; and a member's role changed in place, with what the new role may not open going as when someone leaves. Names and keys are
 * invented.
 */
const BACK = 'https://clinic-app.example/after-spine';
const b64 = (n: number) => randomBytes(n).toString('base64url');
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
const claimsOf = (idToken: string) => JSON.parse(Buffer.from(idToken.split('.')[1], 'base64url').toString());

describe('who works at an app’s clinics', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  let issuer = '';
  const apps: Record<string, string> = {};
  const keys = { main: appKeys(), other: appKeys() };
  const cookies: Record<string, string> = {};
  const sessions: Record<string, string> = {};
  const subs: Record<string, string> = {};
  let sent: MailMessage[] = [];
  const mailer: Mailer = { get enabled() { return true; }, async send(m) { sent.push(m); } };
  beforeEach(() => { sent = []; resetMailer(mailer); });
  const WHO = ['dev', 'desk', 'oana', 'paul', 'rita', 'sorin', 'tudor'];

  beforeAll(async () => {
    app = await buildTestApp({ admin: { admins: () => new Set(['desk-mb@example.com']), secondStep: false } });
    for (const who of WHO) await createTestUser(`${who}-mb@example.com`);
    await giveJob('desk-mb@example.com', { support: true }, false);
    for (const who of WHO) cookies[who] = await loginAs(app, `${who}-mb@example.com`);
    for (const [name, k] of [['Clinica Membrilor', keys.main], ['Alta', keys.other]] as const) {
      const made = (await app.inject({ method: 'POST', url: '/api/clinic-apps', headers: { cookie: cookies.dev }, payload: { name, redirect_uris: [BACK], sign_key: k.x, box_key: b64(32) } })).json();
      await app.inject({ method: 'POST', url: `/api/admin/clinic-apps/${made.app.id}/decision`, headers: { cookie: cookies.desk }, payload: { decision: 'open' } });
      apps[name] = made.app.id;
    }
    issuer = (await app.inject({ method: 'GET', url: '/.well-known/openid-configuration' })).json().issuer;
  });
  afterAll(async () => { resetMailer(); await app.close(); });

  let from = 0;
  /** A person of the clinic signs in from their page: the ID token's claims (what the app's server checks), and a session for the page. */
  const signIn = async (who: string, appName = 'Clinica Membrilor', scope = ['openid', 'clinic']) => {
    const verifier = b64(48);
    const consent = (await app.inject({ method: 'POST', url: '/api/oauth/consent', headers: { cookie: cookies[who], 'x-forwarded-for': `10.12.0.${++from}` }, payload: { version: 0, client_id: apps[appName], redirect_uri: BACK, scope, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', sealed: null } })).json();
    const form = { code: codeOf(consent.redirect), client_id: apps[appName], redirect_uri: BACK, code_verifier: verifier };
    if (!scope.includes('clinic')) {
      const t = (await app.inject({ method: 'POST', url: '/api/oauth/token', headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: new URLSearchParams({ grant_type: 'authorization_code', ...form }).toString() })).json();
      return { claims: claimsOf(t.id_token), session: '' };
    }
    const page = await redeemClinic(app, form);
    const session = (await openSession(app, page.tokens.access_token, page.key)).json().session as string;
    return { claims: claimsOf(String(page.tokens.id_token)), session };
  };
  const bb = async (who: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown) =>
    app.inject({ method, url, headers: auth(sessions[who], method, url), ...(payload !== undefined ? { payload: (await sealedBody(method, url, payload)) as Record<string, unknown> } : {}) });
  const asApp = (path: string, key = keys.main, appName = 'Clinica Membrilor', aud = path) =>
    app.inject({ method: 'GET', url: path, headers: { authorization: `Bearer ${assertionOf(key.privateKey, apps[appName], issuer, aud)}` } });
  const feed = async () => { await wait(2_100); return (await asApp('/api/apps/events')).json().events as Array<Record<string, unknown>>; };

  let c = '', clinicId = '', otherClinic = '';
  const ids: Record<string, string> = {};

  it('names no clinic in the ID token of a person who is in none, and has no such claim for a patient’s sign-in', async () => {
    const first = await signIn('oana');
    expect(first.claims.spine_clinics).toEqual([]);
    sessions.oana = first.session;
    subs.oana = first.claims.sub;
    expect((await signIn('tudor', 'Clinica Membrilor', ['openid', 'email'])).claims).not.toHaveProperty('spine_clinics');
  });

  it('tells the feed who joined, and names in the ID token each clinic of this app with the person’s role, and no other app’s', async () => {
    const made = (await bb('oana', 'POST', '/api/backbone/clinics', { name: 'Clinica Membrilor', public_key: b64(32), wrapped: b64(80), recovery_key: b64(32), recovery_wrapped: b64(80) })).json();
    clinicId = made.clinic.id; ids.oana = made.member.id;
    c = `/api/backbone/clinics/${clinicId}`;
    for (const [who, role] of [['paul', 'admin'], ['rita', 'doctor'], ['sorin', 'doctor']] as const) {
      const s = await signIn(who);
      sessions[who] = s.session; subs[who] = s.claims.sub;
      const { code } = (await bb('oana', 'POST', `${c}/invites`, { role })).json();
      ids[who] = (await bb(who, 'POST', '/api/backbone/invites/accept', { code, public_key: b64(32) })).json().me.id;
    }
    // Rita is also in a clinic of another app, which this app is not told of.
    const elsewhere = await signIn('rita', 'Alta');
    sessions.ritaAlta = elsewhere.session;
    otherClinic = (await bb('ritaAlta', 'POST', '/api/backbone/clinics', { name: 'Alta', public_key: b64(32), wrapped: b64(80), recovery_key: b64(32), recovery_wrapped: b64(80) })).json().clinic.id;
    expect((await signIn('rita')).claims.spine_clinics).toEqual([{ id: clinicId, member: ids.rita, role: 'doctor' }]);
    expect((await signIn('oana')).claims.spine_clinics).toEqual([{ id: clinicId, member: ids.oana, role: 'owner' }]);
    const events = (await feed()).filter(e => String(e.kind).startsWith('member_'));
    expect(events.map(e => [e.kind, e.sub, e.clinic, e.member, e.role])).toEqual([
      ['member_added', subs.oana, clinicId, ids.oana, 'owner'], ['member_added', subs.paul, clinicId, ids.paul, 'admin'],
      ['member_added', subs.rita, clinicId, ids.rita, 'doctor'], ['member_added', subs.sorin, clinicId, ids.sorin, 'doctor'],
    ]);
    expect(events.some(e => e.clinic === otherClinic)).toBe(false);
  });

  it('answers the app’s key with one of its clinics’ members, and nothing for another app’s clinic or without its key', async () => {
    const path = `/api/backbone/apps/clinics/${clinicId}/members`;
    const ok = await asApp(path);
    expect(ok.statusCode).toBe(200);
    expect(ok.json().members.map((m: { member: string; sub: string; role: string }) => [m.member, m.sub, m.role])).toEqual(expect.arrayContaining([[ids.oana, subs.oana, 'owner'], [ids.rita, subs.rita, 'doctor']]));
    expect(JSON.stringify(ok.json())).not.toMatch(/public_key|wrapped|@example/);
    expect((await asApp(`/api/backbone/apps/clinics/${otherClinic}/members`)).statusCode).toBe(404);
    expect((await asApp(path, keys.other)).statusCode).toBe(401);
    expect((await asApp(path, keys.main, 'Clinica Membrilor', `/api/backbone/apps/clinics/${otherClinic}/members`)).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: path })).statusCode).toBe(401);
  });

  it('changes a role only as who may invite may, never to or from owner, nor one’s own', async () => {
    expect((await bb('paul', 'PUT', `${c}/members/${ids.rita}/role`, { role: 'admin' })).statusCode).toBe(400);
    expect((await bb('paul', 'PUT', `${c}/members/${ids.oana}/role`, { role: 'doctor' })).statusCode).toBe(404);
    expect((await bb('paul', 'PUT', `${c}/members/${ids.paul}/role`, { role: 'doctor' })).statusCode).toBe(404);
    expect((await bb('oana', 'PUT', `${c}/members/${ids.rita}/role`, { role: 'owner' })).statusCode).toBe(400);
    expect((await bb('rita', 'PUT', `${c}/members/${ids.sorin}/role`, { role: 'desk' })).statusCode).toBe(403);
    expect((await bb('oana', 'PUT', `${c}/members/${ids.rita}/role`, { role: 'doctor' })).json().code).toBe('same_role');
  });

  it('moves a doctor to the front desk off every care team, with the files and the drop box they held keys of waiting for a new version, and tells them and the app', async () => {
    // A care file with Rita on its care team (opened by the owner and the admin too), and the drop box sealed to its reviewers.
    const openers = [ids.oana, ids.paul, ids.rita];
    const file = (await bb('oana', 'POST', `${c}/files`, { care_team: [ids.rita], keys: openers.map(m => ({ member_id: m, wrapped: b64(80) })), recovery_wrapped: b64(80) })).json().file;
    const dropKey = b64(32);
    expect((await bb('oana', 'POST', `${c}/dropbox`, { version: 1, public_key: dropKey, certificate: dropboxCertificateOf(keys.main.privateKey, apps['Clinica Membrilor'], clinicId, 1, dropKey), wrapped: [ids.oana, ids.paul, ids.rita, ids.sorin].map(m => ({ member_id: m, wrapped: b64(80) })) })).statusCode).toBe(200);
    sent = [];
    const changed = await bb('paul', 'PUT', `${c}/members/${ids.rita}/role`, { role: 'desk' });
    expect(changed.json()).toEqual({ ok: true, role: 'desk' });
    const s = getAccountsStore().backbone;
    expect(await s.careTeam(clinicId, file.file_id)).toEqual([]);
    expect((await s.file(clinicId, file.file_id))?.stale).toBeTruthy();
    expect((await s.clinicById(clinicId))?.dropbox_stale).toBe(true);
    expect((await s.dropboxKeysOf(clinicId, ids.rita)).length).toBe(0);
    // Still the same member, still in the clinic, with the clinic's key: who they are and what they did stay.
    expect((await s.members(clinicId)).find(m => m.id === ids.rita)).toMatchObject({ state: 'active', role: 'desk' });
    expect(sent.map(m => [m.to, m.subject])).toEqual([['rita-mb@example.com', 'Your role in a clinic changed']]);
    expect(sent[0].text).toContain('paul-mb@example.com');
    expect((await signIn('rita')).claims.spine_clinics).toEqual([{ id: clinicId, member: ids.rita, role: 'desk' }]);
    const roleEvents = (await feed()).filter(e => e.kind === 'member_role');
    expect(roleEvents.map(e => [e.sub, e.member, e.role])).toEqual([[subs.rita, ids.rita, 'desk']]);
  });

  it('moves an admin down to doctor out of the care files the clinic opens to admins, and up again with nothing given until someone seals it', async () => {
    const file = (await bb('oana', 'POST', `${c}/files`, { care_team: [ids.sorin], keys: [ids.oana, ids.paul, ids.sorin].map(m => ({ member_id: m, wrapped: b64(80) })), recovery_wrapped: b64(80) })).json().file;
    expect((await bb('oana', 'PUT', `${c}/members/${ids.paul}/role`, { role: 'doctor' })).statusCode).toBe(200);
    const s = getAccountsStore().backbone;
    expect((await s.file(clinicId, file.file_id))?.stale).toBeTruthy();
    expect((await s.fileKeysOf(clinicId, file.file_id, ids.paul)).length).toBe(0);
    expect((await bb('oana', 'PUT', `${c}/members/${ids.paul}/role`, { role: 'admin' })).statusCode).toBe(200);
    expect((await s.fileKeysOf(clinicId, file.file_id, ids.paul)).length).toBe(0);
  });

  it('takes the invitations an admin made when they move down, so they do not work again if they are made an admin again', async () => {
    const { code } = (await bb('paul', 'POST', `${c}/invites`, { role: 'doctor' })).json();
    expect((await bb('oana', 'PUT', `${c}/members/${ids.paul}/role`, { role: 'doctor' })).statusCode).toBe(200);
    expect((await bb('oana', 'PUT', `${c}/members/${ids.paul}/role`, { role: 'admin' })).statusCode).toBe(200);
    const tudor = await signIn('tudor');
    sessions.tudor = tudor.session;
    expect((await bb('tudor', 'POST', '/api/backbone/invites/accept', { code, public_key: b64(32) })).statusCode).toBe(404);
  });

  it('changes a role only from the role that was checked: one changed meanwhile is left as it is', async () => {
    const s = getAccountsStore().backbone;
    // As an admin's move of a doctor would be, had the owner made that doctor an admin between the check and the change.
    expect(await s.setRole(clinicId, ids.paul, 'doctor', 'desk', new Date().toISOString())).toBeNull();
    expect((await s.members(clinicId)).find(m => m.id === ids.paul)?.role).toBe('admin');
  });

  it('keeps with each record the role its writer held when it was stored, and logs the roles a joining or a change gives', async () => {
    const url = `${c}/files/desk-roles/records`;
    const write = () => app.inject({ method: 'POST', url, headers: { ...auth(sessions.sorin, 'POST', url), 'content-type': 'application/octet-stream', 'x-key-version': '1' }, payload: randomBytes(64) });
    expect((await write()).statusCode).toBe(200);
    expect((await bb('oana', 'PUT', `${c}/members/${ids.sorin}/role`, { role: 'desk' })).statusCode).toBe(200);
    expect((await write()).statusCode).toBe(200);
    // Moved back, for the tests after: the records keep what they were written as.
    expect((await bb('oana', 'PUT', `${c}/members/${ids.sorin}/role`, { role: 'doctor' })).statusCode).toBe(200);
    const listed = (await bb('rita', 'GET', url)).json().records as Array<{ created_by: string; created_by_role: string }>;
    expect(listed.map(r => [r.created_by, r.created_by_role])).toEqual([[ids.sorin, 'desk'], [ids.sorin, 'doctor']]);
    const log = (await bb('oana', 'GET', `${c}/log`)).json().log as Array<Record<string, unknown>>;
    const about = (action: string, target: string | null) => log.filter(e => e.action === action && (e.action === 'joined' ? e.member_id : e.target_id) === target).map(e => [e.role_before, e.role_after]);
    expect(about('role_changed', ids.sorin)).toEqual([['desk', 'doctor'], ['doctor', 'desk']]);
    expect(about('joined', ids.rita)).toEqual([[null, 'doctor']]);
    expect(log.find(e => e.action === 'created')).toMatchObject({ role_before: null, role_after: 'owner' });
    expect(log.find(e => e.action === 'write')).toMatchObject({ role_before: null, role_after: null });
  });

  it('tells the app who left, removed or with their account deleted, and that the clinic’s next member owns it', async () => {
    const paulWas = (await getAccountsStore().backbone.members(clinicId)).find(m => m.id === ids.paul)!.role;
    expect(paulWas).not.toBe('owner');
    expect((await bb('oana', 'DELETE', `${c}/members/${ids.sorin}`)).statusCode).toBe(200);
    await deleteAccount((await getAccountsStore().users.findByEmail('oana-mb@example.com'))!.id);
    // The deleted account's own events go with it (what the app had read, it read); what is told of its leaving stays, without the account.
    const events = (await feed()).filter(e => String(e.kind).startsWith('member_')).slice(-3);
    // The account's leaving and the hand-over are told in the same moment, in either order.
    const told = events.map(e => [e.kind, e.sub, e.member, e.role, e.reason ?? null]);
    expect(told[0]).toEqual(['member_removed', subs.sorin, ids.sorin, 'doctor', 'removed']);
    expect(told.slice(1)).toEqual(expect.arrayContaining([['member_removed', subs.oana, ids.oana, 'owner', 'account_deleted'], ['member_role', subs.paul, ids.paul, 'owner', null]]));
    expect((await signIn('paul')).claims.spine_clinics).toEqual([{ id: clinicId, member: ids.paul, role: 'owner' }]);
    // The clinic's log says the role its next owner had before.
    sessions.paul = (await signIn('paul')).session;
    const passed = ((await bb('paul', 'GET', `${c}/log`)).json().log as Array<Record<string, unknown>>).find(e => e.action === 'owner_changed');
    expect(passed).toMatchObject({ target_id: ids.paul, role_before: paulWas, role_after: 'owner' });
  });
});
