import { parseBorn } from 'spine-core/family';
import type { UploadPart } from 'spine-core/http';
import './shims/globals';
import { Buffer } from 'buffer';
import { startCore, type Core } from './boot';
import { openFreshness, openStops } from '../crypto/freshness';
import { useFileStops } from 'spine-core/work';
import { whyGone, type Gone } from './person-gone';
import { startShareCore, type ShareCore } from './boot-share';
import { applyRelayConfig, relayFetch, relayToken, useTokenUrl } from './native/relay-auth';
import { useRelayHooks } from 'spine-core/llm/adapters/relay';
import { usePlanLimits } from 'spine-core/plan-limits';
import { useDemoSource } from 'spine-core/demo/archive';
import { deviceSettings } from './native/settings';
import { useIdentity } from 'spine-core/identity';
import { VaultSession, type KeysResponse } from '../crypto/vault-client';
import { deriveFromPassword } from '../crypto/keys';
import { indexIdFor } from './persist';
import { openSealedCache } from '../crypto/sealed-cache';
import type { FromWorker, PasskeyUnlock, Part, Person, ToWorker } from './protocol';
import { OWN_DEFAULT_NAME, realName } from '../own-name';
import { jsonInit, responseError } from '../http';
import { oneAtATime } from './one-at-a-time';

/**
 * The core in a Web Worker: the page sends requests, the worker answers them from the database it holds. The vault is opened here, with
 * the master key the page handed over once at unlock, so the keys never sit in the page's own memory beyond that moment, and the
 * database never blocks the screen.
 */
/** This worker's side of the channel to the page. */
const port = self as unknown as Worker;
const post = (r: FromWorker, transfer: Transferable[] = []) => port.postMessage(r, transfer);
/** What every step that needs the records open answers while they are not. */
const locked = () => Object.assign(new Error('the vault is locked'), { status: 423, code: 'locked' });

// A worker's console is easy to miss; what the core logs as a problem is also said on the page's console (its own words, no records).
for (const level of ['warn', 'error'] as const) {
  const original = console[level].bind(console);
  console[level] = (...args: unknown[]) => {
    original(...args);
    post({ id: 0, trace: `${level}: ${args.map(a => (a instanceof Error ? a.message : typeof a === 'string' ? a : JSON.stringify(a))).join(' ').slice(0, 400)}` });
  };
}

let core: Core | ShareCore | null = null;
let session: VaultSession | null = null;

const partOf = (p: Part): UploadPart =>
  p.data === undefined
    ? { type: 'field' as const, fieldname: p.fieldname, value: p.value ?? '' }
    : (() => {
        const bytes = new Uint8Array(p.data);
        const file = (async function* () { yield bytes; })();
        return { type: 'file' as const, fieldname: p.fieldname, filename: p.filename, mimetype: p.mimetype, file };
      })();

const trace = (step: string) => post({ id: 0, trace: step });

let currentProfile = '';
/** The people of this account, opened once at start (a profile is read from the server only then) and added to when one is made. */
let knownProfiles: Person[] = [];
/** The profiles other accounts let this one into, each read through its grant (id `grant:<grant>`; SECURITY.md M-49). */
const grants = new Map<string, { session: VaultSession; profileId: string }>();

/** A listing of the vault's objects, as `VaultSession.list` gives it. */
type Listing = Awaited<ReturnType<VaultSession['list']>>;
/** How the person open now was let in, if another account let this one in: what they may do decides what is sent and through which pass. */
const roleOf = (profileId: string) => knownProfiles.find(p => p.id === profileId)?.shared?.role;
/** The grant behind one of those people, as the server's routes name it. */
const grantOf = (profileId: string) => encodeURIComponent(profileId.replace(/^grant:/, ''));

// Who is open, as the profile says: the card and a share link start from it, so a name is written once (core/src/identity.ts). "Me" is what an account calls its first records, not a name.
useIdentity(() => {
  const person = knownProfiles.find(p => p.id === currentProfile);
  return { name: realName(person?.name), born: person?.born ?? '' };
});

/**
 * Opens the profiles other accounts have let this one into. A failure leaves them out and the account's own people are still there. The
 * session of the one open now is kept while its grant is: the open records read and write through it, and closing it would wipe its key
 * under them. The others are made afresh, and a session whose grant is gone is closed.
 */
