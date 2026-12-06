import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { fakeAuthValue, fakeVaultKeys } from 'spine-core/testing/vault.js';
import { getAccountsStore } from 'spine-core/store/index.js';
import { buildTestApp, loginAs, loginSession } from './helpers/app.js';
import { createTestUser, OWNER_ID } from './helpers/seed.js';
import { verifyToken } from '../relay/token.js';
import { readObject } from '../vault-files.js';
import { resetMailer, type MailMessage } from '../mail/index.js';

const K = (c: string) => c.repeat(100).slice(0, 100);
const WRAPPED = K('w');
const hex = (v: string) => createHash('sha256').update(v).digest('hex');
const INVITE_ID = 'i'.repeat(43);
const PROOF = 'p'.repeat(43);
const PROFILE = 'profile-aaaa-0001';
const OTHER_PROFILE = 'profile-bbbb-0002';

describe('letting another account into a profile', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  let owner: string;
  let guest: string;
  let guestId: string;
  let mails: MailMessage[];
  const saved = { ...process.env };

  beforeAll(async () => {
    mails = [];
    resetMailer({ enabled: true, send: async m => { mails.push(m); } });
    app = await buildTestApp();
    owner = await loginSession(app);
    await app.inject({ method: 'PUT', url: '/api/vault/keys', headers: { cookie: owner }, payload: { auth_value: fakeAuthValue(), keys: fakeVaultKeys() } });
    const u = await createTestUser('guest@spine.test');
    guestId = u.id;
    // The guest's account has a name (its "Me"), which the owner's mail names it by.
    await getAccountsStore().users.setDisplayName(u.id, 'Gina Example');
    guest = await loginAs(app, u.email, u.password);
    await app.inject({ method: 'PUT', url: '/api/vault/keys', headers: { cookie: guest }, payload: { auth_value: fakeAuthValue(), keys: fakeVaultKeys() } });
    await put(owner, PROFILE, 'profile', PROFILE, 'record of the profile');
    await put(owner, 'object-a-0001', 'bundle', PROFILE, 'a record of the profile');
    await put(owner, OTHER_PROFILE, 'profile', OTHER_PROFILE, 'another profile');
    await put(owner, 'object-b-0001', 'bundle', OTHER_PROFILE, 'a record of another');
  });
  afterEach(() => { process.env = { ...saved }; });

  const put = (who: string, id: string, kind: string, profile: string, text: string, base = 0, url = '/api/vault/objects') =>
    app.inject({ method: 'PUT', url: `${url}/${id}`, headers: { cookie: who, 'content-type': 'application/octet-stream', 'x-spine-kind': kind, 'x-spine-profile': profile, 'x-spine-wrapped-key': K('k'), 'x-spine-base-seq': String(base) }, payload: Buffer.from(text) });
  /** The delegate completes a grant (the hello and the pin of the owner's key always come with the key) and the owner confirms the code, which pins and starts it. */
  const BINDING = { hello: K('h'), owner_pin: K('p') };
  const complete = async (who: string, grant: string, key: string, ownerCookie = owner) => {
    const done = await call('PUT', `/api/delegations/${grant}/key`, who, { wrapped_key: key, ...BINDING });
    if (done.statusCode !== 200) return done;
    expect((await call('PUT', `/api/delegations/${grant}/pin`, ownerCookie, { pin: K('n'), activate: true })).statusCode).toBe(200);
    return done;
  };
  const call = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, who: string, payload?: unknown) => app.inject({ method, url, headers: { cookie: who }, payload: payload as object | undefined });
  const invite = (role = 'guardian', id = INVITE_ID, proof = PROOF, who = owner) => call('POST', '/api/delegations/invites', who, { id, profile_id: PROFILE, role, wrapped: WRAPPED, proof_hash: hex(proof), owner_blob: K('o') });
  let grantId = '';

  it('is made by the owner, for a profile that is theirs, and shows to no one else', async () => {
    expect((await call('POST', '/api/delegations/invites', owner, { id: INVITE_ID, profile_id: 'profile-nope-0000', role: 'guardian', wrapped: WRAPPED, proof_hash: hex(PROOF), owner_blob: K('o') })).statusCode).toBe(404);
    expect((await call('POST', '/api/delegations/invites', owner, { id: 'short', profile_id: PROFILE, role: 'guardian', wrapped: WRAPPED, proof_hash: hex(PROOF), owner_blob: K('o') })).statusCode).toBe(400);
    expect((await call('POST', '/api/delegations/invites', owner, { id: INVITE_ID, profile_id: PROFILE, role: 'owner', wrapped: WRAPPED, proof_hash: hex(PROOF), owner_blob: K('o') })).statusCode).toBe(400);
    expect((await invite()).statusCode).toBe(201);
    expect((await call('GET', '/api/delegations', owner)).json().invites).toHaveLength(1);
    expect((await call('GET', '/api/delegations', guest)).json().invites).toEqual([]);
    // Someone who is not the owner cannot make an invitation for the owner's profile.
    expect((await invite('guardian', 'j'.repeat(43), PROOF, guest)).statusCode).toBe(404);
  });

  it('carries a sealed note that whoever holds the code reads before signing in, and nobody else, and the grant keeps it', async () => {
    const id = 'n'.repeat(43);
    const proof = 'r'.repeat(43);
    const note = K('s').slice(0, 80);
    expect((await call('POST', '/api/delegations/invites', owner, { id, profile_id: PROFILE, role: 'viewer', wrapped: WRAPPED, proof_hash: hex(proof), owner_blob: K('o'), note: 'not sealed!' })).statusCode).toBe(400);
    expect((await call('POST', '/api/delegations/invites', owner, { id, profile_id: PROFILE, role: 'viewer', wrapped: WRAPPED, proof_hash: hex(proof), owner_blob: K('o'), note })).statusCode).toBe(201);
    const signedOut = (p: string) => app.inject({ method: 'POST', url: '/api/delegations/invites/note', payload: { id, proof: p } });
    const seen = await signedOut(proof);
    expect(seen.statusCode).toBe(200);
    // What it allows and the sealed note; not who sent it, which only someone signed in sees.
    expect(seen.json()).toEqual({ role: 'viewer', expires_at: expect.any(String), note });
    expect(seen.body).not.toContain('owner@spine.test');
    expect((await signedOut('q'.repeat(43))).statusCode).toBe(404);
    expect((await call('POST', '/api/delegations/invites/preview', guest, { id, proof })).json()).toMatchObject({ owner_email: 'owner@spine.test', note });
    // The owner's list of waiting invitations carries it, with the blob the owner's devices open it with.
    expect((await call('GET', '/api/delegations', owner)).json().invites.find((i: { id: string }) => i.id === id)).toMatchObject({ note, owner_blob: K('o') });
    // Claimed, the note stays with the grant, for the owner to name who they let in; the link then shows nothing.
    const claimed = await call('POST', '/api/delegations/claim', guest, { id, proof });
    expect((await call('GET', '/api/delegations', owner)).json().owned.find((g: { id: string }) => g.id === claimed.json().grant.id)).toMatchObject({ note, owner_blob: K('o') });
    expect((await signedOut(proof)).statusCode).toBe(404);
    // The one let in is told, by mail and under subjects of their own, when their access starts, is paused, is back and ends.
    const grant = claimed.json().grant.id;
    const subjects = async () => { await new Promise(r => setTimeout(r, 20)); return mails.filter(m => m.to === 'guest@spine.test').map(m => m.subject); };
    mails.length = 0;
    expect((await complete(guest, grant, K('k'))).statusCode).toBe(200);
    expect(await subjects()).toEqual(['You can open records someone keeps']);
    expect((await call('POST', `/api/delegations/${grant}/state`, owner, { state: 'paused' })).statusCode).toBe(200);
    expect((await call('POST', `/api/delegations/${grant}/state`, owner, { state: 'paused' })).statusCode).toBe(200); // no change, no mail
    expect((await call('POST', `/api/delegations/${grant}/state`, owner, { state: 'active' })).statusCode).toBe(200);
    // A link the one let in made of these records is the owner's to end too, and the rest end with their access (T-101).
    const publish = (share: string) => app.inject({ method: 'PUT', url: `/api/shared/${share}`, headers: { cookie: guest, 'content-type': 'application/octet-stream', 'x-spine-pass-check': 'c'.repeat(43), 'x-spine-expires': new Date(Date.now() + 86_400_000).toISOString(), 'x-spine-profile': PROFILE }, payload: Buffer.from('sealed copy') });
    const meta = (share: string) => app.inject({ method: 'GET', url: `/api/shared/${share}/meta` });
    const [first, second] = ['3f1c2b9e-0000-4000-8000-00000000a001', '3f1c2b9e-0000-4000-8000-00000000a002'];
    expect((await publish(first)).statusCode).toBe(201);
    expect((await publish(second)).statusCode).toBe(201);
    const stranger = await createTestUser('stranger-links@spine.test');
    const strangerCookie = await loginAs(app, stranger.email, stranger.password);
    expect((await call('DELETE', `/api/shared/${second}`, strangerCookie)).statusCode).toBe(404);
    // An object with the person's id in the stranger's own vault does not make the stranger their owner (S-75).
    await app.inject({ method: 'PUT', url: '/api/vault/keys', headers: { cookie: strangerCookie }, payload: { auth_value: fakeAuthValue(), keys: fakeVaultKeys() } });
    expect((await put(strangerCookie, PROFILE, 'profile', PROFILE, 'not theirs')).statusCode).toBeLessThan(300);
    expect((await call('DELETE', `/api/shared/${second}`, strangerCookie)).statusCode).toBe(404);
    expect((await meta(second)).statusCode).toBe(200);
    expect((await call('DELETE', `/api/shared/${first}`, owner)).statusCode).toBe(200);
    expect((await meta(first)).statusCode).toBe(410); // ended
    expect((await meta(second)).statusCode).toBe(200);
    // Their emergency card of the person stays on when their access ends, and is the owner's to turn off from then (S-85).
    const card = '3f1c2b9e-0000-4000-8000-00000000a003';
    expect((await app.inject({ method: 'PUT', url: `/api/shared/${card}`, headers: { cookie: guest, 'content-type': 'application/octet-stream', 'x-spine-kind': 'card', 'x-spine-pass-check': 'c'.repeat(43), 'x-spine-profile': PROFILE }, payload: Buffer.from('sealed card') })).statusCode).toBe(201);
    expect((await call('POST', `/api/delegations/${grant}/revoke`, owner, {})).statusCode).toBe(200);
    // An access that ended still counts as one there was (S-88).
    expect((await call('GET', '/api/delegations', owner)).json()).toMatchObject({ owned: [], ever_let_in: [PROFILE] });
    expect((await meta(card)).statusCode).toBe(200);
    expect((await call('DELETE', `/api/shared/${card}`, guest)).statusCode).toBe(404);
    expect((await call('DELETE', `/api/shared/${card}`, owner)).statusCode).toBe(200);
    expect(await subjects()).toEqual(['You can open records someone keeps', 'Your access to records was paused', 'Your access to records is back', 'Your access to records ended']);
    const ended = mails.filter(m => m.to === 'guest@spine.test').at(-1)!;
    expect(ended.text).toContain('owner@spine.test ended your access to records they keep');
    expect(ended.text).not.toMatch(/password/i);
    expect((await meta(second)).statusCode).toBe(410);
  });

  it('is spent once, by someone who shows the proof, and not by the owner', async () => {
    // Before using it, the holder of the code can see who it is from and what it allows, and looking changes nothing; nobody else can.
    const preview = (who: string, proof: string) => call('POST', '/api/delegations/invites/preview', who, { id: INVITE_ID, proof });
    expect((await preview(guest, PROOF)).json()).toMatchObject({ owner_email: 'owner@spine.test', role: 'guardian' });
    expect((await preview(guest, PROOF)).statusCode).toBe(200);
    expect((await preview(guest, 'q'.repeat(43))).statusCode).toBe(404);
    expect((await preview(owner, PROOF)).statusCode).toBe(404);
    expect((await call('POST', '/api/delegations/invites/preview', guest, { id: 'short', proof: PROOF })).statusCode).toBe(400);
    expect((await call('POST', '/api/delegations/claim', guest, { id: INVITE_ID, proof: 'q'.repeat(43) })).statusCode).toBe(404);
    expect((await call('POST', '/api/delegations/claim', owner, { id: INVITE_ID, proof: PROOF })).statusCode).toBe(404);
    const claimed = await call('POST', '/api/delegations/claim', guest, { id: INVITE_ID, proof: PROOF });
    expect(claimed.statusCode).toBe(200);
    expect(claimed.json()).toMatchObject({ wrapped: WRAPPED, grant: { profile_id: PROFILE, role: 'guardian', owner_email: 'owner@spine.test' } });
    grantId = claimed.json().grant.id;
    expect((await call('POST', '/api/delegations/claim', guest, { id: INVITE_ID, proof: PROOF })).statusCode).toBe(404);
    expect((await preview(guest, PROOF)).statusCode).toBe(404); // used: nothing to show
    await new Promise(r => setTimeout(r, 20));
    expect(mails.some(m => m.to === 'owner@spine.test' && m.subject === 'Someone accepted your invitation' && /Gina Example \(guest@spine\.test\) accepted your invitation/.test(m.text))).toBe(true);
  });


  // SECURITY.md S-63 and P12: no method of the repository answers a grant without the account that is asking, so a route written without the check
  // that follows cannot hand back another account's grant, which holds a sealed profile key.
  it('removes a used invitation and one whose week has ended, on the hour, and leaves one still offered', async () => {
    const store = getAccountsStore();
    const now = '2027-03-10T12:00:00.000Z';
    const keeper = await createTestUser('keeper-sweep@spine.test'); // an account of its own, so the other tests' lists are as they were
    const invite = (id: string, expiresAt: string) => store.delegations.invite(keeper.id, { id, profileId: 'profile-sweep', role: 'viewer', wrapped: 'sealed', proofHash: `proof-${id}`, now: '2027-03-01T12:00:00.000Z', expiresAt });
    await invite('inv-sweep-used', '2027-03-20T12:00:00.000Z');
    await invite('inv-sweep-lapsed', '2027-03-08T12:00:00.000Z');
    await invite('inv-sweep-offered', '2027-03-20T12:00:00.000Z');
    const guest = await createTestUser('guest-sweep@spine.test');
    expect(await store.delegations.claim(guest.id, 'inv-sweep-used', 'proof-inv-sweep-used', now, 'grant-sweep-0001')).not.toBeNull();

    expect(await store.maintenance.pruneInvites(now)).toBeGreaterThanOrEqual(2);
    // The one still offered can be claimed; the used and the lapsed are gone, and the access made from the used one stands.
    expect((await store.delegations.invites(keeper.id, now)).map(i => i.id)).toEqual(['inv-sweep-offered']);
    expect(await store.delegations.peek(guest.id, 'inv-sweep-lapsed', 'proof-inv-sweep-lapsed', '2027-03-07T12:00:00.000Z')).toBeNull();
    expect((await store.delegations.getFor(guest.id, 'grant-sweep-0001'))?.id).toBe('grant-sweep-0001');
  });

  it('is found by the account that owns it or holds it, and by no other', async () => {
    const repo = getAccountsStore().delegations;
    expect((await repo.getFor(OWNER_ID, grantId))?.id).toBe(grantId);
    expect((await repo.getFor(guestId, grantId))?.id).toBe(grantId);
    const stranger = await createTestUser(`stranger-${grantId.slice(0, 6)}@spine.test`);
    expect(await repo.getFor(stranger.id, grantId)).toBeNull();
    expect('get' in repo).toBe(false);
  });
  it('can be cancelled by the owner while it waits, and then opens nothing', async () => {
    const id = 'x'.repeat(43);
    expect((await invite('guardian', id)).statusCode).toBe(201);
    const waiting = () => call('GET', '/api/delegations', owner).then(r => r.json().invites.map((i: { id: string }) => i.id));
    expect(await waiting()).toContain(id);
    expect((await call('DELETE', `/api/delegations/invites/${id}`, guest)).statusCode).toBe(404); // not theirs to cancel
    expect(await waiting()).toContain(id);
    expect((await call('DELETE', '/api/delegations/invites/short', owner)).statusCode).toBe(404);
    expect((await call('DELETE', `/api/delegations/invites/${id}`, owner)).statusCode).toBe(200);
    expect(await waiting()).not.toContain(id);
    expect((await call('POST', '/api/delegations/claim', guest, { id, proof: PROOF })).statusCode).toBe(404); // the right proof, too late
    expect((await call('DELETE', `/api/delegations/invites/${id}`, owner)).statusCode).toBe(404); // once
    // A grant that was already made is not an invitation: this route does not end it.
    expect((await call('DELETE', `/api/delegations/invites/${INVITE_ID}`, owner)).statusCode).toBe(404);
  });

  it('opens nothing until the one let in has sealed the key to their own', async () => {
    expect((await call('GET', `/api/delegated/${grantId}/objects`, guest)).statusCode).toBe(404);
    expect((await call('PUT', `/api/delegations/${grantId}/key`, owner, { wrapped_key: K('d'), ...BINDING })).statusCode).toBe(404); // not the owner's to complete
    expect((await call('PUT', `/api/delegations/${grantId}/key`, guest, { wrapped_key: 'short' })).statusCode).toBe(400);
    expect((await complete(guest, grantId, K('d'))).statusCode).toBe(200);
    const seen = (await call('GET', '/api/delegations', guest)).json();
    expect(seen.received).toEqual([{ id: grantId, owner_email: 'owner@spine.test', owner_name: null, owner_public_key: null, profile_id: PROFILE, role: 'guardian', state: 'active', wrapped_key: K('d'), owner_pin: K('p'), delegate_pinned: true, others: [] }]);
    expect((await call('GET', '/api/delegations', owner)).json().owned).toMatchObject([{ id: grantId, delegate_email: 'guest@spine.test', role: 'guardian', state: 'active' }]);
  });

  it('shows the delegate the one profile’s objects and nothing of the rest of the vault', async () => {
    const listed = (await call('GET', `/api/delegated/${grantId}/objects`, guest)).json();
    expect(listed.objects.map((o: { id: string }) => o.id).sort()).toEqual(['object-a-0001', PROFILE]);
    expect(listed.usage).toEqual({ objects: 0, bytes: 0 });
    expect((await call('GET', `/api/delegated/${grantId}/objects/object-a-0001`, guest)).rawPayload.toString()).toBe('a record of the profile');
    expect((await call('GET', `/api/delegated/${grantId}/objects/object-b-0001`, guest)).statusCode).toBe(404);
    expect((await call('GET', `/api/delegated/${grantId}/objects/${OTHER_PROFILE}`, guest)).statusCode).toBe(404);
    // Someone else's grant id opens nothing.
    expect((await call('GET', `/api/delegated/${grantId}/objects`, owner)).statusCode).toBe(404);
  });

  it('lets a guardian write into the profile, into the owner’s vault, and not elsewhere', async () => {
    const written = await put(guest, 'object-g-0001', 'bundle', PROFILE, 'written by the guardian', 0, `/api/delegated/${grantId}/objects`);
    expect(written.statusCode).toBe(200);
    expect((await call('GET', '/api/vault/objects/object-g-0001', owner)).rawPayload.toString()).toBe('written by the guardian');
    expect((await put(guest, 'object-g-0002', 'bundle', OTHER_PROFILE, 'into another profile', 0, `/api/delegated/${grantId}/objects`)).statusCode).toBe(403);
    expect((await put(guest, 'object-g-0003', 'profile', PROFILE, 'the profile record', 0, `/api/delegated/${grantId}/objects`)).statusCode).toBe(403);
    expect((await put(guest, 'object-b-0001', 'bundle', PROFILE, 'over another profile’s object', 1, `/api/delegated/${grantId}/objects`)).statusCode).toBe(404);
    const gone = await call('DELETE', `/api/delegated/${grantId}/objects/object-g-0001?base=${written.json().seq}`, guest);
    expect(gone.statusCode).toBe(200);
    expect((await call('DELETE', `/api/delegated/${grantId}/objects/object-b-0001?base=1`, guest)).statusCode).toBe(404);
    expect((await call('DELETE', `/api/delegated/${grantId}/objects/${PROFILE}?base=1`, guest)).statusCode).toBe(404);
  });

  it('is paused and resumed by the owner, and a paused grant opens nothing', async () => {
    expect((await call('POST', `/api/delegations/${grantId}/state`, guest, { state: 'paused' })).statusCode).toBe(404);
    expect((await call('POST', `/api/delegations/${grantId}/state`, owner, { state: 'paused' })).statusCode).toBe(200);
    expect((await call('GET', `/api/delegated/${grantId}/objects`, guest)).statusCode).toBe(404);
    expect((await call('POST', `/api/delegations/${grantId}/state`, owner, { state: 'active' })).statusCode).toBe(200);
    expect((await call('GET', `/api/delegated/${grantId}/objects`, guest)).statusCode).toBe(200);
  });

  it('gives a guardian the pass to the model service in the owner’s name, so what is read in the profile is charged to the owner, and gives it to no one else', async () => {
    const secret = 'g'.repeat(40);
    Object.assign(process.env, { SPINE_RELAY_URL: 'https://relay.example.run.app', SPINE_RELAY_SECRET: secret });
    const own = (await call('GET', '/api/relay/token', guest)).json();
    expect(verifyToken(secret, own.token)).toEqual({ userId: guestId });
    const pass = await call('GET', `/api/delegated/${grantId}/relay-token`, guest);
    expect(pass.statusCode).toBe(200);
    expect(verifyToken(secret, pass.json().token)).toEqual({ userId: OWNER_ID });
    // Not the owner's through the grant (it is the delegate's), and not while the grant is paused.
    expect((await call('GET', `/api/delegated/${grantId}/relay-token`, owner)).statusCode).toBe(404);
    expect((await call('POST', `/api/delegations/${grantId}/state`, owner, { state: 'paused' })).statusCode).toBe(200);
    expect((await call('GET', `/api/delegated/${grantId}/relay-token`, guest)).statusCode).toBe(404);
    expect((await call('POST', `/api/delegations/${grantId}/state`, owner, { state: 'active' })).statusCode).toBe(200);
    // A viewer writes nothing, and reads with their own pass.
    await invite('viewer', 'q'.repeat(43), 'z'.repeat(43));
    const viewer = await createTestUser('viewer-pass@spine.test');
    const cookie = await loginAs(app, viewer.email, viewer.password);
    const claimed = (await call('POST', '/api/delegations/claim', cookie, { id: 'q'.repeat(43), proof: 'z'.repeat(43) })).json();
    await complete(cookie, claimed.grant.id, K('e'));
    expect((await call('GET', `/api/delegated/${claimed.grant.id}/relay-token`, cookie)).statusCode).toBe(404);
    await call('DELETE', `/api/delegations/${claimed.grant.id}`, cookie);
  });

  it('is read-only for a viewer', async () => {
    await invite('viewer', 'v'.repeat(43), 'r'.repeat(43));
    const viewer = await createTestUser('viewer@spine.test');
    const cookie = await loginAs(app, viewer.email, viewer.password);
    const claimed = (await call('POST', '/api/delegations/claim', cookie, { id: 'v'.repeat(43), proof: 'r'.repeat(43) })).json();
    await complete(cookie, claimed.grant.id, K('e'));
    expect((await call('GET', `/api/delegated/${claimed.grant.id}/objects/object-a-0001`, cookie)).statusCode).toBe(200);
    const refused = await put(cookie, 'object-v-0001', 'bundle', PROFILE, 'no', 0, `/api/delegated/${claimed.grant.id}/objects`);
    expect(refused.statusCode).toBe(403);
    expect(refused.json().code).toBe('read_only');
    expect((await call('DELETE', `/api/delegated/${claimed.grant.id}/objects/object-a-0001?base=2`, cookie)).statusCode).toBe(403);
    await call('DELETE', `/api/delegations/${claimed.grant.id}`, cookie); // and may leave
    expect((await call('GET', `/api/delegated/${claimed.grant.id}/objects`, cookie)).statusCode).toBe(404);
  });

  it('lets the person themselves in as one account, who writes as a guardian does, and no second one', async () => {
    expect((await invite('self', 's'.repeat(43), 'o'.repeat(43))).statusCode).toBe(201);
    const second = await invite('self', 't'.repeat(43), 'o'.repeat(43));
    expect(second.statusCode).toBe(409);
    expect(second.json().code).toBe('self_exists');
    const teen = await createTestUser('teen@spine.test');
    const cookie = await loginAs(app, teen.email, teen.password);
    const claimed = (await call('POST', '/api/delegations/claim', cookie, { id: 's'.repeat(43), proof: 'o'.repeat(43) })).json();
    expect(claimed.grant.role).toBe('self');
    await complete(cookie, claimed.grant.id, K('s'));
    expect((await put(cookie, 'object-t-0001', 'bundle', PROFILE, 'the person’s own note', 0, `/api/delegated/${claimed.grant.id}/objects`)).statusCode).toBe(200);
    expect((await put(cookie, 'object-t-0002', 'profile', PROFILE, 'their own record', 0, `/api/delegated/${claimed.grant.id}/objects`)).statusCode).toBe(403);
    // The person can give the access up themselves.
    expect((await call('DELETE', `/api/delegations/${claimed.grant.id}`, cookie)).statusCode).toBe(200);
    expect((await call('GET', `/api/delegated/${claimed.grant.id}/objects`, cookie)).statusCode).toBe(404);
  });

  describe('promotion at eighteen', () => {
    const promoteBody = (objects: string[], grants: Array<{ id: string }>) => ({ profile_wrapped: K('p'), profile_body: Buffer.from('the profile record, taken over').toString('base64url'), objects: objects.map(id => ({ id, wrapped_key: K('q') })), grants: grants.map(g => ({ id: g.id, wrapped_key: K('r') })), former_wrapped_key: K('f') });
    const makeVault = async (email: string) => {
      const u = await createTestUser(email);
      const cookie = await loginAs(app, u.email, u.password);
      await app.inject({ method: 'PUT', url: '/api/vault/keys', headers: { cookie }, payload: { auth_value: fakeAuthValue(), keys: fakeVaultKeys() } });
      return { ...u, cookie };
    };

    it('is the person’s own call, as themselves only, and needs every key named', async () => {
      const child = 'profile-cccc-0003';
      await put(owner, child, 'profile', child, 'a child’s record');
      await put(owner, 'object-c-0001', 'bundle', child, 'a child’s note');
      const guardian = await makeVault('promo-guardian@spine.test');
      const teen = await makeVault('promo-teen@spine.test');
      const invite2 = (role: string, id: string, proof: string) => call('POST', '/api/delegations/invites', owner, { id, profile_id: child, role, wrapped: WRAPPED, proof_hash: hex(proof), owner_blob: K('o') });
      const accept = async (who: { cookie: string }, id: string, proof: string) => {
        const g = (await call('POST', '/api/delegations/claim', who.cookie, { id, proof })).json().grant.id as string;
        await complete(who.cookie, g, K('d'));
        return g;
      };
      await invite2('guardian', 'a1'.repeat(21) + 'a', 'a'.repeat(43));
      await invite2('self', 'b1'.repeat(21) + 'b', 'b'.repeat(43));
      const asGuardian = await accept(guardian, 'a1'.repeat(21) + 'a', 'a'.repeat(43));
      const asSelf = await accept(teen, 'b1'.repeat(21) + 'b', 'b'.repeat(43));

      // A guardian cannot take the records, however they ask; and the call needs the whole of what moves.
      expect((await call('POST', `/api/delegations/${asGuardian}/promote`, guardian.cookie, promoteBody(['object-c-0001'], []))).statusCode).toBe(409);
      expect((await call('POST', `/api/delegations/${asSelf}/promote`, guardian.cookie, promoteBody(['object-c-0001'], [{ id: asGuardian }]))).statusCode).toBe(404);
      expect((await call('POST', `/api/delegations/${asSelf}/promote`, teen.cookie, promoteBody([], [{ id: asGuardian }]))).statusCode).toBe(409); // an object left out
      expect((await call('POST', `/api/delegations/${asSelf}/promote`, teen.cookie, promoteBody(['object-c-0001'], []))).statusCode).toBe(409); // a grant left out
      expect((await call('GET', '/api/vault/objects/object-c-0001', owner)).statusCode).toBe(200); // nothing moved
      // The files are copied before the step and taken back when it refuses: none is left in the teen's vault.
      const teenId = (await getAccountsStore().users.findByEmail('promo-teen@spine.test'))!.id;
      expect(await readObject(teenId, 'object-c-0001')).toBeNull();
      expect(await readObject(teenId, child)).toBeNull();

      // A card the old owner published for the profile: nobody can take it over before the promotion, and only the person who took it after.
      const CARD = 'card-promoted-0000000000000000';
      expect((await app.inject({ method: 'PUT', url: `/api/shared/${CARD}`, headers: { cookie: owner, 'content-type': 'application/octet-stream', 'x-spine-pass-check': 'c'.repeat(43), 'x-spine-kind': 'card' }, payload: Buffer.from('a sealed card') })).statusCode).toBe(201);
      expect((await call('POST', `/api/shared/${CARD}/take`, teen.cookie)).statusCode).toBe(404);

      // The dates of the child's reminders are the owner's until the promotion (SECURITY.md M-53): they are mailed to whoever looks after the child.
      expect(await getAccountsStore().reminderDates.replace(OWNER_ID, child, [{ id: 'reminder-promoted-01', dueOn: '2031-01-01' }], 500)).toBe('ok');
      // A link the other guardian made of the child's records ends when the child takes them over and that guardian's access ends (T-101).
      const GUARDIAN_LINK = '7a2e9c41-0000-4000-8000-00000000c001';
      expect((await app.inject({ method: 'PUT', url: `/api/shared/${GUARDIAN_LINK}`, headers: { cookie: guardian.cookie, 'content-type': 'application/octet-stream', 'x-spine-pass-check': 'c'.repeat(43), 'x-spine-expires': new Date(Date.now() + 86_400_000).toISOString(), 'x-spine-profile': child }, payload: Buffer.from('sealed copy') })).statusCode).toBe(201);
      const moved = await call('POST', `/api/delegations/${asSelf}/promote`, teen.cookie, promoteBody(['object-c-0001'], [{ id: asGuardian }]));
      expect((await app.inject({ method: 'GET', url: `/api/shared/${GUARDIAN_LINK}/meta` })).statusCode).toBe(410);
      expect(moved.statusCode).toBe(200);
      // After it they are the person's own, and the old owner is not mailed about them.
      expect(await getAccountsStore().reminderDates.count(teen.id)).toBe(1);
      expect(await getAccountsStore().reminderDates.replace(OWNER_ID, child, [], 500)).toBe('ok');
      expect((await call('GET', '/api/delegations', owner)).json().owned.some((g: { id: string }) => g.id === asSelf)).toBe(false); // a promoted grant is not the old owner's to see
      expect((await call('POST', `/api/delegations/${asSelf}/revoke`, owner)).statusCode).toBe(404);
      expect((await call('POST', `/api/shared/${CARD}/take`, guardian.cookie)).statusCode).toBe(404); // not the person
      expect((await call('POST', '/api/shared/card-not-a-card-at-all-0000000/take', teen.cookie)).statusCode).toBe(404);
      expect((await call('POST', `/api/shared/${CARD}/take`, teen.cookie)).statusCode).toBe(200);
      expect((await call('POST', `/api/shared/${CARD}/take`, teen.cookie)).statusCode).toBe(200); // said twice is harmless
      expect((await getAccountsStore().shared.get(CARD))?.userId).toBe(teen.id);
      expect((await call('DELETE', `/api/shared/${CARD}`, owner)).statusCode).toBe(404); // no longer the old owner's to turn off
      expect((await call('DELETE', `/api/shared/${CARD}`, teen.cookie)).statusCode).toBe(200); // and now theirs
      // It is the teenager's now, and the old owner's copies are gone.
      expect((await call('GET', '/api/vault/objects/object-c-0001', teen.cookie)).rawPayload.toString()).toBe('a child’s note');
      expect((await call('GET', '/api/vault/objects/object-c-0001', teen.cookie)).headers['x-spine-wrapped-key']).toBe(K('q'));
      expect((await call('GET', `/api/vault/objects/${child}`, teen.cookie)).rawPayload.toString()).toBe('the profile record, taken over');
      expect((await call('GET', '/api/vault/objects/object-c-0001', owner)).statusCode).toBe(404);
      expect((await call('GET', `/api/vault/objects/${child}`, owner)).statusCode).toBe(404);
      // The guardian's grant is the teenager's to resume, paused with the new key; theirs as a self grant is over.
      expect((await call('GET', `/api/delegated/${asGuardian}/objects`, guardian.cookie)).statusCode).toBe(404);
      const held = (await call('GET', '/api/delegations', teen.cookie)).json();
      expect(held.owned).toMatchObject([{ id: asGuardian, delegate_email: 'promo-guardian@spine.test', state: 'paused' }, { delegate_email: 'owner@spine.test', role: 'guardian', state: 'paused' }]);
      expect(held.received).toEqual([]);
      expect((await call('GET', '/api/delegations', guardian.cookie)).json().received[0]).toMatchObject({ id: asGuardian, state: 'paused', wrapped_key: K('r') });
      expect((await call('POST', `/api/delegations/${asGuardian}/state`, teen.cookie, { state: 'active' })).statusCode).toBe(200);
      expect((await call('GET', `/api/delegated/${asGuardian}/objects/object-c-0001`, guardian.cookie)).rawPayload.toString()).toBe('a child’s note');
      // The old owner cannot pause or end what is no longer theirs.
      expect((await call('POST', `/api/delegations/${asGuardian}/state`, owner, { state: 'paused' })).statusCode).toBe(404);
      // The old owner looked after the person too: paused, with the new key, until the new owner lets them back in or ends it.
      const former = (await call('GET', '/api/delegations', owner)).json().received.find((g: { profile_id: string }) => g.profile_id === child);
      expect(former).toMatchObject({ role: 'guardian', state: 'paused', wrapped_key: K('f'), owner_email: 'promo-teen@spine.test' });
      expect((await call('GET', '/api/delegations', teen.cookie)).json().owned.map((g: { delegate_email: string; state: string }) => [g.delegate_email, g.state])).toContainEqual(['owner@spine.test', 'paused']);
      expect((await call('GET', `/api/delegated/${former.id}/objects`, owner)).statusCode).toBe(404);
      expect((await call('POST', `/api/delegations/${former.id}/state`, teen.cookie, { state: 'active' })).statusCode).toBe(200);
      expect((await call('GET', `/api/delegated/${former.id}/objects/object-c-0001`, owner)).rawPayload.toString()).toBe('a child’s note');
      // And it cannot be done twice.
      expect((await call('POST', `/api/delegations/${asSelf}/promote`, teen.cookie, promoteBody(['object-c-0001'], [{ id: asGuardian }]))).statusCode).toBe(409);
    });

    it('is not refused for what a plan holds: a free account takes in a second person, and more than it could store', async () => {
      Object.assign(process.env, { SPINE_BILLING: 'on', STRIPE_SECRET_KEY: ['sk', 'test', 'x'].join('_'), STRIPE_WEBHOOK_SECRET: 's' });
      const family = await makeVault('promo-family@spine.test');
      const free = await createTestUser('promo-free@spine.test', { createdAt: '2020-01-01T00:00:00.000Z' });
      const freeCookie = await loginAs(app, free.email, free.password);
      await app.inject({ method: 'PUT', url: '/api/vault/keys', headers: { cookie: freeCookie }, payload: { auth_value: fakeAuthValue(), keys: fakeVaultKeys() } });
      await put(freeCookie, 'profile-own-0001', 'profile', 'profile-own-0001', 'my own'); // the one person a free plan keeps
      const profile = 'profile-dddd-0004';
      await put(family.cookie, profile, 'profile', profile, 'a teenager’s record');
      await call('POST', '/api/delegations/invites', family.cookie, { id: 'c1'.repeat(21) + 'c', profile_id: profile, role: 'self', wrapped: WRAPPED, proof_hash: hex('c'.repeat(43)), owner_blob: K('o') }); // the trial may
      const g = (await call('POST', '/api/delegations/claim', freeCookie, { id: 'c1'.repeat(21) + 'c', proof: 'c'.repeat(43) })).json().grant.id as string;
      await complete(freeCookie, g, K('d'), family.cookie);
      expect((await call('POST', `/api/delegations/${g}/promote`, freeCookie, promoteBody([], []))).statusCode).toBe(200);
      expect((await call('GET', `/api/vault/objects/${profile}`, freeCookie)).statusCode).toBe(200);
    });
  });

  it('ends with a new key for the profile, and the former delegate can reach nothing', async () => {
    const live = (await call('GET', '/api/vault/objects', owner)).json().objects.filter((o: { profile_id: string; kind: string; deleted: boolean }) => o.profile_id === PROFILE && o.kind !== 'profile' && !o.deleted).map((o: { id: string }) => o.id);
    const rotateBody = (objects: string[], grants: string[]) => ({ profile_wrapped: K('n'), profile_body: Buffer.from('new profile record').toString('base64url'), objects: objects.map(id => ({ id, wrapped_key: K('m') })), grants: grants.map(id => ({ id, wrapped_key: K('g') })) });
    // The two grants still held (this one, paused or not) must come with a new key; one left out is refused.
    expect((await call('POST', `/api/vault/profiles/${PROFILE}/rotate`, owner, rotateBody(live, []))).statusCode).toBe(409);

    expect((await call('POST', `/api/delegations/${grantId}/revoke`, guest)).statusCode).toBe(404);
    const ended = await call('POST', `/api/delegations/${grantId}/revoke`, owner);
    expect(ended.json().profile_id).toBe(PROFILE);
    expect((await call('GET', `/api/delegated/${grantId}/objects`, guest)).statusCode).toBe(404);
    expect((await call('GET', '/api/delegations', guest)).json().received).toEqual([]);

    // A key missing for an object of the profile is refused, and changes nothing.
    expect((await call('POST', `/api/vault/profiles/${PROFILE}/rotate`, owner, rotateBody([], []))).statusCode).toBe(409);
    expect((await call('GET', `/api/vault/objects/${PROFILE}`, owner)).rawPayload.toString()).toBe('record of the profile');

    const rotated = await call('POST', `/api/vault/profiles/${PROFILE}/rotate`, owner, rotateBody(live, []));
    expect(rotated.statusCode).toBe(200);
    const profileObject = await call('GET', `/api/vault/objects/${PROFILE}`, owner);
    expect(profileObject.rawPayload.toString()).toBe('new profile record');
    expect(profileObject.headers['x-spine-wrapped-key']).toBe(K('n'));
    for (const id of live) expect((await call('GET', `/api/vault/objects/${id}`, owner)).headers['x-spine-wrapped-key']).toBe(K('m'));
    // The other profile is untouched.
    expect((await call('GET', '/api/vault/objects/object-b-0001', owner)).headers['x-spine-wrapped-key']).toBe(K('k'));
  });

  it('keeps the remaining grants working after a rotation, with the new key each holds', async () => {
    await invite('guardian', 'k'.repeat(43), 'z'.repeat(43));
    const second = await createTestUser('second@spine.test');
    const cookie = await loginAs(app, second.email, second.password);
    const g = (await call('POST', '/api/delegations/claim', cookie, { id: 'k'.repeat(43), proof: 'z'.repeat(43) })).json().grant.id;
    await complete(cookie, g, K('1'));
    const live = (await call('GET', '/api/vault/objects', owner)).json().objects.filter((o: { profile_id: string; kind: string; deleted: boolean }) => o.profile_id === PROFILE && o.kind !== 'profile' && !o.deleted).map((o: { id: string }) => o.id);
    const ok = await call('POST', `/api/vault/profiles/${PROFILE}/rotate`, owner, { profile_wrapped: K('n'), profile_body: Buffer.from('the profile record, again').toString('base64url'), objects: live.map((id: string) => ({ id, wrapped_key: K('m') })), grants: [{ id: g, wrapped_key: K('2') }] });
    expect(ok.statusCode).toBe(200);
    expect((await call('GET', '/api/delegations', cookie)).json().received[0].wrapped_key).toBe(K('2'));
    expect((await call('GET', `/api/delegated/${g}/objects/${PROFILE}`, cookie)).rawPayload.toString()).toBe('the profile record, again');
  });

  it('ends the owner’s other sign-ins when the key is replaced, so no device goes on writing under the old one', async () => {
    const elsewhere = await loginSession(app);
    const live = (await call('GET', '/api/vault/objects', owner)).json().objects.filter((o: { profile_id: string; kind: string; deleted: boolean }) => o.profile_id === PROFILE && o.kind !== 'profile' && !o.deleted).map((o: { id: string }) => o.id);
    const grants = (await call('GET', '/api/delegations', owner)).json().owned.filter((x: { profile_id: string }) => x.profile_id === PROFILE).map((x: { id: string }) => ({ id: x.id, wrapped_key: K('3') }));
    expect((await call('POST', `/api/vault/profiles/${PROFILE}/rotate`, owner, { profile_wrapped: K('n'), profile_body: Buffer.from('the profile record, once more').toString('base64url'), objects: live.map((id: string) => ({ id, wrapped_key: K('m') })), grants })).statusCode).toBe(200);
    expect((await call('GET', '/api/delegations', elsewhere)).statusCode).toBe(401);
    expect((await call('GET', '/api/delegations', owner)).statusCode).toBe(200);
  });

  it('is part of the plan, where there are plans', async () => {
    Object.assign(process.env, { SPINE_BILLING: 'on', STRIPE_SECRET_KEY: ['sk', 'test', 'x'].join('_'), STRIPE_WEBHOOK_SECRET: 's' });
    const free = await createTestUser('free-owner@spine.test', { createdAt: '2020-01-01T00:00:00.000Z' });
    const cookie = await loginAs(app, free.email, free.password);
    await app.inject({ method: 'PUT', url: '/api/vault/keys', headers: { cookie }, payload: { auth_value: fakeAuthValue(), keys: fakeVaultKeys() } });
    await put(cookie, 'profile-free-0001', 'profile', 'profile-free-0001', 'mine');
    const refused = await call('POST', '/api/delegations/invites', cookie, { id: 'f'.repeat(43), profile_id: 'profile-free-0001', role: 'guardian', wrapped: WRAPPED, proof_hash: hex(PROOF), owner_blob: K('o') });
    expect(refused.statusCode).toBe(402);
    expect(refused.json().code).toBe('plan_required');
  });

  it('stops when the owner leaves: the person let in loses the records, and an invitation still waiting opens nothing', async () => {
    const makeVault = async (email: string) => {
      const u = await createTestUser(email);
      const cookie = await loginAs(app, u.email, u.password);
      await app.inject({ method: 'PUT', url: '/api/vault/keys', headers: { cookie }, payload: { auth_value: fakeAuthValue(), keys: fakeVaultKeys() } });
      return { ...u, cookie };
    };
    const leaver = await makeVault('leaver@spine.test');
    const coGuardian = await makeVault('co-guardian@spine.test');
    const child = 'profile-leave-0007';
    await put(leaver.cookie, child, 'profile', child, 'a child’s record');
    await put(leaver.cookie, 'object-leave-0001', 'bundle', child, 'a child’s note');
    const make = (id: string, proof: string) => call('POST', '/api/delegations/invites', leaver.cookie, { id, profile_id: child, role: 'guardian', wrapped: WRAPPED, proof_hash: hex(proof), owner_blob: K('o') });
    expect((await make('l1'.repeat(21) + 'l', 'l'.repeat(43))).statusCode).toBe(201);
    expect((await make('m1'.repeat(21) + 'm', 'm'.repeat(43))).statusCode).toBe(201); // never used
    const claimed = await call('POST', '/api/delegations/claim', coGuardian.cookie, { id: 'l1'.repeat(21) + 'l', proof: 'l'.repeat(43) });
    const grant = claimed.json().grant.id as string;
    expect((await complete(coGuardian.cookie, grant, K('d'), leaver.cookie)).statusCode).toBe(200);
    expect((await call('GET', `/api/delegated/${grant}/objects`, coGuardian.cookie)).statusCode).toBe(200);
    expect((await call('GET', '/api/delegations', coGuardian.cookie)).json().received).toHaveLength(1);

    // The owner leaves: the address typed out, with the password lately typed (a sign-in just made counts).
    expect((await call('POST', '/api/account/delete', leaver.cookie, { confirm: leaver.email })).statusCode).toBe(200);

    expect((await call('GET', '/api/delegations', coGuardian.cookie)).json().received).toEqual([]);
    expect((await call('GET', `/api/delegated/${grant}/objects`, coGuardian.cookie)).statusCode).toBe(404);
    expect((await call('GET', `/api/delegated/${grant}/objects/object-leave-0001`, coGuardian.cookie)).statusCode).toBe(404);
    expect((await call('POST', '/api/delegations/claim', coGuardian.cookie, { id: 'm1'.repeat(21) + 'm', proof: 'm'.repeat(43) })).statusCode).toBe(404);
  });

  it('goes with the account: grants and invitations of a deleted account are gone', async () => {
    const store = getAccountsStore();
    await invite('viewer', 'x'.repeat(43), 'y'.repeat(43));
    expect((await store.delegations.invites(OWNER_ID, new Date().toISOString())).length).toBeGreaterThan(0);
    await store.users.delete(guestId);
    expect((await store.delegations.ownedBy(OWNER_ID)).find(g => g.delegate_user_id === guestId)).toBeUndefined();
  });
});

