import { holdsRecordsInThisRun } from 'spine-core/testing/store-kind.js';
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { buildTestApp, loginAs } from './helpers/app.js';
import { resetMailer, type MailMessage } from '../mail/index.js';
import { createTestUser, seedDocument, TEST_PASSWORD } from './helpers/seed.js';
import { getAccountsStore } from 'spine-core/store/index.js';
import { HEALTH_CONSENT_VERSION, TERMS_VERSION, contactWarning, legalText, operatorInfo } from '../legal.js';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { fakeAuthValue, fakeVaultKeys } from 'spine-core/testing/vault.js';
import { tmpdir } from 'os';
import { join } from 'path';

let app: Awaited<ReturnType<typeof buildTestApp>>;
let dir: string;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'spine-account-'));
  process.env.DATA_DIR = dir;
  app = await buildTestApp();
});
afterEach(() => { vi.useRealTimers(); });
afterAll(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });

const call = (method: 'GET' | 'POST', url: string, cookie?: string, payload?: unknown) =>
  app.inject({ method, url, headers: cookie ? { cookie } : {}, ...(payload === undefined ? {} : { payload: payload as object }) });

/** An account the operator made: it has not agreed to anything yet. */
async function newcomer(email = 'newcomer@spine.test') {
  const u = await createTestUser(email, { consent: false });
  return { ...u, cookie: await loginAs(app, u.email, u.password) };
}

const records = holdsRecordsInThisRun(); // `npm run test:accounts` runs the server's own store, which has none (SECURITY.md M-37)

const seller = { name: 'Example SRL', cif: '12345678', registerNo: 'J00/0000/0000', street: '1 Example Street', city: 'Exampleville', county: 'CJ', postalCode: '000000' };
const example = operatorInfo(seller, {});

describe('the texts a person agrees to', () => {
  it('are public, carry a version, and have the operator filled in', async () => {
    for (const doc of ['privacy', 'terms', 'purpose', 'refunds']) {
      const res = await call('GET', `/api/legal/${doc}`);
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ doc, version: doc === 'terms' || doc === 'refunds' ? TERMS_VERSION : HEALTH_CONSENT_VERSION });
      expect(res.json().markdown).not.toContain('{{');
    }
    expect((await call('GET', '/api/legal/nothing')).statusCode).toBe(404);
    expect((await call('GET', '/api/legal/..%2Fpackage')).statusCode).toBe(404);
  });

  it('name the operator where one is known, and say so plainly where not', () => {
    expect(legalText('privacy', example, { SPINE_OPERATOR_CONTACT: 'privacy@example.test' })!.markdown).toContain('Example SRL');
    expect(legalText('privacy', null, {})!.markdown).toContain('the operator of this instance');
    // The intended purpose says what the product is not, in plain words.
    expect(legalText('purpose', null, {})!.markdown).toMatch(/does not diagnose/);
  });

  it('sends requests about a person\'s data to the privacy contact where there is one, and to the contact where not', () => {
    const both = { SPINE_OPERATOR_CONTACT: 'support@example.test', SPINE_OPERATOR_PRIVACY_CONTACT: 'privacy@example.test' };
    const privacy = legalText('privacy', example, both)!.markdown;
    expect(privacy).toContain('privacy@example.test');
    expect(privacy).not.toContain('support@example.test');
    // The terms and the refund policy are about the service and a purchase: the contact.
    for (const doc of ['terms', 'refunds'] as const) {
      expect(legalText(doc, example, both)!.markdown).toContain('support@example.test');
      expect(legalText(doc, example, both)!.markdown).not.toContain('privacy@example.test');
    }
    expect(legalText('privacy', null, { SPINE_OPERATOR_CONTACT: 'support@example.test' })!.markdown).toContain('support@example.test');
    expect(legalText('privacy', null, {})!.markdown).not.toContain('{{');
  });

  it('starts a sentence with a capital where no operator is named, and the log tells an operator who set no address', () => {
    const privacy = legalText('privacy', null, {})!.markdown;
    expect(privacy).toMatch(/^The operator of this instance \("we"\) is the controller/m);
    expect(privacy).not.toMatch(/(^|\. )the operator of this instance/m);
    expect(contactWarning({})).toMatch(/SPINE_OPERATOR_CONTACT is not set/);
    expect(contactWarning({ SPINE_OPERATOR_CONTACT: 'support@example.test' })).toBeNull();
  });

  it('has a refund policy that says what the terms say: the operator sells through a billing service, fourteen days, and no records are asked for', () => {
    const terms = legalText('terms', null, {})!.markdown;
    const refunds = legalText('refunds', example, { SPINE_OPERATOR_CONTACT: 'billing@example.test' })!.markdown;
    expect(refunds).toContain('Example SRL');
    expect(refunds).toContain('billing@example.test');
    expect(terms).toMatch(/fourteen days/);
    expect(refunds).toMatch(/fourteen days/);
    expect(refunds).toMatch(/Example SRL sells the plans and the top-up, and takes the payment through a separate billing service, Onorat/);
    expect(refunds).toMatch(/Do not send us any document/);
  });

  it('names the DSA point of contact with its languages, how to report illegal content, the SAL route for complaints and free switching (CR-DSA-01, CR-ADR-01, CR-DATA-01)', () => {
    const terms = legalText('terms', example, { SPINE_OPERATOR_CONTACT: 'help@example.test' })!.markdown;
    expect(terms).toContain('Our single point of contact, for people who use Spine and for authorities, is help@example.test (Regulation (EU) 2022/2065');
    expect(terms).toMatch(/write to it in English or Romanian, and a person answers/);
    expect(terms).toMatch(/believe is illegal, for example through a share link that reached you, tell us at help@example\.test: where it is/);
    expect(terms).toMatch(/what we did, why, on what facts and rules, and how they can contest it/);
    expect(terms).toContain('[reclamatiisal.anpc.ro](https://reclamatiisal.anpc.ro)');
    expect(terms).toMatch(/there is no charge for leaving, for switching or for the export, and no notice to give/);
    expect(terms).toMatch(/at least two months before, and you can export your records until the end and for thirty days after it/);
  });
});