async function loadGrants(received: Awaited<ReturnType<VaultSession['delegations']>>['received']): Promise<Person[]> {
  const next = new Map<string, { session: VaultSession; profileId: string }>();
  const people: Person[] = [];
  for (const { grant, profileKey } of await session!.openReceived(received)) {
    try {
      const id = `grant:${grant.id}`;
      const kept = id === currentProfile ? grants.get(id) : undefined;
      const view = kept?.session ?? VaultSession.delegated(session!, grant.id, grant.profile_id, profileKey, grant.wrapped_key);
      // The key as the grant has it now, for the one kept too: a key replaced while these records were open is no longer the one to write under.
      await view.takeKey(grant.profile_id, profileKey, grant.wrapped_key);
      const record = await view.profileRecord(grant.profile_id);
      // "Me" is what an account calls its own first records; to anyone let into them it means nothing, so the owner's address stands in.
      people.push({ id, ...record, ...(record.name === OWN_DEFAULT_NAME ? { name: grant.owner_name || grant.owner_email } : {}), shared: { owner: grant.owner_email, ownerName: grant.owner_name ?? null, role: grant.role } });
      next.set(id, { session: view, profileId: grant.profile_id });
    } catch { /* paused or ended meanwhile, or the key no longer opens it: left out */ }
  }
  for (const [id, g] of grants) if (next.get(id)?.session !== g.session) await g.session.close();
  grants.clear();
  for (const [id, g] of next) grants.set(id, g);
  return people;
}
async function start(opening: Uint8Array | PasskeyUnlock, keys?: KeysResponse, preferred?: string): Promise<void> {
  trace('opening the vault');
  // What opened the account's keys is not needed once they are open: zeroed here, whether they opened or not.
  try {
    session = opening instanceof Uint8Array ? await VaultSession.open(opening, undefined, keys) : await VaultSession.openWithPasskey(opening);
  } finally {
    (opening instanceof Uint8Array ? opening : opening.prf).fill(0);
  }
  trace('loading profiles');
  // Each of these is a round trip to the server, so what does not depend on another is asked together: the model settings, the listing,
  // and, as soon as the listing names the profile, its index; the keys to open them are ready by the time they arrive.
  const relay = applyRelayConfig().catch(() => false);
  const received = session.delegations().then(d => d.received).catch(() => []);
  const listed = await session.list(0);
  const named = listed.objects.find(o => o.kind === 'profile' && !o.deleted);
  if (named) session.prefetch(indexIdFor(named.id));
  const profiles = await session.loadProfiles(listed);
  const shared = await loadGrants(await received);
  knownProfiles = [...profiles, ...shared];
  // The person's own choice on this device, if it is still open to this account; else the first of this account's own.
  const profileId = (preferred && knownProfiles.find(p => p.id === preferred)?.id) ?? profiles[0]?.id ?? (await session.createProfile(OWN_DEFAULT_NAME, { self: true }));
  trace((await relay) ? 'relay configured' : 'no relay');
  await openProfile(profileId, grants.has(profileId) ? await grants.get(profileId)!.session.list(0) : listed);
  trace('ready');
}

