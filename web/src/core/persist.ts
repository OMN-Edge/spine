import { sodium, sodiumNow } from '../crypto/sodium';
import { KEPT, memory } from './shims/fs';
import { limiter } from 'spine-core/concurrency';
import { currentClockOffset } from 'spine-core/store/sync';
import type { Change, ChangeLog, FileRegistryRepository } from 'spine-core/store/types';

/**
 * What the device keeps in the vault (docs/crypto-design.md, "Syncing devices"). The server stores opaque objects and nothing else.
 *
 *  - Every write the person makes is a change of one row (the store's change log). A save seals the changes made since the last one as a
 *    **segment** (one object, kind `log`) and never rewrites an object, so two devices saving at once do not collide.
 *  - Another device's segments are found by listing the vault, opened and applied; the newest change to a row wins.
 *  - Now and then a device folds the segments it has applied. Usually into one small **partial** part (the changes of those segments, kind
 *    `bundle`, added to the snapshot beside the parts already there); once enough partial parts have gathered, into a new **snapshot** (sealed
 *    parts of the whole record set). Either way it writes the **index** (one small object, `library`) that names the parts, and the segments it
 *    folded are deleted. The index is the one object that is written over, with the sequence number it was read at, so two devices compacting
 *    at once is a conflict for one of them to retry. A partial part costs what changed, not the size of the archive.
 *  - Every file is an object of its own (kind `blob`), brought in when something asks for it (`fill`), and found through the `vault_files`
 *    table, which is part of the records and syncs like them. A file larger than `PIECE_BYTES` is saved as several objects, its pieces, each
 *    sealed on its own, so no request is larger than a host takes (Cloud Run refuses one over 32 MiB); its registry entry names them in order
 *    (`p:<id>~<seq>,…` in place of one object id), and the hash of the whole file, checked once they are joined, holds their order and count.
 *
 * Nothing here knows which engine holds the records: it moves `Change`s. `ObjectStore` is the vault as this layer needs it (VaultSession
 * fits), so the layer is tested without a server.
 */
export interface ObjectMeta {
  id: string; profile_id: string; kind: string; seq: number; deleted: boolean;
  /** When the vault was given it, and last changed it (a new key renumbers it): what the sweep of files nothing names goes by. */
  created_at?: string; updated_at?: string;
}

export interface ObjectStore {
  put(kind: 'bundle' | 'blob' | 'library' | 'log', id: string, plaintext: Uint8Array, baseSeq: number): Promise<number>;
  get(id: string, kind: 'bundle' | 'blob' | 'library' | 'log'): Promise<{ plaintext: Uint8Array; seq: number }>;
  /** The same, answered at once, for a file read by code that cannot wait. */
  getSync(id: string, kind: 'blob'): Uint8Array;
  remove(id: string, baseSeq: number): Promise<unknown>;
  /** Every object of the account whose sequence is above `since`. */
  list(since: number): Promise<{ objects: ObjectMeta[] }>;
  /** The data keys of these files' objects, for a link that hands them to its reader (SECURITY.md S-160); none where the vault is not this account's own. */
  dataKeys?(ids: readonly string[]): Promise<Map<string, string>>;
  /** Whether the vault gave a key for these records that was replaced since: nothing is sealed under it until the person says an earlier state is expected (SECURITY.md S-107). */
  oldKey?(): boolean;
  acceptKey?(): Promise<void>;
}

/** The records as this layer needs them: the change log and the file registry, for the one person this core holds. */
export interface Records {
  changes: ChangeLog;
  files: FileRegistryRepository;
  userId: string;
}

/** `of` is set on a partial part: the segments whose changes it holds, so a device that has applied them all need not read it. */
interface Part { id: string; hash: string; size: number; seq: number; of?: string[] }
interface IndexV2 { v: 2; snapshot: Part[]; covers: string[] }

/** Scratch the core makes and removes within one request; not worth sealing. */
const SCRATCH = /(^|\/)tmp\/|\.part$|\.turning$/;
/** A snapshot part or segment is cut to about this much JSON, so one object stays small. */
const CHUNK = 900_000;
/** Segments folded into a part once this many wait. */
const COMPACT_AFTER = 10;
/** Once a device has opened the vault and finds this many waiting, the first save folds them, so each load after that has fewer to read. */
const TIDY_AFTER = 3;
/** A new snapshot of everything is written, in place of another partial part, when this many partial parts are in the index. */
const MAX_PARTIAL = 6;

