import type { FromWorker, Part, SaveState, ToWorker } from './protocol';
import type { KeysResponse } from '../crypto/vault-client';
import type { KdfParams } from '../crypto/keys';
import { objectUrlCache } from './object-urls';
import type { Gone } from './person-gone';

/**
 * The page's side of the core: starts the worker, and answers `fetch`-shaped calls from it. `deviceFetch` is what the app's requests
 * for records go through; the ones for the account (sign-in, the vault's objects) still go to the server.
 */
class CoreWorker {
  private worker: Worker | null = null;
  /** Resolves when the worker has started listening; a message sent before would be lost. */
  private loaded: Promise<void> = Promise.resolve();
  private onLoaded: () => void = () => {};
  /** Ends `loaded` with the reason, for a worker that failed before it started listening. */
  private onFailed: (error: Error) => void = () => {};
  private next = 1;
  /** The streamed replies being read, by request. */
  private streams = new Map<number, ReadableStreamDefaultController<Uint8Array>>();
  private waiting = new Map<number, { resolve: (m: Extract<FromWorker, { ok: true }>) => void; reject: (e: Error) => void }>();
  private ready = false;
  /** Whether what the person did is all in the vault; changes are announced on the window as `SAVE_STATE_CHANGED`. */
  saveState: SaveState = { unsaved: false, error: null, older: false };

  private ensure(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(new URL('./core.worker.ts', import.meta.url), { type: 'module' });
    this.worker = worker;
    this.loaded = new Promise((resolve, reject) => { this.onLoaded = resolve; this.onFailed = reject; });
    this.loaded.catch(() => undefined); // said to each request that waits on it, below
    worker.onmessage = (event: MessageEvent<FromWorker>) => {
      const m = event.data;
      // SQLite's own worker support announces itself on the same channel; it is not for us.
      if (typeof m?.id !== 'number') return;
      if ('changed' in m) { window.dispatchEvent(new Event(RECORDS_CHANGED)); return; }
      if ('save' in m) { this.saveState = m.save; window.dispatchEvent(new Event(SAVE_STATE_CHANGED)); return; }
      if ('people' in m) { if (m.people.gone !== null) { gone = m.people.gone; window.dispatchEvent(new CustomEvent(PERSON_GONE, { detail: m.people.gone })); window.dispatchEvent(new Event(PROFILE_CHANGED)); } window.dispatchEvent(new Event(PEOPLE_CHANGED)); return; }
      if ('trace' in m) { if (m.trace === 'loaded') this.onLoaded(); else { lastStep = m.trace; console.debug('[core]', m.trace); } return; }
      if ('chunk' in m) { this.streams.get(m.id)?.enqueue(new Uint8Array(m.chunk)); return; }
      if ('end' in m) {
        const stream = this.streams.get(m.id);
        try { if (m.error === undefined) stream?.close(); else stream?.error(Object.assign(new Error(m.error), { name: 'CoreError' })); } catch { /* the reader already left */ }
        this.streams.delete(m.id);
        return;
      }
      const w = this.waiting.get(m.id);
      if (!w) return;
      this.waiting.delete(m.id);
      if (m.ok) w.resolve(m);
      else w.reject(Object.assign(new Error(m.error.message), m.error));
    };
    // A worker that cannot start (or dies) must not leave every request waiting for an answer that will never come.
    worker.onerror = event => {
      const error = Object.assign(new Error(event.message || 'the core could not start'), { name: 'CoreError' });
      console.error('the core failed', event.message, event.filename, event.lineno);
      for (const w of this.waiting.values()) w.reject(error);
      this.waiting.clear();
      // One that never started listening never will: what is sent after (signing out among it) is refused with this, not left waiting for ever.
      this.onFailed(error);
    };
    return worker;
  }

  send(message: WithoutId<ToWorker>, transfer: Transferable[] = []) {
    const id = this.next++;
    const w = this.ensure();
    return new Promise<Extract<FromWorker, { ok: true }>>((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.loaded.then(() => w.postMessage({ ...message, id }, transfer), (error: Error) => { this.waiting.delete(id); reject(error); });
    });
  }

  /**
   * Starts the worker if it is not running, so that it is loaded (7 MB of script and SQLite) by the time the person has typed their password
   * and not after. Holds no key and does nothing else; `lock` ends it as it ends one that was used.
   */
  warm(): void {
    try { this.ensure(); } catch { /* no worker here: the first real use says so */ }
  }

