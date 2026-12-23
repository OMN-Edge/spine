import { sealedBody } from './helpers/sealed.js';
import { auth, codeOf, openSession, redeemClinic } from './helpers/dpop.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import { getAccountsStore } from 'spine-core/store/index.js';
import { buildTestApp, loginAs } from './helpers/app.js';
import { createTestUser, giveJob } from './helpers/seed.js';

/**
 * A clinic member's key kept in their Spine account, the clinic handed to an admin, and the printed recovery key replaced (docs/clinic-backbone.md, steps 7, 8
 * and 11; SECURITY.md M-62), played from a clinic app's side through the composed app. The keys are random bytes: the server never opens them. Names are invented.
 */
const BACK = 'https://clinic-app.example/after-spine';
const b64 = (n: number) => randomBytes(n).toString('base64url');
const slot = () => b64(16);

describe('a clinic’s keys: kept in an account, handed over, recovered with a new paper', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  let appId = '';
  const cookies: Record<string, string> = {};
  const sessions: Record<string, string> = {};
  const ids: Record<string, string> = {};
  beforeAll(async () => {
    app = await buildTestApp({ admin: { admins: () => new Set(['admin-keys@example.com']), secondStep: false } });
    for (const who of ['dev', 'irina', 'matei', 'nora', 'desk', 'admin']) ids[who] = (await createTestUser(`${who}-keys@example.com`)).id;
    await giveJob('desk-keys@example.com', { support: true }, false);
    for (const who of ['dev', 'irina', 'matei', 'nora', 'desk']) cookies[who] = await loginAs(app, `${who}-keys@example.com`);
    const made = (await app.inject({ method: 'POST', url: '/api/clinic-apps', headers: { cookie: cookies.dev }, payload: { name: 'Cabinet Cheie', redirect_uris: [BACK], sign_key: b64(32), box_key: b64(32) } })).json();
    await app.inject({ method: 'POST', url: `/api/admin/clinic-apps/${made.app.id}/decision`, headers: { cookie: cookies.desk }, payload: { decision: 'open' } });
    appId = made.app.id;
  });
  afterAll(async () => { await app.close(); });

  const consent = (who: string, extra: Record<string, unknown> = {}) => {
    const verifier = b64(48);
    return { verifier, res: app.inject({ method: 'POST', url: '/api/oauth/consent', headers: { cookie: cookies[who] }, payload: { version: 0, client_id: appId, redirect_uri: BACK, scope: ['openid', 'clinic'], code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', sealed: null, ...extra } }) };
  };
  const signIn = async (who: string, extra: Record<string, unknown> = {}) => {
    const { verifier, res } = consent(who, extra);
    const tokens = (await redeemClinic(app, { code: codeOf((await res).json().redirect), client_id: appId, redirect_uri: BACK, code_verifier: verifier })).tokens;
    sessions[who] = (await openSession(app, tokens.access_token)).json().session;
    return tokens as { spine_member_sealed?: string | null; spine_page_sealed?: string | null };
  };
  const bb = async (who: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown) =>
    app.inject({ method, url, headers: { ...auth(sessions[who], method, url), origin: 'https://clinic-app.example' }, ...(payload !== undefined ? { payload: (await sealedBody(method, url, payload)) as Record<string, unknown> } : {}) });
  const secondStep = (who: string, on: boolean) => getAccountsStore().users.setEmailSecondFactor(ids[who], on);
  const logOf = async (clinic: string) => (await bb('irina', 'GET', `/api/backbone/clinics/${clinic}/log`)).json().log as Array<{ action: string; member_id: string; target_id: string | null }>;

  let clinic = '';
  const members: Record<string, string> = {};

  it('keeps a member’s key in their account only with a second step, and says so to the app', async () => {
    await signIn('irina');
    const body = { name: 'Cabinet Irina', public_key: b64(32), wrapped: b64(80), recovery_key: b64(32), recovery_wrapped: b64(80) };
    const irinaSlot = slot();
    // Without a second step at sign-in, a key kept in the account is refused; the device's own key is not.
    expect((await bb('irina', 'POST', '/api/backbone/clinics', { ...body, key_slot: irinaSlot })).json()).toMatchObject({ code: 'second_step' });
    expect((await bb('irina', 'POST', '/api/backbone/clinics', { ...body, key_slot: 'short' })).statusCode).toBe(400);
    await secondStep('irina', true);
    const made = (await bb('irina', 'POST', '/api/backbone/clinics', { ...body, key_slot: irinaSlot })).json();
    expect(made.member).toMatchObject({ role: 'owner', key_kept: true });
    clinic = made.clinic.id;
    members.irina = made.member.id;
    const read = (await bb('irina', 'GET', `/api/backbone/clinics/${clinic}`)).json();
    expect(read.me.key_kept).toBe(true);
    expect(read.clinic).toMatchObject({ recovery_key: body.recovery_key, recovery_set: 1 });
    expect(read.recovery_made_by_another).toBe(false);
    expect((await logOf(clinic)).map(e => e.action)).toEqual(expect.arrayContaining(['created', 'key_kept']));

    // The window asks whether the account may keep keys; the device asks for the labels as it makes the keys, which each clinic's log notes.
    const member = (who: string, open = false) => app.inject({ method: open ? 'POST' : 'GET', url: `/api/oauth/apps/${appId}/member-keys${open ? '/open' : ''}`, headers: who ? { cookie: cookies[who] } : {} });
    expect((await member('irina')).json()).toEqual({ second_step: true });
    expect((await member('matei')).json()).toEqual({ second_step: false });
    expect((await member('')).statusCode).toBe(401);
    expect((await member('irina', true)).json()).toEqual({ slots: [irinaSlot] });
    expect((await member('matei', true)).json()).toMatchObject({ code: 'second_step' });
    expect((await logOf(clinic)).filter(e => e.action === 'key_opened')).toHaveLength(1);
  });

  it('never carries the member’s keys through Spine’s server: a clinic sign-in’s token has none', async () => {
    const tokens = await signIn('irina', { member_sealed: b64(300) });
    expect(tokens).not.toHaveProperty('spine_member_sealed');
    expect(tokens.spine_page_sealed ?? null).toBeNull();
  });

  it('lets a member move their key into their account or back onto a device, sealing again exactly what they hold', async () => {
    await signIn('matei');
    await signIn('nora');
    for (const [who, role] of [['matei', 'admin'], ['nora', 'doctor']] as const) {
      const code = (await bb('irina', 'POST', `/api/backbone/clinics/${clinic}/invites`, { role })).json().code;
      members[who] = (await bb(who, 'POST', '/api/backbone/invites/accept', { code, public_key: b64(32) })).json().me.id;
      expect((await bb('irina', 'PUT', `/api/backbone/clinics/${clinic}/members/${members[who]}/keys`, { version: 1, wrapped: b64(80) })).statusCode).toBe(200);
    }
    // A care file Nora is on.
    const file = (await bb('irina', 'POST', `/api/backbone/clinics/${clinic}/files`, { care_team: [members.nora], keys: [members.irina, members.matei, members.nora].map(m => ({ member_id: m, wrapped: b64(80) })), recovery_wrapped: b64(80) })).json().file.file_id;
    const rekey = (who: string, body: Record<string, unknown>) => bb(who, 'PUT', `/api/backbone/clinics/${clinic}/me/key`, { public_key: b64(32), ...body });
    // A member's new key pair needs a second step at sign-in, kept in the account or not.
    expect((await rekey('nora', { wrapped: [{ version: 1, wrapped: b64(80) }] })).json()).toMatchObject({ code: 'second_step' });
    expect((await rekey('nora', { wrapped: [{ version: 1, wrapped: b64(80) }], key_slot: slot() })).json()).toMatchObject({ code: 'second_step' });
    await secondStep('nora', true);
    // Versions she holds, each once; a file she holds none of, or not every version she holds of one, is refused; and so is leaving out a file nobody else would open.
    expect((await rekey('nora', { wrapped: [{ version: 1, wrapped: b64(80) }, { version: 1, wrapped: b64(80) }] })).statusCode).toBe(400);
    expect((await rekey('nora', { wrapped: [{ version: 1, wrapped: b64(80) }], files: [{ file_id: 'not-hers', keys: [{ version: 1, wrapped: b64(80) }] }] })).json()).toMatchObject({ code: 'files' });
    expect((await rekey('nora', { wrapped: [{ version: 1, wrapped: b64(80) }], files: [{ file_id: file, keys: [{ version: 1, wrapped: b64(80) }] }], key_slot: slot() })).json()).toEqual({ ok: true, key_kept: true });
    // Her care file's key was sealed to the new key pair: she holds it still, and nobody waits to give it to her.
    const opened = (await bb('nora', 'GET', `/api/backbone/clinics/${clinic}/files/${file}`)).json();
    expect(opened.keys).toHaveLength(1);
    expect(opened.missing).toEqual([]);
    // Back onto a device (from a new sign-in: five new key pairs an hour for a session), without sending the file again: it waits to be sealed to her by someone who opens it.
    await signIn('nora');
    expect((await rekey('nora', { wrapped: [{ version: 1, wrapped: b64(80) }] })).json()).toEqual({ ok: true, key_kept: false });
    expect((await bb('irina', 'GET', `/api/backbone/clinics/${clinic}/files/${file}`)).json().missing).toEqual([members.nora]);
    expect((await logOf(clinic)).filter(e => e.member_id === members.nora).map(e => e.action)).toEqual(expect.arrayContaining(['key_kept', 'key_released']));
  });

  it('tells the member, the owner and the app when a member’s key changes', async () => {
    const feed = await getAccountsStore().apps.feed(appId, ['member_key'], null, '2000-01-01T00:00:00.000Z', '2999-01-01T00:00:00.000Z', 50);
    expect(feed.map(e => e.kind)).toContain('member_key');
    // The owner and Nora both see it beside the app, naming the clinic.
    for (const who of ['irina', 'nora']) expect(JSON.stringify((await app.inject({ method: 'GET', url: '/api/app-grants', headers: { cookie: cookies[who] } })).json())).toContain('member_rekeyed');
  });

  it('hands the clinic to an admin who holds its latest key, and tells the new owner the printed key is the old owner’s', async () => {
    // Only the owner, only to an active admin; two at once leave one owner.
    expect((await bb('matei', 'POST', `/api/backbone/clinics/${clinic}/owner`, { member_id: members.matei })).statusCode).toBe(403);
    expect((await bb('irina', 'POST', `/api/backbone/clinics/${clinic}/owner`, { member_id: members.nora })).json()).toMatchObject({ code: 'not_found' });
    const both = await Promise.all([members.matei, members.matei].map(m => bb('irina', 'POST', `/api/backbone/clinics/${clinic}/owner`, { member_id: m })));
    expect(both.filter(r => r.statusCode === 200)).toHaveLength(1);
    expect((await getAccountsStore().backbone.members(clinic)).filter(m => m.role === 'owner').map(m => m.id)).toEqual([members.matei]);
    const asMatei = (await bb('matei', 'GET', `/api/backbone/clinics/${clinic}`)).json();
    expect(asMatei.me.role).toBe('owner');
    expect(asMatei.recovery_made_by_another).toBe(true);
    expect(asMatei.recovery).toHaveLength(1);
    expect((await bb('irina', 'GET', `/api/backbone/clinics/${clinic}`)).json().me.role).toBe('admin');
    expect((await bb('irina', 'GET', `/api/backbone/clinics/${clinic}`)).json()).not.toHaveProperty('recovery');
    const log = (await bb('matei', 'GET', `/api/backbone/clinics/${clinic}/log`)).json().log as Array<{ action: string; target_id: string | null; role_before: string | null; role_after: string | null }>;
    expect(log.find(e => e.action === 'owner_changed')).toMatchObject({ target_id: members.matei, role_before: 'admin', role_after: 'owner' });
    expect(log.find(e => e.action === 'role_changed' && e.target_id === members.irina)).toMatchObject({ role_before: 'owner', role_after: 'admin' });
  });

  it('replaces the printed recovery key: the clinic’s key at once, each care file as whoever holds it seals it again', async () => {
    const files = (await bb('matei', 'GET', `/api/backbone/clinics/${clinic}/recovery/files`)).json();
    expect(files.files).toEqual([]);
    expect(files).not.toHaveProperty('recovery_key');
    const newPaper = b64(32);
    expect((await bb('irina', 'PUT', `/api/backbone/clinics/${clinic}/recovery`, { recovery_key: newPaper, wrapped: [{ version: 1, wrapped: b64(80) }] })).statusCode).toBe(403);
    expect((await bb('matei', 'PUT', `/api/backbone/clinics/${clinic}/recovery`, { recovery_key: newPaper, wrapped: [] })).statusCode).toBe(400);
    expect((await bb('matei', 'PUT', `/api/backbone/clinics/${clinic}/recovery`, { recovery_key: newPaper, wrapped: [{ version: 1, wrapped: b64(80) }] })).json()).toEqual({ ok: true, recovery_set: 2 });
    const read = (await bb('matei', 'GET', `/api/backbone/clinics/${clinic}`)).json();
    expect(read.clinic).toMatchObject({ recovery_key: newPaper, recovery_set: 2 });
    expect(read.recovery_made_by_another).toBe(false);
    // The care file still opens with the old paper until it is sealed again; the owner, or anyone who writes it, can.
    // A write sealed to the old paper, or that does not say which, is refused now.
    expect((await bb('matei', 'POST', `/api/backbone/clinics/${clinic}/files`, { care_team: [members.nora], keys: [members.irina, members.matei, members.nora].map(m => ({ member_id: m, wrapped: b64(80) })), recovery_wrapped: b64(80) })).json()).toMatchObject({ code: 'recovery_changed' });
    expect((await bb('matei', 'POST', `/api/backbone/clinics/${clinic}/files`, { care_team: [members.nora], keys: [members.irina, members.matei, members.nora].map(m => ({ member_id: m, wrapped: b64(80) })), recovery_wrapped: b64(80), recovery_set: 1 })).json()).toMatchObject({ code: 'recovery_changed' });
    const waiting = (await bb('matei', 'GET', `/api/backbone/clinics/${clinic}/recovery/files`)).json();
    expect(waiting).toMatchObject({ recovery_set: 2 });
    expect(waiting.files).toHaveLength(1);
    const file = waiting.files[0];
    const asOwner = (await bb('matei', 'GET', `/api/backbone/clinics/${clinic}/files/${file}`)).json();
    expect(asOwner.recovery).toEqual([expect.objectContaining({ version: 1, recovery_set: 1 })]);
    expect(asOwner.recovery_missing).toBe(true);
    // Nora is on its care team, so she seals it to the new paper: every version, or nothing.
    expect((await bb('nora', 'PUT', `/api/backbone/clinics/${clinic}/files/${file}/recovery`, { keys: [] })).statusCode).toBe(400);
    expect((await bb('nora', 'PUT', `/api/backbone/clinics/${clinic}/files/${file}/recovery`, { keys: [{ version: 1, wrapped: b64(80) }], recovery_set: 2 })).json()).toEqual({ ok: true });
    // What she added stands beside the old paper's copy: a member never takes the owner's way back. The owner's list still shows it, to check and put in place.
    const added = (await bb('matei', 'GET', `/api/backbone/clinics/${clinic}/files/${file}`)).json();
    expect(added.recovery.map((r: { recovery_set: number }) => r.recovery_set).sort()).toEqual([1, 2]);
    expect(added.recovery_missing).toBe(false);
    expect((await bb('nora', 'GET', `/api/backbone/clinics/${clinic}/recovery/files`)).json().files).toEqual([]);
    expect((await bb('matei', 'GET', `/api/backbone/clinics/${clinic}/recovery/files`)).json().files).toEqual([file]);
    const mine = b64(80);
    expect((await bb('matei', 'PUT', `/api/backbone/clinics/${clinic}/files/${file}/recovery`, { keys: [{ version: 1, wrapped: mine }], recovery_set: 2 })).json()).toEqual({ ok: true });
    const after = (await bb('matei', 'GET', `/api/backbone/clinics/${clinic}/files/${file}`)).json();
    expect(after.recovery).toEqual([{ version: 1, wrapped: mine, recovery_set: 2 }]);
    expect((await bb('matei', 'GET', `/api/backbone/clinics/${clinic}/recovery/files`)).json().files).toEqual([]);
    const actions = ((await bb('matei', 'GET', `/api/backbone/clinics/${clinic}/log`)).json().log as Array<{ action: string }>).map(e => e.action);
    expect(actions).toEqual(expect.arrayContaining(['recovery_replaced', 'file_recovery']));
  });
});
