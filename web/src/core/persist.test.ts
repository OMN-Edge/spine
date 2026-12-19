import { describe, it, expect, beforeEach } from 'vitest';
import { PIECE_BYTES, Persistence, SWEEP_MAX, piecesOf, type Freshness, type ObjectStore, type ObjectMeta } from './persist';
import { observeServerClock, resetServerClock } from 'spine-core/store/sync';
import { memory, browserFiles as fsPort } from './shims/fs';
import fs from './shims/fs';
import { takeInStudy, type StudyDeps } from '../study-take';
import { INBOX, STUDY, sealStudy } from '../testing/study-seal';
import { openDeviceStore } from './device-store';
import type { Store } from 'spine-core/store/types';

const USER = 'device';
const PROFILE = 'profile-aaaaaaaa';

/** The vault as a Map, with the sequence numbers and the conflict rule of the real one. */
function fakeVault() {
  const objects = new Map<string, { kind: string; profile: string; data: Uint8Array; seq: number; deleted: boolean }>();
  /** When the vault was given an object, where a test sets it: listed as `created_at`, as the server lists it. */
  const times = new Map<string, string>();
  let counter = 0;
  const log = { puts: [] as string[], removes: [] as string[], gets: [] as string[], syncs: 0 };
  const store: ObjectStore = {
    async put(kind, id, data, baseSeq) {
      const have = objects.get(id);
      if ((have?.seq ?? 0) !== baseSeq) throw Object.assign(new Error('conflict'), { name: 'ConflictError' });
      objects.set(id, { kind, profile: PROFILE, data: Uint8Array.from(data), seq: ++counter, deleted: false });
      log.puts.push(kind);
      return counter;
    },
    async get(id, kind) {
      const o = objects.get(id);
      log.gets.push(id);
      if (!o || o.kind !== kind || o.deleted) throw Object.assign(new Error('not found'), { status: 404 });
      return { plaintext: Uint8Array.from(o.data), seq: o.seq };
    },
    getSync(id, kind) {
      const o = objects.get(id);
      log.syncs++;
      if (!o || o.kind !== kind) throw new Error('not found');
      return Uint8Array.from(o.data);
    },
    async remove(id, base) {
      const have = objects.get(id);
      if (have?.seq !== base) throw new Error('conflict');
      objects.delete(id);
      log.removes.push(id);
    },
    async list(since) {
      const metas: ObjectMeta[] = [...objects.entries()].filter(([, o]) => o.seq > since).map(([id, o]) => ({ id, profile_id: o.profile, kind: o.kind, seq: o.seq, deleted: o.deleted, ...(times.has(id) ? { created_at: times.get(id) } : {}) }));
      return { objects: metas };
    },
  };
  /** What a new key does on the server (rotateTx): every live object is written again, under a new sequence number. */
  const renumber = () => { for (const o of objects.values()) if (!o.deleted) o.seq = ++counter; };
  return { objects, log, store, renumber, times };
}

let n = 0;
const newId = async () => `id-${++n}-xxxxxxxx`;

/** One device: a store of its own over its own database, and the layer that saves it. */
async function device(store: ObjectStore, freshness: Freshness | null = null, readOnly = false): Promise<{ db: Store; p: Persistence; changed: number[] }> {
  const db = openDeviceStore();
  await db.users.create({ id: USER, email: 'device@local', passwordHash: 'x', createdAt: 'now', verifiedAt: 'now', consent: undefined, starterTags: false });
  const p = new Persistence(store, PROFILE, `ix-${PROFILE}`, newId, { changes: db.changes, files: db.files, userId: USER }, freshness, readOnly);
  const changed: number[] = [];
  p.onChanged = () => changed.push(1);
  return { db, p, changed };
}

async function addDoc(db: Store, id: string, title: string) {
  await db.sourceFiles.create(USER, { id: `s-${id}`, uploadedAt: 'now', originalFilename: 'a.pdf', filePath: '/data/originals/a.pdf', mimeType: 'application/pdf', checksum: id });
  await db.documents.create(USER, { id, sourceFileId: `s-${id}`, pageStart: 1, pageEnd: 1, docDate: '2026-01-01', provider: null, docType: 'lab_result', aiSummary: title });
}

