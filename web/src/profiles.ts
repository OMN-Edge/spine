import { rememberCard, sendWaitingCard } from './card-resend';
import { useCallback, useEffect, useState } from 'react';
import { PEOPLE_CHANGED, PROFILE_CHANGED, device, rememberProfile, type Person } from './core/client';
import { vaultState } from './crypto/vault-state';
import { VaultSession } from './crypto/vault-client';
import { api } from './api';
import { OWN_DEFAULT_NAME, realName } from './own-name';

export type { Person };

/** What a person is called on screen: "Me" is the name an account gives its own first records, and is shown in the reader's language; any other name is the owner's own and is shown as written. */
export const personLabel = (name: string, t: (english: string) => string): string => (name === OWN_DEFAULT_NAME ? t('Me') : name);
/** Who keeps records someone let this account into: their name where their account has one, as the code screen named them, else their address (F-13). */
export const keeperOf = (shared: { owner: string; ownerName?: string | null }): string => shared.ownerName || shared.owner;
/** Who shared the records just joined, for the notice on arrival: the keeper by name where `joined` (the address the invitation came from) is theirs. */
export const joinedFrom = (joined: string, shared: { owner: string; ownerName?: string | null }): string => (shared.owner === joined ? keeperOf(shared) : joined);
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
  void sendWaitingCard(id, sendCard);
}

/** What removing a person asks of the device and the server, in the order `removePerson` asks it. */
export interface RemovalDeps {
  people(): Promise<{ profiles: Person[]; current: string }>;
  open(id: string, force: boolean): Promise<void>;
  /** The share links of the person open now. */
  links(): Promise<Array<{ id: string; expires_at: string }>>;
  revokeLink(id: string): Promise<unknown>;
  takeDownCard(): Promise<unknown>;
  /** The accounts this account let in, to any of its people. */
  grants(): Promise<Array<{ id: string; profile_id: string; state: string }>>;
  endGrant(id: string): Promise<void>;
  /** Every record, file and key kept for the person, then the person. */
  erase(id: string): Promise<void>;
  reload(): Promise<void>;
}

/** The account holder's own person ("Me"): its name is the account's, so it is renamed, never deleted. */
export class SelfPersonError extends Error {
  constructor() { super('the account holder’s own person cannot be removed'); this.name = 'SelfPersonError'; }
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
  if (mine.find(p => p.id === id)?.self) throw new SelfPersonError();
  const next = mine.find(p => p.id !== id);
  if (!mine.some(p => p.id === id) || !next) throw new LastPersonError();
  // Not forced: records not yet saved stop it, and the person is told, rather than lose them to a failed removal.
  if (current !== id) await deps.open(id, false);
  // One shown as ended too: the server may not have been told (SECURITY.md S-83).
  for (const link of await deps.links()) if (Date.parse(link.expires_at) > Date.now()) await deps.revokeLink(link.id);
  // Not swallowed: a card that could not be taken down still opens, so the person is not erased over it; the removal can be run again.
  await deps.takeDownCard();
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
  const before = await session.loadProfiles();
  await session.updateProfile(id, change);
  await device.reloadKeys();
  if (change.name !== undefined && before.find(p => p.id === id)?.self) await tellAccountName(change.name);
  const { current } = await device.profiles();
  // Kept until it is sent: now for the records that are open, at their next opening for another person's.
  rememberCard(id);
  if (id === current) await sendWaitingCard(id, sendCard);
}

/** Sends the open person's card again if it is on. */
const sendCard = () => api.emergency.get().then(v => (v.published ? api.emergency.save(v.card) : undefined));

/**
 * Whether the open person's records were let in to this account to read only (a `viewer` grant): the screens then offer nothing that changes
 * them, and the device's core refuses it (`core/read-only.ts`). `null` while the people are not known, or the records are not read-only.
 */
export function readingOnly(people: People | null): { name: string; owner: string } | null {
  const open = people?.profiles.find(p => p.id === people.current);
  return open?.shared?.role === 'viewer' ? { name: open.name, owner: keeperOf(open.shared) } : null;
}

