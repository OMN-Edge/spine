import path from 'path';
import type { HttpApp } from '../http.js';
import { fileSystem } from '../files.js';
import { getStore } from '../store/index.js';
import { saveNow } from '../work.js';
import { cleanSender } from '../clinic-record.js';
import type { KeptFile } from '../store/types.js';
import { requireAuth } from './middleware.js';
import { MAX_KEPT_BYTES, MAX_PIECES, PIECE_BYTES, pieceSize } from '../kept-files.js';
import { entryRecord, keptDirOf, makeEntry, removeEntry, removeKeptFile } from '../ingestion/kept-entry.js';
import { activityOf, BUSY } from './upload-busy.js';

/**
 * Files kept and not read: a scan a clinic sent with a visit (docs/integrations.md, "A large file in a visit"). The device opens the sealed study as it
 * arrives and hands it to these routes a piece at a time, so the page never holds more than a piece; each piece is a file of the vault
 * (`kept/<user>/<id>/<n>`, at most 16 MiB), and the file is listed once every piece is in. Nothing here reads a kept file or sends any of it to a model.
 * Answered from the owner's own device: a kept file is never part of a share's copy. Each file has an entry among the documents, made when it is offered and removed with it
 * (`ingestion/kept-entry.ts`).
 */
export { PIECE_BYTES, MAX_KEPT_BYTES, pieceSize } from '../kept-files.js';
const ID = /^[A-Za-z0-9_-]{16,64}$/;
const TYPE = /^[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,63}\/[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,63}$/;

const dirOf = keptDirOf;
const pieceFile = (userId: string, id: string, n: number) => path.join(dirOf(userId, id), String(n).padStart(4, '0'));

/** The pieces of a file that are held whole, by number. */
function held(userId: string, f: KeptFile): number[] {
  const files = fileSystem();
  const out: number[] = [];
  for (let n = 0; n < f.pieces; n++) {
    const p = pieceFile(userId, f.id, n);
    if (files.existsSync(p) && files.statSync(p).size === pieceSize(f, n)) out.push(n);
  }
  return out;
}

/** What taking a study in needs from the visit that offered it: where it is kept at Spine, the key that opens it, and what to check it against. */
const OFFER = { inbox: /^[A-Za-z0-9_-]{16,64}$/, study: /^[A-Za-z0-9_-]{16,64}$/, key: /^[A-Za-z0-9_-]{43}$/, hash: /^[A-Za-z0-9_-]{43}$/ };
function offerOf(raw: unknown, size: number): string | null {
  const o = raw as { inbox?: unknown; study?: unknown; key?: unknown; hash?: unknown; chunks?: unknown; sealed?: unknown; delivery?: unknown } | null;
  if (!o || typeof o !== 'object' || typeof o.inbox !== 'string' || !OFFER.inbox.test(o.inbox) || typeof o.study !== 'string' || !OFFER.study.test(o.study) || typeof o.key !== 'string' || !OFFER.key.test(o.key)
    || typeof o.hash !== 'string' || !OFFER.hash.test(o.hash) || !Number.isInteger(o.chunks) || (o.chunks as number) < 1 || !Number.isSafeInteger(o.sealed) || (o.sealed as number) <= size) return null;
  // The visit's delivery id, when the device knows it: said to the app with what became of the file (the feed's `study_taken` and `study_declined`).
  const delivery = typeof o.delivery === 'string' && OFFER.inbox.test(o.delivery) ? o.delivery : undefined;
  return JSON.stringify({ inbox: o.inbox, study: o.study, key: o.key, hash: o.hash, chunks: o.chunks, sealed: o.sealed, ...(delivery ? { delivery } : {}) });
}
const viewOf = (f: KeptFile) => ({ ...f, offer: f.offer ? (JSON.parse(f.offer) as object) : null, untold: f.untold ? (JSON.parse(f.untold) as object) : null });
/** What Spine is to be told of a file taken in, from its offer: where its sealed copy is and which visit named it. */
const untoldOf = (offer: string | null): string | null => {
  if (!offer) return null;
  const o = JSON.parse(offer) as { inbox: string; study: string; delivery?: string };
  return JSON.stringify({ inbox: o.inbox, study: o.study, ...(o.delivery ? { delivery: o.delivery } : {}) });
};

/** The visit a file came with, in the form a source file keeps it ('<inbox id>/<delivery id>'), from its offer (or from what Spine is still to be told of it): its entry is proposed as one episode with that visit's documents. */
const deliveryOf = (offer: string | null): string | null => {
  if (!offer) return null;
  const o = JSON.parse(offer) as { inbox: string; delivery?: string };
  return o.delivery ? `${o.inbox}/${o.delivery}` : null;
};

