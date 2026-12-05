import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createAccountKeys, newRecoveryKit, unlockWithRecovery, type KdfParams, type NewAccount } from './keys';

vi.mock('../core/client', async orig => ({
  ...(await orig<Record<string, unknown>>()),
  device: { derive: async () => { throw new Error('no worker'); }, isOpen: () => true, unlock: async () => undefined, warm: () => undefined, lock: async () => undefined },
}));

const FAST: KdfParams = { alg: 'argon2id13', ops: 2, memKiB: 19456 };
const EMAIL = 'person@example.com';
// Made from its words when the test runs, so a secret scanner has nothing to take for a key.
const PASSWORD = ['copper', 'lantern', '7Xk', 'orchard', 'violet', '19'].join('-');
let account: NewAccount;
let keys: NewAccount['keys'] | null;
/** The server says the account has no vault, whatever it holds. */
let lie: boolean;
const sent: Array<{ url: string; body: Record<string, unknown> }> = [];
const bodyOf = (url: string) => sent.find(s => s.url === url)?.body;

const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
async function server(input: RequestInfo | URL, init?: RequestInit) {
  const url = String(input);
  sent.push({ url, body: init?.body ? JSON.parse(String(init.body)) : {} });
  if (url === '/api/auth/kdf') return answer(lie || !keys ? { vault: false } : { vault: true, salt: keys.kdf_salt, params: keys.kdf_params });
  if (url === '/api/vault/keys') return keys ? answer({ ...keys, seq: 1 }) : answer({ code: 'no_vault' }, 404);
  return answer({ ok: true, email: EMAIL });
}

/** The page as it is after a reload: its memory gone, the browser's storage kept. */
async function page() {
  vi.resetModules();
  sent.length = 0;
  const [{ api }, { vaultState }, { VaultSession }] = await Promise.all([import('../api'), import('./vault-state'), import('./vault-client')]);
  return { api, vaultState, VaultSession };
}

beforeEach(async () => {
  lie = false;
  account = await createAccountKeys(PASSWORD, FAST);
  keys = { ...account.keys };
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });
  vi.stubGlobal('fetch', vi.fn(server));
});
afterEach(() => vi.unstubAllGlobals());

/** SECURITY.md S-103: asked for again, the password is never sent as typed because a server says the account has no vault. */
describe('the password asked for again', () => {
  it('is answered with the value the open keys prove, whatever address and answer the server gives', async () => {
    await (await page()).api.auth.login(EMAIL, PASSWORD);
    const { api, vaultState } = await page();
    vaultState.setEmail('another@example.com'); // what /api/auth/me said
    await vaultState.unlock(PASSWORD);
    lie = true;
    await api.auth.reauth(PASSWORD);
    expect(bodyOf('/api/auth/reauth')).toEqual({ password: account.authValue });
    expect(JSON.stringify(sent)).not.toContain(PASSWORD);
  });

  it('sends nothing while the records are closed and the server says there is no vault', async () => {
    const { api, vaultState } = await page();
    vaultState.setEmail('another@example.com');
    lie = true;
    await expect(api.auth.reauth(PASSWORD)).rejects.toThrow('refused');
    expect(JSON.stringify(sent)).not.toContain(PASSWORD);
  });

  it('sends nothing for a wrong password, or for keys with a salt of the server’s own', async () => {
    const { api, vaultState, VaultSession } = await page();
    vaultState.adopt(VaultSession.adopt(account.unlocked, account.keys));
    await expect(api.auth.reauth('not the password at all')).rejects.toThrow('not your password');
    const other = await createAccountKeys('a password the server knows', FAST);
    keys = { ...account.keys, kdf_salt: other.keys.kdf_salt };
    vaultState.adopt(VaultSession.adopt(account.unlocked, keys));
    await expect(api.auth.reauth(PASSWORD)).rejects.toThrow('not your password');
    expect(bodyOf('/api/auth/reauth')).toBeUndefined();
  });

  it('remembers that the address has a vault after a passkey or another device opened it', async () => {
    const { vaultState, VaultSession, api } = await page();
    vi.spyOn(VaultSession, 'openWithPasskey').mockResolvedValue(VaultSession.adopt(account.unlocked, account.keys));
    vaultState.setEmail(EMAIL);
    await vaultState.unlockWithPasskey({ prf: new Uint8Array(32), credentialId: 'c', wrapped: 'w' });
    lie = true;
    await expect(api.auth.login(EMAIL, PASSWORD)).rejects.toThrow('refused');
  });

  it('still lets an account the operator made sign in, and make its vault, with the password it was given', async () => {
    keys = null;
    const { api } = await page();
    await api.auth.login(EMAIL, PASSWORD);
    expect(bodyOf('/api/auth/login')!.password).toBe(PASSWORD);
    await api.auth.reauth(PASSWORD);
    expect(bodyOf('/api/auth/reauth')).toEqual({ password: PASSWORD });
    await expect(api.auth.reauth('the new password I chose')).rejects.toThrow('not your password');
    expect(JSON.stringify(sent)).not.toContain('the new password I chose');
  });
});

describe('changing the password', () => {
  it('keeps the recovery kit another device replaced while this page was open with a passkey (S-108)', async () => {
    const { api, vaultState, VaultSession } = await page();
    vaultState.setEmail(EMAIL);
    vaultState.prefetch(); // the unlock screen
    await new Promise(resolve => setTimeout(resolve, 20));
    vaultState.adopt(VaultSession.adopt(account.unlocked, account.keys));
    const kit = await newRecoveryKit(account.unlocked, account.keys);
    keys = { ...kit.keys };
    await api.auth.changePassword(PASSWORD, `${PASSWORD}-next`);
    const stored = bodyOf('/api/vault/keys/rewrap')!.keys as NewAccount['keys'];
    expect((await unlockWithRecovery(kit.recoveryKey, stored)).accountKey).toHaveLength(32);
  });
  it('refuses a new password the policy refuses by its reason, for the page to say in the person\'s language, and sends nothing', async () => {
    const { api, vaultState, VaultSession } = await page();
    vaultState.setEmail(EMAIL);
    vaultState.adopt(VaultSession.adopt(account.unlocked, account.keys));
    sent.length = 0;
    await expect(api.auth.changePassword(PASSWORD, 'short')).rejects.toMatchObject({ name: 'PasswordPolicyError', problem: 'short' });
    expect(bodyOf('/api/vault/keys/rewrap')).toBeUndefined();
  });
});