/**
 * The most a file's piece holds: a file larger than this is saved in pieces, each its own object. Well under the 32 MiB a request to Cloud Run
 * may be, with the sealing and the headers added.
 */
export const PIECE_BYTES = 16 * 1024 * 1024;
/** A registry entry whose object id starts so names the file's pieces, in order. */
const PIECES = 'p:';
/** An object id as the vault takes one (server/src/vault-files.ts), and a sequence number. */
const PIECE_ID = /^[A-Za-z0-9_-]{8,64}$/;
const PIECE_SEQ = /^\d{1,15}$/;
/** The most pieces one list names: a file of 2.5 GiB, above the largest the device takes (an archive of 2 GiB). */
const MAX_PIECES = Math.ceil((2.5 * 1024 * 1024 * 1024) / (16 * 1024 * 1024));
interface Piece { id: string; seq: number }

/**
 * Files of these records the vault holds and no entry names (a save cut off after its pieces were put, a tab of an older version that could not
 * remove a split file) are removed once they are this old: a week, so a save another device is making (its pieces are put before the change that
 * names them) is never taken.
 */
export const SWEEP_AFTER_MS = 7 * 86_400_000;
/** At most so many removals are tried in one pass (taken by the vault or not), so a sweep never holds a save up for long; the rest go at the next start. */
export const SWEEP_MAX = 200;

/** The objects a registry entry names: the one object of a file saved whole (every file saved before pieces existed), or its pieces in order. */
export function piecesOf(objectId: string, seq: number): Piece[] {
  if (!objectId.startsWith(PIECES)) return [{ id: objectId, seq }];
  const entries = objectId.slice(PIECES.length).split(',');
  if (entries.length > MAX_PIECES) throw new Error('a file\'s list of pieces is longer than any file this version saves');
  return entries.map(entry => {
    const [id, at, ...rest] = entry.split('~');
    if (!id || !PIECE_ID.test(id) || at === undefined || !PIECE_SEQ.test(at) || rest.length > 0) throw new Error('a file\'s list of pieces is not one this version reads');
    return { id, seq: Number(at) };
  });
}

/** The registry entry of a file saved in pieces. */
const piecesId = (pieces: Piece[]): string => PIECES + pieces.map(p => `${p.id}~${p.seq}`).join(',');

/** The pieces' bytes, one after another. */
function joined(parts: Uint8Array[]): Uint8Array {
  if (parts.length === 1) return parts[0]!;
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) { out.set(part, at); at += part.length; }
  return out;
}

const text = (b: Uint8Array) => new TextDecoder().decode(b);
const bytes = (s: string) => new TextEncoder().encode(s);

/** Cuts a list of changes into groups whose JSON is about `CHUNK` long. */
function chunks(changes: Change[]): Change[][] {
  const out: Change[][] = [];
  let current: Change[] = [];
  let size = 0;
  for (const change of changes) {
    const length = JSON.stringify(change).length;
    if (current.length > 0 && size + length > CHUNK) { out.push(current); current = []; size = 0; }
    current.push(change);
    size += length;
  }
  if (current.length > 0) out.push(current);
  return out;
}

/** About how much text each table's changes carry, largest first (the text cells only: enough to see which table is the weight). */
function bytesByTable(changes: Change[]): Record<string, number> {
  const sums = new Map<string, number>();
  for (const change of changes) {
    let size = 0;
    if (change.r) for (const cell of Object.values(change.r)) size += typeof cell === 'string' ? cell.length : 8;
    sums.set(change.t, (sums.get(change.t) ?? 0) + size);
  }
  return Object.fromEntries([...sums].sort((a, b) => b[1] - a[1]).slice(0, 6));
}

/** The name the profile's index (the one object written over) is kept under. */
/**
 * The highest sequence number of this profile's vault that this device has seen, kept on the device and surviving sign-out (SECURITY.md S-43).
 * Sequence numbers only rise, so a vault whose highest is lower than the mark is an earlier state: a restore from a backup, or a server
 * serving old objects and hiding newer ones. Best effort: where the browser keeps nothing there is no mark and no check.
 */
export interface Freshness {
  get(): Promise<number>; set(seq: number): Promise<void>;
  /** When the records were last written, from inside them (`ChangeLog.newest`): a server numbers the objects as it likes, and cannot write this. */
  newest(): Promise<string>; setNewest(stamp: string): Promise<void>;
}

/** What the mark remembered and what the vault now shows, when the vault is the older. */
export interface OlderState { remembered: number; found: number }