const heldOf = (userId: string, f: KeptFile) => (f.state === 'ready' ? Array.from({ length: f.pieces }, (_, n) => n) : f.state === 'offered' ? [] : held(userId, f));
const safeName = (name: string) => name.replace(/[\p{Cc}\p{Cf}/\\]/gu, '_').trim().slice(0, 200);

export async function keptFileRoutes(app: HttpApp) {
  app.addHook('preHandler', requireAuth);

  app.get('/api/kept-files', async (req, reply) => {
    return reply.header('Cache-Control', 'no-store').send({ files: (await getStore().keptFiles.list(req.userId)).map(viewOf) });
  });

  // Starts a file: its name, kind, size and who sent it. Sent again (the page was reloaded) with the same id it answers what is held, so the rest can follow.
  // `record`: what the visit says of the file, as a visit's record (its title, the clinic, the date), for its entry among the documents; the file's own name, sender and day where it says nothing.
  app.post<{ Body: { id?: unknown; name?: unknown; type?: unknown; size?: unknown; sent_by?: unknown; sent_at?: unknown; offer?: unknown; record?: unknown } }>('/api/kept-files', async (req, reply) => {
    const { id, name, type, size, sent_by: sentBy, sent_at: sentAt, offer, record } = req.body ?? {};
    if (typeof id !== 'string' || !ID.test(id) || typeof name !== 'string' || !safeName(name) || typeof size !== 'number' || !Number.isSafeInteger(size) || size < 1 || size > MAX_KEPT_BYTES
      || typeof sentAt !== 'string' || Number.isNaN(Date.parse(sentAt))) {
      return reply.status(400).send({ error: `an id, a name, a size of at least one byte and at most ${MAX_PIECES} pieces of ${PIECE_BYTES} bytes, and when it was sent`, code: 'invalid' });
    }
    const pieces = Math.ceil(size / PIECE_BYTES);
    // Offered: what the visit said of it is kept (sealed in the vault with the rest), so the person can take it in or decline it later, after the visit is gone.
    const kept = offer === undefined ? null : offerOf(offer, size);
    if (offer !== undefined && !kept) return reply.status(400).send({ error: 'the offer: the inbox and the study, the key and the hash, how many chunks and the sealed size', code: 'invalid' });
    const file: KeptFile = {
      id, name: safeName(name), type: typeof type === 'string' && TYPE.test(type) ? type : 'application/octet-stream', size, pieces,
      sent_by: cleanSender(sentBy), sent_at: new Date(sentAt).toISOString(), state: kept ? 'offered' : 'saving', offer: kept, created_at: new Date().toISOString(),
      delivery_id: deliveryOf(kept),
    };
    const store = getStore();
    const added = await store.keptFiles.add(req.userId, file);
    let there = (await store.keptFiles.get(req.userId, id))!;
    if (!added && (there.size !== size || there.name !== file.name)) return reply.status(409).send({ error: 'a file of this id is kept already, and it is another', code: 'exists' });
    // Its entry among the documents, made once.
    if (!there.source_file_id && await makeEntry(req.userId, there, entryRecord(there, record))) there = (await store.keptFiles.get(req.userId, id))!;
    return reply.send({ file: viewOf(there), held: heldOf(req.userId, there) });
  });

  // The entry of a file kept before each had one (`web/src/kept-files.ts`, `makeMissingEntries`). Only of a file held here: each person's records are their own database, so one asked
  // for while another person is being opened is not found, and never made theirs. Its visit is known only while its offer, or what Spine is to be told of it, is held.
  app.post<{ Params: { id: string }; Body: { record?: unknown } }>('/api/kept-files/:id/entry', async (req, reply) => {
    const store = getStore();
    const f = await store.keptFiles.get(req.userId, req.params.id);
    if (!f) return reply.status(404).send({ error: 'not found' });
    if (!f.source_file_id) await makeEntry(req.userId, { ...f, delivery_id: f.delivery_id ?? deliveryOf(f.offer ?? f.untold ?? null) }, entryRecord(f, req.body?.record));
    return reply.send({ file: viewOf((await store.keptFiles.get(req.userId, f.id))!) });
  });

  app.get<{ Params: { id: string } }>('/api/kept-files/:id', async (req, reply) => {
    const f = await getStore().keptFiles.get(req.userId, req.params.id);
    if (!f) return reply.status(404).send({ error: 'not found' });
    return reply.header('Cache-Control', 'no-store').send({ file: viewOf(f), held: heldOf(req.userId, f) });
  });

  // One piece, as a file part: written as it arrives, and kept only if it is the size it must be. Saved to the vault before the answer, so memory holds
  // no more than the piece in hand.
  app.post<{ Params: { id: string; n: string } }>('/api/kept-files/:id/pieces/:n', async (req, reply) => {
    const f = await getStore().keptFiles.get(req.userId, req.params.id);
    const n = Number(req.params.n);
    if (!f || !Number.isInteger(n) || n < 0 || n >= f.pieces) return reply.status(404).send({ error: 'not found' });
    if (f.state !== 'saving') return reply.status(409).send({ error: f.state === 'ready' ? 'this file is whole already' : 'the person has not taken this file in', code: f.state === 'ready' ? 'ready' : 'offered' });
    const want = pieceSize(f, n);
    const files = fileSystem();
    files.mkdirSync(dirOf(req.userId, f.id));
    const target = pieceFile(req.userId, f.id, n);
    let bytes = 0;
    let taken = false;
    for await (const part of req.parts()) {
      if (part.type !== 'file') continue;
      const out = files.writeStream(target);
      try {
        for await (const chunk of part.file) {
          bytes += chunk.length;
          if (bytes > want) break;
          await out.write(chunk);
        }
      } finally {
        await out.end().catch(() => undefined);
      }
      taken = true;
      break;
    }
    if (!taken || bytes !== want) {
      files.rmSync(target);
      return reply.status(400).send({ error: `piece ${n} is ${want} bytes`, code: 'piece' });
    }
    await saveNow();
    return reply.send({ ok: true, n, size: want });
  });

  // The person took the offered file in: it is saved from now on.
  app.post<{ Params: { id: string } }>('/api/kept-files/:id/accept', async (req, reply) => {
    const store = getStore();
    const f = await store.keptFiles.get(req.userId, req.params.id);
    if (!f) return reply.status(404).send({ error: 'not found' });
    if (f.state === 'offered') await store.keptFiles.accept(req.userId, f.id);
    await saveNow();
    return reply.send({ file: viewOf((await store.keptFiles.get(req.userId, f.id))!) });
  });

  // Every piece is in: the file is listed, and can be read back.
  app.post<{ Params: { id: string } }>('/api/kept-files/:id/finish', async (req, reply) => {
    const store = getStore();
    const f = await store.keptFiles.get(req.userId, req.params.id);
    if (!f) return reply.status(404).send({ error: 'not found' });
    if (f.state === 'offered') return reply.status(409).send({ error: 'the person has not taken this file in', code: 'offered' });
    const have = held(req.userId, f);
    if (have.length !== f.pieces) return reply.status(409).send({ error: 'not every piece is in', code: 'incomplete', held: have });
    // Whole: what Spine is to be told (the file was taken in) is kept until the device has told it, so a call that fails is made again at the next look.
    await store.keptFiles.ready(req.userId, f.id, untoldOf(f.offer));
    await saveNow();
    return reply.send({ file: viewOf((await store.keptFiles.get(req.userId, f.id))!) });
  });

  // Spine has been told the file was taken in: nothing is left to tell.
  app.post<{ Params: { id: string } }>('/api/kept-files/:id/told', async (req, reply) => {
    const store = getStore();
    if (!(await store.keptFiles.get(req.userId, req.params.id))) return reply.status(404).send({ error: 'not found' });
    await store.keptFiles.told(req.userId, req.params.id);
    await saveNow();
    return reply.send({ ok: true });
  });

  app.get<{ Params: { id: string; n: string } }>('/api/kept-files/:id/pieces/:n', async (req, reply) => {
    const f = await getStore().keptFiles.get(req.userId, req.params.id);
    const n = Number(req.params.n);
    if (!f || f.state !== 'ready' || !Number.isInteger(n) || n < 0 || n >= f.pieces) return reply.status(404).send({ error: 'not found' });
    const p = pieceFile(req.userId, f.id, n);
    if (!fileSystem().existsSync(p)) return reply.status(404).send({ error: 'not found' });
    return reply.type('application/octet-stream').header('Content-Length', String(pieceSize(f, n))).header('Cache-Control', 'private, no-store').send(fileSystem().readStream(p));
  });

  app.delete<{ Params: { id: string } }>('/api/kept-files/:id', async (req, reply) => {
    const store = getStore();
    const f = await store.keptFiles.get(req.userId, req.params.id);
    if (!f) return reply.status(404).send({ error: 'not found' });
    // Its entry goes first, and with it the file; an entry still being read (a second or two after the offer) keeps both, and is asked again.
    if (f.source_file_id && !(await removeEntry(req.userId, f.source_file_id, file => BUSY.deleting(activityOf(file.id, file))))) {
      return reply.status(409).send({ error: 'its entry is still being made', code: 'busy' });
    }
    await removeKeptFile(req.userId, f);
    await saveNow();
    return reply.send({ ok: true });
  });
}
