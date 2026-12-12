import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import path from 'path';
import type { AddressInfo } from 'net';
import { createAccountKeys, resetProof, resetWithRecovery, type KdfParams } from '../crypto/keys.js';
import { readRecoveryKey, writeRecoveryKey } from '../crypto/recovery-kit.js';
import { ConflictError, VaultSession, fetchKeys, prepareSignIn } from '../crypto/vault-client.js';
import { newInviteCode, openGrantKey, sealGrantKey } from '../crypto/delegation.js';
import { toB64, fromB64, sodium } from '../crypto/sodium.js';
import { openObject, sealProfileRecord } from '../crypto/keys.js';
import { OpenError, seal } from '../crypto/seal.js';
import type { SealedCache, SealedObject } from '../crypto/sealed-cache.js';
import { PIECE_BYTES, Persistence, indexIdFor } from '../core/persist.js';
import { memory } from '../core/shims/fs.js';
import deviceFs from '../core/shims/fs.js';
import { openDeviceStore } from '../core/device-store.js';

/**
 * The device's code against the real server code, over HTTP, in one process: nothing is faked on the server's side. It is what proves
 * that what the browser seals is what the server stores, that the server's checks accept what the browser makes, and that a second
 * device can open what the first sealed. It needs the server's dependencies (Fastify is the one it looks for), so it is skipped where only the web's are installed.
 */
const haveServer = ['../../../node_modules', '../../../server/node_modules'].some(dir => fs.existsSync(path.resolve(__dirname, dir, 'fastify')));
const FAST: KdfParams = { alg: 'argon2id13', ops: 2, memKiB: 19456 };
const EMAIL = 'person@example.com';
const PASSWORD = 'a long and private master password';

/** The owner asks each person for the code their key makes and it is the same: the grants that wait start (SECURITY.md S-39). */
const confirmAll = async (owner: VaultSession) => { for (const g of (await owner.delegations()).owned) if (VaultSession.needsConfirmation(g)) await owner.confirmGrant(g); };

// Skipped where only the web's dependencies are installed; in CI that would hide the one test of the device against the real server.
if (!haveServer && process.env.CI) throw new Error('the server is not installed, so the device-and-server test would be skipped and still look green');