/** Opens one person's records: their cached sealed objects, then the core over them. Used at start and when another person is chosen. */
async function openProfile(profileId: string, listed: Listing): Promise<void> {
  const view = grants.get(profileId);
  const s = view ? view.session : session!;
  // The records are the profile's own; for one let in through a grant, its id at the owner's vault and the grant's session carry them.
  const records = view ? view.profileId : profileId;
  currentProfile = profileId;
  // Let in to read only: the vault takes no write of theirs, so the core sends none and changes nothing (web/src/core/read-only.ts).
  const role = view ? roleOf(profileId) : undefined;
  const reading = role === 'viewer';
  // What a guardian reads in a person's records is charged to the account that holds them (a viewer writes nothing, so asks with their own pass): the pass for the model service comes through the grant (server/src/routes/delegation.ts).
  useTokenUrl(view && !reading ? `/api/delegated/${grantOf(profileId)}/relay-token` : '/api/relay/token');
  // What was fetched before is read from this device, so a reload brings in only what changed (SECURITY.md M-43). None where the browser has no storage.
  s.useCache(await openSealedCache(profileId), listed);
  trace('starting the core');
  useFileStops(await openStops());
  // The listing just made is the first the core asks for: a second one a moment later would say the same.
  let first: typeof listed | null = listed;
  core = await startCore({
    profileId: records,
    // The mark is kept for this way in to the records (the person's own id, or the grant), not for the person: a vault's sequence is the
    // account's that holds them, so records taken over at eighteen count again from the new account's, which is no earlier state (S-43).
    freshness: await openFreshness(profileId),
    keyMark: () => s.keyMark(records),
    neverLetIn: view ? undefined : () => s.neverLetIn(records),
    objects: {
      put: (kind, id, data, seq) => s.put(records, kind, id, data, seq),
      get: (id, kind) => s.get(id, kind),
      getSync: (id, kind) => s.getSync(id, kind),
      // Only from the account's own vault: a link is made in the account that keeps the records, and the server serves it only their own objects.
      dataKeys: view ? undefined : ids => s.dataKeys(records, ids),
      remove: (id, seq) => s.remove(id, seq),
      oldKey: () => s.hasOldKey(records),
      acceptKey: () => s.acceptKey(records),
      list: async since => { if (since === 0 && first) { const had = first; first = null; return had; } return s.list(since); },
    },
  }, {
    onChanged: () => post({ id: 0, changed: true }),
    onSaveState: state => post({ id: 0, save: state }),
    onPeople: () => void peopleChanged().catch(err => console.warn('the list of people could not be read again:', (err as Error)?.message)),
  }, {
    readOnly: reading,
    theirs: !!view,
    // The dates of this person's reminders go to the server for the day's mail: through the account's own route, or a guardian's through the grant (a viewer's do not).
    reminders: reading ? undefined : async items => {
      const url = view ? `/api/delegated/${grantOf(profileId)}/reminder-dates` : '/api/reminder-dates';
      const res = await fetch(url, jsonInit('PUT', { ...(view ? {} : { profile: records }), items: items.map(i => ({ id: i.id, due_on: i.dueOn })) }));
      if (!res.ok) throw await responseError(res, `the dates of the reminders were not taken (${res.status})`);
    },
  });
}

/**
 * The people as they now are, after a change made elsewhere: a person added on another device, or one taken over by the person they are of
 * (SECURITY.md M-51), whose records this account no longer holds. If that one was open, the first of this account's own opens instead:
 * what was not saved of it could not be saved anyway.
 */
// One change to the list at a time, readings and this device's own changes alike: a reading asked for after a change starts after it, and
// one that started before a person was added ends before they are listed, so the list it read cannot put back the one before them.
const changePeople = oneAtATime();
function peopleChanged(): Promise<void> {
  return changePeople(rereadPeople);
}
async function rereadPeople(): Promise<void> {
  if (!session) return;
  {
    const was = knownProfiles.find(p => p.id === currentProfile);
    const wasProfile = grants.get(currentProfile)?.profileId;
    const own = await session.loadProfiles();
    const { received } = await session.delegations();
    knownProfiles = [...own, ...(await loadGrants(received))];
    let gone: Gone | null = null;
    if (currentProfile && !knownProfiles.some(p => p.id === currentProfile)) {
      // Records this account just took over are its own now: they open as such, and nobody is told they were lost.
      const taken = wasProfile && own.some(p => p.id === wasProfile) ? wasProfile : null;
      gone = taken ? null : whyGone(was ?? { id: currentProfile, name: '' }, received);
      await core?.close(true).catch(() => undefined);
      core = null;
      const next = taken ?? own[0]?.id ?? (await session.createProfile(OWN_DEFAULT_NAME, { self: true }));
      if (!own[0]) knownProfiles = [...(await session.loadProfiles()), ...knownProfiles];
      await openProfile(next, await session.list(0));
    }
    post({ id: 0, people: { gone } });
  }
}

/**
 * The sample archive is made with the build (`scripts/demo-archive.mjs`) and fetched from this origin when the sample is asked for: by the demo, which has no account (an account
 * opens it in a tab of its own). Registered once for the worker, whichever way it is started.
 */
