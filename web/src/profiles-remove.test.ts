import { describe, expect, it } from 'vitest';
import { joinedFrom, LastPersonError, removePerson, SelfPersonError, selfQuestion, type RemovalDeps } from './profiles';
import type { Person } from './core/client';

/**
 * Removing a person: their records are opened first so the share links and the emergency card they made are ended, the access of anyone let in is ended, another
 * person's records are opened, and only then is everything kept for them erased, the person last. A failure on the way leaves the person as they were.
 */
const person = (id: string, shared = false): Person => ({ id, name: id, ...(shared ? { shared: { owner: 'o@example.test', role: 'guardian' as const } } : {}) }) as Person;

function fake(over: Partial<RemovalDeps> = {}, current = 'a') {
  const calls: string[] = [];
  const deps: RemovalDeps = {
    people: async () => ({ profiles: [person('a'), person('b'), person('c'), person('grant:x', true)], current }),
    open: async (id, force) => { calls.push(`open ${id}${force ? ' forced' : ''}`); },
    // l2 is shown as ended, which the server may not have been told (SECURITY.md S-83); l3 is past its end.
    links: async () => [{ id: 'l1', revoked: false, expires_at: '2999-01-01T00:00:00Z' }, { id: 'l2', revoked: true, expires_at: '2999-01-01T00:00:00Z' }, { id: 'l3', revoked: false, expires_at: '2020-01-01T00:00:00Z' }],
    revokeLink: async id => { calls.push(`revoke link ${id}`); },
    takeDownCard: async () => { calls.push('card down'); },
    grants: async () => [{ id: 'g1', profile_id: 'b', state: 'active' }, { id: 'g2', profile_id: 'c', state: 'active' }, { id: 'g3', profile_id: 'b', state: 'revoked' }],
    endGrant: async id => { calls.push(`end grant ${id}`); },
    erase: async id => { calls.push(`erase ${id}`); },
    reload: async () => { calls.push('reload'); },
    ...over,
  };
  return { deps, calls };
}

describe('removing a person', () => {
  it('opens them, ends their links, card and access, opens another, and only then erases them', async () => {
    const { deps, calls } = fake();
    await removePerson('b', deps);
    expect(calls).toEqual(['open b', 'revoke link l1', 'revoke link l2', 'card down', 'end grant g1', 'open a forced', 'erase b', 'reload']);
  });

  it('stops, erasing nothing, when the emergency card could not be taken down: it would still open', async () => {
    const { deps, calls } = fake({ takeDownCard: async () => { throw new Error('the card could not be turned off'); } });
    await expect(removePerson('b', deps)).rejects.toThrow();
    expect(calls).not.toContain('erase b');
    expect(calls).not.toContain('end grant g1');
  });

  it('does not open them again when they are open already, and goes to another person (not one let in) afterwards', async () => {
    const { deps, calls } = fake({}, 'a');
    await removePerson('a', deps);
    expect(calls[0]).toBe('revoke link l1');
    expect(calls).toContain('open b forced');
    expect(calls).not.toContain('open grant:x forced');
  });

  it('never removes the only person the account keeps, or one it does not keep', async () => {
    const only = fake({ people: async () => ({ profiles: [person('a'), person('grant:x', true)], current: 'a' }) });
    await expect(removePerson('a', only.deps)).rejects.toBeInstanceOf(LastPersonError);
    await expect(removePerson('grant:x', only.deps)).rejects.toBeInstanceOf(LastPersonError);
    expect(only.calls).toEqual([]);
  });

  it('never removes the account holder’s own person ("Me"), whatever else the account keeps', async () => {
    const me = fake({ people: async () => ({ profiles: [{ ...person('a'), self: true }, person('b')], current: 'b' }) });
    await expect(removePerson('a', me.deps)).rejects.toBeInstanceOf(SelfPersonError);
    expect(me.calls).toEqual([]);
  });

  it('asks once which person is the account holder, and marks the one an account was made with at once', () => {
    expect(selfQuestion(null)).toBe('none');
    expect(selfQuestion([{ ...person('a'), name: 'Me' }])).toEqual({ mark: 'a' });
    expect(selfQuestion([{ ...person('a'), name: 'Ana' }])).toBe('ask');
    expect(selfQuestion([person('a'), person('b')])).toBe('ask');
    expect(selfQuestion([{ ...person('a'), self: true }, person('b')])).toBe('none');
    // People let in by others are not the account's own to choose from.
    expect(selfQuestion([person('grant:x', true)])).toBe('none');
  });

  it('erases nothing when ending a link or an access fails', async () => {
    const failing = fake({ revokeLink: async () => { throw new Error('offline'); } });
    await expect(removePerson('b', failing.deps)).rejects.toThrow('offline');
    expect(failing.calls.some(c => c.startsWith('erase'))).toBe(false);
    // A person with no card online: taking it down answers well (the route has nothing to turn off), so the removal goes on to the access.
    const ending = fake({ endGrant: async () => { throw new Error('offline'); } });
    await expect(removePerson('b', ending.deps)).rejects.toThrow('offline');
    expect(ending.calls.some(c => c.startsWith('erase'))).toBe(false);
  });

  it('stops before anything is ended when their records could not be opened (changes not saved yet)', async () => {
    const { deps, calls } = fake({ open: async () => { throw new Error('some changes are not saved yet'); } });
    await expect(removePerson('b', deps)).rejects.toThrow('not saved');
    expect(calls).toEqual([]);
  });
});

describe('the notice on arriving in records shared with you', () => {
  it('names the keeper by their name where the invitation came from their address, as every other line does (F-13), and by the address otherwise', () => {
    expect(joinedFrom('ioana@example.com', { owner: 'ioana@example.com', ownerName: 'Ioana Exemplu' })).toBe('Ioana Exemplu');
    expect(joinedFrom('ioana@example.com', { owner: 'ioana@example.com', ownerName: null })).toBe('ioana@example.com');
    expect(joinedFrom('ioana@example.com', { owner: 'dan@example.com', ownerName: 'Dan Exemplu' })).toBe('ioana@example.com');
  });
});