describe('an account that has not agreed', () => {
  it('can sign in and see what it must agree to, but touches no records', async () => {
    const { cookie } = await newcomer();
    const me = (await call('GET', '/api/auth/me', cookie)).json();
    expect(me.consent_needed).toEqual({ health: true, terms: true });
    for (const url of ['/api/vault/keys', '/api/relay/config', '/api/shared/events', ...(records ? ['/api/documents', '/api/export', '/api/tags', '/api/share-links', '/api/episodes'] : [])]) {
      const res = await call('GET', url, cookie);
      expect(res.statusCode, url).toBe(403);
      expect(res.json().code).toBe('consent_required');
    }
    if (records) expect((await call('POST', '/api/demo', cookie, { language: 'en' })).statusCode).toBe(403);
  });

  it('needs both, given separately, and then is let in', async () => {
    const { id, cookie } = await newcomer('both@spine.test');
    for (const body of [{}, { health_data: true }, { terms: true }, { health_data: 'yes', terms: true }, { health_data: false, terms: true }]) {
      expect((await call('POST', '/api/account/consent', cookie, body)).statusCode).toBe(400);
    }
    expect((await call('GET', '/api/vault/keys', cookie)).statusCode).toBe(403);

    expect((await call('POST', '/api/account/consent', cookie, { health_data: true, terms: true })).statusCode).toBe(200);
    expect((await call('GET', '/api/shared/events', cookie)).statusCode).toBe(200);
    const user = await getAccountsStore().users.findById(id);
    expect(user).toMatchObject({ health_consent_version: HEALTH_CONSENT_VERSION, terms_version: TERMS_VERSION });
    expect(user!.health_consent_at).toBeTruthy();
    expect((await call('GET', '/api/auth/me', cookie)).json().consent_needed).toEqual({ health: false, terms: false });
  });

  it('is asked again when the text it agreed to is older', async () => {
    const { id, cookie } = await newcomer('older@spine.test');
    await getAccountsStore().users.recordConsent(id, { healthVersion: '2020-01-01', termsVersion: TERMS_VERSION }, new Date().toISOString());
    expect((await call('GET', '/api/vault/keys', cookie)).statusCode).toBe(403);
    expect((await call('GET', '/api/auth/me', cookie)).json().consent_needed).toEqual({ health: true, terms: false });
    expect((await call('POST', '/api/account/consent', cookie, { health_data: true })).statusCode).toBe(200); // only what changed is asked
    expect((await call('GET', '/api/shared/events', cookie)).statusCode).toBe(200);
  });
});