/** What a person deletes to be rid of it. What was read from an upload goes with the upload; rows of these tables go at no other time. */
const DELETED_FOR_GOOD = new Set(['source_files', 'chat_conversations']);
const deletesForGood = (changes: Change[]): boolean => changes.some(c => c.r === null && DELETED_FOR_GOOD.has(c.t));

/** Tables whose changes from elsewhere are taken in without saying the records changed: nothing the person reads is in them. */
const QUIET = new Set(['guide_marks']);

export const indexIdFor = (profileId: string): string => `ix-${profileId}`;

export class Persistence {
  private index: IndexV2 = { v: 2, snapshot: [], covers: [] };
  private indexSeq = 0;
  private seen = 0;
  /** The mark as last read or written, and whether the vault showed less than it (until the person says that is expected). */
  private mark = 0;
  private newest = '';
  private foundNewest = '';
  older: OlderState | null = null;
  private busy: Promise<void> = Promise.resolve();
  /** Segments this device has applied or written and that no snapshot has folded yet, with their sequence numbers. */
  private open = new Map<string, number>();
  /** The changes of each segment in `open`, kept so folding them needs no second download. */
  private openChanges = new Map<string, Change[]>();
  /** Every segment this device has applied or written, folded or not: a partial part made of them is not read again. */
  private applied = new Set<string>();
  /** Segments and partial parts that say something was deleted: what was deleted is still in them, or in ones before them, until a new snapshot replaces them all (SECURITY.md S-130). */
  private deleting = new Set<string>();
  /** A snapshot written to forget something did not go through: it is left for the next start, not tried again at every save. */
  private forgetLater = false;
  /** A load found enough loose segments that the first save folds them. */
  private tidy = false;
  private registry = new Map<string, { objectId: string; hash: string; size: number; seq: number }>();
  /**
   * The vault's objects as its listings last showed them, by id: a file's object is removed with the sequence it has now (a new key renumbers
   * every object), and only if it is a file of these records, so a registry row cannot make this device remove anything else.
   */
  private objects = new Map<string, ObjectMeta>();
  /**
   * Changes taken out of the change log and not yet in the vault. Draining makes the log forget what it hands over, so a save that
   * failed after draining (the network, the vault's limit) would otherwise have lost them for good: they stay here and go first next time.
   */
  private unsent: Change[] = [];
  /** How many log parts this device has put: a save that fails after putting one keeps the files it put, since that part may name them. */
  private logParts = 0;
  /** What `load` has opened so far, for the line it logs. */
  private loaded = { bytes: 0, objects: 0 };
  onChanged: (() => void) | null = null;
  /** Other devices' changes fetched while they could not be applied (a request was in a transaction): applied first at the next save. */
  private unapplied: Change[] = [];
  /** A person was added, changed or removed elsewhere (another device, or taken over by the person): the list of people is read again. */
  onPeople: (() => void) | null = null;

  constructor(
    private readonly store: ObjectStore,
    private readonly profileId: string,
    /** The profile's index lives at a name only this profile has. */
    private readonly indexId: string,
    private readonly newId: () => Promise<string>,
    private readonly records: Records,
    private readonly freshness: Freshness | null = null,
    /**
     * Records this account was let in to read only (a `viewer` grant): the vault refuses its writes, so none is sent. What the core writes
     * on its own while they are open (what it works out from them) stays on this device and is let go; what others write still comes in.
     */
    private readonly readOnly = false,
  ) {}

  private async hash(data: Uint8Array): Promise<string> {
    const s = await sodium();
    return s.to_base64(s.crypto_generichash(24, data, null), s.base64_variants.URLSAFE_NO_PADDING);
  }

  private async putJson(kind: 'bundle' | 'log', value: unknown): Promise<Part> {
    const data = bytes(JSON.stringify(value));
    const id = await this.newId();
    return { id, hash: await this.hash(data), size: data.length, seq: await this.store.put(kind, id, data, 0) };
  }

  /** Whether changes were taken out of the log and the vault does not have them yet (a save failed part-way). */
  get waiting(): boolean { return this.unsent.length > 0; }