describe('someone let in, or who lets in, against the other', () => {
  const PERSON = 'person-of-the-victim-1';
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  beforeAll(async () => { app = await buildTestApp(); });

  const account = async (email: string) => {
    const u = await createTestUser(email);
    const cookie = await loginAs(app, u.email, u.password);
    expect((await app.inject({ method: 'PUT', url: '/api/vault/keys', headers: { cookie }, payload: { auth_value: fakeAuthValue(), keys: fakeVaultKeys() } })).statusCode).toBe(200);
    return { id: u.id, cookie };
  };
  const call = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, cookie: string, payload?: object) => app.inject({ method, url, headers: { cookie }, payload });
  const put = (cookie: string, id: string, kind: string, body: string | Buffer, base = 0, url = '/api/vault/objects') => app.inject({ method: 'PUT', url: `${url}/${id}`, headers: { cookie, 'content-type': 'application/octet-stream', 'x-spine-kind': kind, 'x-spine-profile': PERSON, 'x-spine-wrapped-key': K('k'), 'x-spine-base-seq': String(base) }, payload: Buffer.from(body) });
  const letIn = async (from: string, to: string, role: string) => {
    const [id, proof] = [randomBytes(32).toString('base64url'), randomBytes(32).toString('base64url')];
    expect((await call('POST', '/api/delegations/invites', from, { id, profile_id: PERSON, role, wrapped: WRAPPED, proof_hash: hex(proof), owner_blob: K('o') })).statusCode).toBe(201);
    const grant = (await call('POST', '/api/delegations/claim', to, { id, proof })).json().grant.id as string;
    expect((await call('PUT', `/api/delegations/${grant}/key`, to, { wrapped_key: K('g'), hello: K('h'), owner_pin: K('p') })).statusCode).toBe(200);
    expect((await call('PUT', `/api/delegations/${grant}/pin`, from, { pin: K('n'), activate: true })).statusCode).toBe(200);
    return grant;
  };

  it('does not end the links, or take the card, of an account invited to a person of the same id as its own (S-114)', async () => {
    const victim = await account('victim-links@spine.test');
    const other = await account('other-links@spine.test');
    const [link, card] = ['3f1c2b9e-0000-4000-8000-00000000c001', '3f1c2b9e-0000-4000-8000-00000000c002'];
    const share = (who: string, id: string, isCard = false) => app.inject({ method: 'PUT', url: `/api/shared/${id}`, headers: { cookie: who, 'content-type': 'application/octet-stream', 'x-spine-pass-check': 'c'.repeat(43), 'x-spine-expires': new Date(Date.now() + 86_400_000).toISOString(), 'x-spine-profile': PERSON, ...(isCard ? { 'x-spine-kind': 'card' } : {}) }, payload: Buffer.from('sealed copy') });
    expect((await put(victim.cookie, PERSON, 'profile', 'the person')).statusCode).toBe(200);
    expect((await share(victim.cookie, link)).statusCode).toBe(201);
    expect((await share(victim.cookie, card, true)).statusCode).toBe(201);
    await new Promise(r => setTimeout(r, 5));
    expect((await put(other.cookie, PERSON, 'profile', 'not theirs')).statusCode).toBe(200);
    const grant = await letIn(other.cookie, victim.cookie, 'viewer');
    expect((await call('DELETE', `/api/shared/${link}`, other.cookie)).statusCode).toBe(404);
    expect((await call('POST', `/api/delegations/${grant}/revoke`, other.cookie)).statusCode).toBe(200);
    expect((await getAccountsStore().shared.get(link))!.revokedAt).toBeNull();
    expect((await getAccountsStore().shared.get(card))!.userId).toBe(victim.id);
    // The other way round it does not keep a link alive: someone let in who writes an object of that id in their own vault is not the one who keeps the person.
    const theirs = await letIn(victim.cookie, other.cookie, 'guardian');
    const made = '3f1c2b9e-0000-4000-8000-00000000c003';
    expect((await share(other.cookie, made)).statusCode).toBe(201);
    expect((await call('POST', `/api/delegations/${theirs}/revoke`, victim.cookie)).statusCode).toBe(200);
    expect((await getAccountsStore().shared.get(made))!.revokedAt).not.toBeNull();
  });

  it('does not let a guardian write over the person’s own record by calling it something else (S-110)', async () => {
    const owner = await account('owner-record@spine.test');
    const guardian = await account('guardian-record@spine.test');
    const seq = (await put(owner.cookie, PERSON, 'profile', 'the person')).json().seq as number;
    const grant = await letIn(owner.cookie, guardian.cookie, 'guardian');
    expect((await put(guardian.cookie, PERSON, 'bundle', 'x', seq, `/api/delegated/${grant}/objects`)).statusCode).toBe(400);
    expect(await getAccountsStore().vault.get(owner.id, PERSON)).toMatchObject({ kind: 'profile', seq });
  });

  it('tells the owner when someone gives up their access (S-109)', async () => {
    const owner = await account('owner-left@spine.test');
    const guardian = await account('guardian-left@spine.test');
    await put(owner.cookie, PERSON, 'profile', 'the person');
    const grant = await letIn(owner.cookie, guardian.cookie, 'guardian');
    const mails: MailMessage[] = [];
    resetMailer({ enabled: true, send: async m => { mails.push(m); } });
    expect((await call('DELETE', `/api/delegations/${grant}`, guardian.cookie)).statusCode).toBe(200);
    await new Promise(r => setTimeout(r, 20));
    expect(mails.map(m => [m.to, m.subject])).toEqual([['owner-left@spine.test', 'Someone gave up access to records you keep']]);
  });

  it('does not let a reader’s open reads keep the owner from theirs (S-115)', async () => {
    const owner = await account('owner-reads@spine.test');
    const reader = await account('reader-reads@spine.test');
    await put(owner.cookie, PERSON, 'profile', 'the person');
    expect((await put(owner.cookie, 'a-large-scan-0001', 'blob', randomBytes(12 * 1024 * 1024))).statusCode).toBe(200);
    const grant = await letIn(owner.cookie, reader.cookie, 'viewer');
    await app.listen({ port: 0, host: '127.0.0.1' });
    const { port } = app.server.address() as AddressInfo;
    const open: http.ClientRequest[] = [];
    for (let i = 0; i < 8; i++) await new Promise<void>((resolve, reject) => {
      const r = http.get({ port, host: '127.0.0.1', path: `/api/delegated/${grant}/objects/a-large-scan-0001`, headers: { cookie: reader.cookie }, agent: false }, res => { res.pause(); resolve(); });
      r.on('error', reject);
      open.push(r);
    });
    expect((await call('GET', `/api/delegated/${grant}/objects/${PERSON}`, reader.cookie)).statusCode).toBe(429);
    expect((await call('GET', `/api/vault/objects/${PERSON}`, owner.cookie)).statusCode).toBe(200);
    for (const r of open) { r.removeAllListeners('error'); r.on('error', () => undefined); r.destroy(); }
    await app.close();
  }, 20_000);
});
