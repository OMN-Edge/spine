import { describe, it, expect } from 'vitest';
import { createAccountKeys, openObjectWithDataKeyNow } from './keys';
import { sodium } from './sodium';
import { VaultSession } from './vault-client';
import { pageIsAsSaved } from '../core/share/keys';

/** SECURITY.md S-160: the keys a link carries are of this person's live files, and each opens its own object. */
describe('the keys of page files for a link', () => {
  it('are given for live files of the person alone, open their own object, and are not listed for again', async () => {
    await sodium();
    const account = await createAccountKeys('a long and private master password', { alg: 'argon2id13', ops: 2, memKiB: 19456 });
    const objects = new Map<string, { kind: string; profile: string; body: Uint8Array; key: string; seq: number; deleted: boolean }>();
    let listings = 0;
    const json = (b: unknown) => new Response(JSON.stringify(b), { headers: { 'content-type': 'application/json' } });
    const server = (async (url: string, init: RequestInit = {}) => {
      const id = /objects\/([^?]+)/.exec(url)?.[1];
      if (id && init.method === 'PUT') {
        const h = new Headers(init.headers);
        objects.set(id, { kind: h.get('x-spine-kind')!, profile: h.get('x-spine-profile')!, body: new Uint8Array(init.body as Uint8Array), key: h.get('x-spine-wrapped-key')!, seq: objects.size + 1, deleted: false });
        return json({ seq: objects.size });
      }
      if (id) { const o = objects.get(id)!; return new Response(o.body as BodyInit, { headers: { 'x-spine-wrapped-key': o.key, 'x-spine-seq': String(o.seq), 'x-spine-profile': o.profile } }); }
      if (url === '/api/delegations') return json({ owned: [], invites: [], received: [] });
      if (url.includes('/objects?since=0')) listings++;
      return json({ seq: 1, objects: [...objects].map(([oid, o]) => ({ id: oid, profile_id: o.profile, kind: o.kind, seq: o.seq, wrapped_key: o.key, deleted: o.deleted, created_at: '' })) });
    }) as typeof fetch;
    const vault = VaultSession.adopt(account.unlocked, account.keys, server);
    const me = await vault.createProfile('Me');
    const child = await vault.createProfile('A child');
    await vault.loadProfiles();
    const page = new Uint8Array([7, 7, 7, 7]);
    await vault.put(me, 'blob', 'page-file-0001', page);
    await vault.put(me, 'blob', 'gone-file-0001', page);
    await vault.put(me, 'log', 'records-0001', new Uint8Array([1]));
    await vault.put(child, 'blob', 'child-page-0001', page);
    objects.get('gone-file-0001')!.deleted = true;

    const keys = await vault.dataKeys(me, ['page-file-0001', 'gone-file-0001', 'records-0001', 'child-page-0001', 'not-there-0001']);
    expect([...keys.keys()]).toEqual(['page-file-0001']);
    // It opens its own object, bound to its id, and no other.
    expect(openObjectWithDataKeyNow(keys.get('page-file-0001')!, 'blob', 'page-file-0001', objects.get('page-file-0001')!.body)).toEqual(page);
    expect(() => openObjectWithDataKeyNow(keys.get('page-file-0001')!, 'blob', 'child-page-0001', objects.get('child-page-0001')!.body)).toThrow();
    expect(() => openObjectWithDataKeyNow(keys.get('page-file-0001')!, 'log', 'page-file-0001', objects.get('page-file-0001')!.body)).toThrow();
    // A page sealed again under that key and that place by someone who holds the key (another reader, with the server) opens, and is not what the owner saved.
    const s = await sodium();
    const saved = s.to_base64(s.crypto_generichash(24, page, null), s.base64_variants.URLSAFE_NO_PADDING);
    expect(pageIsAsSaved(openObjectWithDataKeyNow(keys.get('page-file-0001')!, 'blob', 'page-file-0001', objects.get('page-file-0001')!.body), saved)).toBe(true);
    const forged = await (await import('./seal')).seal(s.from_base64(keys.get('page-file-0001')!, s.base64_variants.URLSAFE_NO_PADDING), new Uint8Array([6, 6, 6]), 'spine/v1/object/blob/page-file-0001');
    expect(pageIsAsSaved(openObjectWithDataKeyNow(keys.get('page-file-0001')!, 'blob', 'page-file-0001', forged), saved)).toBe(false);
    // Asked again (the link made again after a change), it is not listed for; a profile key sealed again gives the object a new sequence, and the same key.
    const before = listings;
    objects.get('page-file-0001')!.seq = 99;
    expect((await vault.dataKeys(me, ['page-file-0001'])).get('page-file-0001')).toBe(keys.get('page-file-0001'));
    expect(listings).toBe(before);
  });
});