describe('signing up', () => {
  it('records both agreements with the version shown', async () => {
    const u = await createTestUser('signup@spine.test');
    const user = await getAccountsStore().users.findById(u.id);
    expect(user).toMatchObject({ health_consent_version: HEALTH_CONSENT_VERSION, terms_version: TERMS_VERSION });
  });
});

describe('leaving', () => {
  it('deletes the account and its records only after the password is typed again and the address is written out', async () => {
    const u = await createTestUser('leaving@spine.test');
    const cookie = await loginAs(app, u.email, u.password);
    if (records) await seedDocument({ userId: u.id });
    // A sign-in just made counts as the password just typed; ten minutes later it no longer does.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 11 * 60_000);
    await getAccountsStore().sessions.touch(u.id, (await getAccountsStore().sessions.list(u.id))[0].id, new Date().toISOString());
    expect((await call('POST', '/api/account/delete', cookie, { confirm: u.email })).statusCode).toBe(403);

    expect((await call('POST', '/api/auth/reauth', cookie, { password: TEST_PASSWORD })).statusCode).toBe(200);
    expect((await call('POST', '/api/account/delete', cookie, { confirm: 'someone@else.test' })).statusCode).toBe(400);
    expect(await getAccountsStore().users.findById(u.id)).not.toBeNull();

    const sent: MailMessage[] = [];
    resetMailer({ enabled: true, async send(m) { sent.push(m); } });
    const gone = await call('POST', '/api/account/delete', cookie, { confirm: u.email.toUpperCase() });
    expect(gone.statusCode).toBe(200);
    expect(gone.json()).toMatchObject({ deleted: true, objects: 0 });
    expect(await getAccountsStore().users.findById(u.id)).toBeNull();
    // The address is told, once the account is gone, in a last mail.
    await vi.waitFor(() => expect(sent.map(m => [m.to, m.subject])).toEqual([[u.email, 'Your Spine account was deleted']]));
    resetMailer(null);
    expect(existsSync(join(dir, 'originals', u.id))).toBe(false);
    expect((await call('GET', '/api/auth/sessions', cookie)).statusCode).toBe(401);
  });

  it('can be done by an account that never agreed (declining means leaving)', async () => {
    const { id, email, cookie } = await newcomer('decline@spine.test');
    await call('POST', '/api/auth/reauth', cookie, { password: TEST_PASSWORD });
    expect((await call('POST', '/api/account/delete', cookie, { confirm: email })).statusCode).toBe(200);
    expect(await getAccountsStore().users.findById(id)).toBeNull();
  });

  it('is not possible without signing in', async () => {
    expect((await call('POST', '/api/account/delete', undefined, { confirm: 'x' })).statusCode).toBe(401);
  });
});