  /**
   * The master key and the sign-in value for a password, made in the worker: Argon2id takes a second or more and 64 MiB, a phone several
   * times that, and in the page it would stop the screen for all of it. The password is sent to a worker of this page and no further.
   */
  async derive(password: string, salt: string, params: KdfParams): Promise<{ masterKey: Uint8Array; authValue: string }> {
    const m = await this.send({ type: 'derive', password, salt, params });
    return { masterKey: new Uint8Array(m.body ?? new ArrayBuffer(0)), authValue: m.headers?.authValue ?? '' };
  }

  /** Opens the vault with this master key and loads the records. The key is handed over, not copied: this page no longer has it. `keys` are the sealed keys the page already fetched. */
  async unlock(masterKey: Uint8Array, keys?: KeysResponse, profileId?: string): Promise<void> {
    lastStep = '';
    await this.send({ type: 'start', masterKey, keys, profileId }, [masterKey.buffer]);
    this.ready = true;
  }

  /** The same with a passkey's PRF output: the worker opens the account key with it. Handed over, not copied. */
  async unlockWithPasskey(passkey: { prf: Uint8Array; credentialId: string; wrapped: string }, profileId?: string): Promise<void> {
    await this.send({ type: 'startWithPasskey', passkey, profileId }, [passkey.prf.buffer]);
    this.ready = true;
  }

  /**
   * Starts the demo: an empty archive in memory, with no vault and no account. `lock` ends it. Answers with what the visitor may upload of
   * their own, or null where the operator has not let them (SECURITY.md M-39).
   */
  async openDemo(): Promise<{ uploads: number; pages: number } | null> {
    const m = await this.send({ type: 'startDemo' });
    this.ready = true;
    return m.body ? (JSON.parse(new TextDecoder().decode(m.body)) as { limits: { uploads: number; pages: number } | null }).limits : null;
  }

  /** Reads a share: fetches the sealed copy, opens it with the key from the link, and answers from it. */
  async openShare(shareId: string, key: string): Promise<void> {
    await this.send({ type: 'startShare', shareId, key });
    this.ready = true;
  }

  /**
   * Saves what changed, lets go of everything, and stops the worker. If something could not be saved it throws `UnsavedChangesError` and
   * keeps everything open; `force` is the person's choice to lose it.
   */
  async lock(force = false): Promise<void> {
    if (this.worker) {
      try {
        await this.send({ type: 'lock', force });
        gone = null;
      } catch (err) {
        // A worker that is already gone has nothing to save; one that refused has the person's work.
        if ((err as { code?: string }).code === 'unsaved') throw new UnsavedChangesError();
      }
    }
    this.worker?.terminate();
    this.worker = null;
    this.ready = false;
    this.saveState = { unsaved: false, error: null, older: false };
    window.dispatchEvent(new Event(SAVE_STATE_CHANGED));
  }

  /** The people this account keeps records for, and the one that is open. */
  async profiles(): Promise<{ profiles: Person[]; current: string }> {
    const m = await this.send({ type: 'profiles' });
    return JSON.parse(new TextDecoder().decode(m.body ?? new ArrayBuffer(0)));
  }

  /** Takes the keys and the people as they now are, after a key was replaced or access changed. Stays on the same person. */
  async reloadKeys(): Promise<void> {
    await this.send({ type: 'reloadKeys' });
    window.dispatchEvent(new Event(PEOPLE_CHANGED));
  }

  /** Makes records for another person (a child, a parent), with a key of their own. Does not open them. */
  async createProfile(name: string, child?: { born: string }): Promise<string> {
    const m = await this.send({ type: 'createProfile', name, ...(child ? { kind: 'child' as const, born: child.born } : {}) });
    return (JSON.parse(new TextDecoder().decode(m.body ?? new ArrayBuffer(0))) as { id: string }).id;
  }

  /** Saves what is open and opens another person's records. Throws `UnsavedChangesError` if something could not be saved, unless `force`. */
  async switchProfile(profileId: string, force = false, dropEmpty = false): Promise<void> {
    try {
      await this.send({ type: 'switchProfile', profileId, force, dropEmpty });
    } catch (err) {
      if ((err as { code?: string }).code === 'unsaved') throw new UnsavedChangesError();
      throw err;
    }
    window.dispatchEvent(new Event(PROFILE_CHANGED));
  }