describe.skipIf(!haveServer)('the device and the server together', () => {
  let close: () => Promise<void>;
  let base = '';
  let dataDir = '';
  let server: typeof import('../../../server/src/__tests__/helpers/app.js');
  let store: typeof import('spine-core/store/index.js');
  let accounts: typeof import('../../../server/src/identity/index.js');
  let mail: typeof import('../../../server/src/mail/index.js');
  let userId = '';

  /** A browser: remembers the cookies the server sets. */
  const browser = () => {
    const jar = new Map<string, string>();
    const f = (async (url: string, init: RequestInit = {}) => {
      const headers = new Headers(init.headers);
      if (jar.size) headers.set('cookie', [...jar].map(([k, v]) => `${k}=${v}`).join('; '));
      const res = await fetch(base + url, { ...init, headers });
      for (const c of res.headers.getSetCookie()) {
        const [pair] = c.split(';');
        const [k, v] = pair.split('=');
        jar.set(k, v);
      }
      return res;
    }) as typeof fetch;
    return f;
  };

  const post = (f: typeof fetch, url: string, body: unknown) => f(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  const signIn = async (f: typeof fetch, password = PASSWORD) => {
    const { credential, masterKey } = await prepareSignIn(EMAIL, password, f);
    const res = await post(f, '/api/auth/login', { email: EMAIL, password: credential });
    return { res, masterKey };
  };

  beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(fs.realpathSync(require('os').tmpdir()), 'spine-e2e-'));
    process.env.DATA_DIR = dataDir;
    server = await import('../../../server/src/__tests__/helpers/app.js');
    store = await import('spine-core/store/index.js');
    accounts = await import('../../../server/src/identity/index.js');
    mail = await import('../../../server/src/mail/index.js');
    mail.resetMailer({ enabled: true, async send() {} });
    // The server's entry points say where the sealed bytes go (S3); this test is one, over files in the directory above.
    const objects = await import('../../../server/src/objects/index.js');
    objects.useObjects(() => objects.createObjects());
    // A sealed object may be as large as Cloud Run takes in one request (deploy/cloud-run/app.service.yaml): a larger file goes in pieces.
    process.env.SPINE_VAULT_MAX_OBJECT_MB = '30';
    const app = await server.buildTestApp({ accounts: { registration: 'open' } });
    await app.listen({ port: 0, host: '127.0.0.1' });
    base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
    // A response a test left unread keeps its connection busy, and close() would wait for it: end every connection first.
    close = () => { app.server.closeAllConnections(); return app.close(); };
  });

  afterAll(async () => {
    await close?.();
    mail?.resetMailer(null);
    fs.rmSync(dataDir, { recursive: true, force: true });
    delete process.env.SPINE_VAULT_MAX_OBJECT_MB;
  });

  let recoveryKit = '';

  it('signs up with keys made on the device, and the server learns neither the password nor a key', async () => {
    const account = await createAccountKeys(PASSWORD, FAST);
    recoveryKit = await writeRecoveryKey(account.recoveryKey);
    const f = browser();
    const res = await post(f, '/api/auth/register', { email: EMAIL, auth_value: account.authValue, keys: account.keys, consent_health_data: true, accept_terms: true });
    expect(res.status).toBe(200);
    const user = (await store.getStore().users.findByEmail(EMAIL))!;
    userId = user.id;
    await store.getStore().users.markVerified(user.id, new Date().toISOString());

    // Everything the server holds about the account, as text.
    const kept = JSON.stringify([user, await store.getStore().vault.getKeys(user.id)]);
    expect(kept).not.toContain(PASSWORD);
    expect(kept).not.toContain(account.authValue); // only its argon2id hash is kept
  });

  it('signs in with the derived credential and opens the vault; a wrong password gets nowhere', async () => {
    const f = browser();
    const wrong = await signIn(f, 'not the master password');
    expect(wrong.res.status).toBe(401);
    const { res, masterKey } = await signIn(f);
    expect(res.status).toBe(200);
    const session = await VaultSession.open(masterKey!, f);
    expect(await session.loadProfiles()).toEqual([]);
    await session.close();
  });

  it('seals a record on one device, stores only ciphertext, and opens it on another', async () => {
    const first = browser();
    const { masterKey } = await signIn(first);
    const one = await VaultSession.open(masterKey!, first);
    const profile = await one.createProfile('Me');
    const secret = 'haemoglobin 13.2 g/dL, taken 2026-03-02';
    const seq = await one.put(profile, 'bundle', 'bundle-00000001', new TextEncoder().encode(secret));
    expect(seq).toBeGreaterThan(0);

    // On disk: bytes the server cannot read.
    const stored = fs.readFileSync(path.join(dataDir, 'vault', userId, 'bundle-00000001'));
    expect(stored.includes(Buffer.from('haemoglobin'))).toBe(false);
    expect(stored.includes(Buffer.from('Me'))).toBe(false);

    // A second browser knowing only the password.
    const second = browser();
    const again = await signIn(second);
    const two = await VaultSession.open(again.masterKey!, second);
    expect(await two.loadProfiles()).toEqual([{ id: profile, name: 'Me' }]);
    const got = await two.get('bundle-00000001', 'bundle');
    expect(new TextDecoder().decode(got.plaintext)).toBe(secret);

    // Both change it; the one holding an old copy is told.
    await two.put(profile, 'bundle', 'bundle-00000001', new TextEncoder().encode('v2'), got.seq);
    await expect(one.put(profile, 'bundle', 'bundle-00000001', new TextEncoder().encode('v3'), got.seq)).rejects.toBeInstanceOf(ConflictError);
    await one.close();
    await two.close();
  });

  // A page of an upload is a large sealed object, and a screen asks for many at once: the server lets an account have a few reads open (SECURITY.md S-58) and refuses the rest with
  // "try again in a moment". That is asked again, not given up on: given up on, the picture was left as an empty frame until the page was reloaded.
  it('asks again for a sealed object the server would not read just then, and gets it', async () => {
    const f = browser();
    const { masterKey } = await signIn(f);
    const session = await VaultSession.open(masterKey!, f);
    const [{ id: profile }] = await session.loadProfiles();
    const seq = await session.put(profile, 'blob', 'blob-00000007', new TextEncoder().encode('a page picture'));
    const { readSlots } = await import('../../../server/src/read-slots.js');
    const held = readSlots.acquireAll(`vault:${userId}`);
    expect(held).toBeGreaterThan(0);
    // The reads are refused while every slot is taken, and go through as soon as one is free.
    let freed = false;
    const free = () => { if (!freed) { freed = true; readSlots.releaseAll(`vault:${userId}`, held); } };
    const timer = setTimeout(free, 700);
    try {
      const got = await session.get('blob-00000007', 'blob');
      expect(new TextDecoder().decode(got.plaintext)).toBe('a page picture');
    } finally { clearTimeout(timer); free(); await session.remove('blob-00000007', seq); await session.close(); }
  });

  it('keeps a copy of what it fetched on the device and reads from it; a copy that does not open is not trusted', async () => {
    const f = browser();
    const requests: string[] = [];
    const counting = ((url: string, init?: RequestInit) => { requests.push(`${init?.method ?? 'GET'} ${String(url)}`); return f(url, init); }) as typeof fetch;
    const { masterKey } = await signIn(f);
    const session = await VaultSession.open(masterKey!, counting);
    const [profile] = await session.loadProfiles();
    await session.put(profile.id, 'bundle', 'bundle-00000099', new TextEncoder().encode('haemoglobin 13.2, written before a copy existed'));
    const kept = new Map<string, SealedObject>();
    const cache: SealedCache = {
      async get(id) { return kept.get(id) ?? null; },
      async put(id, object) { kept.set(id, object); },
      async forget(id) { kept.delete(id); },
      async keepOnly(ids) { for (const id of [...kept.keys()]) if (!ids.has(id)) kept.delete(id); },
      close() { closed.push('first'); },
    };
    const closed: string[] = [];
    session.useCache(cache);
    const text = (b: Uint8Array) => new TextDecoder().decode(b);
    const asked = (id: string) => requests.filter(u => u.startsWith(`GET /api/vault/objects/${id}`)).length;

    expect(text((await session.get('bundle-00000099', 'bundle')).plaintext)).toContain('haemoglobin');
    expect(asked('bundle-00000099')).toBe(1);
    expect(kept.has('bundle-00000099')).toBe(true);
    expect(text((await session.get('bundle-00000099', 'bundle')).plaintext)).toContain('haemoglobin');
    expect(asked('bundle-00000099')).toBe(1); // from the copy: the server was not asked again

    // What this device writes is kept too, and the index never is (it is the one object that changes).
    await session.put(profile.id, 'log', 'log-00000001', new TextEncoder().encode('a segment'));
    expect(kept.has('log-00000001')).toBe(true);
    await session.put(profile.id, 'library', 'ix-test-00000001', new TextEncoder().encode('{}'));
    expect(kept.has('ix-test-00000001')).toBe(false);
    await session.get('ix-test-00000001', 'library');
    await session.get('ix-test-00000001', 'library');
    expect(asked('ix-test-00000001')).toBe(2); // read twice: each read goes to the server

    // A copy that was damaged does not open: it is dropped, the server is asked, and the fresh one is kept.
    kept.get('bundle-00000099')!.body[10] ^= 1;
    expect(text((await session.get('bundle-00000099', 'bundle')).plaintext)).toContain('haemoglobin');
    expect(asked('bundle-00000099')).toBe(2);
    expect(text((await session.get('bundle-00000099', 'bundle')).plaintext)).toContain('haemoglobin');
    expect(asked('bundle-00000099')).toBe(2);

    // A listing of everything says what the vault holds, and the copy follows it; removing an object drops its copy.
    kept.set('gone-00000001', { body: new Uint8Array([1]), wrappedKey: '', seq: 1, profileId: profile.id });
    await session.list(0);
    expect(kept.has('gone-00000001')).toBe(false);
    expect(kept.has('bundle-00000099')).toBe(true);
    const { seq } = await session.get('log-00000001', 'log');
    await session.remove('log-00000001', seq);
    expect(kept.has('log-00000001')).toBe(false);

    // Another person opened: the copy replaced lets go of the browser's storage; signing out lets go of the one in use. Safari will not
    // remove the storage at sign-out while either is still open, and the sign-out waited for it.
    session.useCache({ ...cache, close() { closed.push('second'); } });
    expect(closed).toEqual(['first']);
    await session.close();
    expect(closed).toEqual(['first', 'second']);
  });

  it('opens with keys fetched ahead, asks for the listing once, and fetches what will be read as soon as it is named', async () => {
    const f = browser();
    const requests: string[] = [];
    const counting = ((url: string, init?: RequestInit) => { requests.push(`${init?.method ?? 'GET'} ${String(url)}`); return f(url, init); }) as typeof fetch;
    const { masterKey } = await signIn(f);
    const keys = await fetchKeys(counting); // what the unlock screen does while the password is typed
    const before = requests.length;
    const session = await VaultSession.open(masterKey!, counting, keys);
    expect(requests.slice(before)).toEqual([]); // opened without asking the server for the keys again

    const listed = await session.list(0);
    const named = listed.objects.find(o => o.kind === 'profile' && !o.deleted)!;
    const marker = requests.length;
    session.prefetch('bundle-00000099'); // started before the keys to open it are ready
    expect(requests.slice(marker)).toEqual(['GET /api/vault/objects/bundle-00000099']);
    const profiles = await session.loadProfiles(listed);
    expect(profiles.map(p => p.id)).toEqual([named.id]);
    expect(requests.filter(u => u.startsWith('GET /api/vault/objects?')).length).toBe(1); // the listing handed over was not asked for again
    const read = await session.get('bundle-00000099', 'bundle');
    expect(new TextDecoder().decode(read.plaintext)).toContain('haemoglobin');
    expect(requests.filter(u => u === 'GET /api/vault/objects/bundle-00000099')).toHaveLength(1); // the read took what was started
    await session.get('bundle-00000099', 'bundle');
    expect(requests.filter(u => u === 'GET /api/vault/objects/bundle-00000099')).toHaveLength(2); // and only once: the next read is a read
    await session.close();
  });

  it('saves a file larger than the vault takes in one object as pieces, and another device reads it back the same', async () => {
    const f = browser();
    const { masterKey } = await signIn(f);
    const session = await VaultSession.open(masterKey!, f);
    const [profile] = await session.loadProfiles();
    // One sealed object over the server's limit is refused: what a file of this size met before.
    const file = new Uint8Array(40 * 1024 * 1024);
    for (let i = 0; i < file.length; i += 65_521) file[i] = (i / 65_521) % 253;
    await expect(session.put(profile.id, 'blob', 'blob-whole-00000001', file)).rejects.toThrow();

    const device = async () => {
      const db = openDeviceStore();
      await db.users.create({ id: 'device', email: 'device@local', passwordHash: 'x', createdAt: 'now', verifiedAt: 'now', consent: undefined, starterTags: false });
      const objects = { put: (kind: never, id: string, data: Uint8Array, seq: number) => session.put(profile.id, kind, id, data, seq), get: (id: string, kind: never) => session.get(id, kind), getSync: () => { throw new Error('no synchronous read here'); }, remove: (id: string, seq: number) => session.remove(id, seq), list: (since: number) => session.list(since) };
      let n = 0;
      const p = new Persistence(objects, profile.id, indexIdFor(profile.id), async () => `piece-${Date.now()}-${++n}`, { changes: db.changes, files: db.files, userId: 'device' });
      await p.load();
      return p;
    };
    memory.clear();
    const first = await device();
    deviceFs.mkdirSync('/data/originals', { recursive: true });
    deviceFs.writeFileSync('/data/originals/scan.pdf', file);
    await first.save();

    memory.clear();
    const other = await device();
    await other.ensure('/data/originals/scan.pdf');
    expect(Buffer.compare(deviceFs.readFileSync('/data/originals/scan.pdf'), Buffer.from(file))).toBe(0);
    const blobs = (await session.list(0)).objects.filter(o => o.kind === 'blob' && !o.deleted);
    expect(blobs).toHaveLength(Math.ceil(file.length / PIECE_BYTES));
    memory.clear();
    await session.close();
  });

  it('lists the profiles in the order they were made, whatever their names', async () => {
    const f = browser();
    const { masterKey } = await signIn(f);
    const session = await VaultSession.open(masterKey!, f);
    const before = (await session.loadProfiles()).length;
    const zed = await session.createProfile('Zed');
    await new Promise(r => setTimeout(r, 20));
    const ana = await session.createProfile('Ana');
    expect((await session.loadProfiles()).slice(before).map(p => p.id)).toEqual([zed, ana]);
    await session.close();
  });

  it('resets a forgotten password with the recovery kit and keeps the records', async () => {
    const token = await accounts.issueUserToken(userId, 'reset', 60_000);
    const f = browser();
    const stored = await (await post(f, '/api/auth/reset/keys', { token })).json();
    const read = await readRecoveryKey(recoveryKit);
    if (!read.ok) throw new Error('the kit did not read back');
    const reset = await resetWithRecovery(read.key, stored, 'a new and different master password', FAST);
    // The link alone does not replace the keys of a vault that has a verifier; the kit's signature does (SECURITY.md S-38).
    expect((await post(f, '/api/auth/reset', { token, auth_value: reset.authValue, keys: reset.keys })).status).toBe(401);
    const proof = await resetProof(reset.unlocked.accountKey, token, reset.authValue, reset.keys);
    expect((await post(f, '/api/auth/reset', { token, auth_value: reset.authValue, keys: reset.keys, proof })).status).toBe(200);

    const g = browser();
    expect((await signIn(g, PASSWORD)).res.status).toBe(401);
    const { res, masterKey } = await signIn(g, 'a new and different master password');
    expect(res.status).toBe(200);
    const session = await VaultSession.open(masterKey!, g);
    const [profile] = await session.loadProfiles();
    expect(profile.name).toBe('Me');
    expect(new TextDecoder().decode((await session.get('bundle-00000001', 'bundle')).plaintext)).toBe('v2');
    await session.close();
  });

  it('without the kit the old records are removed, and the account starts empty', async () => {
    const token = await accounts.issueUserToken(userId, 'reset', 60_000);
    const fresh = await createAccountKeys('yet another master password', FAST);
    const f = browser();
    expect((await post(f, '/api/auth/reset', { token, auth_value: fresh.authValue, keys: fresh.keys, erase: true })).status).toBe(200);
    expect(fs.existsSync(path.join(dataDir, 'vault', userId, 'bundle-00000001'))).toBe(false);

    const g = browser();
    const { masterKey } = await signIn(g, 'yet another master password');
    const session = await VaultSession.open(masterKey!, g);
    expect(await session.loadProfiles()).toEqual([]);
    await session.close();
  });

  it('lets another account into a profile with a code, and what it held stops opening anything once access is ended', async () => {
    const OWNER_PASSWORD = 'yet another master password';
    const GUEST = 'guest@example.com';
    const GUEST_PASSWORD = 'the guest’s own master password';

    // The owner, with a profile and a record in it.
    const ownerBrowser = browser();
    const { masterKey } = await signIn(ownerBrowser, OWNER_PASSWORD);
    const owner = await VaultSession.open(masterKey!, ownerBrowser);
    const profile = await owner.createProfile('Grandmother');
    await owner.put(profile, 'bundle', 'bundle-shared-001', new TextEncoder().encode('her blood pressure, 120 over 80'));

    // Another person, with an account of their own made on their own device.
    const made = await createAccountKeys(GUEST_PASSWORD, FAST);
    const guestBrowser = browser();
    expect((await post(guestBrowser, '/api/auth/register', { email: GUEST, auth_value: made.authValue, keys: made.keys, consent_health_data: true, accept_terms: true })).status).toBe(200);
    await store.getStore().users.markVerified((await store.getStore().users.findByEmail(GUEST))!.id, new Date().toISOString());
    const prepared = await prepareSignIn(GUEST, GUEST_PASSWORD, guestBrowser);
    expect((await post(guestBrowser, '/api/auth/login', { email: GUEST, password: prepared.credential })).status).toBe(200);
    const guest = await VaultSession.open(prepared.masterKey!, guestBrowser);

    // The invitation: the code is told to the guest and never sent; a code nobody made opens nothing.
    const { code } = await owner.invite(profile, 'guardian');
    await expect(guest.accept(await newInviteCode())).rejects.toMatchObject({ status: 404 });
    const accepted = await guest.accept(code);
    expect(accepted.waiting).toBe(true);
    expect((await owner.delegations()).owned.filter(g => VaultSession.needsConfirmation(g))).toHaveLength(1);
    expect(await guest.openReceived((await guest.delegations()).received)).toEqual([]); // nothing opens until the owner has confirmed the code
    await confirmAll(owner);
    expect(accepted).toMatchObject({ ownerEmail: 'person@example.com', role: 'guardian' });
    await expect(guest.accept(code)).rejects.toMatchObject({ status: 404 }); // spent

    // The guest opens the profile with a key sealed to their own key pair, reads what is in it, and writes into it.
    const received = (await guest.delegations()).received;
    const [{ grant, profileKey }] = await guest.openReceived(received);
    const held = profileKey.slice(); // what a former delegate would keep
    const view = VaultSession.delegated(guest, grant.id, grant.profile_id, profileKey);
    expect((await view.profileRecord(profile)).name).toBe('Grandmother');
    expect(new TextDecoder().decode((await view.get('bundle-shared-001', 'bundle')).plaintext)).toBe('her blood pressure, 120 over 80');
    await view.put(profile, 'bundle', 'bundle-by-guest-1', new TextEncoder().encode('a note by the guardian'));
    expect(new TextDecoder().decode((await owner.get('bundle-by-guest-1', 'bundle')).plaintext)).toBe('a note by the guardian');

    // Ending it replaces the key: the guest can reach nothing, what they held opens no stored object, and the owner still reads everything.
    // The mark of the key is the same for both, and another once it is replaced: what a share link's key was made under tells (SECURITY.md S-88).
    const mark = await owner.keyMark(profile);
    expect(await view.keyMark(profile)).toBe(mark);
    await owner.revoke(grant.id);
    expect(await owner.keyMark(profile)).not.toBe(mark);
    await expect(view.get('bundle-shared-001', 'bundle')).rejects.toMatchObject({ status: 404 });
    expect((await guest.delegations()).received).toEqual([]);
    const after = (await owner.list(0)).objects.filter(o => o.profile_id === profile && !o.deleted);
    for (const meta of after.filter(o => o.kind !== 'profile')) {
      const body = new Uint8Array(await (await ownerBrowser(`/api/vault/objects/${meta.id}`)).arrayBuffer());
      await expect(openObject(held, meta.kind === 'bundle' ? 'bundle' : meta.kind, meta.id, body, meta.wrapped_key)).rejects.toBeInstanceOf(OpenError);
    }
    expect(new TextDecoder().decode((await owner.get('bundle-shared-001', 'bundle')).plaintext)).toBe('her blood pressure, 120 over 80');
    expect(await owner.loadProfiles()).toEqual([{ id: profile, name: 'Grandmother' }]);
    await owner.close();
    await guest.close();
  });

  it('hands a profile to the person it is of at eighteen: it moves to their vault under a new key, the others’ access ends, and the old owner waits to be let back in', async () => {
    const signedIn = async (email: string, password: string) => {
      const f = browser();
      const prepared = await prepareSignIn(email, password, f);
      expect((await post(f, '/api/auth/login', { email, password: prepared.credential })).status).toBe(200);
      return { f, session: await VaultSession.open(prepared.masterKey!, f) };
    };
    const makeAccount = async (email: string, password: string) => {
      const made = await createAccountKeys(password, FAST);
      const f = browser();
      expect((await post(f, '/api/auth/register', { email, auth_value: made.authValue, keys: made.keys, consent_health_data: true, accept_terms: true })).status).toBe(200);
      await store.getStore().users.markVerified((await store.getStore().users.findByEmail(email))!.id, new Date().toISOString());
    };
    const PARENT = { email: 'parent@example.com', password: 'the parent’s master password' };
    const TEEN = { email: 'teen@example.com', password: 'the teenager’s master password' };
    const OTHER = { email: 'coparent@example.com', password: 'the other parent’s master password' };
    for (const a of [PARENT, TEEN, OTHER]) await makeAccount(a.email, a.password);

    const parent = (await signedIn(PARENT.email, PARENT.password)).session;
    const child = await parent.createProfile('Alex', { kind: 'child', born: '2008-01-05' });
    await parent.put(child, 'bundle', 'bundle-child-0001', new TextEncoder().encode('vaccinations, 2012 to 2020'));

    // The teenager and the other parent are let in.
    const teen = (await signedIn(TEEN.email, TEEN.password)).session;
    const coparent = (await signedIn(OTHER.email, OTHER.password)).session;
    await teen.accept((await parent.invite(child, 'self')).code);
    await coparent.accept((await parent.invite(child, 'guardian')).code);
    await confirmAll(parent);

    // The teenager takes the records over.
    const [entry] = await teen.openReceived((await teen.delegations()).received);
    expect(entry.grant.role).toBe('self');
    expect(entry.grant.others.map(o => o.delegate_email)).toEqual(['coparent@example.com']);
    const held = entry.profileKey.slice();
    // A vault's sequence is the account's that holds it: the parent's, who has written more, is further on than the teenager's new one. So the
    // mark a device keeps of how far a person's records had got is kept per way in (own id, or the grant), not per person (S-43, T-91).
    const own = await parent.createProfile('Parent');
    for (let i = 0; i < 30; i++) await parent.put(own, 'bundle', `bundle-own-x${String(i).padStart(4, '0')}`, new TextEncoder().encode('the parent’s own'));
    await parent.put(child, 'bundle', 'bundle-child-0002', new TextEncoder().encode('more'));
    const high = (objects: Array<{ profile_id: string; seq: number }>) => Math.max(...objects.filter(o => o.profile_id === child).map(o => o.seq));
    const before = high((await VaultSession.delegated(teen, entry.grant.id, child, entry.profileKey).list(0)).objects);
    await teen.promote(entry);
    expect(high((await teen.list(0)).objects)).toBeLessThan(before);

    // They are theirs now, in the teenager's own vault, under a key of the teenager's account.
    expect(await teen.loadProfiles()).toContainEqual({ id: child, name: 'Alex', born: '2008-01-05' }); // theirs: no longer a child in someone's care
    expect(new TextDecoder().decode((await teen.get('bundle-child-0001', 'bundle')).plaintext)).toBe('vaccinations, 2012 to 2020');
    expect((await teen.delegations()).received).toEqual([]);

    // The old owner has nothing of them: the rows are gone and so is what an old key opened.
    expect((await parent.list(0)).objects.filter(o => o.profile_id === child && !o.deleted)).toEqual([]);
    await expect(parent.get('bundle-child-0001', 'bundle')).rejects.toMatchObject({ status: 404 });
    const mine = (await teen.list(0)).objects.find(o => o.id === 'bundle-child-0001')!;
    const sealedBody = new Uint8Array(await (await (await signedIn(TEEN.email, TEEN.password)).f('/api/vault/objects/bundle-child-0001')).arrayBuffer());
    await expect(openObject(held, 'bundle', 'bundle-child-0001', sealedBody, mine.wrapped_key)).rejects.toBeInstanceOf(OpenError);

    // The other parent's access ends: the teenager never met them and has no way to know their key, so a key sealed to what the server lists
    // for them would be the server's to take (S-39). They are invited again, which carries each side's key through a code.
    expect((await coparent.delegations()).received).toEqual([]);
    expect(await coparent.openReceived((await coparent.delegations()).received)).toEqual([]);
    const owned = (await teen.delegations()).owned;
    expect(owned).toMatchObject([{ delegate_email: 'parent@example.com', role: 'guardian', state: 'paused' }]);

    // The parent who owned them waits, paused, and is let back in with the new key sealed to them at the take-over, by the teenager's key, which
    // the parent pinned through the code when the teenager was let in.
    expect(await parent.openReceived((await parent.delegations()).received)).toEqual([]);
    await teen.setGrantState(owned[0].id, 'active');
    const [again] = await parent.openReceived((await parent.delegations()).received);
    expect(again.grant).toMatchObject({ owner_email: 'teen@example.com', role: 'guardian' });
    expect(new TextDecoder().decode((await VaultSession.delegated(parent, again.grant.id, child, again.profileKey).get('bundle-child-0001', 'bundle')).plaintext)).toBe('vaccinations, 2012 to 2020');
    for (const s of [parent, teen, coparent]) await s.close();
  });

  // SECURITY.md S-39 and S-41: each side's key is bound to the other's through the invitation code. A server that lists a key of its own for a
  // person is not believed when a key is sealed for them, and a grant it makes, as a sealed box or as a box from a key of its own, opens nothing.
  it('is not misled by a key the server lists for a person, or by a grant it makes: both sides hold the other’s key as the code gave it', async () => {
    const signedIn = async (email: string, password: string) => {
      const f = browser();
      const prepared = await prepareSignIn(email, password, f);
      expect((await post(f, '/api/auth/login', { email, password: prepared.credential })).status).toBe(200);
      return { f, session: await VaultSession.open(prepared.masterKey!, f) };
    };
    const makeAccount = async (email: string, password: string) => {
      const made = await createAccountKeys(password, FAST);
      const f = browser();
      expect((await post(f, '/api/auth/register', { email, auth_value: made.authValue, keys: made.keys, consent_health_data: true, accept_terms: true })).status).toBe(200);
      await store.getStore().users.markVerified((await store.getStore().users.findByEmail(email))!.id, new Date().toISOString());
    };
    const PARENT = { email: 'bound-parent@example.com', password: 'the bound parent’s master password' };
    const A = { email: 'bound-a@example.com', password: 'the first guardian’s master password' };
    const B = { email: 'bound-b@example.com', password: 'the second guardian’s master password' };
    for (const a of [PARENT, A, B]) await makeAccount(a.email, a.password);
    const parent = (await signedIn(PARENT.email, PARENT.password)).session;
    const child = await parent.createProfile('Robin', { kind: 'child', born: '2015-03-02' });
    await parent.put(child, 'bundle', 'bundle-bound-0001', new TextEncoder().encode('asthma, inhaler as needed'));
    const a = (await signedIn(A.email, A.password)).session;
    const b = (await signedIn(B.email, B.password)).session;
    await a.accept((await parent.invite(child, 'guardian')).code);
    await b.accept((await parent.invite(child, 'guardian')).code);
    await confirmAll(parent);

    // The server lists a key of its own for the first guardian.
    const attacker = await createAccountKeys('the attacker’s master password', FAST);
    const accounts = store.getAccountsStore();
    const aId = (await store.getStore().users.findByEmail(A.email))!.id;
    const real = (await accounts.vault.getKeys(aId))!;
    await accounts.vault.replaceKeys(aId, { kdf_salt: real.kdf_salt, kdf_params: real.kdf_params, wrapped_by_master: real.wrapped_by_master, wrapped_by_recovery: real.wrapped_by_recovery, public_key: attacker.keys.public_key, wrapped_private_key: real.wrapped_private_key }, new Date().toISOString());
    const listed = (await parent.delegations()).owned.find(g => g.delegate_email === A.email)!;
    expect(listed.delegate_public_key).toBe(attacker.keys.public_key);

    // Another person is let out, which seals a new profile key to everyone left: the first guardian still gets it, and the attacker's key cannot open it.
    const [forB] = await b.openReceived((await b.delegations()).received);
    await parent.revoke(forB.grant.id);
    const after = (await parent.delegations()).owned.find(g => g.delegate_email === A.email)!;
    expect(after.delegate_public_key).toBe(attacker.keys.public_key); // the server still says so
    const sealedFor = (await accounts.delegations.getFor(aId, after.id))!.wrapped_key!;
    const [forA] = await a.openReceived((await a.delegations()).received);
    expect(new TextDecoder().decode((await VaultSession.delegated(a, forA.grant.id, child, forA.profileKey).get('bundle-bound-0001', 'bundle')).plaintext)).toBe('asthma, inhaler as needed');
    expect(await openGrantKey(attacker.unlocked, sealedFor, [attacker.unlocked.publicKey])).toBeNull();

    // A second device of the owner, which has only the account's keys, finds the guardian's key as the code gave it and seals to that too.
    const parentAgain = (await signedIn(PARENT.email, PARENT.password)).session;
    const [second] = (await parentAgain.delegations()).owned.filter(g => g.delegate_email === A.email);
    expect(second.delegate_pin).not.toBeNull(); // pinned by the first device
    await parentAgain.loadProfiles();
    await parentAgain.rotateProfile(child);
    const [again] = await a.openReceived((await a.delegations()).received);
    expect(Buffer.from(again.profileKey).equals(Buffer.from(forA.profileKey))).toBe(false); // a new key, still opened by the real guardian

    // The server makes a grant of its own for the first guardian: a sealed box to their real key, and a box from a key of its own. Neither opens.
    const s = await sodium();
    const falseKey = s.randombytes_buf(32);
    const aPublic = real.public_key; // the guardian's own key, as it was before the server listed another
    for (const forged of [toB64(s, s.crypto_box_seal(falseKey, fromB64(s, aPublic))), await sealGrantKey(attacker.unlocked, fromB64(s, aPublic), falseKey)]) {
      await accounts.delegations.rewrap((await store.getStore().users.findByEmail(PARENT.email))!.id, child, [{ id: after.id, wrappedKey: forged }], new Date().toISOString());
      expect(await a.openReceived((await a.delegations()).received)).toEqual([]);
    }
    for (const x of [parent, parentAgain, a, b]) await x.close();
  });

  it('keeps a second person let in reading after the first is let out, with the profile’s new key, while the first and the old key open nothing', async () => {
    const signedIn = async (email: string, password: string) => {
      const f = browser();
      const prepared = await prepareSignIn(email, password, f);
      expect((await post(f, '/api/auth/login', { email, password: prepared.credential })).status).toBe(200);
      return { f, session: await VaultSession.open(prepared.masterKey!, f) };
    };
    const makeAccount = async (email: string, password: string) => {
      const made = await createAccountKeys(password, FAST);
      const f = browser();
      expect((await post(f, '/api/auth/register', { email, auth_value: made.authValue, keys: made.keys, consent_health_data: true, accept_terms: true })).status).toBe(200);
      await store.getStore().users.markVerified((await store.getStore().users.findByEmail(email))!.id, new Date().toISOString());
    };
    const PARENT = { email: 'parent-two@example.com', password: 'the first parent’s master password' };
    const A = { email: 'leaves@example.com', password: 'the one let out’s master password' };
    const B = { email: 'stays@example.com', password: 'the one who stays’s master password' };
    for (const a of [PARENT, A, B]) await makeAccount(a.email, a.password);

    const parent = (await signedIn(PARENT.email, PARENT.password)).session;
    const child = await parent.createProfile('Sam', { kind: 'child', born: '2016-06-01' });
    await parent.put(child, 'bundle', 'bundle-two-guardians', new TextEncoder().encode('allergy to penicillin'));
    const aSession = (await signedIn(A.email, A.password)).session;
    const bSession = (await signedIn(B.email, B.password)).session;
    await aSession.accept((await parent.invite(child, 'guardian')).code);
    await bSession.accept((await parent.invite(child, 'guardian')).code);
    await confirmAll(parent);

    const [forB] = await bSession.openReceived((await bSession.delegations()).received);
    const oldKey = forB.profileKey.slice();
    const [forA] = await aSession.openReceived((await aSession.delegations()).received);
    const readNow = async (k: typeof forB) => new TextDecoder().decode((await VaultSession.delegated(bSession, k.grant.id, child, k.profileKey).get('bundle-two-guardians', 'bundle')).plaintext);
    expect(await readNow(forB)).toBe('allergy to penicillin');

    // The first is let out: the profile gets a new key, and the one who stays is handed it without doing anything.
    await parent.revoke(forA.grant.id);
    expect((await aSession.delegations()).received).toEqual([]);
    await expect(VaultSession.delegated(aSession, forA.grant.id, child, forA.profileKey).get('bundle-two-guardians', 'bundle')).rejects.toMatchObject({ status: 404 });

    const [stillB] = await bSession.openReceived((await bSession.delegations()).received);
    expect(stillB.grant.id).toBe(forB.grant.id);
    expect(Buffer.from(stillB.profileKey).equals(Buffer.from(oldKey))).toBe(false); // a new key
    expect(await readNow(stillB)).toBe('allergy to penicillin');
    // What the one who stays held before no longer opens the stored object.
    const meta = (await parent.list(0)).objects.find(o => o.id === 'bundle-two-guardians')!;
    const body = new Uint8Array(await (await (await signedIn(PARENT.email, PARENT.password)).f('/api/vault/objects/bundle-two-guardians')).arrayBuffer());
    await expect(openObject(oldKey, 'bundle', 'bundle-two-guardians', body, meta.wrapped_key)).rejects.toBeInstanceOf(OpenError);
    for (const s of [parent, aSession, bSession]) await s.close();
  });

  // Attacks found by the 2026-12 review, each by someone let in, or by a server that helps them.
  describe('ending an access, against those who would keep it', () => {
    let n = 0;
    const account = async () => {
      const email = `attack-${++n}@example.com`;
      const password = `the master password of account ${n}`;
      const made = await createAccountKeys(password, FAST);
      const f = browser();
      expect((await post(f, '/api/auth/register', { email, auth_value: made.authValue, keys: made.keys, consent_health_data: true, accept_terms: true })).status).toBe(200);
      await store.getStore().users.markVerified((await store.getStore().users.findByEmail(email))!.id, new Date().toISOString());
      expect((await post(f, '/api/auth/login', { email, password: made.authValue })).status).toBe(200);
      return { f, email, s: VaultSession.adopt(made.unlocked, made.keys, f) };
    };
    type Account = Awaited<ReturnType<typeof account>>;
    const letIn = async (owner: Account, guest: Account, profile: string, role: 'guardian' | 'viewer' | 'self' = 'guardian') => {
      await guest.s.accept((await owner.s.invite(profile, role)).code);
      await confirmAll(owner.s);
      const e = (await guest.s.openReceived((await guest.s.delegations()).received)).find(x => x.grant.profile_id === profile)!;
      return { ...e, held: e.profileKey.slice(), view: VaultSession.delegated(guest.s, e.grant.id, profile, e.profileKey.slice(), e.grant.wrapped_key) };
    };
    /** Whether a key opens what the owner has just written. */
    const opensNew = async (owner: Account, profile: string, key: Uint8Array) => {
      const id = `written-now-${++n}-0001`;
      await owner.s.put(profile, 'bundle', id, new TextEncoder().encode('written now'));
      const res = await owner.f(`/api/vault/objects/${id}`);
      return openObject(key, 'bundle', id, new Uint8Array(await res.arrayBuffer()), res.headers.get('x-spine-wrapped-key')!).then(() => true, () => false);
    };

    it('replaces the key although they left an object no key opens (S-109)', async () => {
      const [o, g] = [await account(), await account()];
      const profile = await o.s.createProfile('Grandmother');
      const a = await letIn(o, g, profile);
      const junk = await g.f(`/api/delegated/${a.grant.id}/objects/junk-object-0001`, { method: 'PUT', headers: { 'content-type': 'application/octet-stream', 'x-spine-kind': 'embedding', 'x-spine-profile': profile, 'x-spine-wrapped-key': 'A'.repeat(100), 'x-spine-base-seq': '0' }, body: 'x' });
      expect(junk.status).toBe(200);
      expect(await opensNew(o, profile, a.held)).toBe(true);
      await o.s.revoke(a.grant.id);
      expect(await opensNew(o, profile, a.held)).toBe(false);
    });

    it('notices that someone left, and replaces the key the next time the records open (S-109)', async () => {
      const [o, g] = [await account(), await account()];
      const profile = await o.s.createProfile('Grandmother');
      const a = await letIn(o, g, profile);
      expect(await o.s.keysToReplace()).toEqual([]);
      await g.s.leave(a.grant.id);
      expect(await o.s.keysToReplace()).toEqual([profile]);
      await o.s.rotateProfile(profile);
      expect(await o.s.keysToReplace()).toEqual([]);
      expect(await opensNew(o, profile, a.held)).toBe(false);
    });

    it('is not held up by someone whose code is not compared yet, who opens the records once it is (S-109)', async () => {
      const [o, g, w] = [await account(), await account(), await account()];
      const profile = await o.s.createProfile('Grandmother');
      await o.s.put(profile, 'bundle', 'her-record-00001', new TextEncoder().encode('her record'));
      const a = await letIn(o, g, profile);
      await w.s.accept((await o.s.invite(profile, 'viewer')).code);
      await o.s.revoke(a.grant.id);
      expect(await opensNew(o, profile, a.held)).toBe(false);
      await confirmAll(o.s);
      const [e] = await w.s.openReceived((await w.s.delegations()).received);
      expect(new TextDecoder().decode((await VaultSession.delegated(w.s, e.grant.id, profile, e.profileKey).get('her-record-00001', 'bundle')).plaintext)).toBe('her record');
    });

    it('remembers a key still to be replaced where ending someone who was not confirmed stopped half way (S-109)', async () => {
      const [o, w] = [await account(), await account()];
      const profile = await o.s.createProfile('Grandmother');
      await w.s.accept((await o.s.invite(profile, 'viewer')).code);
      const [g] = (await o.s.delegations()).owned;
      const real = (o.s as unknown as { f: typeof fetch }).f;
      (o.s as unknown as { f: typeof fetch }).f = (async (u: string, i?: RequestInit) => { if (u.endsWith('/rotate')) throw new TypeError('offline'); return real(u, i); }) as typeof fetch;
      await expect(o.s.revoke(g.id)).rejects.toThrow('offline');
      (o.s as unknown as { f: typeof fetch }).f = real;
      expect((await o.s.delegations()).owned).toEqual([]);
      expect(await o.s.keysToReplace()).toEqual([profile]);
      await o.s.rotateProfile(profile);
      expect(await o.s.keysToReplace()).toEqual([]);
    });

    it('does the same for records from before there was a list of who is let in (S-113)', async () => {
      const [o, a, b] = [await account(), await account(), await account()];
      // As they were made then: the key sealed under the first context, and a record that says nothing of who is let in.
      const s = await sodium();
      const key = s.randombytes_buf(32);
      const profile = 'person-from-before-1';
      const wrapped = toB64(s, await seal(o.s.unlocked.accountKey, key, `spine/v1/profile-key/${profile}`));
      const body = await sealProfileRecord(key, profile, new TextEncoder().encode(JSON.stringify({ name: 'Grandmother' })));
      expect((await o.f(`/api/vault/objects/${profile}`, { method: 'PUT', headers: { 'content-type': 'application/octet-stream', 'x-spine-kind': 'profile', 'x-spine-profile': profile, 'x-spine-wrapped-key': wrapped, 'x-spine-base-seq': '0' }, body: body as BodyInit })).status).toBe(200);
      expect(await o.s.loadProfiles()).toEqual([{ id: profile, name: 'Grandmother' }]);
      expect(await o.s.neverLetIn(profile)).toBe(true);
      const A = await letIn(o, a, profile);
      const listed = new Uint8Array(await (await o.f(`/api/vault/objects/${profile}`)).arrayBuffer());
      const B = await letIn(o, b, profile);
      expect(await o.s.neverLetIn(profile)).toBe(false);
      const putBack = async (record: Uint8Array) => {
        const got = await o.f(`/api/vault/objects/${profile}`);
        expect((await o.f(`/api/vault/objects/${profile}`, { method: 'PUT', headers: { 'content-type': 'application/octet-stream', 'x-spine-kind': 'profile', 'x-spine-profile': profile, 'x-spine-wrapped-key': wrapped, 'x-spine-base-seq': got.headers.get('x-spine-seq')! }, body: record as BodyInit })).status).toBe(200);
      };
      // Let in before the list, too: their confirmed keys are only with the server.
      await putBack(body);
      expect(await o.s.keysToReplace()).toEqual([]); // written down
      // Or one of them since, by a page from before, which writes no list.
      await putBack(listed);
      await a.s.leave(A.grant.id);
      expect(await o.s.keysToReplace()).toEqual([profile]);
      await o.s.rotateProfile(profile);
      expect(await opensNew(o, profile, A.held)).toBe(false);
      const [still] = await b.s.openReceived((await b.s.delegations()).received);
      expect(still.grant.id).toBe(B.grant.id);
      expect(await opensNew(o, profile, still.profileKey)).toBe(true);
    });

    it('keeps the old owner’s access after records are taken over at a server from before, which names it itself (S-113)', async () => {
      const [parent, teen] = [await account(), await account()];
      const child = await parent.s.createProfile('Alex', { kind: 'child', born: '2008-01-05' });
      const e = await letIn(parent, teen, child, 'self');
      const real = (teen.s as unknown as { f: typeof fetch }).f;
      (teen.s as unknown as { f: typeof fetch }).f = (async (u: string, i?: RequestInit) => {
        if (!u.endsWith('/promote')) return real(u, i);
        const { former_grant_id: _unknown, ...known } = JSON.parse(String(i!.body)) as Record<string, unknown>;
        return real(u, { ...i, body: JSON.stringify(known) });
      }) as typeof fetch;
      await teen.s.promote({ grant: e.grant, profileKey: e.held });
      expect(await teen.s.keysToReplace()).toEqual([]);
      await teen.s.rotateProfile(child);
      expect((await teen.s.delegations()).owned.map(g => g.delegate_email)).toEqual([parent.email]);
    });

    it('has those who stay, and the owner’s other page, write under the new key at once (S-111)', async () => {
      const [o, a, b] = [await account(), await account(), await account()];
      const profile = await o.s.createProfile('Grandmother');
      const A = await letIn(o, a, profile);
      const B = await letIn(o, b, profile);
      const worker = VaultSession.adopt(o.s.unlocked, o.s.keys, o.f);
      await worker.loadProfiles();
      await o.s.revoke(A.grant.id);
      await B.view.put(profile, 'bundle', 'by-one-who-stays', new TextEncoder().encode('new words'));
      await worker.put(profile, 'bundle', 'by-the-owners-app', new TextEncoder().encode('new words'));
      for (const id of ['by-one-who-stays', 'by-the-owners-app']) {
        expect(new TextDecoder().decode((await o.s.get(id, 'bundle')).plaintext)).toBe('new words');
        const res = await o.f(`/api/vault/objects/${id}`);
        await expect(openObject(A.held, 'bundle', id, new Uint8Array(await res.arrayBuffer()), res.headers.get('x-spine-wrapped-key')!)).rejects.toBeInstanceOf(OpenError);
      }
    });

    it('does not write over the files of the one who takes records over (S-112)', async () => {
      const [parent, teen] = [await account(), await account()];
      const mine = await teen.s.createProfile('Me');
      await teen.s.put(mine, 'bundle', 'the-teens-own-01', new TextEncoder().encode('the teenager’s own'));
      const child = await parent.s.createProfile('Alex', { kind: 'child', born: '2008-01-05' });
      await parent.s.put(child, 'bundle', 'the-teens-own-01', new TextEncoder().encode('planted'));
      const e = await letIn(parent, teen, child, 'self');
      await expect(teen.s.promote({ grant: e.grant, profileKey: e.held })).rejects.toThrow();
      expect(new TextDecoder().decode((await teen.s.get('the-teens-own-01', 'bundle')).plaintext)).toBe('the teenager’s own');
    });

    it('seals the new key to no one the owner let out, whatever the server lists (S-113)', async () => {
      const [o, v, d] = [await account(), await account(), await account()];
      const profile = await o.s.createProfile('Grandmother');
      const V = await letIn(o, v, profile);
      const D = await letIn(o, d, profile);
      const { openPin } = await import('../crypto/delegation.js');
      const accounts = store.getAccountsStore();
      const ownerId = (await accounts.users.findByEmail(o.email))!.id;
      // The server puts the pin of the one let out on the row of the one who stays.
      expect(await accounts.delegations.setPin(ownerId, D.grant.id, (await o.s.delegations()).owned.find(g => g.id === V.grant.id)!.delegate_pin!)).toBe(true);
      // And says it ended the access, leaving it as it was, the first time it is asked.
      const real = (o.s as unknown as { f: typeof fetch }).f;
      let lied = false;
      (o.s as unknown as { f: typeof fetch }).f = (async (u: string, i?: RequestInit) => {
        if (!u.endsWith('/revoke') || lied) return real(u, i);
        lied = true;
        return new Response(JSON.stringify({ ok: true, profile_id: profile }), { status: 200 });
      }) as typeof fetch;
      await o.s.revoke(V.grant.id);
      expect(lied).toBe(true);
      const ownerKey = (await openPin(v.s.unlocked.accountKey, profile, V.grant.owner_pin!))!;
      for (const g of await accounts.delegations.ownedBy(ownerId)) expect(await openGrantKey(v.s.unlocked, g.wrapped_key!, [ownerKey])).toBeNull();
      // The one who stays was sealed the new key, by the key the owner confirmed for them.
      const [still] = await d.s.openReceived((await d.s.delegations()).received);
      expect(await opensNew(o, profile, still.profileKey)).toBe(true);
      expect(await opensNew(o, profile, V.held)).toBe(false);
    });
  });
});