describe('starting over', () => {
  const savedBackup = process.env.SPINE_BACKUP_DIR;
  afterEach(() => { if (savedBackup === undefined) delete process.env.SPINE_BACKUP_DIR; else process.env.SPINE_BACKUP_DIR = savedBackup; });

  /** An account with a vault: its keys, one sealed object (live and in the backup), a passkey that opens it, an invitation into it. */
  async function withVault(email: string) {
    const u = await createTestUser(email);
    const cookie = await loginAs(app, u.email, u.password);
    const store = getAccountsStore();
    const now = new Date().toISOString();
    const old = fakeVaultKeys();
    await store.vault.putKeys(u.id, { ...old, kdf_params: JSON.stringify(old.kdf_params) }, now);
    await store.vault.put(u.id, { id: 'object-0001', profileId: 'profile-0001', kind: 'bundle', size: 4, wrappedKey: 'k', baseSeq: 0 }, now, 1 << 20);
    const backup = mkdtempSync(join(tmpdir(), 'spine-wipe-backup-'));
    process.env.SPINE_BACKUP_DIR = backup;
    const live = join(dir, 'vault', u.id);
    const mirrored = join(backup, 'vault', u.id);
    for (const folder of [live, mirrored]) { mkdirSync(folder, { recursive: true }); writeFileSync(join(folder, 'object-0001'), 'sealed'); }
    await store.users.addPasskey(u.id, { id: 'cred-0001', public_key: 'pk', counter: 0, transports: null, name: 'Phone', backed_up: false, created_at: now });
    await store.users.setPasskeyWrappedKey(u.id, 'cred-0001', 'sealed-account-key');
    await store.delegations.invite(u.id, { id: `invite-${u.id}`, profileId: 'profile-0001', role: 'viewer', wrapped: 'w', proofHash: 'p', now, expiresAt: new Date(Date.now() + 86_400_000).toISOString() });
    return { ...u, cookie, old, live, mirrored };
  }

  it('erases the records, their files and the backup’s copy, and keeps the account with its password, its vault’s keys and its passkeys', async () => {
    const u = await withVault('wipe@spine.test');
    await call('POST', '/api/auth/reauth', u.cookie, { password: TEST_PASSWORD });

    const sent: MailMessage[] = [];
    resetMailer({ enabled: true, async send(m) { sent.push(m); } });
    const res = await call('POST', '/api/account/wipe', u.cookie, { confirm: u.email });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ wiped: true, objects: 1 });
    // The owner is told in a mail of its own, not as a security setting.
    await vi.waitFor(() => expect(sent.map(m => m.subject)).toEqual(['Your records in Spine were erased']));
    resetMailer(null);

    const store = getAccountsStore();
    expect(await store.users.findById(u.id)).not.toBeNull();
    // The vault's keys stay as they are: the same password and recovery kit open the now empty vault.
    expect((await store.vault.getKeys(u.id))?.kdf_salt).toBe(u.old.kdf_salt);
    expect(await store.vault.list(u.id, 0)).toEqual([]);
    expect(existsSync(u.live)).toBe(false);
    expect(existsSync(u.mirrored)).toBe(false);
    // The passkey still opens the vault; nobody is let into a profile that no longer exists.
    expect((await store.users.listPasskeys(u.id)).map(p => [p.id, p.wrapped_key])).toEqual([['cred-0001', 'sealed-account-key']]);
    expect(await store.delegations.invites(u.id, new Date().toISOString())).toEqual([]);
    // Every sign-in ended, this one too; the same password signs in again.
    expect((await call('GET', '/api/auth/sessions', u.cookie)).statusCode).toBe(401);
    expect((await call('POST', '/api/auth/login', undefined, { email: u.email, password: TEST_PASSWORD })).statusCode).toBe(200);
  });

  // This file runs on SQLite and on Postgres, which kept a list each (S-102).
  it('keeps a job and the talk with support, which are not records, on either store', async () => {
    const u = await withVault('wipe-kept@spine.test');
    const store = getAccountsStore();
    const now = new Date().toISOString();
    await store.staff.put(u.id, { support: true, billing: 'off', marketing: 'off' }, u.id, now);
    await store.support.open(u.id, { id: 'request-0001', key_id: 'key', wrapped_user: 'w', wrapped_support: 'w', context: 'c', opened_at: now }, 'sealed');
    await store.users.wipe(u.id);
    expect(await store.vault.list(u.id, 0)).toEqual([]);
    expect(await store.staff.get(u.id)).not.toBeNull();
    expect((await store.support.ofUser(u.id)).map(r => r.id)).toEqual(['request-0001']);
    expect(await store.support.messages(u.id, 'request-0001')).toHaveLength(1);
  });

  it('asks for the password typed lately and the address written out, and changes nothing otherwise', async () => {
    const u = await withVault('wipe-refused@spine.test');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 11 * 60_000);
    await getAccountsStore().sessions.touch(u.id, (await getAccountsStore().sessions.list(u.id))[0].id, new Date().toISOString());
    expect((await call('POST', '/api/account/wipe', u.cookie, { confirm: u.email })).statusCode).toBe(403);
    await call('POST', '/api/auth/reauth', u.cookie, { password: TEST_PASSWORD });
    expect((await call('POST', '/api/account/wipe', u.cookie, { confirm: 'someone@else.test' })).statusCode).toBe(400);
    expect((await call('POST', '/api/account/wipe', u.cookie, {})).statusCode).toBe(400);
    expect((await getAccountsStore().vault.getKeys(u.id))?.kdf_salt).toBe(u.old.kdf_salt);
    expect(existsSync(join(u.live, 'object-0001'))).toBe(true);
  });

  // As root nothing is read-only, so there is no failure to see.
  it.skipIf(process.getuid?.() === 0)('leaves everything as it was when the backup’s copy cannot be removed', async () => {
    const u = await withVault('wipe-readonly@spine.test');
    await call('POST', '/api/auth/reauth', u.cookie, { password: TEST_PASSWORD });
    const readOnly = [join(u.mirrored, '..'), u.mirrored];
    for (const folder of readOnly) chmodSync(folder, 0o555);
    try {
      const res = await call('POST', '/api/account/wipe', u.cookie, { confirm: u.email });
      expect(res.statusCode).toBe(500);
    } finally {
      for (const folder of readOnly) chmodSync(folder, 0o755);
    }
    expect((await getAccountsStore().vault.getKeys(u.id))?.kdf_salt).toBe(u.old.kdf_salt);
    expect(existsSync(join(u.live, 'object-0001'))).toBe(true);
    expect((await call('POST', '/api/auth/login', undefined, { email: u.email, password: TEST_PASSWORD })).statusCode).toBe(200);
  });

  it('is not possible without signing in', async () => {
    expect((await call('POST', '/api/account/wipe', undefined, { confirm: 'x' })).statusCode).toBe(401);
  });
});