const demoBase = `${import.meta.env?.BASE_URL ?? '/'}demo/clinic/`;
useDemoSource({
  archive: async () => {
    const res = await fetch(`${demoBase}archive.json`);
    if (!res.ok) throw new Error('the sample records could not be fetched');
    return res.json();
  },
  pdf: async name => {
    const res = await fetch(`${demoBase}${name}`);
    if (!res.ok) throw new Error('a sample document could not be fetched');
    return new Uint8Array(await res.arrayBuffer());
  },
});

/**
 * The demo's core: no vault, so nothing is saved, and no share host, so no link can be made. Where the operator lets visitors read files of
 * their own (`SPINE_DEMO_UPLOADS=on`, SECURITY.md M-39), the server gives the settings for it, the demo's limits among them, and the passes
 * are the demo's (`/api/demo-relay/token`), counted by the relay per address; otherwise there is no relay and nothing is sent to a model.
 * Either way the questions, translations, links and vectors are off. The page loads the sample records into it.
 */
async function startDemo(): Promise<{ uploads: number; pages: number } | null> {
  let limits: { uploads: number; pages: number } | null = null;
  const res = await fetch('/api/demo-relay/config').catch(() => null);
  if (res?.ok) {
    const body = (await res.json()) as { env: Record<string, string>; limits: { uploads: number; pages: number } };
    Object.assign(deviceSettings, body.env);
    useTokenUrl('/api/demo-relay/token', 'POST');
    useRelayHooks({ tokenProvider: relayToken, fetchImpl: relayFetch });
    limits = body.limits;
  } else {
    Object.assign(deviceSettings, { SPINE_PARSER: 'text' });
  }
  Object.assign(deviceSettings, { SPINE_CHAT: 'off', SPINE_TRANSLATION: 'off', SPINE_LINKING: 'off', SPINE_EMBEDDINGS: 'none' });
  core = await startCore(undefined, {}, { shares: false });
  trace('ready');
  return limits;
}

const streaming = new Map<number, () => void>();

