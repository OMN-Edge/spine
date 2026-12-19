import { beforeEach, describe, expect, it, vi } from 'vitest';

const server = vi.hoisted(() => ({ pin: vi.fn(async () => undefined), mine: vi.fn(async () => ({ practice: null as unknown })) }));
vi.mock('./api', () => ({ api: { connections: { pin: server.pin }, practice: { mine: server.mine }, share: { revoke: async () => undefined } } }));
vi.mock('./crypto/vault-state', () => ({ vaultState: { session: () => ({ unlocked: { publicKey: new Uint8Array(32) } }) } }));
// The real choice of key (with no pin at the server it needs no account key); only sealing a pin is stood in for.
vi.mock('./crypto/practice', async importOriginal => ({ ...(await importOriginal<typeof import('./crypto/practice')>()), pinKey: async () => 'sealed-pin' }));

import { handOver, keyForConnection, LinkLeftLive, readPractice } from './practice';

const stored = new Map<string, string>();
Object.assign(globalThis, { localStorage: { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => stored.set(k, v) } });

describe('a doctor’s connection, pinned on this device (SECURITY.md M-60)', () => {
  beforeEach(() => { stored.clear(); server.pin.mockReset(); });

  const KEY = 'A'.repeat(43);
  const OTHER = 'B'.repeat(42) + 'A';

  it('refuses another key once it trusted one, even when the server never stored the pin (a server that fails every pin call)', async () => {
    server.pin.mockRejectedValue(new Error('refused'));
    expect(await keyForConnection('conn-0001', null, KEY)).toMatchObject({ pinned: false });
    expect(await keyForConnection('conn-0001', null, OTHER)).toEqual({ key: null, changed: true });
  });

  it('takes the same key again when the server’s pin store failed, and tries to store the pin again, so a failure there is no lock-out', async () => {
    server.pin.mockRejectedValueOnce(new Error('the network went'));
    expect(await keyForConnection('conn-0001', null, KEY)).toMatchObject({ pinned: false });
    expect(await keyForConnection('conn-0001', null, KEY)).toMatchObject({ pinned: false });
    expect(server.pin).toHaveBeenCalledTimes(2);
  });

  it('refuses a connection with no pin at the server that this device remembers only as pinned (the memory before it kept the key)', async () => {
    stored.set('spine.practice-pinned', JSON.stringify(['conn-0001']));
    expect(await keyForConnection('conn-0001', null, KEY)).toEqual({ key: null, changed: true });
  });
});

describe('the account’s own practice', () => {
  it('is not read as "no practice" when it could not be read: the read fails, for the screen to say so', async () => {
    server.mine.mockRejectedValueOnce(new Error('the network went'));
    await expect(readPractice()).rejects.toThrow(/network/);
    server.mine.mockResolvedValueOnce({ practice: null });
    expect(await readPractice()).toBeNull();
  });
});

describe('a link made for someone', () => {
  it('is ended when giving it fails, and the failure is passed on', async () => {
    const revoke = vi.fn(async () => undefined);
    await expect(handOver('link-0001', async () => { throw new Error('the grant failed'); }, revoke)).rejects.toThrow(/grant failed/);
    expect(revoke).toHaveBeenCalledWith('link-0001');
  });

  it('says it is still live when it could not be ended either', async () => {
    await expect(handOver('link-0001', async () => { throw new Error('the grant failed'); }, async () => { throw new Error('offline'); })).rejects.toBeInstanceOf(LinkLeftLive);
  });

  it('is left alone once given', async () => {
    const revoke = vi.fn(async () => undefined);
    await handOver('link-0001', async () => undefined, revoke);
    expect(revoke).not.toHaveBeenCalled();
  });

  it('is handed over this way wherever one is made for a doctor or a clinic', async () => {
    const { readFileSync } = await import('node:fs');
    for (const file of ['./components/practice/ShareWithDoctor.tsx', './pages/DoctorProfile.tsx']) {
      expect(readFileSync(new URL(file, import.meta.url), 'utf8').match(/await handOver\(made\.id/g)).toHaveLength(1);
    }
    expect(readFileSync(new URL('./components/practice/Clinics.tsx', import.meta.url), 'utf8').match(/await handOver\(made\.id/g)).toHaveLength(2);
  });
});