describe('the company that operates this Spine', () => {
  const env = { SPINE_OPERATOR_CONTACT: 'hello@example.test' };

  it('is the seller saved on the admin page: its name, its tax number and register number as written, the address and the contact, and nothing where no seller is saved', () => {
    expect(operatorInfo(seller, env)).toEqual({ name: 'Example SRL', ids: ['CIF 12345678', 'J00/0000/0000'], address: '1 Example Street, 000000 Exampleville', contact: 'hello@example.test' });
    expect(operatorInfo({ ...seller, vatId: 'RO12345678' }, env)!.ids[0]).toBe('RO12345678');
    expect(operatorInfo({ ...seller, registerNo: undefined }, {})).toMatchObject({ ids: ['CIF 12345678'], contact: null });
    expect(operatorInfo(null, env)).toBeNull();
  });

  it('is named by no page where billing is off, whatever is saved: a self-hosted instance says nothing of a company', async () => {
    expect((await call('GET', '/api/auth/options')).json().operator).toBeNull();
  });

  it('is listed in the terms under its own heading, and the terms say plainly where it is not named', () => {
    const terms = legalText('terms', operatorInfo(seller, env), env)!.markdown;
    expect(terms).toMatch(/## Legal \/ Company information\s+Spine is operated by:/);
    for (const line of ['Example SRL', 'CIF 12345678', 'J00/0000/0000', '1 Example Street, 000000 Exampleville', 'hello@example.test']) expect(terms).toContain(`- ${line}`);
    const unnamed = legalText('terms', null, {})!.markdown;
    expect(unnamed).toContain('- the operator of this instance');
    expect(unnamed).not.toContain('{{');
  });
});