  /** Sends what the log holds, after what an earlier failed save left. A group leaves the list only once the vault has it. */
  private async sendChanges(): Promise<void> {
    // The server's clock is read just before the changes are stamped, not some seconds before, so a clock that was set in between does not
    // stamp them. Out of reach of the vault there is no reading: the changes stay in the log, unstamped, and this save fails and is
    // tried again, like any save the vault did not take. They are stamped from when they were written, on the clock read when it is back.
    if (await this.records.changes.pending()) await this.store.list(this.seen);
    // A loop, not push(...list): a first save after a large import can be more arguments than a call allows.
    for (const change of await this.records.changes.drain()) this.unsent.push(change);
    for (const group of chunks(this.unsent)) {
      const part = await this.putJson('log', { v: 1, changes: group });
      this.logParts++;
      this.open.set(part.id, part.seq);
      this.openChanges.set(part.id, group);
      this.applied.add(part.id);
      if (deletesForGood(group)) this.deleting.add(part.id);
      this.unsent.splice(0, group.length);
    }
  }

  private async readParts(parts: Part[]): Promise<Change[]> {
    const out: Change[] = [];
    for (const part of parts) {
      const { plaintext } = await this.store.get(part.id, 'bundle');
      this.loaded.bytes += plaintext.length; this.loaded.objects++;
      if ((await this.hash(plaintext)) !== part.hash) throw new Error('a part of the snapshot is not what was saved');
      const { changes } = JSON.parse(text(plaintext)) as { changes: Change[] };
      // A whole snapshot names what was deleted too, and holds nothing of it.
      if (part.of && deletesForGood(changes)) this.deleting.add(part.id);
      for (const change of changes) out.push(change);
    }
    return out;
  }

  /** Whether the vault still holds the text of something deleted: a segment or a partial part says so. */
  private holdsDeleted(): boolean {
    return [...this.open.keys()].some(id => this.deleting.has(id)) || this.index.snapshot.some(p => p.of && [p.id, ...p.of].some(id => this.deleting.has(id)));
  }

  /**
   * Brings the vault's records into the store: the snapshot, then every segment no snapshot folded. A vault of a kind this code does not
   * know is refused and left as it is.
   */
  async load(): Promise<{ empty: boolean }> {
    const t0 = performance.now();
    this.loaded = { bytes: 0, objects: 0 };
    let got: { plaintext: Uint8Array; seq: number } | null = null;
    try {
      got = await this.store.get(this.indexId, 'library');
    } catch (err) {
      if ((err as { status?: number }).status !== 404) throw err;
    }
    const collected: Change[] = [];
    if (got) {
      const parsed = JSON.parse(text(got.plaintext)) as IndexV2;
      if (parsed.v !== 2) throw new Error(`this vault is of a kind (${String((parsed as { v?: unknown }).v)}) that this version cannot open`);
      this.indexSeq = got.seq;
      this.index = parsed;
      for (const change of await this.readParts(parsed.snapshot)) collected.push(change);
    }
    const snapshot = { ...this.loaded, ms: Math.round(performance.now() - t0) };
    this.loaded = { bytes: 0, objects: 0 };
    const listed = await this.store.list(0);
    this.know(listed.objects);
    for (const change of await this.pullSegments(listed.objects)) collected.push(change);
    const segments = { ...this.loaded, ms: Math.round(performance.now() - t0) - snapshot.ms };
    const t1 = performance.now();
    await this.records.changes.apply(collected);
    await this.checkFreshness(listed.objects.reduce((high, o) => Math.max(high, o.seq), 0), this.records.changes.newest());
    await this.refreshRegistry();
    // Where the time goes on a reload, for whoever is finding out why it is slow: counts and sizes, never the records.
    console.debug('[core] vault loaded', {
      snapshot, segments, changes: collected.length, files: this.registry.size, vaultObjects: listed.objects.length,
      applyMs: Math.round(performance.now() - t1), totalMs: Math.round(performance.now() - t0),
      bytesByTable: bytesByTable(collected),
    });
    memory.settle();
    memory.useLoader(path => this.fill(path));
    this.tidy = this.open.size >= TIDY_AFTER;
    // Once the whole vault has been listed and every entry is known: what nothing names, after the save queue, never in its way.
    void this.sweep().catch(err => console.warn('the vault was not swept:', (err as Error)?.message));
    return { empty: !got && collected.length === 0 };
  }

