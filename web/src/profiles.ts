import { useCallback, useEffect, useState } from 'react';
import { PEOPLE_CHANGED, PROFILE_CHANGED, device, rememberProfile, type Person } from './core/client';
import { vaultState } from './crypto/vault-state';
import { api } from './api';

export type { Person };

/** What a person is called on screen: "Me" is the name an account gives its own first records, and is shown in the reader's language; any other name is the owner's own and is shown as written. */
export const personLabel = (name: string, t: (english: string) => string): string => (name === 'Me' ? t('Me') : name);
export interface People { profiles: Person[]; current: string }

/**
 * The people (profiles) this account keeps records for and the one open now. Each has records and keys of their own (docs/key-hierarchy.md);
 * `null` until the vault is open. Looks again when another person's records are opened, and when the list itself changes.
 */
export function useProfiles(open: boolean): { people: People | null; refresh: () => Promise<void> } {
  const [people, setPeople] = useState<People | null>(null);
  const refresh = useCallback(async () => {
    if (!open || !device.isOpen()) { setPeople(null); return; }
    try { setPeople(await device.profiles()); } catch { setPeople(null); }
  }, [open]);
  useEffect(() => {
    void refresh();
    window.addEventListener(PROFILE_CHANGED, refresh);
    window.addEventListener(PEOPLE_CHANGED, refresh);
    return () => { window.removeEventListener(PROFILE_CHANGED, refresh); window.removeEventListener(PEOPLE_CHANGED, refresh); };
  }, [refresh]);
  return { people, refresh };
}

/** Opens another person's records, and remembers the choice on this device for the next sign-in. */
export async function openPerson(id: string, force = false, dropEmpty = false): Promise<void> {
  await device.switchProfile(id, force, dropEmpty);
  const account = vaultState.email();
  if (account) rememberProfile(account, id);
}

/** What removing a person asks of the device and the server, in the order `removePerson` asks it. */
export interface RemovalDeps {
  people(): Promise<{ profiles: Person[]; current: string }>;
  open(id: string, force: boolean): Promise<void>;
  /** The share links of the person open now. */
  links(): Promise<Array<{ id: string; revoked: boolean }>>;
  revokeLink(id: string): Promise<unknown>;
  takeDownCard(): Promise<unknown>;
  /** The accounts this account let in, to any of its people. */
  grants(): Promise<Array<{ id: string; profile_id: string; state: string }>>;
  endGrant(id: string): Promise<void>;
  /** Every record, file and key kept for the person, then the person. */
  erase(id: string): Promise<void>;
  reload(): Promise<void>;
}

/** The account's only own person: removing them would leave records of nobody; erasing the records is the way to start over (Your data). */
export class LastPersonError extends Error {
  constructor() { super('the only person this account keeps cannot be removed'); this.name = 'LastPersonError'; }
}

const realRemoval = (): RemovalDeps => {
  const session = () => { const s = vaultState.session(); if (!s) throw new Error('the records are not open'); return s; };
  return {
    people: () => device.profiles(),
    open: (id, force) => openPerson(id, force),
    links: () => api.share.list(),
    revokeLink: id => api.share.revoke(id),
    takeDownCard: () => api.emergency.unpublish(),
    grants: async () => (await session().delegations()).owned,
    endGrant: id => session().endGrant(id),
    erase: async id => { await session().loadProfiles(); await session().removeProfile(id); },
    reload: () => device.reloadKeys(),
  };
};

/**
 * Removes one of this account's people with everything kept for them. The person's records are opened first, because the share links and the emergency card they made
 * are ended by the records that know them, and the access of anyone let in is ended; only then are another person's records opened and every record, file and key of this
 * one erased, the person last. Anything that fails before that leaves the person as they were, with whatever was already ended still ended: it can be run again. Never the
 * account's only person (`LastPersonError`).
 */
export async function removePerson(id: string, deps: RemovalDeps = realRemoval()): Promise<void> {
  const { profiles, current } = await deps.people();
  const mine = profiles.filter(p => !p.shared);
  const next = mine.find(p => p.id !== id);
  if (!mine.some(p => p.id === id) || !next) throw new LastPersonError();
  // Not forced: records not yet saved stop it, and the person is told, rather than lose them to a failed removal.
  if (current !== id) await deps.open(id, false);
  for (const link of await deps.links()) if (!link.revoked) await deps.revokeLink(link.id);
  await deps.takeDownCard().catch(() => undefined);
  for (const grant of await deps.grants()) if (grant.profile_id === id && grant.state !== 'revoked') await deps.endGrant(grant.id);
  // Forced: what the open records hold is going, so what could not be saved of it does not matter.
  await deps.open(next.id, true);
  await deps.erase(id);
  await deps.reload();
}

/**
 * Changes who a profile says it is (its name and birth date, which the emergency card and a share link start from). The record is changed in the vault and the people are read
 * again; the card, if it is on, is sent again so the code already printed shows the change.
 */
export async function changeProfile(id: string, change: { name?: string; born?: string }): Promise<void> {
  const session = vaultState.session();
  if (!session) throw new Error('the records are not open');
  await session.loadProfiles();
  await session.updateProfile(id, change);
  await device.reloadKeys();
  const { current } = await device.profiles();
  if (id === current) await api.emergency.get().then(v => (v.published ? api.emergency.save(v.card) : undefined)).catch(() => undefined);
}
