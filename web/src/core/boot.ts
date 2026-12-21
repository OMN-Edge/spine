import './shims/globals';
import { LocalApp, type InjectRequest, type InjectResponse } from './local-app';
import { openDeviceStore } from './device-store';
import { jsonInit } from '../http';
import { browserTools } from './native';
import { useNativeTools } from 'spine-core/native-tools';
import { READ_ONLY_REFUSAL, readerMay } from './read-only';
import { Persistence, indexIdFor, type Freshness, type ObjectStore } from './persist';
import type { SaveState } from './protocol';
export type { SaveState };
import { memory, browserFiles } from './shims/fs';
import { useFiles } from 'spine-core/files';
import { useSettings } from 'spine-core/config';
import { deviceSettings } from './native/settings';
import { createShareHost } from './share/host';
import { useShareHost } from 'spine-core/share-host';
import { useReminderHost } from 'spine-core/reminder-host';
import { forgetTold, syncReminders } from 'spine-core/reminders/index';
import { relayMail } from './native/relay-auth';
import { newId } from '../crypto/keys';
import { STARTER_TAGS } from 'spine-core/tags';
import { ready as hashingReady, browserDigests } from './native/digests';
import { useDigests } from 'spine-core/digest';
import { useBuildStamp } from 'spine-core/build-stamp';
import { BUILD_COMMIT, BUILD_VERSION } from '../build-info';

import { resetStore } from 'spine-core/store/index';
import type { Store } from 'spine-core/store/types';
import { decorateAuth, useRequestAuth } from 'spine-core/routes/middleware';
import { HEALTH_CONSENT_VERSION, TERMS_VERSION } from 'spine-core/consent';
import { resumeStalledJobs } from 'spine-core/ingestion/pipeline';
import { resumeUnreadDocuments } from 'spine-core/ingestion/read-upload';
import { tagRoutes } from 'spine-core/routes/tags';
import { doctorRoutes } from 'spine-core/routes/doctors';
import { trendRoutes } from 'spine-core/routes/trends';
import { episodeRoutes } from 'spine-core/routes/episodes';
import { documentRoutes } from 'spine-core/routes/documents';
import { sourceFileRoutes } from 'spine-core/routes/source-files';
import { keptFileRoutes } from 'spine-core/routes/kept-files';
import { exportRoutes } from 'spine-core/routes/export';
import { similarityRoutes } from 'spine-core/routes/similarity';
import { linkRoutes } from 'spine-core/routes/links';
import { demoRoutes } from 'spine-core/routes/demo';
import { chatRoutes } from 'spine-core/routes/chat';
import { guideRoutes } from 'spine-core/routes/guide';
import { importRoutes } from 'spine-core/routes/imports';
import { emergencyRoutes } from 'spine-core/routes/emergency';
import { reminderRoutes } from 'spine-core/routes/reminders';
import { shareRoutes } from 'spine-core/routes/share';
import { CLAIM_SECONDS, useSaveNow, useWorkClaims } from 'spine-core/work';

/**
 * Starts the core: the server's store and route files, running in this page or worker, on SQLite in memory. One person is "signed in":
 * whoever has unlocked the vault, so a request needs no cookie and no session row: the device's `RequestAuth` answers with that person.
 *
 * With a vault (`objects`) the records are loaded from it (a snapshot, then the segments other saves left) and every change made here is sealed
 * and sent as it happens; other devices' changes are brought in as they appear. Without one (tests, the browser check) it is empty and goes nowhere.
 */
const DEVICE_USER = 'device';
/** How often to look for something to save. */
const SAVE_EVERY_MS = 2000;
/** How long after the records last changed the shares are looked at again. */
const FOLLOW_AFTER_MS = 15_000;