  /** Compares the vault's highest sequence, and when its records were last written, with the marks: lower is an earlier state, said to the person; otherwise the marks rise. */
  private async checkFreshness(high: number, newest: string): Promise<void> {
    if (this.older) return;
    if (this.freshness && this.mark === 0) { this.mark = await this.freshness.get().catch(() => 0); this.newest = await this.freshness.newest().catch(() => ''); }
    if (high < this.mark || newest < this.newest || this.store.oldKey?.()) { this.older = { remembered: this.mark, found: high }; this.foundNewest = newest; return; }
    if (high > this.mark) { this.mark = high; await this.freshness?.set(high).catch(() => undefined); }
    if (newest > this.newest) { this.newest = newest; await this.freshness?.setNewest(newest).catch(() => undefined); }
  }

  /** The person said the earlier state is expected (a restore): it becomes the mark, and the check goes on from there. */
  async acceptOlder(): Promise<void> {
    if (!this.older) return;
    await this.store.acceptKey?.();
    this.mark = this.older.found;
    this.newest = this.foundNewest;
    this.older = null;
    await this.freshness?.set(this.mark).catch(() => undefined);
    await this.freshness?.setNewest(this.newest).catch(() => undefined);
  }

  /** Segments of this profile that are not folded into the snapshot and not already held; their changes, opened. */
  private async pullSegments(objects: ObjectMeta[]): Promise<Change[]> {
    const out: Change[] = [];
    const folded = new Set(this.index.covers);
    for (const meta of objects) {
      this.seen = Math.max(this.seen, meta.seq);
      if (meta.kind !== 'log' || meta.profile_id !== this.profileId || meta.deleted || folded.has(meta.id) || this.open.has(meta.id)) continue;
      const { plaintext, seq } = await this.store.get(meta.id, 'log');
      this.loaded.bytes += plaintext.length; this.loaded.objects++;
      const changes = (JSON.parse(text(plaintext)) as { changes: Change[] }).changes;
      this.open.set(meta.id, seq);
      this.openChanges.set(meta.id, changes);
      this.applied.add(meta.id);
      if (deletesForGood(changes)) this.deleting.add(meta.id);
      for (const change of changes) out.push(change);
    }
    return out;
  }

  /** The vault's files, announced to the file layer so that reading one fetches it. */
  private async refreshRegistry(): Promise<void> {
    this.registry.clear();
    for (const file of await this.records.files.list(this.records.userId)) {
      this.registry.set(file.path, file);
      memory.known(file.path, file.size);
    }
  }

  private fetching = new Map<string, Promise<void>>();

  /**
   * How many files this device fetches at once. A screen of page pictures asks for all of them together, and the server lets an account have a few reads open (SECURITY.md S-58,
   * eight unless the operator says more), refusing the rest: the device keeps its own asks fewer than that, so nothing is refused and the rest wait their turn.
   */
  private readonly fetchSlot = limiter(6);

  /**
   * Brings a file in without stopping the core: fetched and opened the ordinary way, in parallel with others, and put where the file layer
   * will find it. A read does it synchronously if nobody asked first (`fill`), which holds up every other request until the file is here,
   * so what is known to be needed (a page image) is asked for before the request that reads it. Never throws: a file that cannot be brought
   * in is read, and fails, the old way.
   */
  async ensure(path: string): Promise<void> {
    if (memory.isResident(path)) return;
    const part = this.registry.get(path);
    if (!part || !part.objectId) return;
    let run = this.fetching.get(path);
    if (!run) {
      run = (async () => {
        const parts = await Promise.all(piecesOf(part.objectId, part.seq).map(piece => this.fetchSlot(() => this.store.get(piece.id, 'blob')).then(got => got.plaintext)));
        const plaintext = joined(parts);
        if ((await this.hash(plaintext)) !== part.hash) throw new Error('a file is not what was saved');
        memory.supply(path, plaintext);
      })().catch(() => undefined).finally(() => { this.fetching.delete(path); });
      this.fetching.set(path, run);
    }
    await run;
  }

  /**
   * The one vault object a file is saved as now, for a link that serves it from there (SECURITY.md S-160): null for a file not saved yet, or saved in
   * pieces. Asked after a save, so what the registry names is what the vault holds.
   */
  savedAs(path: string): { objectId: string; seq: number; hash: string; size: number } | null {
    const part = this.registry.get(path);
    if (!part || !part.objectId || part.objectId.startsWith(PIECES)) return null;
    return { objectId: part.objectId, seq: part.seq, hash: part.hash, size: part.size };
  }