describe('what the device keeps in the vault', () => {
  beforeEach(() => { memory.clear(); n = 0; });

  it('starts empty, then gives back what was saved on a new device', async () => {
    const { store } = fakeVault();
    const first = await device(store);
    expect((await first.p.load()).empty).toBe(true);
    await addDoc(first.db, 'd1', 'amlodipine');
    await first.db.tags.setForDocument(USER, 'd1', ['cardio']);
    await first.p.save();

    const second = await device(store);
    await second.p.load();
    expect((await second.db.documents.findFor(USER, 'd1'))?.ai_summary).toBe('amlodipine');
    expect(await second.db.tags.namesForDocument(USER, 'd1')).toEqual(['cardio']);
  });

  it('says when a person was added, changed or removed elsewhere, and not otherwise', async () => {
    const { store, objects } = fakeVault();
    const d = await device(store);
    const people: number[] = [];
    d.p.onPeople = () => people.push(1);
    await d.p.load();
    await addDoc(d.db, 'd1', 'amlodipine');
    await d.p.save();
    expect(people).toEqual([]); // the records' own objects are not people
    // Another device, or the person taking their records over, changes a profile record: the next look sees it.
    objects.set('profile-bbbbbbbb', { kind: 'profile', profile: 'profile-bbbbbbbb', data: new Uint8Array(), seq: 1000, deleted: true });
    await addDoc(d.db, 'd2', 'ferritin');
    await d.p.save();
    expect(people).toEqual([1]);
    await addDoc(d.db, 'd3', 'lipids');
    await d.p.save();
    expect(people).toEqual([1]); // seen once
  });

  it('writes a segment for a save and nothing for a save with nothing new', async () => {
    const { store, log } = fakeVault();
    const d = await device(store);
    await d.p.load();
    await addDoc(d.db, 'd1', 'one');
    await d.p.save();
    expect(log.puts.filter(k => k === 'log')).toHaveLength(1);
    log.puts.length = 0;
    await d.p.save();
    expect(log.puts).toEqual([]);
  });

  it('does not say the records changed when another device only marked a tip as shown', async () => {
    const { store } = fakeVault();
    const one = await device(store);
    const two = await device(store);
    await one.p.load(); await two.p.load();
    await two.db.guide.shown(USER, 'checklist', '2026-11-28T10:00:00Z');
    await two.p.save();
    await one.p.save();
    expect(one.changed).toEqual([]);
    await addDoc(two.db, 'd9', 'lipids');
    await two.p.save();
    await one.p.save();
    expect(one.changed).toEqual([1]);
  });

  it('keeps another device’s changes it could not apply, and applies them and says so at the next save', async () => {
    // Between sending its own changes and applying the others', a request can start a transaction on this device, and applying is refused:
    // the changes were already counted as seen, and stayed out until the app was opened again (two devices editing at once, CI, 2026-12-07).
    const { store } = fakeVault();
    const one = await device(store);
    const two = await device(store);
    await one.p.load(); await two.p.load();
    await addDoc(two.db, 'd7', 'ferritin');
    await two.p.save();
    const apply = one.db.changes.apply.bind(one.db.changes);
    let refuse = true;
    one.db.changes.apply = async changes => { if (refuse) { refuse = false; throw new Error('changes cannot be applied inside a transaction'); } return apply(changes); };
    await expect(one.p.save()).rejects.toThrow('inside a transaction');
    expect(await one.db.documents.findFor(USER, 'd7')).toBeNull();
    await one.p.save();
    expect((await one.db.documents.findFor(USER, 'd7'))?.ai_summary).toBe('ferritin');
    expect(one.changed).toEqual([1]);
  });

  it('records opened to read only send nothing and keep nothing waiting, and still take in what others write', async () => {
    const { store, log } = fakeVault();
    const owner = await device(store);
    await owner.p.load();
    await addDoc(owner.db, 'd1', 'amlodipine');
    await owner.p.save();

    const reader = await device(store, null, true);
    await reader.p.load();
    log.puts.length = 0;
    // What the core works out on its own while the records are open is written to the device's store, as for anyone.
    await reader.db.tags.setForDocument(USER, 'd1', ['worked-out']);
    await reader.p.save();
    expect(log.puts).toEqual([]);
    expect(await reader.db.changes.pending()).toBe(false);
    expect(reader.p.waiting).toBe(false);

    await addDoc(owner.db, 'd2', 'ferritin');
    await owner.p.save();
    await reader.p.save();
    expect((await reader.db.documents.findFor(USER, 'd2'))?.ai_summary).toBe('ferritin');
  });

  it('a save that fails keeps the changes it had taken out of the log, and sends them with the next one', async () => {
    const { store } = fakeVault();
    let offline = false;
    const flaky: ObjectStore = { ...store, put: (...args) => { if (offline) throw new Error('offline'); return store.put(...args); } };
    const a = await device(flaky);
    await a.p.load();
    await addDoc(a.db, 'd1', 'amlodipine');
    offline = true;
    await expect(a.p.save()).rejects.toThrow('offline');
    // The log has handed the changes over and forgotten them: only the persistence layer still has them.
    expect(a.p.waiting).toBe(true);
    await expect(a.p.save()).rejects.toThrow('offline');
    expect(a.p.waiting).toBe(true);

    offline = false;
    await a.p.save();
    expect(a.p.waiting).toBe(false);

    const b = await device(store);
    await b.p.load();
    expect((await b.db.documents.findFor(USER, 'd1'))?.ai_summary).toBe('amlodipine');
  });

  it('reads the server’s clock right before it stamps the changes, not before', async () => {
    const { store } = fakeVault();
    const events: string[] = [];
    const watched: ObjectStore = {
      ...store,
      list: async since => { events.push('read the clock'); return store.list(since); },
      put: async (...args) => { events.push(`put ${args[0]}`); return store.put(...args); },
    };
    const a = await device(watched);
    await a.p.load();
    await addDoc(a.db, 'd1', 'one');
    events.length = 0;
    await a.p.save();
    expect(events.indexOf('read the clock')).toBeGreaterThanOrEqual(0);
    expect(events.indexOf('read the clock')).toBeLessThan(events.indexOf('put log'));
  });

  it('out of reach of the vault leaves the changes unstamped in the log, and stamps them on the clock read when it is back', async () => {
    resetServerClock();
    try {
      const { store } = fakeVault();
      let offline = false;
      const hour = 3_600_000;
      const reaching: ObjectStore = {
        ...store,
        async list(since) {
          if (offline) throw new Error('offline');
          // the server says it is an hour later than this device thinks
          const sent = Date.now();
          observeServerClock(new Date(sent + hour).toUTCString(), sent, sent + 50);
          return store.list(since);
        },
      };
      const a = await device(reaching);
      await a.p.load();
      offline = true;
      await addDoc(a.db, 'd1', 'written offline');
      await expect(a.p.save()).rejects.toThrow('offline');
      expect(a.p.waiting).toBe(false); // nothing was taken out of the log
      expect(await a.db.changes.pending()).toBe(true);

      offline = false;
      await a.p.save();
      expect(await a.db.changes.pending()).toBe(false);
      const b = await device(store);
      await b.p.load();
      const stamp = (await b.db.changes.dump()).find(c => c.t === 'documents' && c.r !== null)!.h;
      // on the server's clock, which was an hour ahead of this device's, and not on the device's own
      expect(Math.abs(Number(stamp.slice(0, 14)) - (Date.now() + hour))).toBeLessThan(60_000);
    } finally { resetServerClock(); }
  });

  it('two devices that write and save see each other’s writes, and neither is lost', async () => {
    const { store } = fakeVault();
    const a = await device(store);
    const b = await device(store);
    await a.p.load(); await b.p.load();
    await addDoc(a.db, 'from-a', 'a');
    await addDoc(b.db, 'from-b', 'b');
    await a.p.save(); await b.p.save();
    await a.p.save(); // looks for what b wrote
    for (const d of [a, b]) {
      expect(await d.db.documents.findFor(USER, 'from-a')).not.toBeNull();
      expect(await d.db.documents.findFor(USER, 'from-b')).not.toBeNull();
    }
    expect(a.changed.length + b.changed.length).toBeGreaterThan(0);
  });

  it('folds many segments into a snapshot, removes them, and a new device starts from the snapshot', async () => {
    const { store, objects } = fakeVault();
    const a = await device(store);
    await a.p.load();
    for (let i = 0; i < 45; i++) { await addDoc(a.db, `d${i}`, `doc ${i}`); await a.p.save(); }
    const kinds = [...objects.values()].map(o => o.kind);
    expect(kinds.filter(k => k === 'library')).toHaveLength(1);
    expect(kinds.filter(k => k === 'log').length).toBeLessThan(10);
    expect(kinds).toContain('bundle');

    const b = await device(store);
    await b.p.load();
    expect((await b.db.documents.findFor(USER, 'd0'))?.ai_summary).toBe('doc 0');
    expect((await b.db.documents.findFor(USER, 'd44'))?.ai_summary).toBe('doc 44');
  });

  it('a device that was away through a compaction catches up from the new snapshot', async () => {
    const { store } = fakeVault();
    const a = await device(store);
    const b = await device(store);
    await a.p.load(); await b.p.load();
    await addDoc(b.db, 'early', 'b before');
    await b.p.save();
    for (let i = 0; i < 45; i++) { await addDoc(a.db, `d${i}`, `doc ${i}`); await a.p.save(); }
    await b.p.save(); // finds the snapshot and what was folded into it
    expect(await b.db.documents.findFor(USER, 'd10')).not.toBeNull();
    const c = await device(store);
    await c.p.load();
    expect(await c.db.documents.findFor(USER, 'early')).not.toBeNull(); // b's write was folded in, not lost
  });

  /** The index the vault holds: which parts, and which of them are partial. */
  const indexOf = (objects: Map<string, { kind: string; data: Uint8Array }>) => {
    const o = [...objects.entries()].find(([, v]) => v.kind === 'library')!;
    return JSON.parse(new TextDecoder().decode(o[1].data)) as { snapshot: Array<{ id: string; of?: string[] }>; covers: string[] };
  };
  const bundleBytes = (objects: Map<string, { kind: string; data: Uint8Array }>) => [...objects.values()].filter(o => o.kind === 'bundle').map(o => o.data.length);

  it('folds waiting segments into a small part, not a rewrite of everything', async () => {
    const { store, objects } = fakeVault();
    const a = await device(store);
    await a.p.load();
    for (let i = 0; i < 30; i++) { await addDoc(a.db, `d${i}`, `doc ${'x'.repeat(2000)} ${i}`); await a.p.save(); }
    await (a.p as unknown as { compact(force: boolean): Promise<void> }).compact(true); // a snapshot of everything to start from
    const whole = Math.max(...bundleBytes(objects));
    const before = new Set([...objects.keys()]);
    for (let i = 30; i < 41; i++) { await addDoc(a.db, `d${i}`, `doc ${i}`); await a.p.save(); }
    const index = indexOf(objects);
    const added = [...objects.entries()].filter(([id, o]) => o.kind === 'bundle' && !before.has(id));
    expect(added.length).toBeGreaterThan(0);
    expect(added.every(([, o]) => o.data.length < whole / 2)).toBe(true); // what changed, not the archive
    expect(index.snapshot.some(part => part.of)).toBe(true);
    expect(index.snapshot.some(part => !part.of)).toBe(true); // the earlier snapshot is still named

    const b = await device(store);
    await b.p.load();
    for (const i of [0, 29, 40]) expect(await b.db.documents.findFor(USER, `d${i}`)).not.toBeNull();
  });

  it('does not download a partial part made of segments this device wrote or already applied', async () => {
    const { store, log, objects } = fakeVault();
    const b = await device(store);
    await b.p.load();
    for (let i = 0; i < 5; i++) { await addDoc(b.db, `d${i}`, `doc ${i}`); await b.p.save(); }
    // another device opens, finds five loose segments and folds them
    const a = await device(store);
    await a.p.load();
    await a.p.save();
    expect(indexOf(objects).snapshot.some(part => part.of)).toBe(true);
    const gets = log.gets.length;
    await b.p.save(); // finds the index with a part made of what b wrote
    const read = log.gets.slice(gets);
    expect(read.filter(id => id.startsWith('ix-'))).toHaveLength(1); // the index
    expect(read.filter(id => id.startsWith('id-'))).toHaveLength(0); // and no part, nor segment
    const c = await device(store);
    await c.p.load();
    for (let i = 0; i < 5; i++) expect(await c.db.documents.findFor(USER, `d${i}`)).not.toBeNull();
  });

  it('leaves nothing of a deleted upload in the vault, for one new snapshot however many were deleted (S-130)', async () => {
    const { store, objects, log } = fakeVault();
    const holding = (text: string) => [...objects.values()].filter(o => new TextDecoder().decode(o.data).includes(text)).length;
    const d = await device(store);
    await d.p.load();
    for (const id of ['d1', 'd2', 'd3']) { await addDoc(d.db, id, `gone-${id}`); await d.p.save(); }
    await addDoc(d.db, 'd4', 'kept'); await d.p.save();
    log.puts.length = 0;
    for (const id of ['d1', 'd2', 'd3']) { await d.db.sourceFiles.delete(USER, `s-${id}`); await d.p.save(); }
    expect(log.puts).not.toContain('bundle'); // not one for each
    await d.p.save();
    expect(holding('gone-')).toBe(0);
    expect(log.puts.filter(k => k === 'library')).toHaveLength(1);
    log.puts.length = 0;
    await d.p.save(); await addDoc(d.db, 'd5', 'later'); await d.p.save();
    expect(log.puts).toEqual(['log']); // and no more after it
    const other = await device(store);
    await other.p.load();
    expect((await other.db.documents.findFor(USER, 'd4'))?.ai_summary).toBe('kept');
    expect(await other.db.documents.findFor(USER, 'd1')).toBeNull();
  });

  it('forgets what was deleted just before the page closed, at the next start (S-130)', async () => {
    const { store, objects } = fakeVault();
    const d = await device(store);
    await d.p.load();
    await addDoc(d.db, 'd1', 'gone-d1'); await d.p.save();
    await d.db.sourceFiles.delete(USER, 's-d1'); await d.p.save();
    const next = await device(store);
    await next.p.load(); await next.p.save();
    expect([...objects.values()].some(o => new TextDecoder().decode(o.data).includes('gone-d1'))).toBe(false);
  });

  it('writes a new snapshot of everything once enough partial parts have gathered', async () => {
    const { store, objects } = fakeVault();
    const a = await device(store);
    await a.p.load();
    for (let i = 0; i < 100; i++) { await addDoc(a.db, `d${i}`, `doc ${i}`); await a.p.save(); }
    const index = indexOf(objects);
    expect(index.snapshot.filter(part => part.of).length).toBeLessThanOrEqual(6);
    expect(bundleBytes(objects).length).toBeLessThan(10); // old parts are removed with the snapshot they were folded into
    const b = await device(store);
    await b.p.load();
    for (const i of [0, 50, 99]) expect(await b.db.documents.findFor(USER, `d${i}`)).not.toBeNull();
  });

  it('folds loose segments on the first save after a load that found several', async () => {
    const { store, objects } = fakeVault();
    const a = await device(store);
    await a.p.load();
    for (let i = 0; i < 5; i++) { await addDoc(a.db, `d${i}`, `doc ${i}`); await a.p.save(); }
    const logs = () => [...objects.values()].filter(o => o.kind === 'log').length;
    expect(logs()).toBe(5);
    const b = await device(store);
    await b.p.load();
    await b.p.save();
    expect(logs()).toBe(0);
    const c = await device(store);
    await c.p.load();
    expect(await c.db.documents.findFor(USER, 'd4')).not.toBeNull();
  });

  it('keeps files apart from the records and brings one in only when asked', async () => {
    const { store } = fakeVault();
    const first = await device(store);
    await first.p.load();
    fs.mkdirSync('/data/originals', { recursive: true });
    fs.writeFileSync('/data/originals/a.pdf', new Uint8Array([1, 2, 3, 4]));
    fs.mkdirSync('/data/tmp', { recursive: true });
    fs.writeFileSync('/data/tmp/scratch', 'x');
    await first.p.save();
    expect(memory.changes().written).toEqual([]); // saved ones are settled; scratch is dropped, not kept

    // a new page, as after unlocking: nothing in memory
    memory.clear();
    const fresh = await device(store);
    await fresh.p.load();
    expect(fs.existsSync('/data/originals/a.pdf')).toBe(true);
    expect(fs.statSync('/data/originals/a.pdf').size).toBe(4);
    expect(memory.isResident('/data/originals/a.pdf')).toBe(false);
    expect([...(fs.readFileSync('/data/originals/a.pdf') as Buffer)]).toEqual([1, 2, 3, 4]);
    expect(memory.isResident('/data/originals/a.pdf')).toBe(true);
    expect(fs.existsSync('/data/tmp/scratch')).toBe(false);
  });

  // Cloud Run refuses a request over 32 MiB: a file larger than a piece is saved in pieces, none larger than `PIECE_BYTES`.
  describe('a file larger than a piece', () => {
    const big = () => { const b = new Uint8Array(PIECE_BYTES * 2 + 5); for (let i = 0; i < b.length; i += 4093) b[i] = (i / 4093) % 251; b[b.length - 1] = 7; return b; };
    const blobs = (objects: Map<string, { kind: string; data: Uint8Array }>) => [...objects.values()].filter(o => o.kind === 'blob');

    it('does not keep a kept file’s pieces in memory once they are saved, and gives each back from the vault, while an ordinary file stays', async () => {
      const { store, objects } = fakeVault();
      const first = await device(store);
      await first.p.load();
      fs.mkdirSync('/data/kept/device/study-0123456789abcdef', { recursive: true });
      fs.mkdirSync('/data/originals', { recursive: true });
      const paths = [0, 1, 2].map(n => `/data/kept/device/study-0123456789abcdef/000${n}`);
      for (const [n, path] of paths.entries()) fs.writeFileSync(path, new Uint8Array(PIECE_BYTES).fill(n + 1));
      fs.writeFileSync('/data/originals/small.pdf', new Uint8Array([1, 2, 3]));
      expect(paths.every(p => memory.isResident(p))).toBe(true);
      await first.p.save();
      // Three pieces of sixteen megabytes are in the vault, and none is held in memory; the small original is.
      expect(blobs(objects).map(o => o.data.length)).toEqual([PIECE_BYTES, PIECE_BYTES, PIECE_BYTES, 3]);
      expect(paths.map(p => memory.isResident(p))).toEqual([false, false, false]);
      expect(memory.isResident('/data/originals/small.pdf')).toBe(true);
      // Read back, one piece is fetched from the vault, and let go again when the reader is done.
      for (const [n, path] of paths.entries()) {
        const chunks: Uint8Array[] = [];
        for await (const c of fsPort.readStream(path)) { chunks.push(c); expect(c.length).toBe(PIECE_BYTES); expect(c[0]).toBe(n + 1); }
        expect(memory.isResident(path)).toBe(false);
      }
    });

    it('takes a whole study in over the real file layer and a real save, and no more than one piece is ever in memory', async () => {
      const { store, objects } = fakeVault();
      const first = await device(store);
      await first.p.load();
      const content = new Uint8Array(2 * PIECE_BYTES + 4 * 1024 * 1024 + 99).map((_, i) => (i * 7 + (i >> 9)) & 0xff);
      const made = await sealStudy(content);
      const id = 'study-0123456789abcdef';
      fs.mkdirSync(`/data/kept/device/${id}`, { recursive: true });
      const residentPieces = () => [0, 1, 2].filter(n => memory.isResident(`/data/kept/device/${id}/000${n}`)).length;
      let most = 0;
      const deps: StudyDeps = {
        sealedSize: async () => made.sealed.length,
        range: async (start, end) => made.sealed.slice(start, end + 1),
        accept: async () => ({ held: [] }),
        // The core's route: the piece is written as a file of the vault and saved before the next is made.
        piece: async (n, bytes) => {
          fs.writeFileSync(`/data/kept/device/${id}/000${n}`, bytes);
          most = Math.max(most, residentPieces());
          await first.p.save();
          expect(residentPieces()).toBe(0);
        },
        finish: async () => undefined, discard: async () => undefined, taken: async () => undefined,
      };
      await takeInStudy({ id, size: content.length, pieces: 3, offer: { inbox: INBOX, study: STUDY, key: made.key, hash: made.hash, chunks: made.chunks, sealed: made.sealed.length } }, deps);
      expect(most).toBe(1);
      expect(blobs(objects).map(o => o.data.length)).toEqual([PIECE_BYTES, PIECE_BYTES, 4 * 1024 * 1024 + 99]);
    });

    it('holds at most one piece in memory while a whole study is taken in, a piece saved to the vault before the next is made', async () => {
      const { store, objects } = fakeVault();
      const first = await device(store);
      await first.p.load();
      fs.mkdirSync('/data/kept/device/study-fedcba9876543210', { recursive: true });
      const residentKept = () => [0, 1, 2].filter(n => memory.isResident(`/data/kept/device/study-fedcba9876543210/000${n}`)).length;
      let most = 0;
      for (let n = 0; n < 3; n++) {
        fs.writeFileSync(`/data/kept/device/study-fedcba9876543210/000${n}`, new Uint8Array(PIECE_BYTES).fill(n + 1));
        most = Math.max(most, residentKept());
        await first.p.save();
      }
      expect(most).toBe(1);
      expect(residentKept()).toBe(0);
      expect(blobs(objects)).toHaveLength(3);
    });

    it('is saved as several objects, none larger than a piece, and another device reads it back the same', async () => {
      const { store, objects } = fakeVault();
      const first = await device(store);
      await first.p.load();
      const file = big();
      fs.mkdirSync('/data/originals', { recursive: true });
      fs.writeFileSync('/data/originals/scan.pdf', file);
      await first.p.save();
      expect(blobs(objects).map(o => o.data.length)).toEqual([PIECE_BYTES, PIECE_BYTES, 5]);

      memory.clear();
      const other = await device(store);
      await other.p.load();
      expect(fs.statSync('/data/originals/scan.pdf').size).toBe(file.length);
      expect(Buffer.compare(fs.readFileSync('/data/originals/scan.pdf') as Buffer, Buffer.from(file))).toBe(0);
      // Brought in without the synchronous read too.
      memory.clear();
      const third = await device(store);
      await third.p.load();
      await third.p.ensure('/data/originals/scan.pdf');
      expect(memory.isResident('/data/originals/scan.pdf')).toBe(true);
      expect(Buffer.compare(fs.readFileSync('/data/originals/scan.pdf') as Buffer, Buffer.from(file))).toBe(0);
    });

    it('keeps a file of a piece or less as the one object it always was, and reads an entry saved before pieces existed', async () => {
      const { store, objects } = fakeVault();
      const first = await device(store);
      await first.p.load();
      fs.mkdirSync('/data/pages', { recursive: true });
      fs.writeFileSync('/data/pages/small.png', new Uint8Array(PIECE_BYTES));
      await first.p.save();
      const [entry] = await first.db.files.list(USER);
      expect(entry!.objectId.startsWith('p:')).toBe(false);
      expect(blobs(objects)).toHaveLength(1);
      expect(piecesOf('abc_-123', 4)).toEqual([{ id: 'abc_-123', seq: 4 }]);
    });

    it('takes every piece with it when it is removed or replaced', async () => {
      const { store, objects } = fakeVault();
      const first = await device(store);
      await first.p.load();
      fs.mkdirSync('/data/originals', { recursive: true });
      fs.writeFileSync('/data/originals/scan.pdf', big());
      await first.p.save();
      fs.writeFileSync('/data/originals/scan.pdf', big());
      await first.p.save();
      expect(blobs(objects)).toHaveLength(3);
      fs.rmSync('/data/originals/scan.pdf');
      await first.p.save();
      expect(blobs(objects)).toHaveLength(0);
    });

    it('is refused when a piece is missing or the pieces are out of order', async () => {
      const { store, objects } = fakeVault();
      const first = await device(store);
      await first.p.load();
      fs.mkdirSync('/data/originals', { recursive: true });
      fs.writeFileSync('/data/originals/scan.pdf', big());
      await first.p.save();
      const ids = piecesOf((await first.db.files.list(USER))[0]!.objectId, 0).map(p => p.id);
      expect(ids).toHaveLength(3);
      // Two pieces swapped: each is whole, but the file is not what was saved.
      const a = objects.get(ids[0]!)!, b = objects.get(ids[1]!)!;
      objects.set(ids[0]!, b); objects.set(ids[1]!, a);
      memory.clear();
      const swapped = await device(store);
      await swapped.p.load();
      expect(() => fs.readFileSync('/data/originals/scan.pdf')).toThrow(/not what was saved/);
      // One missing.
      objects.set(ids[0]!, a); objects.set(ids[1]!, b);
      objects.delete(ids[2]!);
      memory.clear();
      const missing = await device(store);
      await missing.p.load();
      expect(() => fs.readFileSync('/data/originals/scan.pdf')).toThrow();
    });

    it('refuses a list of pieces it does not read: a short id, a sequence that is not a number, more pieces than any file has', () => {
      expect(piecesOf('p:abcdefgh~1,ijklmnop~22', 0)).toEqual([{ id: 'abcdefgh', seq: 1 }, { id: 'ijklmnop', seq: 22 }]);
      for (const bad of ['p:abc~1', 'p:abcdefgh', 'p:abcdefgh~', 'p:abcdefgh~1~2', 'p:abcdefgh~-1', 'p:abcdefgh~1.5', 'p:abcdefgh~1e3', 'p:abcdefgh~1234567890123456', `p:${'a'.repeat(65)}~1`, 'p:abcdefgh~1,', `p:${Array.from({ length: 161 }, (_, i) => `piece${String(i).padStart(4, '0')}~${i}`).join(',')}`]) {
        expect(() => piecesOf(bad, 0), bad.slice(0, 40)).toThrow();
      }
    });

    it('goes on saving past an entry it cannot read, and leaves that entry\'s objects alone', async () => {
      const { store, objects } = fakeVault();
      const first = await device(store);
      await first.db.files.put(USER, { path: '/data/originals/new.pdf', objectId: 'p:abc~1~2', hash: 'x', size: 5, seq: 1 });
      await first.db.files.put(USER, { path: '/data/originals/old.pdf', objectId: 'p:abc~1~2', hash: 'x', size: 5, seq: 1 });
      await first.p.load();
      fs.mkdirSync('/data/originals', { recursive: true });
      fs.writeFileSync('/data/originals/new.pdf', new Uint8Array([1, 2, 3]));
      fs.rmSync('/data/originals/old.pdf');
      await first.p.save();
      expect(blobs(objects).map(o => [...o.data])).toEqual([[1, 2, 3]]);
      expect((await first.db.files.list(USER)).map(f => f.path)).toEqual(['/data/originals/new.pdf']);
    });

    it('removes a file\'s objects after a new key renumbered every object of the vault, a whole file and one in pieces', async () => {
      const { store, objects, renumber } = fakeVault();
      const first = await device(store);
      await first.p.load();
      fs.mkdirSync('/data/originals', { recursive: true });
      fs.writeFileSync('/data/originals/scan.pdf', big());
      fs.writeFileSync('/data/originals/small.pdf', new Uint8Array([4, 5]));
      await first.p.save();
      expect(blobs(objects)).toHaveLength(4);
      renumber();
      fs.rmSync('/data/originals/scan.pdf');
      fs.rmSync('/data/originals/small.pdf');
      await first.p.save();
      expect(blobs(objects)).toHaveLength(0);
    });

    it('takes back what a save put when it fails before the files are settled, so the next save leaves one copy', async () => {
      const { store, objects } = fakeVault();
      let fail = true;
      const flaky: ObjectStore = { ...store, async put(kind, id, data, base) { if (kind === 'log' && fail) { fail = false; throw new Error('the network went'); } return store.put(kind, id, data, base); } };
      const first = await device(flaky);
      await first.p.load();
      fs.mkdirSync('/data/originals', { recursive: true });
      fs.writeFileSync('/data/originals/scan.pdf', big());
      await expect(first.p.save()).rejects.toThrow(/network/);
      expect(blobs(objects)).toHaveLength(0);
      await first.p.save();
      expect(blobs(objects)).toHaveLength(3);
    });

    it('keeps what a save put once a log part naming it was sent, though the save fails after, so another device reads the file', async () => {
      const { store, objects } = fakeVault();
      let sent = false;
      const flaky: ObjectStore = {
        ...store,
        async put(kind, id, data, base) { const seq = await store.put(kind, id, data, base); if (kind === 'log') sent = true; return seq; },
        async list(since) { if (sent) throw new Error('the network went'); return store.list(since); },
      };
      const first = await device(flaky);
      await first.p.load();
      fs.mkdirSync('/data/originals', { recursive: true });
      fs.writeFileSync('/data/originals/scan.pdf', big());
      await expect(first.p.save()).rejects.toThrow(/network/);
      expect(blobs(objects)).toHaveLength(3);

      memory.clear();
      const fresh = await device(store);
      await fresh.p.load();
      expect((fs.readFileSync('/data/originals/scan.pdf') as Buffer).length).toBe(PIECE_BYTES * 2 + 5);
    });

    it('removes only files of these records: a row naming another kind of object does not make the device remove it', async () => {
      const { store, objects } = fakeVault();
      const seq = await store.put('profile' as never, 'profile-record-01', new Uint8Array([9]), 0);
      const first = await device(store);
      await first.db.files.put(USER, { path: '/data/originals/x.pdf', objectId: 'profile-record-01', hash: 'x', size: 1, seq });
      await first.p.load();
      fs.mkdirSync('/data/originals', { recursive: true });
      fs.writeFileSync('/data/originals/x.pdf', new Uint8Array([1]));
      await first.p.save();
      expect(objects.has('profile-record-01')).toBe(true);
    });

    it('leaves no piece behind when the vault does not take one', async () => {
      const { store, objects } = fakeVault();
      let puts = 0;
      const refusing: ObjectStore = { ...store, async put(kind, id, data, base) { if (kind === 'blob' && ++puts === 2) throw new Error('the vault is full'); return store.put(kind, id, data, base); } };
      const first = await device(refusing);
      await first.p.load();
      fs.mkdirSync('/data/originals', { recursive: true });
      fs.writeFileSync('/data/originals/scan.pdf', big());
      await expect(first.p.save()).rejects.toThrow(/full/);
      expect(blobs(objects)).toHaveLength(0);
    });
  });

  it('brings a file in on request without the synchronous read that holds everything else up', async () => {
    const { store, log } = fakeVault();
    const first = await device(store);
    await first.p.load();
    fs.mkdirSync('/data/pages', { recursive: true });
    fs.writeFileSync('/data/pages/a.png', new Uint8Array([9, 8, 7]));
    await first.p.save();
    memory.clear();
    const fresh = await device(store);
    await fresh.p.load();
    expect(memory.isResident('/data/pages/a.png')).toBe(false);
    await Promise.all([fresh.p.ensure('/data/pages/a.png'), fresh.p.ensure('/data/pages/a.png')]); // asked twice, fetched once
    expect(memory.isResident('/data/pages/a.png')).toBe(true);
    expect([...(fs.readFileSync('/data/pages/a.png') as Buffer)]).toEqual([9, 8, 7]);
    expect(log.syncs).toBe(0);
    await fresh.p.ensure('/data/pages/unknown.png'); // not a file of the vault: nothing happens
  });

  // A screen of page pictures asks for many files at once, and the server lets an account have a few reads open (SECURITY.md S-58): the device keeps its own asks to a few at a time,
  // so a screen of forty large pictures is read in turn and none is refused.
  it('fetches only a few files at once however many are asked for', async () => {
    const { store } = fakeVault();
    const first = await device(store);
    await first.p.load();
    fs.mkdirSync('/data/pages', { recursive: true });
    const paths = Array.from({ length: 20 }, (_, i) => `/data/pages/p${i}.png`);
    for (const [i, path] of paths.entries()) fs.writeFileSync(path, new Uint8Array([i, 1, 2]));
    await first.p.save();
    memory.clear();
    let open = 0; let most = 0;
    const slow: ObjectStore = { ...store, async get(id, kind) { open++; most = Math.max(most, open); try { await new Promise(r => setTimeout(r, 10)); return await store.get(id, kind); } finally { open--; } } };
    const fresh = await device(slow);
    await fresh.p.load();
    await Promise.all(paths.map(path => fresh.p.ensure(path)));
    expect(paths.every(path => memory.isResident(path))).toBe(true);
    expect(most).toBeGreaterThan(1);
    expect(most).toBeLessThanOrEqual(6);
  });

  it('does not put a fetched file over one that was written meanwhile', async () => {
    const { store } = fakeVault();
    const first = await device(store);
    await first.p.load();
    fs.mkdirSync('/data/pages', { recursive: true });
    fs.writeFileSync('/data/pages/a.png', new Uint8Array([1, 1, 1]));
    await first.p.save();
    memory.clear();
    const fresh = await device(store);
    await fresh.p.load();
    const fetching = fresh.p.ensure('/data/pages/a.png');
    fs.writeFileSync('/data/pages/a.png', new Uint8Array([2, 2]));
    await fetching;
    expect([...(fs.readFileSync('/data/pages/a.png') as Buffer)]).toEqual([2, 2]);
  });

  it('removes a file from the vault when it is deleted here', async () => {
    const { store, objects } = fakeVault();
    const d = await device(store);
    await d.p.load();
    fs.mkdirSync('/data/originals', { recursive: true });
    fs.writeFileSync('/data/originals/a.pdf', new Uint8Array([1]));
    await d.p.save();
    const blobs = () => [...objects.values()].filter(o => o.kind === 'blob').length;
    expect(blobs()).toBe(1);
    fs.rmSync('/data/originals/a.pdf');
    await d.p.save();
    expect(blobs()).toBe(0);
  });

  it('notices a snapshot part that is not what was saved', async () => {
    const { store, objects } = fakeVault();
    const a = await device(store);
    await a.p.load();
    for (let i = 0; i < 45; i++) { await addDoc(a.db, `d${i}`, `doc ${i}`); await a.p.save(); }
    for (const o of objects.values()) if (o.kind === 'bundle') o.data[0] ^= 1;
    const b = await device(store);
    await expect(b.p.load()).rejects.toThrow();
  });
});

