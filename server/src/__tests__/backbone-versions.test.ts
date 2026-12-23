import { auth, codeOf, openSession, redeemClinic } from './helpers/dpop.js';
import { appKeys, dropboxCertificateOf } from './helpers/app-keys.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import { getAccountsStore } from 'spine-core/store/index.js';
import { buildTestApp, loginAs } from './helpers/app.js';
import { createTestUser, giveJob } from './helpers/seed.js';

/**
 * What Spine asks of, and gives back with, each version of a clinic's or a care file's key, so that a device can tell one the clinic's people made from one Spine made up
 * (docs/clinic-backbone.md, "Which versions a device believes"; SECURITY.md M-62): the clinic's id, the marks, the link to an earlier version, the public key each copy was sealed to, and who lacks
 * a version. The devices' own checks are the client package's, tested in its repository, and `web/src/crypto/backbone.test.ts` makes the guide's values; here they are random. Names are invented.
 */
const BACK = 'https://clinic-app.example/after-spine';
const b64 = (n: number) => randomBytes(n).toString('base64url');
type Who = 'ana' | 'bogdan' | 'carmen';

describe('the versions of a clinic’s keys', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  let appId = '', clinic = '', c = '', file = '';
  const signer = appKeys();
  const cookies: Record<string, string> = {}, sessions: Record<string, string> = {}, user: Record<string, string> = {}, id: Record<string, string> = {}, pk: Record<string, string> = {}, mark: Record<string, string> = {};
  const link = (follows: number) => ({ follows, proof: b64(32) });
  const to = (...who: Who[]) => who.map(w => ({ member_id: id[w], public_key: pk[w], wrapped: b64(80) }));
  /** The same, with one copy sealed to a public key that is not the member's. */
  const swapped = (...who: Who[]) => to(...who).map((k, n) => (n === 0 ? { ...k, public_key: b64(32) } : k));
  const bb = (who: Who, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown) =>
    app.inject({ method, url, headers: auth(sessions[who], method, url), ...(payload !== undefined ? { payload: payload as Record<string, unknown> } : {}) });
  const answer = async (r: ReturnType<typeof bb>) => { const x = await r; return [x.statusCode, x.json().code ?? null]; };
  const without = (o: Record<string, unknown>, key: string) => Object.fromEntries(Object.entries(o).filter(([k]) => k !== key));

  beforeAll(async () => {
    app = await buildTestApp({ admin: { admins: () => new Set(['admin-ver@example.com']), secondStep: false } });
    for (const who of ['dev', 'desk', 'ana', 'bogdan', 'carmen', 'admin']) user[who] = (await createTestUser(`${who}-ver@example.com`)).id;
    await giveJob('desk-ver@example.com', { support: true }, false);
    for (const who of ['dev', 'desk', 'ana', 'bogdan', 'carmen']) cookies[who] = await loginAs(app, `${who}-ver@example.com`);
    const made = (await app.inject({ method: 'POST', url: '/api/clinic-apps', headers: { cookie: cookies.dev }, payload: { name: 'Cabinet Versiuni', redirect_uris: [BACK], sign_key: signer.x, box_key: b64(32) } })).json();
    await app.inject({ method: 'POST', url: `/api/admin/clinic-apps/${made.app.id}/decision`, headers: { cookie: cookies.desk }, payload: { decision: 'open' } });
    appId = made.app.id;
    for (const who of ['ana', 'bogdan', 'carmen']) {
      await getAccountsStore().users.setEmailSecondFactor(user[who], true);
      const verifier = b64(48);
      const consent = (await app.inject({ method: 'POST', url: '/api/oauth/consent', headers: { cookie: cookies[who] }, payload: { version: 0, client_id: appId, redirect_uri: BACK, scope: ['openid', 'clinic'], code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', sealed: null } })).json();
      sessions[who] = (await openSession(app, (await redeemClinic(app, { code: codeOf(consent.redirect), client_id: appId, redirect_uri: BACK, code_verifier: verifier })).tokens.access_token)).json().session;
      pk[who] = b64(32);
      mark[who] = b64(32);
    }
  });
  afterAll(async () => { await app.close(); });

  it('takes a clinic, and a member, only with their marks, and gives each mark back to its own member alone', async () => {
    const body = { name: 'Cabinet Versiuni', public_key: pk.ana, wrapped: b64(80), start_mark: mark.ana, recovery_key: b64(32), recovery_wrapped: b64(80), recovery_mark: b64(32) };
    for (const m of ['start_mark', 'recovery_mark']) {
      expect(await answer(bb('ana', 'POST', '/api/backbone/clinics', without(body, m)))).toEqual([400, 'mark']);
      expect(await answer(bb('ana', 'POST', '/api/backbone/clinics', { ...body, [m]: 'short' }))).toEqual([400, 'mark']);
    }
    const made = (await bb('ana', 'POST', '/api/backbone/clinics', body)).json();
    clinic = made.clinic.id; c = `/api/backbone/clinics/${clinic}`; id.ana = made.member.id;
    // The id is made from what the device made, so its marks could name the clinic before Spine answered; the same set-up sent again makes no second clinic.
    expect(clinic).toBe(createHash('blake2b512').update(['spine-clinic-id:v1', body.public_key, body.wrapped, body.recovery_key, body.recovery_wrapped].join('\n')).digest().subarray(0, 16).toString('base64url'));
    expect(await answer(bb('ana', 'POST', '/api/backbone/clinics', body))).toEqual([409, 'exists']);
    const code = (await bb('ana', 'POST', `${c}/invites`, { role: 'admin' })).json().code;
    expect(await answer(bb('bogdan', 'POST', '/api/backbone/invites/accept', { code, public_key: pk.bogdan }))).toEqual([400, 'mark']);
    // Refused before it is spent: the invitation still works with the mark.
    id.bogdan = (await bb('bogdan', 'POST', '/api/backbone/invites/accept', { code, public_key: pk.bogdan, start_mark: mark.bogdan })).json().me.id;
    const mine = (await bb('bogdan', 'GET', c)).json();
    expect(mine.me.start_mark).toBe(mark.bogdan);
    expect(mine).not.toHaveProperty('recovery_mark');
    expect(JSON.stringify(mine.members)).not.toContain('mark');
    const owner = (await bb('ana', 'GET', c)).json();
    expect([owner.me.start_mark, owner.recovery_mark]).toEqual([mark.ana, body.recovery_mark]);
    // He has no version yet: the owner is told who lacks one; an admin only of those an admin gives keys to, not of himself.
    expect([owner.missing, mine.missing]).toEqual([[id.bogdan], []]);
  });

  it('makes a new version only with its link, by someone who holds the version it follows, and gives the link back with the key', async () => {
    const next = { version: 2, link: link(1), wrapped: to('ana', 'bogdan'), recovery_wrapped: b64(80) };
    expect(await answer(bb('ana', 'POST', `${c}/keys`, without(next, 'link')))).toEqual([400, 'link']);
    for (const bad of [link(2), link(0), { follows: 1 }, { follows: 1, proof: 'x' }, { follows: '1', proof: b64(32) }]) expect(await answer(bb('ana', 'POST', `${c}/keys`, { ...next, link: bad }))).toEqual([400, 'link']);
    // An admin who was given no version yet makes none; the owner, who may have only the printed key in hand, does.
    expect(await answer(bb('bogdan', 'POST', `${c}/keys`, next))).toEqual([409, 'no_key']);
    expect((await bb('ana', 'POST', `${c}/keys`, next)).json()).toMatchObject({ key_version: 2 });
    const owner = (await bb('ana', 'GET', c)).json();
    for (const list of [owner.keys, owner.recovery]) expect(list).toEqual([{ version: 1, wrapped: expect.any(String) }, { version: 2, wrapped: expect.any(String), link: next.link }]);
    // He holds the latest and not the first, which he checks the latest from: he lacks one still, and the clinic is not his to be handed.
    expect(owner.missing).toEqual([id.bogdan]);
    expect(await answer(bb('ana', 'POST', `${c}/owner`, { member_id: id.bogdan }))).toEqual([409, 'no_key']);
  });

  it('refuses a key sealed to a public key that is not the member’s now, wherever one is sealed', async () => {
    const give = `${c}/members/${id.bogdan}/keys`;
    expect(await answer(bb('ana', 'PUT', give, { version: 1, wrapped: b64(80) }))).toEqual([400, 'invalid']);
    expect(await answer(bb('ana', 'PUT', give, { version: 1, wrapped: b64(80), public_key: b64(32) }))).toEqual([409, 'changed']);
    expect((await bb('ana', 'PUT', give, { version: 1, wrapped: b64(80), public_key: pk.bogdan })).statusCode).toBe(200);
    expect((await bb('ana', 'GET', c)).json().missing).toEqual([]);

    const v3 = { version: 3, link: link(2), recovery_wrapped: b64(80) };
    expect(await answer(bb('ana', 'POST', `${c}/keys`, { ...v3, wrapped: to('ana', 'bogdan').map(k => without(k, 'public_key')) }))).toEqual([400, 'invalid']);
    expect(await answer(bb('ana', 'POST', `${c}/keys`, { ...v3, wrapped: swapped('bogdan', 'ana') }))).toEqual([409, 'changed']);

    const care = { care_team: [id.ana], recovery_wrapped: b64(80) };
    expect(await answer(bb('ana', 'POST', `${c}/files`, { ...care, keys: swapped('bogdan', 'ana') }))).toEqual([409, 'changed']);
    file = (await bb('ana', 'POST', `${c}/files`, { ...care, keys: to('ana', 'bogdan') })).json().file.file_id;

    const drop = b64(32);
    const dropbox = { version: 1, public_key: drop, certificate: dropboxCertificateOf(signer.privateKey, appId, clinic, 1, drop) };
    expect(await answer(bb('ana', 'POST', `${c}/dropbox`, { ...dropbox, wrapped: swapped('bogdan', 'ana') }))).toEqual([409, 'changed']);
    expect((await bb('ana', 'POST', `${c}/dropbox`, { ...dropbox, wrapped: to('ana', 'bogdan') })).statusCode).toBe(200);
    // Nothing refused left anything behind.
    expect((await bb('ana', 'GET', c)).json().clinic.key_version).toBe(2);
  });

  it('ties a care file’s versions the same way, and names whoever lacks any of them', async () => {
    const f = `${c}/files/${file}`;
    const code = (await bb('ana', 'POST', `${c}/invites`, { role: 'admin' })).json().code;
    id.carmen = (await bb('carmen', 'POST', '/api/backbone/invites/accept', { code, public_key: pk.carmen, start_mark: mark.carmen })).json().me.id;
    const next = { version: 2, link: link(1), keys: to('ana', 'bogdan', 'carmen'), recovery_wrapped: b64(80) };
    expect(await answer(bb('bogdan', 'POST', `${f}/keys`, without(next, 'link')))).toEqual([400, 'link']);
    expect(await answer(bb('carmen', 'POST', `${f}/keys`, next))).toEqual([409, 'no_key']);
    expect(await answer(bb('bogdan', 'POST', `${f}/keys`, { ...next, keys: swapped('carmen', 'ana', 'bogdan') }))).toEqual([409, 'changed']);
    expect((await bb('bogdan', 'POST', `${f}/keys`, next)).json()).toMatchObject({ key_version: 2 });
    const read = (await bb('ana', 'GET', f)).json();
    for (const list of [read.keys, read.recovery]) expect(list[1]).toMatchObject({ version: 2, link: next.link });
    expect(read.keys[0]).not.toHaveProperty('link');
    // She has the latest, not the first.
    expect(read.missing).toEqual([id.carmen]);
    const all = { keys: [1, 2].map(version => ({ version, wrapped: b64(80) })) };
    expect(await answer(bb('ana', 'PUT', `${f}/members/${id.carmen}`, all))).toEqual([400, 'invalid']);
    expect(await answer(bb('ana', 'PUT', `${f}/members/${id.carmen}`, { ...all, public_key: pk.ana }))).toEqual([409, 'changed']);
    expect((await bb('ana', 'PUT', `${f}/members/${id.carmen}`, { ...all, public_key: pk.carmen })).statusCode).toBe(200);
    expect((await bb('ana', 'GET', f)).json().missing).toEqual([]);
  });

  it('gives an ask only to the public key the one who asked has now', async () => {
    // Off the file by the owner's choice of who opens files; she asks.
    expect((await bb('ana', 'PUT', `${c}/access`, { access: 'care_team' })).statusCode).toBe(200);
    expect((await bb('ana', 'POST', `${c}/files/${file}/keys`, { version: 3, link: link(2), keys: to('ana'), recovery_wrapped: b64(80) })).statusCode).toBe(200);
    const ask = (await bb('carmen', 'POST', `${c}/files/${file}/asks`)).json().ask.id;
    const given = { hours: 2, keys: [1, 2, 3].map(version => ({ version, wrapped: b64(80) })) };
    expect(await answer(bb('ana', 'POST', `${c}/asks/${ask}/give`, given))).toEqual([400, 'invalid']);
    expect(await answer(bb('ana', 'POST', `${c}/asks/${ask}/give`, { ...given, public_key: b64(32) }))).toEqual([409, 'changed']);
    expect((await bb('ana', 'POST', `${c}/asks/${ask}/give`, { ...given, public_key: pk.carmen })).statusCode).toBe(200);
    expect((await bb('carmen', 'GET', `${c}/files/${file}`)).json()).toMatchObject({ access: 'read', keys: [{ version: 1 }, { version: 2 }, { version: 3 }] });
  });

  it('asks a new mark with a new key pair and with a new printed key, and what was sealed to the old pair meanwhile is refused', async () => {
    const pair = { public_key: b64(32), wrapped: [1, 2].map(version => ({ version, wrapped: b64(80) })) };
    expect(await answer(bb('bogdan', 'PUT', `${c}/me/key`, pair))).toEqual([400, 'mark']);
    expect((await bb('bogdan', 'PUT', `${c}/me/key`, { ...pair, start_mark: b64(32) })).statusCode).toBe(200);
    expect((await bb('bogdan', 'GET', c)).json().me.start_mark).not.toBe(mark.bogdan);
    // An owner's page that read the clinic before he changed his key pair: its new version would open for nobody.
    expect(await answer(bb('ana', 'POST', `${c}/keys`, { version: 3, link: link(2), wrapped: to('ana', 'bogdan', 'carmen'), recovery_wrapped: b64(80) }))).toEqual([409, 'changed']);
    const paper = { recovery_key: b64(32), wrapped: [1, 2].map(version => ({ version, wrapped: b64(80) })) };
    expect(await answer(bb('ana', 'PUT', `${c}/recovery`, paper))).toEqual([400, 'mark']);
    const fresh = b64(32);
    expect((await bb('ana', 'PUT', `${c}/recovery`, { ...paper, recovery_mark: fresh })).statusCode).toBe(200);
    const read = (await bb('ana', 'GET', c)).json();
    expect(read.recovery_mark).toBe(fresh);
    // The proofs are the versions', not the paper's: they stand with the new one.
    expect(read.recovery[1].link).toEqual(read.keys[1].link);
  });

  it('asks nobody for a version the latest does not build on, so one bad version does not keep the clinic from being handed over', async () => {
    const all = async () => (await bb('ana', 'GET', c)).json();
    for (const m of (await all()).members) for (const who of ['ana', 'bogdan', 'carmen'] as const) if (m.id === id[who]) pk[who] = m.public_key;
    const some = (...versions: number[]) => versions.map(version => ({ version, wrapped: b64(80) }));
    for (const version of [1, 2]) await bb('ana', 'PUT', `${c}/members/${id.carmen}/keys`, { version, wrapped: b64(80), public_key: pk.carmen });
    // Version 3 is one the clinic's devices do not believe: whoever makes version 4 follows version 2.
    const set = { recovery_set: 2, recovery_wrapped: b64(80) };
    for (const [version, follows] of [[3, 2], [4, 2]]) expect((await bb('ana', 'POST', `${c}/keys`, { ...set, version, link: link(follows!), wrapped: to('ana', 'bogdan', 'carmen') })).statusCode).toBe(200);
    // A new key pair with the versions that hold: nothing is missing, and the clinic can be handed to him.
    pk.bogdan = b64(32);
    expect((await bb('bogdan', 'PUT', `${c}/me/key`, { public_key: pk.bogdan, start_mark: b64(32), wrapped: some(1, 2, 4) })).statusCode).toBe(200);
    expect((await all()).missing).toEqual([]);
    const paper = { recovery_key: b64(32), recovery_mark: b64(32) };
    expect(await answer(bb('ana', 'PUT', `${c}/recovery`, { ...paper, wrapped: some(1, 2, 3) }))).toEqual([400, 'invalid']);
    expect((await bb('ana', 'PUT', `${c}/recovery`, { ...paper, wrapped: some(1, 2, 4) })).json()).toMatchObject({ recovery_set: 3 });
    // A care file the same: version 5 follows version 3.
    const f = `${c}/files/${file}`;
    for (const [version, follows] of [[4, 3], [5, 3]]) expect((await bb('ana', 'POST', `${f}/keys`, { recovery_set: 3, recovery_wrapped: b64(80), version, link: link(follows!), keys: to('ana') })).statusCode).toBe(200);
    const papers = async () => (await bb('ana', 'GET', f)).json().recovery.map((r: { version: number; recovery_set: number }) => [r.version, r.recovery_set]);
    expect(await answer(bb('ana', 'PUT', `${f}/members/${id.bogdan}`, { keys: some(1, 2, 3, 4), public_key: pk.bogdan }))).toEqual([400, 'invalid']);
    expect((await bb('ana', 'PUT', `${f}/members/${id.bogdan}`, { keys: some(1, 2, 3, 5), public_key: pk.bogdan })).statusCode).toBe(200);
    expect((await bb('ana', 'GET', f)).json()).toMatchObject({ missing: [], recovery_missing: true });
    expect((await bb('ana', 'GET', `${c}/recovery/files`)).json().files).toEqual([file]);
    expect((await bb('ana', 'PUT', `${f}/recovery`, { keys: some(1, 2, 3, 5), recovery_set: 3 })).statusCode).toBe(200);
    expect((await bb('ana', 'GET', f)).json().recovery_missing).toBe(false);
    // Spine cannot tell that version 4 was a bad one: its copy, sealed to an earlier paper, stays.
    expect(await papers()).toEqual([[1, 3], [2, 3], [3, 3], [4, 3], [5, 3]]);
    expect((await bb('ana', 'GET', `${c}/recovery/files`)).json().files).toEqual([]);
    expect((await bb('bogdan', 'PUT', `${c}/me/key`, { public_key: pk.bogdan, start_mark: b64(32), wrapped: some(1, 2, 4), files: [{ file_id: file, keys: some(1, 2, 3, 5) }] })).statusCode).toBe(200);
    // A new paper again, and the file sealed to it without version 4: what the paper before holds of it is kept, and of the others goes.
    expect((await bb('ana', 'PUT', `${c}/recovery`, { ...paper, recovery_key: b64(32), wrapped: some(1, 2, 4) })).json()).toMatchObject({ recovery_set: 4 });
    expect((await bb('ana', 'GET', c)).json().recovery.map((r: { version: number }) => r.version)).toEqual([1, 2, 3, 4]);
    expect((await bb('ana', 'PUT', `${f}/recovery`, { keys: some(1, 2, 3, 5), recovery_set: 4 })).statusCode).toBe(200);
    expect(await papers()).toEqual([[1, 4], [2, 4], [3, 4], [4, 3], [5, 4]]);
    expect((await bb('ana', 'GET', `${c}/recovery/files`)).json().files).toEqual([]);
    // Carmen holds versions 1 to 4; once she holds only the first, she passes over none she was not given.
    expect((await bb('carmen', 'PUT', `${c}/me/key`, { public_key: pk.carmen, start_mark: b64(32), wrapped: some(1) })).statusCode).toBe(200);
    expect(await answer(bb('carmen', 'POST', `${c}/keys`, { recovery_set: 4, recovery_wrapped: b64(80), version: 5, link: link(1), wrapped: to('ana', 'bogdan', 'carmen') }))).toEqual([409, 'no_key']);
    expect((await bb('ana', 'POST', `${c}/owner`, { member_id: id.bogdan })).statusCode).toBe(200);
  });
});