  /** A file the vault holds, fetched when something reads it. Checked against what was saved. */
  private fill(path: string): Uint8Array {
    const part = this.registry.get(path);
    if (!part || !part.objectId) throw Object.assign(new Error(`${path} is not in the vault`), { code: 'ENOENT' });
    const data = joined(piecesOf(part.objectId, part.seq).map(piece => this.store.getSync(piece.id, 'blob')));
    const check = sodiumNow();
    if (check.to_base64(check.crypto_generichash(24, data, null), check.base64_variants.URLSAFE_NO_PADDING) !== part.hash) throw new Error('a file is not what was saved');
    return data;
  }

  /** One save at a time, in order: the files written, the changes made, the other devices' changes, and a snapshot when enough segments wait. */
  save(): Promise<void> {
    const run = this.busy.then(() => this.saveNow());
    this.busy = run.catch(() => undefined);
    return run;
  }

  private async saveNow(): Promise<void> {
    if (this.readOnly) {
      await this.records.changes.drain();
      const { written, removed } = memory.changes();
      memory.settle({ written, removed });
      await this.pull();
      await this.refreshRegistry();
      return;
    }
    // Looked at before anything is sealed; the vault session refuses the write too.
    if (this.store.oldKey?.()) {
      if (!this.older) { this.older = { remembered: this.mark, found: this.seen }; this.foundNewest = this.newest; }
      throw new Error('the key of these records is one that was replaced');
    }
    const obsolete: Piece[] = [];
    // What this save put: removed again if the save fails before a log part naming them was sent, since the next one writes them again. Once one
    // was, the vault's records may name them: they stay, and are left for the sweep if the next save writes the file again.
    const put: Piece[] = [];
    const partsBefore = this.logParts;

    const { written, removed } = memory.changes();
    const saved: Array<[string, Uint8Array]> = [];
    let deletions = 0;
    try {
      for (const path of written) {
        const file = memory.take(path);
        if (!file || SCRATCH.test(path)) continue;
        const replaced = this.objectsOf(path);
        const pieces = await this.putPieces(file);
        put.push(...pieces);
        obsolete.push(...replaced);
        const objectId = pieces.length === 1 ? pieces[0]!.id : piecesId(pieces);
        await this.records.files.put(this.records.userId, { path, objectId, hash: await this.hash(file), size: file.length, seq: pieces[0]!.seq });
        saved.push([path, file]);
      }
      for (const path of removed) {
        if (!this.registry.has(path)) continue;
        obsolete.push(...this.objectsOf(path));
        await this.records.files.remove(this.records.userId, path);
      }

      deletions = this.deleting.size;
      await this.sendChanges();
      await this.pull();
      await this.refreshRegistry();
    } catch (err) {
      if (this.logParts === partsBefore) for (const piece of put) await this.removeFile(piece);
      throw err;
    }

    // What was sent is settled, unless it was written again meanwhile; scratch is never sent and is simply let go.
    const unchanged = saved.filter(([path, file]) => memory.take(path) === file).map(([path]) => path);
    memory.settle({ written: [...unchanged, ...written.filter(path => SCRATCH.test(path))], removed });
    // A kept file's pieces (a scan the person took in) are large and the vault has them now: they are not held in memory, whatever their number (`KEPT`).
    for (const path of unchanged) if (KEPT.test(path)) memory.evict(path);

    const threshold = this.tidy ? TIDY_AFTER : COMPACT_AFTER;
    // A new snapshot costs as much as the records are large, so it waits for a save that brings no deletion of its own: several in a row cost one.
    const forget = !this.older && !this.forgetLater && this.deleting.size === deletions && this.holdsDeleted();
    if (forget || this.open.size >= threshold) {
      this.tidy = false;
      await this.compact(forget, threshold).catch(err => {
        if ((err as Error)?.name === 'ConflictError') return;
        if (!forget) throw err;
        this.forgetLater = true;
        console.warn('what was deleted is still in the vault until the next start:', (err as Error)?.message);
      });
    }

    // Only now is nothing pointing at the old objects. A failure here leaves garbage, not a broken vault.
    for (const old of obsolete) await this.removeFile(old);
  }

  /**
   * Removes the files of these records the vault holds and no registry entry names, a week old or more (`SWEEP_AFTER_MS`), in the save queue. Only
   * `blob` objects of this person, each with the sequence the vault listed, and only from a device that may write them (never a reader's), and not
   * while the vault shows less than this device remembers (S-107). The week is counted on the server's clock (this device's `now` and its offset from
   * the server, which no wrong clock here moves), and never past a day after the newest object the vault listed. An entry this version cannot read, or
   * one of a form it does not know (a later `q:` list), could name anything, so then nothing is removed; neither is an object whose time the vault did
   * not give. At most `SWEEP_MAX` removals are tried in a pass, whether or not the vault takes them. Answers how many went.
   */
  sweep(now = Date.now()): Promise<number> {
    const run = this.busy.then(() => this.sweepNow(now));
    this.busy = run.then(() => undefined, () => undefined);
    return run;
  }