/** SECURITY.md S-43: a device remembers how far the vault had got, so an earlier state is said, not shown as if it were the latest. */
// Files the vault holds that nothing names (a save cut off after its pieces went, a tab of an older version that could not remove a split file):
// removed after a week, only files of these records, only by a device that may write them.
describe('sweeping the vault of files nothing names', () => {
  beforeEach(() => memory.clear());
  const DAY = 86_400_000;
  const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();
  /** An object put straight into the vault, as a save cut off would leave it. */
  let extra = 10_000;
  const leave = (v: ReturnType<typeof fakeVault>, kind: string, days: number, profile = PROFILE) => {
    const id = `orphan-${++extra}-xxxxxxxx`;
    v.objects.set(id, { kind, profile, data: new Uint8Array([1, 2, 3]), seq: extra, deleted: false });
    v.times.set(id, ago(days));
    return id;
  };

  it('removes a file nothing names once it is a week old, and keeps a younger one, every named file whole or in pieces, and anything not a file', async () => {
    const v = fakeVault();
    const first = await device(v.store);
    await first.p.load();
    fs.mkdirSync('/data/originals', { recursive: true });
    fs.writeFileSync('/data/originals/small.pdf', new Uint8Array([4, 5, 6]));
    const big = new Uint8Array(PIECE_BYTES + 10);
    big[PIECE_BYTES + 3] = 9;
    fs.writeFileSync('/data/originals/big.pdf', big);
    await first.p.save();
    // Everything the vault holds is old now, the named files too.
    for (const id of v.objects.keys()) v.times.set(id, ago(30));
    const old = leave(v, 'blob', 9);
    const young = leave(v, 'blob', 2);
    leave(v, 'embedding', 0); // the vault's newest object is as new as the server's clock
    const notAFile = leave(v, 'embedding', 30);
    const someoneElse = leave(v, 'blob', 30, 'profile-bbbbbbbb');

    memory.clear();
    const later = await device(v.store);
    await later.p.load();
    await later.p.sweep();
    expect(v.objects.has(old)).toBe(false);
    expect(v.objects.has(young)).toBe(true);
    expect(v.objects.has(notAFile)).toBe(true);
    expect(v.objects.has(someoneElse)).toBe(true);
    expect([...(fs.readFileSync('/data/originals/small.pdf') as Buffer)]).toEqual([4, 5, 6]);
    expect((fs.readFileSync('/data/originals/big.pdf') as Buffer)[PIECE_BYTES + 3]).toBe(9);
  });

  it('removes nothing from a device let in to read only, nor where an entry is not one this version reads, nor what the vault gave no time for', async () => {
    const v = fakeVault();
    const first = await device(v.store);
    await first.p.load();
    const old = leave(v, 'blob', 30);
    leave(v, 'embedding', 0);
    const untimed = `orphan-untimed-xxxxxxxx`;
    v.objects.set(untimed, { kind: 'blob', profile: PROFILE, data: new Uint8Array([1]), seq: 99_999, deleted: false });

    memory.clear();
    const reader = await device(v.store, null, true);
    await reader.p.load();
    expect(await reader.p.sweep()).toBe(0);
    expect(v.objects.has(old)).toBe(true);

    // An entry of a newer form could name the old object: nothing is removed.
    memory.clear();
    const writer = await device(v.store);
    await writer.db.files.put(USER, { path: '/data/originals/newer.pdf', objectId: 'p:abc~1~2', hash: 'h', size: 1, seq: 1 });
    await writer.p.load();
    expect(await writer.p.sweep()).toBe(0);
    expect(v.objects.has(old)).toBe(true);

    memory.clear();
    const plain = await device(v.store);
    await plain.p.load();
    await plain.p.sweep();
    expect(v.objects.has(old)).toBe(false);
    expect(v.objects.has(untimed)).toBe(true);
  });

  it('counts the week on the server’s clock: a device whose clock is days ahead removes nothing another device put an hour ago', async () => {
    const v = fakeVault();
    const first = await device(v.store);
    await first.p.load();
    // Another device put these pieces an hour ago (its save names them only when it sends its change).
    const recent = leave(v, 'blob', 1 / 24);
    const old = leave(v, 'blob', 30);
    memory.clear();
    const fast = await device(v.store);
    await fast.p.load();
    await fast.p.sweep(Date.now() + 8 * 86_400_000);
    expect(v.objects.has(recent)).toBe(true);
    // What the server held for a month is old by any clock.
    expect(v.objects.has(old)).toBe(false);
  });

  it('uses the offset this device has read from the server’s clock, which the newest object alone would not bound to the day', async () => {
    const v = fakeVault();
    const first = await device(v.store);
    await first.p.load();
    const fast = 8 * 86_400_000;
    const aWeekLess = leave(v, 'blob', 6.5);
    leave(v, 'embedding', 0);
    memory.clear();
    const later = await device(v.store);
    await later.p.load();
    // The device's clock is eight days ahead and has read the server's, which says so.
    try {
      const at = Date.now() + fast;
      observeServerClock(new Date(Date.now()).toUTCString(), at, at);
      expect(await later.p.sweep(at)).toBe(0);
      expect(v.objects.has(aWeekLess)).toBe(true);
    } finally { resetServerClock(); }
  });

  it('removes nothing where an entry is of a form this version does not know (a later list would name objects it cannot see)', async () => {
    const v = fakeVault();
    const first = await device(v.store);
    await first.p.load();
    const old = leave(v, 'blob', 30);
    leave(v, 'embedding', 0);
    memory.clear();
    const later = await device(v.store);
    await later.db.files.put(USER, { path: '/data/originals/future.pdf', objectId: `q:${old}~1`, hash: 'h', size: 1, seq: 1 });
    await later.p.load();
    expect(await later.p.sweep()).toBe(0);
    expect(v.objects.has(old)).toBe(true);
  });

  it('removes nothing while the vault shows less than this device remembers (S-107)', async () => {
    const v = fakeVault();
    let seq = 0, at = '';
    const freshness: Freshness = { get: async () => seq, set: async x => { seq = x; }, newest: async () => at, setNewest: async x => { at = x; } };
    const a = await device(v.store, freshness);
    await a.p.load();
    await addDoc(a.db, 'd1', 'allergy to penicillin');
    await a.p.save();
    await addDoc(a.db, 'd2', 'a new medicine');
    await a.p.save();
    const old = leave(v, 'blob', 30);
    leave(v, 'embedding', 0);
    // The newest of the saves is gone, as after a restore from an earlier backup.
    const newest = [...v.objects.entries()].filter(([id]) => !id.startsWith('orphan-')).sort((x, y) => y[1].seq - x[1].seq)[0]!;
    v.objects.delete(newest[0]);
    memory.clear();
    const b = await device(v.store, freshness);
    await b.p.load();
    expect(b.p.older).not.toBeNull();
    expect(await b.p.sweep()).toBe(0);
    expect(v.objects.has(old)).toBe(true);
  });

  it('tries at most so many removals in a pass even when the vault takes none of them', async () => {
    const v = fakeVault();
    const first = await device(v.store);
    await first.p.load();
    for (let i = 0; i < SWEEP_MAX + 100; i++) leave(v, 'blob', 30);
    leave(v, 'embedding', 0);
    let calls = 0;
    const refusing: ObjectStore = { ...v.store, remove: async () => { calls++; throw new Error('the vault refused'); } };
    memory.clear();
    const later = await device(refusing);
    await later.p.load();
    await later.p.sweep(); // the load's own pass, behind it in the queue
    calls = 0;
    expect(await later.p.sweep()).toBe(0);
    expect(calls).toBe(SWEEP_MAX);
  });

  it('removes at most so many in one pass, and the rest at the next', async () => {
    const v = fakeVault();
    const first = await device(v.store);
    await first.p.load();
    for (let i = 0; i < SWEEP_MAX + 5; i++) leave(v, 'blob', 30);
    leave(v, 'embedding', 0);
    memory.clear();
    const later = await device(v.store);
    // The load sweeps once on its own, after which the pass asked for here takes the five left.
    await later.p.load();
    expect(await later.p.sweep()).toBe(5);
    expect([...v.objects.values()].filter(o => o.kind === 'blob')).toHaveLength(0);
  });
});