self.onmessage = async (event: MessageEvent<ToWorker>) => {
  const m = event.data;
  try {
    if (m.type === 'start') {
      await start(m.masterKey, m.keys, m.profileId);
      post({ id: m.id, ok: true });
    } else if (m.type === 'derive') {
      const { masterKey, authValue } = await deriveFromPassword(m.password, m.salt, m.params);
      const body = masterKey.buffer.slice(masterKey.byteOffset, masterKey.byteOffset + masterKey.byteLength) as ArrayBuffer;
      masterKey.fill(0); // the copy in `body` goes to the page; this one is not kept
      post({ id: m.id, ok: true, headers: { authValue }, body }, [body]);
    } else if (m.type === 'startWithPasskey') {
      await start(m.passkey, undefined, m.profileId);
      post({ id: m.id, ok: true });
    } else if (m.type === 'profiles') {
      if (!session) throw locked();
      post({ id: m.id, ok: true, body: new TextEncoder().encode(JSON.stringify({ profiles: knownProfiles, current: currentProfile })).buffer as ArrayBuffer });
    } else if (m.type === 'reloadKeys') {
      // The page replaced a profile's key or changed who is let in: take the keys and the people as they now are, and stay on the same person.
      if (!session) throw locked();
      await peopleChanged();
      post({ id: m.id, ok: true });
    } else if (m.type === 'createProfile') {
      if (!session) throw locked();
      const name = m.name.trim().slice(0, 60) || 'Someone';
      // A child's profile carries a birth date, sealed in its record: only a real date is kept.
      const born = m.kind === 'child' ? parseBorn(m.born ?? '') : null;
      if (m.kind === 'child' && !born) throw Object.assign(new Error('a child’s profile needs a birth date'), { status: 400 });
      const extra = m.kind === 'child' ? { kind: 'child' as const, born: born! } : {};
      const id = await changePeople(async () => {
        if (!session) throw locked();
        const made = await session.createProfile(name, extra);
        knownProfiles = [...knownProfiles.filter(p => !p.shared), { id: made, name, ...extra }, ...knownProfiles.filter(p => p.shared)];
        return made;
      });
      post({ id: m.id, ok: true, body: new TextEncoder().encode(JSON.stringify({ id })).buffer as ArrayBuffer });
    } else if (m.type === 'acceptOlder') {
      if (!core) throw locked();
      if ('acceptOlder' in core) await core.acceptOlder();
      post({ id: m.id, ok: true });
    } else if (m.type === 'switchProfile') {
      if (!session || !core) throw locked();
      if (m.profileId !== currentProfile && !knownProfiles.some(p => p.id === m.profileId)) throw Object.assign(new Error('not one of this account’s people'), { status: 404 });
      if (m.profileId !== currentProfile) {
        // Someone opening their own records, kept until now by another account: the records this account started with go, when they are its
        // only own ones and nothing was ever uploaded to them, so the person is not listed twice. Asked of the records themselves, before they close.
        const own = knownProfiles.filter(p => !p.shared);
        let drop: string | null = null;
        if (m.dropEmpty && own.length === 1 && own[0]!.id === currentProfile) {
          const uploads = await core.inject({ method: 'GET', url: '/api/source-files' }).catch(() => null);
          if (uploads?.statusCode === 200 && Array.isArray(uploads.json()) && (uploads.json() as unknown[]).length === 0) drop = currentProfile;
        }
        // Saves first, and refuses (code `unsaved`) rather than drop what could not be saved; then the other person's records open in its place.
        await core.close(m.force);
        core = null;
        await openProfile(m.profileId, await (grants.get(m.profileId)?.session ?? session).list(0));
        const dropped = drop;
        if (dropped) await changePeople(async () => {
          await session?.removeProfile(dropped).catch(err => console.warn('the empty records could not be removed:', (err as Error)?.message));
          knownProfiles = knownProfiles.filter(p => p.id !== dropped);
        });
      }
      post({ id: m.id, ok: true });
    } else if (m.type === 'startDemo') {
      const limits = await startDemo();
      post({ id: m.id, ok: true, body: new TextEncoder().encode(JSON.stringify({ limits })).buffer as ArrayBuffer });
    } else if (m.type === 'startShare') {
      // Reading a share: no vault, no account; the key is the access.
      core = await startShareCore(m.shareId, m.key);
      post({ id: m.id, ok: true });
    } else if (m.type === 'planLimits') {
      usePlanLimits({ pages: m.pages });
      post({ id: m.id, ok: true });
    } else if (m.type === 'lock') {
      // Refuses (code `unsaved`) rather than dropping what could not be saved; the page asks the person, and may say `force`.
      await core?.close(m.force);
      await session?.close();
      // The records of others this account may open hold a copy of their own: each lets go too.
      for (const g of grants.values()) await g.session.close().catch(() => undefined);
      core = null; session = null; currentProfile = ''; knownProfiles = []; grants.clear();
      post({ id: m.id, ok: true });
    } else if (m.type === 'save') {
      if (core && 'flush' in core) await core.flush();
      post({ id: m.id, ok: true });
    } else if (m.type === 'abort') {
      streaming.get(m.target)?.();
      post({ id: m.id, ok: true });
    } else {
      if (!core) throw locked();
      const res = await core.inject({ method: m.method, url: m.url, headers: m.headers, payload: m.body, parts: m.parts?.map(partOf) });
      if (res.stream) {
        post({ id: m.id, ok: true, status: res.statusCode, headers: res.headers, stream: true });
        streaming.set(m.id, () => res.close?.());
        let broke: string | undefined;
        try {
          for await (const chunk of res.stream) { const copy = chunk.slice().buffer as ArrayBuffer; post({ id: m.id, chunk: copy }, [copy]); }
        } catch (err) {
          // Said with the end: the page had its answer to the request already, and an error sent as one was dropped, so a reply cut off read as a whole one.
          broke = (err as { message?: string })?.message ?? String(err);
        } finally {
          streaming.delete(m.id);
          post({ id: m.id, end: true, ...(broke === undefined ? {} : { error: broke }) });
        }
        return;
      }
      const body = res.bytes ?? new TextEncoder().encode(res.body);
      const copy = body.slice().buffer as ArrayBuffer;
      post({ id: m.id, ok: true, status: res.statusCode, headers: res.headers, body: copy }, [copy]);
    }
  } catch (err) {
    const e = err as { name?: string; message?: string; status?: number; code?: string };
    post({ id: m.id, ok: false, error: { name: e.name ?? 'Error', message: e.message ?? String(err), status: e.status, code: e.code } });
  }
};

// Said last: until the modules above have started (SQLite's WebAssembly among them) nothing listens, and a request sent before would be lost.
trace('loaded');