  private async sweepNow(deviceNow: number): Promise<number> {
    if (this.readOnly || this.older || this.store.oldKey?.()) return 0;
    // Every entry as the records hold it now, read apart from the registry the file layer reads (which is never emptied while a file is read).
    const named = new Set<string>();
    for (const { path, ...had } of await this.records.files.list(this.records.userId)) {
      if (!had.objectId) continue;
      try {
        // A list this version reads, or one object's id as every file saved before pieces was named; any other form is one it does not know.
        if (!had.objectId.startsWith(PIECES) && !PIECE_ID.test(had.objectId)) throw new Error('a form of entry this version does not know');
        for (const piece of piecesOf(had.objectId, had.seq)) named.add(piece.id);
      } catch (err) {
        console.warn(`the vault is not swept: the entry of ${path} is not one this version reads (${(err as Error)?.message})`);
        return 0;
      }
    }
    // The server's time, not this device's: a clock set days ahead must not make another device's pieces old before the change naming them is sent.
    const timed = [...this.objects.values()].flatMap(m => [m.created_at, m.updated_at]).map(t => Date.parse(t ?? '')).filter(Number.isFinite);
    const newest = timed.length > 0 ? Math.max(...timed) : null;
    const serverNow = Math.min(deviceNow + currentClockOffset(), newest === null ? Infinity : newest + 86_400_000);
    let removed = 0;
    let tried = 0;
    for (const meta of [...this.objects.values()]) {
      if (tried >= SWEEP_MAX) break;
      if (meta.kind !== 'blob' || meta.profile_id !== this.profileId || meta.deleted || named.has(meta.id)) continue;
      // The later of the times the vault gave; none at all, and it is left.
      const times = [meta.created_at, meta.updated_at].map(t => Date.parse(t ?? '')).filter(Number.isFinite);
      if (times.length === 0 || serverNow - Math.max(...times) < SWEEP_AFTER_MS) continue;
      tried++;
      await this.removeFile({ id: meta.id, seq: meta.seq });
      if (!this.objects.has(meta.id)) removed++;
    }
    // A count, never what the files were.
    if (removed > 0) console.debug('[core] vault swept', { removed });
    return removed;
  }

  /** Remembers what a listing of the vault showed. */
  private know(objects: ObjectMeta[]): void {
    for (const meta of objects) {
      if (meta.deleted) this.objects.delete(meta.id);
      else this.objects.set(meta.id, meta);
    }
  }

  /**
   * The objects a file's registry entry names. An entry this version cannot read (a newer form, or damaged) names none: its objects are left
   * where they are, said in the log, and the save goes on, so one bad row never stops this device saving.
   */
  private objectsOf(path: string): Piece[] {
    const had = this.registry.get(path);
    if (!had) return [];
    try {
      return piecesOf(had.objectId, had.seq);
    } catch (err) {
      console.warn(`the objects of ${path} are left in the vault:`, (err as Error)?.message);
      return [];
    }
  }

  /**
   * Removes one of a file's objects, with the sequence number the vault last listed for it, and only if the vault lists it as a file of these
   * records (an id it does not list, or an object of another kind or person, is left alone). Best effort: what is not removed is garbage.
   */
  private async removeFile(piece: Piece): Promise<void> {
    const meta = this.objects.get(piece.id);
    if (!meta || meta.kind !== 'blob' || meta.profile_id !== this.profileId) return;
    try {
      await this.store.remove(piece.id, meta.seq);
      this.objects.delete(piece.id);
    } catch { /* garbage, not a broken vault */ }
  }

  /**
   * Saves a file as one object, or in pieces of `PIECE_BYTES` when it is larger. A piece the vault refuses removes the pieces already saved;
   * a dropped connection or a tab closed part-way can still leave pieces that nothing names, as it could leave a whole file before.
   */
  private async putPieces(file: Uint8Array): Promise<Piece[]> {
    const pieces: Piece[] = [];
    try {
      for (let at = 0; at === 0 || at < file.length; at += PIECE_BYTES) {
        const id = await this.newId();
        const seq = await this.store.put('blob', id, file.subarray(at, at + PIECE_BYTES), 0);
        pieces.push({ id, seq });
        this.objects.set(id, { id, profile_id: this.profileId, kind: 'blob', seq, deleted: false });
      }
    } catch (err) {
      for (const piece of pieces) await this.removeFile(piece);
      throw err;
    }
    return pieces;
  }