  /** Tells the core what the plan limits that only the app can count (the number of pages kept), so it holds to it. */
  async setPlanLimits(limits: { pages: number | null }): Promise<void> {
    await this.send({ type: 'planLimits', pages: limits.pages });
  }

  /** Tries to save now; throws if the vault did not take it. */
  async save(): Promise<void> {
    await this.send({ type: 'save' });
  }

  /** The vault showed an earlier state than this device last saw (a restore, say) and the person says that is expected. */
  async acceptOlder(): Promise<void> {
    await this.send({ type: 'acceptOlder' });
  }

  isOpen = () => this.ready;

  /** `fetch`, answered by the core. A form's files are read here and handed over as parts. */
  async fetch(url: string, init: RequestInit = {}): Promise<Response> {
    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((v, k) => { headers[k] = v; });
    let body: string | undefined;
    let parts: Part[] | undefined;
    const transfer: Transferable[] = [];
    if (init.body instanceof FormData) {
      parts = [];
      for (const [fieldname, value] of init.body.entries()) {
        if (typeof value === 'string') parts.push({ fieldname, value });
        else { const data = await value.arrayBuffer(); transfer.push(data); parts.push({ fieldname, filename: value.name, mimetype: value.type, data }); }
      }
    } else if (typeof init.body === 'string') body = init.body;

    try {
      const m = await this.send({ type: 'request', method: init.method ?? 'GET', url, headers, body, parts }, transfer);
      if (m.stream) {
        const id = m.id;
        const stop = () => { this.streams.delete(id); void this.send({ type: 'abort', target: id }).catch(() => undefined); };
        const body = new ReadableStream<Uint8Array>({
          start: controller => {
            this.streams.set(id, controller);
            init.signal?.addEventListener('abort', () => { try { controller.error(new DOMException('aborted', 'AbortError')); } catch { /* done already */ } stop(); }, { once: true });
          },
          cancel: stop,
        });
        return new Response(body, { status: m.status, headers: m.headers });
      }
      return new Response(m.status === 204 || m.status === 304 ? null : m.body, { status: m.status, headers: m.headers });
    } catch (err) {
      const e = err as { status?: number; code?: string; message: string };
      if (e.status === 423) return new Response(JSON.stringify({ error: e.message, code: e.code }), { status: 423, headers: { 'content-type': 'application/json' } });
      throw err;
    }
  }
}

type WithoutId<T> = T extends unknown ? Omit<T, 'id'> : never;

/** Said on the window when another device saved first and this one can no longer save. */
export const RECORDS_CHANGED = 'spine:records-changed';
/** Said on the window when `device.saveState` changed. */
export const SAVE_STATE_CHANGED = 'spine:save-state';
/** Announced on the window after another person's records were opened, so the screens that hold records look again. */
export const PROFILE_CHANGED = 'spine:profile-changed';
/** The list of people changed (one added, removed, let in or paused) and the same person is open: the list is read again, nothing remounts. */
export const PEOPLE_CHANGED = 'spine:people-changed';
/** The person whose records were open is no longer this account's (taken over by them): the event's detail is their name. */
export const PERSON_GONE = 'spine:person-gone';
/** The name of the person last gone, until the notice is dismissed: the change of person remounts the page that shows it. */
let gone: Gone | null = null;
/** The last thing the core said it was doing while opening: where it stopped if it did not finish (`open-failure.ts`). */
let lastStep = '';
export const coreStep = (): string => lastStep;
export type { Gone };
export const personGone = (): Gone | null => gone;
export const dismissPersonGone = (): void => { gone = null; };

/** Which person's records this browser opened last, per account (an opaque id, not a secret). Best effort: the first person is opened where there is none. */
const rememberedKey = (account: string) => `spine.profile:${account}`;
export function rememberedProfile(account: string): string | undefined {
  try { return localStorage.getItem(rememberedKey(account)) ?? undefined; } catch { return undefined; }
}
export function rememberProfile(account: string, profileId: string): void {
  try { localStorage.setItem(rememberedKey(account), profileId); } catch { /* the next sign-in opens the first person */ }
}

/** Locking would lose changes the vault does not have yet. */
export class UnsavedChangesError extends Error {
  constructor() { super('some changes are not saved yet'); this.name = 'UnsavedChangesError'; }
}

