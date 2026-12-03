import { describe, it, expect, vi } from 'vitest';
import { createAccountKeys } from './keys';
import { VaultSession } from './vault-client';

// The browser's storage as a Map: what is noted is the real code's.
const kept = vi.hoisted(() => new Map<string, string[]>());
vi.mock('./freshness.js', async orig => {
  const real = await orig<typeof import('./freshness')>();
  return { ...real, sawKey: async (id: string, mark: string, expected = false) => { const next = real.keysAfter(kept.get(id) ?? [], mark, expected); kept.set(id, next.seen); return next.old; } };
});

/** SECURITY.md S-107: a server that says it replaced a profile's key and goes on giving the old one gets nothing sealed under it. */
describe('a key that was replaced', () => {
  it('seals nothing more, until the person says an earlier state is expected', async () => {
    const account = await createAccountKeys('a long and private master password', { alg: 'argon2id13', ops: 2, memKiB: 19456 });
    const objects = new Map<string, { kind: string; profile: string; body: BodyInit; key: string; seq: number }>();
    let profile = '';
    const json = (b: unknown) => new Response(JSON.stringify(b), { headers: { 'content-type': 'application/json' } });
    const server = (async (url: string, init: RequestInit = {}) => {
      const id = /objects\/([^?]+)/.exec(url)?.[1];
      if (id && init.method === 'PUT') {
        const h = new Headers(init.headers);
        objects.set(id, { kind: h.get('x-spine-kind')!, profile: h.get('x-spine-profile')!, body: init.body!, key: h.get('x-spine-wrapped-key')!, seq: objects.size + 1 });
        return json({ seq: objects.size });
      }
      if (id) { const o = objects.get(id)!; return new Response(o.body, { headers: { 'x-spine-wrapped-key': o.key, 'x-spine-seq': String(o.seq), 'x-spine-profile': o.profile } }); }
      if (url.endsWith('/revoke')) return json({ profile_id: profile });
      if (url.endsWith('/rotate')) return json({ ok: true }); // said, and not done
      if (url === '/api/delegations') return json({ owned: [], invites: [], received: [] });
      return json({ seq: 1, objects: [...objects].map(([oid, o]) => ({ id: oid, profile_id: o.profile, kind: o.kind, seq: o.seq, wrapped_key: o.key, deleted: false, created_at: '' })) });
    }) as typeof fetch;

    const page = VaultSession.adopt(account.unlocked, account.keys, server);
    profile = await page.createProfile('Me');
    await page.loadProfiles();
    await page.put(profile, 'log', 'segment-0001', new Uint8Array([1]));
    await page.revoke('grant');

    const again = VaultSession.adopt(account.unlocked, account.keys, server);
    await again.loadProfiles();
    expect(again.hasOldKey(profile)).toBe(true);
    await expect(again.put(profile, 'log', 'segment-0002', new Uint8Array([2]))).rejects.toThrow('replaced');
    await again.acceptKey(profile);
    await again.put(profile, 'log', 'segment-0002', new Uint8Array([2]));
    const next = VaultSession.adopt(account.unlocked, account.keys, server);
    await next.loadProfiles();
    expect(next.hasOldKey(profile)).toBe(false);
  });
});