export function useReadingOnly(): { name: string; owner: string } | null {
  return readingOnly(useProfiles(true).people);
}

/**
 * Someone this account let in who waits for it to compare codes (SECURITY.md S-39), for the strip every page shows until it is done: by the name
 * the invitation gave them, or their address, and whose records. Looked at again every quarter minute while the page is open.
 */
export function useWaitingGuest(open: boolean): { who: string; profileId: string } | null {
  const [waiting, setWaiting] = useState<{ who: string; profileId: string } | null>(null);
  useEffect(() => {
    if (!open) { setWaiting(null); return; }
    let live = true;
    const look = async () => {
      const session = vaultState.session();
      if (!session) return;
      try {
        const g = (await session.delegations()).owned.find(x => VaultSession.needsConfirmation(x));
        const names = g ? await session.inviteNames(g) : null;
        if (live) setWaiting(g ? { who: names?.guest ?? g.delegate_email, profileId: g.profile_id } : null);
      } catch { /* looked at again */ }
    };
    void look();
    const timer = window.setInterval(() => void look(), 15000);
    return () => { live = false; window.clearInterval(timer); };
  }, [open]);
  return waiting;
}

/**
 * Finishes replacing the keys that still have to be (SECURITY.md S-109), as the records open: after someone let in left, or where ending an access stopped half way. It asks for
 * nothing: where the password was not typed lately and typing it to open the records does not do (a second step is on), it waits for the next sign-in.
 */
export async function replaceDueKeys(): Promise<void> {
  const session = vaultState.session();
  const typed = vaultState.takeProven();
  if (!session) return;
  const due = await session.keysToReplace();
  if (due.length === 0) return;
  if (!(await api.auth.reauthStatus()).fresh) {
    if (!typed) return;
    await api.auth.reauthWith(typed);
  }
  for (const id of due) await session.rotateProfile(id);
  await device.reloadKeys();
}

export function useDueKeys(open: boolean): void {
  useEffect(() => {
    if (open) void replaceDueKeys().catch(err => console.warn('a key that has to be replaced was not:', (err as Error)?.message));
  }, [open]);
}

/** The name the server shows for the account: the "Me" person's, and none while it still has the name it was made with. Best effort: the records are changed either way. */
export async function tellAccountName(name: string): Promise<void> {
  const shown = name.trim();
  await api.auth.setName(realName(shown) || null).catch(() => undefined);
}

/**
 * Marks one of the account's own people as the account holder ("Me"), once, and tells the server their name. `add` makes a new person for the holder instead, for
 * an account that keeps only others' records (a parent who keeps a child's): that person stays empty until something is added.
 */
export async function markSelf(choice: { id: string } | { add: string }): Promise<string> {
  const session = vaultState.session();
  if (!session) throw new Error('the records are not open');
  const own = await session.loadProfiles();
  if (own.some(p => p.self)) throw new Error('the account already has its own person');
  let id: string;
  let name: string;
  if ('id' in choice) {
    const person = own.find(p => p.id === choice.id);
    if (!person) throw new Error('not one of the account’s people');
    await session.updateProfile(person.id, { self: true });
    ({ id, name } = person);
  } else {
    name = choice.add.trim() || OWN_DEFAULT_NAME;
    id = await session.createProfile(name, { self: true });
  }
  await device.reloadKeys();
  window.dispatchEvent(new Event(PEOPLE_CHANGED));
  await tellAccountName(name);
  return id;
}

/** What to ask about the account holder's own person: nothing (marked already, or the people not known), mark the one person made with the account at once, or ask which. */
export function selfQuestion(people: Person[] | null): 'none' | { mark: string } | 'ask' {
  if (!people) return 'none';
  const own = people.filter(p => !p.shared);
  if (own.length === 0 || own.some(p => p.self)) return 'none';
  return own.length === 1 && own[0]!.name === OWN_DEFAULT_NAME ? { mark: own[0]!.id } : 'ask';
}
