import { resetMailer, type MailMessage } from '../mail/index.js';
import { sealedBody } from './helpers/sealed.js';
import { auth } from './helpers/dpop.js';
import { signInStaff } from './helpers/staff.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import { getAccountsStore } from 'spine-core/store/index.js';
import { buildTestApp, loginAs } from './helpers/app.js';
import { createTestUser, giveJob } from './helpers/seed.js';

/**
 * A clinic member's new key pair, the clinic handed to an admin, and the printed recovery key replaced (docs/clinic-backbone.md, steps 7
 * and 8; SECURITY.md M-62), played from a clinic app's side through the composed app. The keys are random bytes: the server never opens them. Names are invented.
 */
const BACK = 'https://clinic-app.example/after-spine';
const b64 = (n: number) => randomBytes(n).toString('base64url');
const slot = () => b64(16);

describe('a clinic’s keys: made again, handed over, recovered with a new paper', () => {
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
  beforeAll(() => resetMailer({ get enabled() { return true; }, async send(m) { sent.push(m); } }));
  afterAll(async () => { resetMailer(); await app.close(); });

  const signIn = async (who: string) => { sessions[who] = (await signInStaff(app, appId, `${who}-keys@example.com`)).session; };
  const bb = async (who: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown) =>
    app.inject({ method, url, headers: { ...auth(sessions[who], method, url), origin: 'https://clinic-app.example' }, ...(payload !== undefined ? { payload: (await sealedBody(method, url, payload)) as Record<string, unknown> } : {}) });
  const logOf = async (clinic: string) => (await bb('irina', 'GET', `/api/backbone/clinics/${clinic}/log`)).json().log as Array<{ action: string; member_id: string; target_id: string | null }>;

  let clinic = '';
  const sent: MailMessage[] = [];
  const members: Record<string, string> = {};

  it('keeps the label a member’s key is made from, and gives it back to them alone', async () => {
    await signIn('irina');
    const body = { name: 'Cabinet Irina', public_key: b64(32), wrapped: b64(80), recovery_key: b64(32), recovery_wrapped: b64(80) };
    const irinaSlot = slot();
    // A key made on one device, from nothing a person's other devices have, is refused.
    for (const key_slot of [null, 'short', 7]) expect((await bb('irina', 'POST', '/api/backbone/clinics', { ...body, key_slot })).statusCode).toBe(400);
    const made = (await bb('irina', 'POST', '/api/backbone/clinics', { ...body, key_slot: irinaSlot })).json();
    expect(made.member).toMatchObject({ role: 'owner' });
    clinic = made.clinic.id;
    members.irina = made.member.id;
    // On another device, with no more than the sign-in: every clinic's label is there.
    await signIn('irina');
    expect((await bb('irina', 'GET', '/api/backbone/clinics')).json().clinics[0].me).toMatchObject({ id: members.irina, key_slot: irinaSlot });
    const read = (await bb('irina', 'GET', `/api/backbone/clinics/${clinic}`)).json();
    expect(read.me.key_slot).toBe(irinaSlot);
    expect(read.members[0]).not.toHaveProperty('key_slot');
    expect(read.clinic).toMatchObject({ recovery_key: body.recovery_key, recovery_set: 1 });
    expect(read.recovery_made_by_another).toBe(false);
  });

  it('lets a member make a new key soon after signing in, sealing again exactly what they hold', async () => {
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
    // Not from a page signed in a while ago: whoever holds the session could put a key of their own in her place.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 11 * 60_000 });
    try { expect((await rekey('nora', { wrapped: [{ version: 1, wrapped: b64(80) }] })).json()).toMatchObject({ code: 'recent' }); } finally { vi.useRealTimers(); }
    // Versions she holds, each once; a file she holds none of, or not every version she holds of one, is refused; and so is leaving out a file nobody else would open.
    expect((await rekey('nora', { wrapped: [{ version: 1, wrapped: b64(80) }, { version: 1, wrapped: b64(80) }] })).statusCode).toBe(400);
    expect((await rekey('nora', { wrapped: [{ version: 1, wrapped: b64(80) }], files: [{ file_id: 'not-hers', keys: [{ version: 1, wrapped: b64(80) }] }] })).json()).toMatchObject({ code: 'files' });
    expect((await rekey('nora', { wrapped: [{ version: 1, wrapped: b64(80) }], files: [{ file_id: file, keys: [{ version: 1, wrapped: b64(80) }] }], key_slot: slot() })).json()).toEqual({ ok: true });
    // Her care file's key was sealed to the new key pair: she holds it still, and nobody waits to give it to her.
    const opened = (await bb('nora', 'GET', `/api/backbone/clinics/${clinic}/files/${file}`)).json();
    expect(opened.keys).toHaveLength(1);
    expect(opened.missing).toEqual([]);
    // Again (from a new sign-in: five new key pairs an hour for a session), without sending the file: it waits to be sealed to her by someone who opens it.
    await signIn('nora');
    expect((await rekey('nora', { wrapped: [{ version: 1, wrapped: b64(80) }] })).json()).toEqual({ ok: true });
    expect((await bb('irina', 'GET', `/api/backbone/clinics/${clinic}/files/${file}`)).json().missing).toEqual([members.nora]);
    expect((await logOf(clinic)).filter(e => e.member_id === members.nora).map(e => e.action)).toContain('rekeyed');
  });

  it('tells the member, the owner and the app when a member’s key changes', async () => {
    const feed = await getAccountsStore().apps.feed(appId, ['member_key'], null, '2000-01-01T00:00:00.000Z', '2999-01-01T00:00:00.000Z', 50);
    expect(feed.map(e => e.kind)).toContain('member_key');
    // Irina owns the clinic, and Nora whose key it is: both are told by mail.
    expect(sent.filter(m => m.to === 'irina-keys@example.com').length).toBeGreaterThan(0);
    expect(sent.filter(m => m.to === 'nora-keys@example.com').length).toBeGreaterThan(0);
    expect(sent.every(m => m.text.includes('Cabinet Irina'))).toBe(true);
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