describe('noticing an earlier state of the vault', () => {
  beforeEach(() => { memory.clear(); n = 0; });
  const mark = () => { let seq = 0; let at = ''; const port: Freshness & { value(): number } = { get: async () => seq, set: async v => { seq = v; }, newest: async () => at, setNewest: async v => { at = v; }, value: () => seq }; return port; };

  async function twoSaves(store: ObjectStore, freshness: Freshness) {
    const a = await device(store, freshness);
    await a.p.load();
    await addDoc(a.db, 'd1', 'allergy to penicillin');
    await a.p.save();
    await addDoc(a.db, 'd2', 'a new medicine');
    await a.p.save();
  }

  it('remembers the highest sequence it saw, and says nothing while the vault is at or past it', async () => {
    const { store, objects } = fakeVault();
    const kept = mark();
    await twoSaves(store, kept);
    const again = await device(store, kept);
    await again.p.load();
    expect(again.p.older).toBeNull();
    expect(kept.value()).toBe(Math.max(...[...objects.values()].map(o => o.seq)));
  });

  it('says when the vault is behind the mark (a server that serves an earlier state, a restore), keeps the mark, and asks again until told', async () => {
    const { store, objects } = fakeVault();
    const kept = mark();
    await twoSaves(store, kept);
    const high = kept.value();
    // the newest segment is gone, as after a restore from yesterday's backup
    const newest = [...objects.entries()].sort((x, y) => y[1].seq - x[1].seq)[0]!;
    objects.delete(newest[0]);

    const b = await device(store, kept);
    await b.p.load();
    expect(b.p.older).toEqual({ remembered: high, found: high - 1 });
    expect(kept.value()).toBe(high);
    const c = await device(store, kept);
    await c.p.load();
    expect(c.p.older).not.toBeNull();

    await c.p.acceptOlder();
    expect(c.p.older).toBeNull();
    expect(kept.value()).toBe(high - 1);
    const d = await device(store, kept);
    await d.p.load();
    expect(d.p.older).toBeNull();
  });

  it('says it too when the server gives the earlier state higher numbers (S-107)', async () => {
    const { store, objects } = fakeVault();
    const kept = mark();
    await twoSaves(store, kept);
    const newest = [...objects.entries()].sort((x, y) => y[1].seq - x[1].seq)[0]!;
    objects.delete(newest[0]);
    for (const o of objects.values()) o.seq += 1000;

    const b = await device(store, kept);
    await b.p.load();
    expect(b.p.older).not.toBeNull();
    await b.p.acceptOlder();
    const c = await device(store, kept);
    await c.p.load();
    expect(c.p.older).toBeNull();
  });

  it('says nothing after the segments were folded and the records written again by another device', async () => {
    const { store } = fakeVault();
    const kept = mark();
    const a = await device(store, kept);
    await a.p.load();
    for (let i = 0; i < 45; i++) { await addDoc(a.db, `d${i}`, `doc ${i}`); if (i % 7 === 3) await a.db.documents.delete(USER, `d${i}`); await a.p.save(); }
    const other = await device(store);
    await other.p.load();
    await (other.p as unknown as { compact(force: boolean): Promise<void> }).compact(true);
    const again = await device(store, kept);
    await again.p.load();
    expect(again.p.older).toBeNull();
  });

  it('seals nothing under a key that was replaced, says so, and goes on once the person says it is expected (S-107)', async () => {
    const { store, objects } = fakeVault();
    let old = true;
    const a = await device({ ...store, oldKey: () => old, acceptKey: async () => { old = false; } });
    await a.p.load();
    expect(a.p.older).not.toBeNull();
    await addDoc(a.db, 'd1', 'a new medicine');
    await expect(a.p.save()).rejects.toThrow('replaced');
    expect(objects.size).toBe(0);
    await a.p.acceptOlder();
    await a.p.save();
    expect(objects.size).toBe(1);
  });

  it('says nothing where the browser keeps no mark', async () => {
    const { store, objects } = fakeVault();
    await twoSaves(store, mark());
    objects.delete([...objects.entries()].sort((x, y) => y[1].seq - x[1].seq)[0]![0]);
    const b = await device(store, null);
    await b.p.load();
    expect(b.p.older).toBeNull();
  });
});
