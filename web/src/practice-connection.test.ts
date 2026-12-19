import { beforeEach, describe, expect, it, vi } from 'vitest';

const server = vi.hoisted(() => ({ pin: vi.fn(async () => undefined), mine: vi.fn(async () => ({ practice: null as unknown })) }));
vi.mock('./api', () => ({ api: { connections: { pin: server.pin }, practice: { mine: server.mine }, share: { revoke: async () => undefined } } }));
vi.mock('./crypto/vault-state', () => ({ vaultState: { session: () => ({ unlocked: { publicKey: new Uint8Array(32) } }) } }));
vi.mock('./crypto/practice', () => ({
  // No pin at the server and none remembered here: the server's key is taken and pinned now; a remembered pin with none at the server is `changed`.
  trustedKey: async (_u: unknown, _id: string, pin: string | null, serverKey: string | null, pinnedBefore: boolean) =>
    !pin && pinnedBefore ? { key: null, changed: true } : { key: new Uint8Array([1]), pinned: !!pin, serverKey },
  pinKey: async () => 'sealed-pin',
  openLinkKey: async () => null,
}));

import { handOver, keyForConnection, LinkLeftLive, readPractice } from './practice';

const stored = new Map<string, string>();
Object.assign(globalThis, { localStorage: { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => stored.set(k, v) } });

describe('a doctor’s connection, pinned on this device (SECURITY.md M-60)', () => {
  beforeEach(() => { stored.clear(); server.pin.mockReset(); });

  it('is remembered as pinned only once the server stored the pin, so a pin the server never had does not refuse the connection from then on', async () => {
    server.pin.mockRejectedValueOnce(new Error('the network went'));
    expect(await keyForConnection('conn-0001', null, 'c2VydmVyLWtleQ')).toMatchObject({ pinned: false });
    expect(stored.get('spine.practice-pinned') ?? '[]').toBe('[]');
    // The next open, the server still with no pin: the key is taken again, not refused as changed.
    server.pin.mockResolvedValueOnce(undefined);
    expect(await keyForConnection('conn-0001', null, 'c2VydmVyLWtleQ')).toMatchObject({ pinned: false });
    expect(JSON.parse(stored.get('spine.practice-pinned')!)).toEqual(['conn-0001']);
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