  /** What other devices have written since this one last looked, and a newer snapshot if one was made. */
  private async pull(): Promise<void> {
    const { objects } = await this.store.list(this.seen);
    this.know(objects);
    if (objects.some(o => o.kind === 'profile')) this.onPeople?.();
    const index = objects.find(o => o.id === this.indexId && !o.deleted);
    const incoming: Change[] = [];
    if (index && index.seq !== this.indexSeq) {
      const got = await this.store.get(this.indexId, 'library');
      const next = JSON.parse(text(got.plaintext)) as IndexV2;
      if (next.v === 2) {
        const known = new Set(this.index.snapshot.map(p => p.id));
        // A partial part made of segments this device already applied adds nothing: it is not downloaded.
        const fresh = next.snapshot.filter(p => !known.has(p.id) && !(p.of && p.of.every(id => this.applied.has(id))));
        for (const change of await this.readParts(fresh)) incoming.push(change);
        this.index = next;
        this.indexSeq = got.seq;
        for (const id of next.covers) { this.open.delete(id); this.openChanges.delete(id); }
      }
    }
    for (const change of await this.pullSegments(objects)) incoming.push(change);
    // What could not be applied before comes first: those changes are counted as seen and would not be fetched again.
    if (this.unapplied.length > 0) incoming.unshift(...this.unapplied);
    if (incoming.length > 0) {
      // A change is applied outside any transaction; if a request is in the middle of one, the changes wait here and the next save applies them.
      let n: number;
      try {
        n = await this.records.changes.apply(incoming);
      } catch (err) {
        this.unapplied = incoming;
        throw err;
      }
      this.unapplied = [];
      // What the guide marked (a tip shown, the first steps put away) changes nothing on screen: it is taken in without telling the person (T-95).
      if (n > 0 && incoming.some(c => !QUIET.has(c.t))) this.onChanged?.();
    }
    // What was written here is in the vault by now, so it counts; what a reader's device wrote stays on it and does not.
    await this.checkFreshness(this.seen, this.readOnly ? this.newest : this.records.changes.newest());
  }

  /**
   * Folds the segments held. Into one partial part (their own changes) unless enough of those have gathered, or `force` says to, or a segment's
   * changes are not at hand: then into a new snapshot of everything, which replaces every part. `force` writes even when few wait.
   */
  private async compact(force: boolean, threshold = COMPACT_AFTER): Promise<void> {
    if (!force && this.open.size < threshold) return;
    // Writes made while this save was waiting on the vault are sent first, so the part holds nothing a segment does not.
    await this.sendChanges();
    const folded = [...this.open.entries()];
    const partials = this.index.snapshot.filter(p => p.of).length;
    const complete = folded.every(([id]) => this.openChanges.has(id));
    const whole = force || partials >= MAX_PARTIAL || !complete;

    const made: Part[] = [];
    if (whole) {
      for (const group of chunks(await this.records.changes.dump())) made.push(await this.putJson('bundle', { v: 1, changes: group }));
    } else {
      const own: Change[] = [];
      for (const [id] of folded) for (const change of this.openChanges.get(id)!) own.push(change);
      const of = folded.map(([id]) => id);
      for (const group of chunks(own)) made.push({ ...(await this.putJson('bundle', { v: 1, changes: group })), of });
    }
    const next: IndexV2 = {
      v: 2,
      snapshot: whole ? made : [...this.index.snapshot, ...made],
      covers: whole ? folded.map(([id]) => id) : [...this.index.covers, ...folded.map(([id]) => id)],
    };
    let seq: number;
    try {
      seq = await this.store.put('library', this.indexId, bytes(JSON.stringify(next)), this.indexSeq);
    } catch (err) {
      for (const part of made) await this.store.remove(part.id, part.seq).catch(() => undefined);
      throw err;
    }
    const before = this.index.snapshot;
    this.index = next;
    this.indexSeq = seq;
    this.open.clear();
    this.openChanges.clear();
    if (whole) for (const part of before) await this.store.remove(part.id, part.seq).catch(() => undefined);
    for (const [id, s] of folded) await this.store.remove(id, s).catch(() => undefined);
  }
}