/** A person whose records the account may open: its own, a child's, or one another account let it into. */
export interface Person { id: string; name: string; kind?: 'child'; born?: string; /** The account holder's own person ("Me"). */ self?: true; shared?: { owner: string; /** The keeper's name, where their account has one (the address otherwise names them). */ ownerName?: string | null; role: 'guardian' | 'viewer' | 'self' } }

/** The owner's core: their vault, opened with the master key. */
export const device = new CoreWorker();
/** A recipient's core: one share, opened with the key from its link. A separate worker, so an owner can open their own link in the same browser. */
export const reader = new CoreWorker();
export const deviceFetch = (url: string, init?: RequestInit) => device.fetch(url, init);

/**
 * Requests the server answers: the account (and the administrator's list of waiting accounts and numbers, and the link that stops the reminders), the vault's objects, the plan and payment
 * (`/api/billing`, `/api/pricing`), the accounts that share one (`/api/family`) and the waitlist, the grants that let another account in, and a share's sealed copy and handshake (`/api/shared/`, which is
 * ciphertext and metadata). What a recipient reads of a share (`/api/share/<id>/...`) is answered by the reader's core; every other
 * `/api` call is the owner's core.
 */
const SERVER_SIDE = /^\/(api\/(auth|account|admin|legal|mail|vault|shared|enrol|delegations|delegated|relay|demo-relay|support|desk)\/|api\/(billing|pricing|family|reminder-dates|waitlist|delegations|trust-anchors)(\/|\?|$)|share\/)/;

/** Whether a request goes to the server rather than to one of the cores. Every route the server registers must (`routing.test.ts`). */
export const goesToServer = (url: string): boolean => SERVER_SIDE.test(url) || !url.startsWith('/api/');
const READER = /^\/api\/share\//;

/** The share the reader's core has open, so that what the recipient opens can be noted at the server. */
let reading: { id: string; check: string } | null = null;
/** `check` is the value only the share's key makes, shown to the server with each note (SECURITY.md S-54). */
export const readingShare = (id: string | null, check = '') => { reading = id ? { id, check } : null; };

/** What the app calls instead of `fetch`: the cores for records, the network for the rest. */
export async function appFetch(url: string, init?: RequestInit): Promise<Response> {
  if (READER.test(url)) {
    const res = await reader.fetch(url, init);
    // The recipient's browser says that a document was opened: only the time, the country and the id inside the sealed copy are kept.
    // So does a question of the support desk's assistant, which reads them without opening a page (S-121).
    const asked = /^\/api\/share\/[^/]+\/desk-assist$/.test(url);
    if (res.ok && reading && (asked || (init?.method ?? 'GET') === 'GET')) {
      const doc = /^\/api\/share\/[^/]+\/documents\/([^/?]+)$/.exec(url)?.[1];
      if (doc || asked || /^\/api\/share\/[^/]+\/documents(\?|$)/.test(url)) {
        void fetch(`/api/shared/${encodeURIComponent(reading.id)}/opened`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(doc ? { document_id: doc, check: reading.check } : { check: reading.check }) }).catch(() => undefined);
      }
    }
    return res;
  }
  return goesToServer(url) ? fetch(url, init) : deviceFetch(url, init);
}

/** A picture the core holds, as an address the page can show; the same address is reused, and the oldest are let go. */
const shown = objectUrlCache(async url => {
  const res = await appFetch(url);
  if (!res.ok) throw new Error(`could not load ${url}`);
  return URL.createObjectURL(await res.blob());
}, address => URL.revokeObjectURL(address), 80);
export const deviceObjectUrl = (url: string): Promise<string> => shown.get(url);
export const forgetDeviceObjectUrls = (): void => shown.clear();

/** Saves what the core returns for this address as a file, the way a link with `download` would. */
export async function downloadFromDevice(url: string, filename: string): Promise<void> {
  const res = await deviceFetch(url);
  if (!res.ok) {
    // Said in the console for whoever is finding out why: the status and the core's own words, never the records.
    const why = await res.json().then((b: { error?: string; message?: string }) => b.error ?? b.message ?? '', () => '');
    throw new Error(`could not make the file (${res.status}${why ? `: ${why}` : ''})`);
  }
  const disposition = res.headers.get('content-disposition')?.match(/filename="?([^";]+)"?/)?.[1];
  const link = document.createElement('a');
  link.href = URL.createObjectURL(await res.blob());
  link.download = disposition ?? filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}