export interface Core {
  inject(request: InjectRequest): Promise<InjectResponse>;
  /** Saves now what has changed. Throws if the vault did not take it. */
  flush(): Promise<void>;
  saveState(): Promise<SaveState>;
  /** The vault showed an earlier state than this device last saw and the person said that is expected. */
  acceptOlder(): Promise<void>;
  /** Stops saving and lets go of everything held in memory. Anything not saved is gone: use `close`. */
  lock(): void;
  /**
   * Saves, then locks. If something could not be saved it throws with code `unsaved` and keeps everything, unless `force` says the person
   * chose to lose it.
   */
  close(force?: boolean): Promise<void>;
  /** The store, for tests. */
  store: Store;
}

export async function startCore(vault?: { objects: ObjectStore; profileId: string; freshness?: Freshness | null; /** A mark of the key these records have now (SECURITY.md S-88). */ keyMark?: () => Promise<string>; /** Whether nobody was ever let in to these records: asked on their owner's device. */ neverLetIn?: () => Promise<boolean> }, hooks: { onConflict?: () => void; onChanged?: () => void; onSaveState?: (state: SaveState) => void; onPeople?: () => void } = {}, options: { shares?: boolean; /** Records someone else keeps, opened through a grant: a new person's starter tags are their owner's to write, not this device's (T-95). */ theirs?: boolean; /** Records let in to read only: nothing is sent to the vault, and the routes that change records answer `read_only`. */ readOnly?: boolean; /** Tells the server the dates of the confirmed reminders of these records, and nothing else (SECURITY.md M-53). */ reminders?: (items: Array<{ id: string; dueOn: string }>) => Promise<void> } = {}): Promise<Core> {
  await hashingReady();
  useNativeTools(browserTools);
  useDigests(browserDigests);
  useFiles(browserFiles);
  useBuildStamp({ version: BUILD_VERSION, commit: BUILD_COMMIT });
  useSettings(deviceSettings);
  const store = openDeviceStore();
  resetStore(store);

  const now = new Date().toISOString();
  if (!(await store.users.findById(DEVICE_USER))) {
    await store.users.create({
      id: DEVICE_USER, email: 'device@local', passwordHash: 'x', createdAt: now, verifiedAt: now,
      consent: { healthVersion: HEALTH_CONSENT_VERSION, termsVersion: TERMS_VERSION },
      // With a vault the tags are the vault's: a new one gets the starter tags below, and a deleted one does not come back.
      starterTags: !vault,
    });
  }

  const persistence = vault && new Persistence(vault.objects, vault.profileId, indexIdFor(vault.profileId), newId, { changes: store.changes, files: store.files, userId: DEVICE_USER }, vault.freshness ?? null, options.readOnly === true);
  if (persistence) {
    persistence.onChanged = () => { hooks.onChanged?.(); followRecords(); };
    persistence.onPeople = () => hooks.onPeople?.();
    const { empty } = await persistence.load();
    if (empty && !options.theirs) await store.tags.ensure(DEVICE_USER, [...STARTER_TAGS]);
  }
  // Links are sealed here and sent to the server (docs/crypto-design.md, stage 4). The demo has no account to send them for: with no host,
  // every owner share route answers 503.
  // The vault's files as a link needs them: a page's file fetched before it is read, saved before it is named, and its own key, so a link serves the
  // page the vault holds rather than a copy sealed and sent again (SECURITY.md S-160). A save waits for `flush`, defined below, which is set by then.
  const pageFiles = persistence && !options.readOnly ? {
    ensure: (path: string) => persistence.ensure(path),
    save: () => flush(),
    savedAs: (path: string) => persistence.savedAs(path),
    dataKeys: vault!.objects.dataKeys ? (ids: readonly string[]) => vault!.objects.dataKeys!(ids) : undefined,
  } : undefined;
  useShareHost(options.shares === false ? null : { ...createShareHost({ store: () => store, mail: relayMail, profileId: vault?.profileId, files: pageFiles }), recordsMark: vault?.keyMark, neverLetIn: vault?.neverLetIn });
  // The dates of the reminders go to the server, so it can mail the person on the day; the words never do. Tried at once and every half minute: it sends
  // only when what it holds changed (`reminders/index.ts`), so a reminder confirmed, moved, done or lost with its document reaches the server soon after.
  useReminderHost(options.reminders ? { replace: options.reminders } : null);
  forgetTold();
  const remindTimer = options.reminders ? setInterval(() => void syncReminders(DEVICE_USER), 30_000) : null;
  if (options.reminders) void syncReminders(DEVICE_USER);

  const local = new LocalApp();
  decorateAuth(local);
  // In records someone else keeps, the guide's marks (a tip shown, the first steps put away) are this person's, not the records': they are
  // not written into them, where the owner's device would take them for a change of the records (T-95).
  if (options.theirs) local.addHook('onRequest', async (req, reply) => { if (req.method === 'POST' && /^\/api\/guide\//.test(req.url)) reply.send({ ok: true }); });
  if (options.readOnly) local.addHook('onRequest', async (req, reply) => { if (!readerMay(req.method, req.url)) reply.status(403).send({ error: READ_ONLY_REFUSAL, code: 'read_only' }); });
  // One person, and the password was just typed to open the vault: nothing here asks for it again.
  useRequestAuth({ user: () => store.users.findById(DEVICE_USER), recent: () => true });
  // Each file as a plugin, so its hooks are its own, as on Fastify.
  for (const routes of [tagRoutes, doctorRoutes, trendRoutes, episodeRoutes, documentRoutes, sourceFileRoutes, keptFileRoutes, exportRoutes, similarityRoutes, linkRoutes, demoRoutes, chatRoutes, guideRoutes, importRoutes, emergencyRoutes, reminderRoutes, shareRoutes]) {
    await local.register(routes);
  }

  // Nothing can still be running in a core that has just started: an upload left reading when the page closed is read again (TR-AI-11),
  // and one that cannot be is failed, or it would wait for ever; so is one that waited for the model. Documents of a confirmed upload
  // still unread (the model could not be asked, or the page closed) are read. After the routes, because reading may call a model.
  await resumeStalledJobs();
  await resumeUnreadDocuments();

  let locked = false;
  let ticks = 0;
  // What the vault does not have yet: writes no drain has taken, changes a failed save took and kept, and files not sent. Asked of the change
  // log and the persistence layer, not of the engine, whose own counters also move when a save writes its bookkeeping.
  const hasUnsent = async () => !!persistence && !options.readOnly && (await store.changes.pending() || persistence.waiting || memory.changes().written.length > 0 || memory.changes().removed.length > 0);
  let saveError: string | null = null;
  let announced = '';
  // Records let in to read only have nothing to save: a look for others' changes that fails (the access ended meanwhile) is not an unsaved change.
  const saveState = async (): Promise<SaveState> => (options.readOnly ? { unsaved: false, error: null, older: !!persistence?.older } : { unsaved: (await hasUnsent()) || saveError !== null, error: saveError, older: !!persistence?.older });
  /** Tells the page when the state changes (not on every look). */
  const announce = async () => {
    const state = await saveState();
    const key = `${state.unsaved}|${state.error ?? ''}|${state.older}`;
    if (key === announced) return;
    announced = key;
    hooks.onSaveState?.(state);
  };
  const flush = async () => {
    if (!persistence || locked) return;
    // A save waits for a moment when no transaction is open, so it never holds half of one.
    for (let waited = 0; (await store.changes.busy()) && waited < 50; waited++) await new Promise(r => setTimeout(r, 20));
    if (await store.changes.busy()) return;
    const wrote = await hasUnsent();
    try {
      await persistence.save();
    } catch (err) {
      // Nothing is marked as saved, so the next look tries again; the page is told, and the person is not left believing it was kept.
      saveError = (err as Error)?.message || 'the vault did not take the save';
      await announce();
      throw err;
    }
    // Only now: a save that failed leaves the records unsent, and the next look tries again.
    saveError = null;
    await announce();
    if (wrote) followRecords();
  };
  // A share follows the records for as long as it lasts: after the records change, a moment later the copies are looked at again, and one that
  // would now hold something different is made again (a deleted document leaves it). A copy that would be the same is not sent.
  let following: ReturnType<typeof setTimeout> | null = null;
  const followRecords = () => {
    if (locked) return;
    if (following) clearTimeout(following);
    following = setTimeout(() => {
      following = null;
      if (!locked) void inject({ method: 'POST', url: '/api/share-links/refresh' }).catch(() => undefined);
    }, FOLLOW_AFTER_MS);
  };
  // A zip's files are kept, then saved to the vault, and only then read (`spine-core/work`): saving now is this flush. Reading a waiting upload is claimed
  // at the server first, so with the account open on two devices one reads it (SECURITY.md M-55); the device's id is made for this start of the core.
  if (persistence) {
    useSaveNow(() => flush());
    const device = Array.from(crypto.getRandomValues(new Uint8Array(12)), b => b.toString(16).padStart(2, '0')).join('');
    const ask = async (work: string, release: boolean): Promise<boolean> => {
      const res = await fetch('/api/vault/work', jsonInit('POST', release ? { work, device, release: true } : { work, device, seconds: CLAIM_SECONDS }));
      if (!res.ok) throw new Error(`the claim was not answered (${res.status})`);
      return ((await res.json()) as { held: boolean }).held;
    };
    useWorkClaims({ claim: work => ask(work, false), release: async work => { await ask(work, true); } });
  }
  // A page image is fetched before the route reads it, so several can arrive at once and nothing else waits for them (`Persistence.ensure`).
  const imageOf = /^\/api\/pages\/([^/?#]+)\/image(?:[?#]|$)/;
  const inject = async (request: InjectRequest) => {
    const page = persistence && request.method === 'GET' ? imageOf.exec(request.url)?.[1] : undefined;
    if (persistence && page) {
      const path = await store.pages.findImagePathFor(DEVICE_USER, page).catch(() => null);
      if (path) await persistence.ensure(path);
    }
    return local.inject({ ...request });
  };
  // Saves what changed, and now and then looks for what other devices wrote.
  // A failed save is retried here every time round (the records stay marked as changed), and the page is told once, in `announce`.
  // A link made in a language whose documents were still being translated when the app closed is prepared again, so its copy gets them.
  if (persistence) void inject({ method: 'POST', url: '/api/share-links/prepare' }).catch(() => undefined);
  // What changed just before the app was last closed, or while the server could not be reached, reaches the links now (SECURITY.md S-94).
  if (persistence && !options.readOnly) followRecords();
  const timer: ReturnType<typeof setInterval> | null = persistence ? setInterval(() => { void (async () => { void announce(); if ((await hasUnsent()) || ++ticks % 4 === 0) await flush().catch(err => console.warn('a save did not reach the vault:', (err as Error)?.message)); })(); }, SAVE_EVERY_MS) : null;

  const lock = () => {
    locked = true;
    if (timer) clearInterval(timer);
    if (following) clearTimeout(following);
    useShareHost(null);
    useReminderHost(null);
    if (remindTimer) clearInterval(remindTimer);
    useRequestAuth(null);
    useSaveNow(null);
    useWorkClaims(null);
    memory.useLoader(null);
    memory.clear();
    resetStore(null);
  };

  return {
    store,
    flush,
    saveState,
    acceptOlder: async () => { await persistence?.acceptOlder(); await announce(); },
    lock,
    async close(force = false) {
      try { await flush(); } catch { /* said by saveState below */ }
      if ((await saveState()).unsaved && !force) throw Object.assign(new Error('some changes are not saved yet'), { code: 'unsaved' });
      lock();
    },
    inject,
  };
}
