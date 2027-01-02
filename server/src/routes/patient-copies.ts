import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { randomBytes } from 'node:crypto';
import { getAccountsStore } from 'spine-core/store/index.js';
import type { BackboneClinic, BackboneCopy, BackboneFile, BackboneMember, BackboneRecord, BackboneRole, NewBackboneRecord } from 'spine-core/store/types.js';
import { countUse } from '../apps/usage.js';
import { recordKey } from '../backbone/erase.js';
import { beforeOf, LIST_PAGE, nextOf } from '../backbone/paging.js';
import { spaceFor } from '../disk-space.js';
import { bodyHash, onlyOnce } from '../idempotency.js';
import { objects } from '../objects/index.js';
import { RangeNotSatisfiable, spanOf } from '../objects/types.js';
import { bytesSent, rangeAsked, rangeRefused, streamedHeaders } from '../ranges.js';
import { readBudget, shareReadBytesPerHour } from '../read-budget.js';
import { readSlots } from '../read-slots.js';
import { windowCounter, type WindowLimit } from '../rate-limit.js';

/**
 * A patient's copy of what a care file holds (docs/clinic-backbone.md, "A patient's copy"; SECURITY.md **M-62**): those who write the care file seal it
 * on their device to the patient's own public key and keep it here, in versions; the patient's browser reads it by its id alone, with no session, since a
 * patient may sign in to the app with no Spine account. The copy names nobody: Spine keeps no patient, no account and no key for it, and its id (32
 * random bytes) is what reads it, so the app gives it only to the patient it is for. The front desk never writes one: it writes no care file.
 */
const ID = /^[A-Za-z0-9_-]{16,64}$/;
const FILE = /^[A-Za-z0-9_-]{1,64}$/;
/** A copy's id: 32 random bytes, which read it with no session. */
const COPY = /^[A-Za-z0-9_-]{43}$/;
const RECORD_BYTES = 20 * 1024 * 1024;
const MINUTE = 60_000;
const HOUR = 3_600_000;
/** Reads of a copy that does not exist, from one address: an id cannot be guessed, and is not tried without end. */
const MISSES: WindowLimit = { max: 30, windowMs: MINUTE };

type Found = { clinic: BackboneClinic; member: BackboneMember };

export interface CopyContext {
  /** What a copy's version may be, in bytes: a file's state's limit (`SPINE_BACKBONE_STATE_KB`). */
  maxBytes: number;
  /** How much a clinic of the app may keep; null where it may add nothing, and that was answered. */
  roomOf: (reply: FastifyReply, appId: string) => Promise<number | null>;
  session: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
  member: (req: FastifyRequest<{ Params: { id: string } }>, roles?: BackboneRole[]) => Promise<Found | { error: 404 | 403 }>;
  refuse: (reply: FastifyReply, status: 403 | 404) => FastifyReply;
  log: (clinicId: string, memberId: string, action: string, more?: { target?: string; file?: string; record?: string }) => Promise<unknown>;
  accessTo: (clinic: BackboneClinic, me: BackboneMember, f: BackboneFile) => Promise<'write' | 'read' | null>;
}

export async function copyRoutes(app: FastifyInstance, c: CopyContext): Promise<void> {
  const store = () => getAccountsStore();
  const misses = windowCounter('copy reads of nothing');

  /** The care file in the address, which this member writes: a copy is of a care file, and only its writers make one. */
  const writable = async (found: Found, fileId: string, reply: FastifyReply) => {
    const f = FILE.test(fileId) ? await store().backbone.file(found.clinic.id, fileId) : null;
    if (!f) {
      // A page that still had a deleted file open is told it was deleted (docs/clinic-backbone.md, "Deleting a file"), as a late record is.
      const deleted = FILE.test(fileId) && await store().backbone.wasDeleted(found.clinic.id, fileId);
      reply.status(404).send(deleted ? { error: 'this file was deleted', code: 'deleted' } : { error: 'no such care file', code: 'not_found' });
      return null;
    }
    if (f.kind !== 'care') { reply.status(409).send({ error: 'a patient’s copy is of a care file', code: 'kind' }); return null; }
    if ((await c.accessTo(found.clinic, found.member, f)) !== 'write') { reply.status(403).send({ error: 'you do not write this care file', code: 'ask' }); return null; }
    return f;
  };

  await app.register(async scope => {
    scope.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: RECORD_BYTES }, (_req, body, done) => done(null, body));
    /** A version of a copy, new or the next: the same checks and storage either way, `replaces` null for a new copy. */
    const keep = async (req: FastifyRequest<{ Params: { id: string; file: string; copy?: string }; Body: Buffer }>, reply: FastifyReply, replaces: string | null) => {
      const found = await c.member(req);
      if ('error' in found) return c.refuse(reply, found.error);
      if (!Buffer.isBuffer(req.body) || req.body.length === 0) return reply.status(400).send({ error: 'the copy, sealed to the patient’s key', code: 'invalid' });
      if (req.body.length > c.maxBytes) return reply.status(413).send({ error: `a patient’s copy is ${c.maxBytes / 1024} KB at most`, code: 'too_big' });
      const again = await onlyOnce(req, reply, `backbone:${found.clinic.id}:${found.member.id}`, bodyHash(req, `copy:${req.params.copy ?? 'new'}:${replaces ?? 'none'}`, req.body));
      if (again) return reply;
      const f = await writable(found, req.params.file, reply);
      if (!f) return reply;
      const clinicBytes = await c.roomOf(reply, found.clinic.app_id);
      if (clinicBytes === null) return reply;
      const now = new Date().toISOString();
      const copyId = req.params.copy ?? randomBytes(32).toString('base64url');
      // Sealed to the patient, not under the file's key: version 0 says so.
      const record: NewBackboneRecord = { id: randomBytes(16).toString('base64url'), clinic_id: found.clinic.id, file_id: f.file_id, key_version: 0, size: req.body.length, created_by: found.member.id, created_at: now };
      if (!(await store().backbone.hasRoom(found.clinic.id, record.size, clinicBytes))) return reply.status(413).send({ error: 'the clinic holds all it may', code: 'full' });
      if (!(await spaceFor(record.size))) return reply.status(507).send({ error: 'the server is short of room just now; try again later', code: 'storage_low' });
      await objects().put(recordKey(found.clinic.id, record.id), req.body);
      const kept = await store().backbone.putCopy(found.clinic.id, { id: copyId, file_id: f.file_id, created_by: found.member.id, created_at: now }, record, clinicBytes, replaces);
      if (kept !== 'ok') {
        await objects().remove(recordKey(found.clinic.id, record.id));
        if (kept === 'full') return reply.status(413).send({ error: 'the clinic holds all it may', code: 'full' });
        if (kept === 'left') return reply.status(404).send({ error: 'no such clinic', code: 'not_found' });
        if (kept === 'gone') return reply.status(404).send({ error: 'no such copy of this care file', code: 'not_found' });
        return reply.status(409).send({ error: 'someone saved a newer version: read it, then save yours over it', code: 'changed', version_id: (await store().backbone.copy(copyId))?.version_id ?? null });
      }
      await c.log(found.clinic.id, found.member.id, replaces === null ? 'copy_made' : 'copy_written', { target: copyId, file: f.file_id, record: record.id });
      await countUse(req.log, found.clinic.app_id, { records_written: 1, bytes_written: record.size });
      return reply.send({ copy: { id: copyId, file_id: f.file_id, version_id: record.id, size: record.size, created_at: now } });
    };
    // A new copy of a care file: Spine makes its id, which the app gives the patient it is for.
    scope.post<{ Params: { id: string; file: string }; Body: Buffer }>('/api/backbone/clinics/:id/files/:file/copies', { onRequest: c.session, bodyLimit: RECORD_BYTES, config: { rateLimit: { max: 1200, timeWindow: '1 minute' }, perSession: { max: 120, windowMs: MINUTE } } }, (req, reply) => keep(req, reply, null));
    // Its next version, from the one its writer read (`X-Replaces`): a version saved from an older one is refused, as a file's state is.
    scope.put<{ Params: { id: string; file: string; copy: string }; Body: Buffer }>('/api/backbone/clinics/:id/files/:file/copies/:copy', { onRequest: c.session, bodyLimit: RECORD_BYTES, config: { rateLimit: { max: 3000, timeWindow: '1 minute' }, perSession: { max: 300, windowMs: MINUTE } } }, async (req, reply) => {
      const replaces = req.headers['x-replaces'];
      if (!COPY.test(req.params.copy)) return reply.status(404).send({ error: 'no such copy of this care file', code: 'not_found' });
      if (typeof replaces !== 'string' || !ID.test(replaces)) return reply.status(400).send({ error: 'X-Replaces: the id of the version you read', code: 'replaces' });
      return keep(req, reply, replaces);
    });
  });

  app.get<{ Params: { id: string; file: string } }>('/api/backbone/clinics/:id/files/:file/copies', { onRequest: c.session, config: { rateLimit: { max: 3000, timeWindow: '1 minute' }, perSession: { max: 300, windowMs: MINUTE } } }, async (req, reply) => {
    const found = await c.member(req);
    if ('error' in found) return c.refuse(reply, found.error);
    const f = FILE.test(req.params.file) ? await store().backbone.file(found.clinic.id, req.params.file) : null;
    if (f && !(await c.accessTo(found.clinic, found.member, f))) return reply.status(403).send({ error: 'ask to open this care file', code: 'ask' });
    await c.log(found.clinic.id, found.member.id, 'list', { file: req.params.file });
    const copies = f ? await store().backbone.copiesOf(found.clinic.id, f.file_id) : [], shared = f ? await store().backbone.itemsOfFile(found.clinic.id, f.file_id) : {};
    return reply.send({ copies: copies.map(x => ({ id: x.id, file_id: x.file_id, version_id: x.version_id, created_by: x.created_by, created_at: x.created_at, records: shared[x.id] ?? [], items_version: x.items_version })) });
  });

  // The records of the care file the patient may read besides the copy: exactly those listed from now on, each a record sealed under a key of its own, which the copy carries sealed to the
  // patient. What is in a visit and what is not Spine cannot tell: that is the clinic's page to say. What the patient read before one is taken off, they have read.
  const ITEMS = 2000, ITEMS_AN_HOUR = 4000;
  const itemsAsked = windowCounter('records shared with copies');
  app.put<{ Params: { id: string; file: string; copy: string }; Body: { records?: unknown; replaces?: unknown } | undefined }>('/api/backbone/clinics/:id/files/:file/copies/:copy/items', { onRequest: c.session, config: { rateLimit: { max: 1200, timeWindow: '1 minute' }, perSession: { max: 120, windowMs: MINUTE } } }, async (req, reply) => {
    const found = await c.member(req);
    if ('error' in found) return c.refuse(reply, found.error);
    const records = req.body?.records, from = req.body?.replaces;
    if (!Array.isArray(records) || records.length > ITEMS || !records.every(r => typeof r === 'string' && ID.test(r))) return reply.status(400).send({ error: `records: the ids of the records the patient may read, ${ITEMS} at most`, code: 'invalid' });
    if (!Number.isSafeInteger(from) || (from as number) < 0) return reply.status(400).send({ error: 'replaces: the items_version of the list this takes the place of, as read', code: 'invalid' });
    const f = await writable(found, req.params.file, reply);
    if (!f) return reply;
    // Each record shared or ended is a line of the clinic's log, so they are counted and not the calls alone: a page cannot bury the log under them.
    if ((await itemsAsked.add(`${found.member.id}`, HOUR, 0)) > ITEMS_AN_HOUR) return reply.status(429).send({ error: 'too many records shared and held back, try again later', code: 'rate_limited' });
    const done = COPY.test(req.params.copy) ? await store().backbone.setCopyItems(found.clinic.id, req.params.copy, f.file_id, records as string[], from as number, found.member.id, new Date().toISOString()) : 'gone';
    if (done === 'changed') {
      const now = await store().backbone.copy(req.params.copy);
      return reply.status(409).send({ error: 'what is shared with this copy changed meanwhile: read it again', code: 'changed', items_version: now?.items_version ?? 0, records: await store().backbone.copyItems(req.params.copy) });
    }
    if (done === 'gone') return reply.status(404).send({ error: 'no such copy of this care file', code: 'not_found' });
    if (done === 'records') return reply.status(400).send({ error: 'only records of this care file are shared with its copy', code: 'records' });
    await itemsAsked.add(`${found.member.id}`, HOUR, done.added.length + done.ended.length);
    for (const r of done.added) await c.log(found.clinic.id, found.member.id, 'item_shared', { target: req.params.copy, file: f.file_id, record: r });
    for (const r of done.ended) await c.log(found.clinic.id, found.member.id, 'item_ended', { target: req.params.copy, file: f.file_id, record: r });
    return reply.send({ records: await store().backbone.copyItems(req.params.copy), items_version: (from as number) + 1 });
  });

  // Ends a copy with every version: its id reads nothing from then on, and its room is given back.
  app.delete<{ Params: { id: string; file: string; copy: string } }>('/api/backbone/clinics/:id/files/:file/copies/:copy', { onRequest: c.session, config: { rateLimit: { max: 1200, timeWindow: '1 minute' }, perSession: { max: 120, windowMs: MINUTE } } }, async (req, reply) => {
    const found = await c.member(req);
    if ('error' in found) return c.refuse(reply, found.error);
    const f = await writable(found, req.params.file, reply);
    if (!f) return reply;
    const copy = COPY.test(req.params.copy) ? await store().backbone.copy(req.params.copy) : null;
    if (!copy || copy.clinic_id !== found.clinic.id || copy.file_id !== f.file_id) return reply.status(404).send({ error: 'no such copy of this care file', code: 'not_found' });
    const records = await store().backbone.endCopy(found.clinic.id, copy.id);
    for (const id of records) await objects().remove(recordKey(found.clinic.id, id));
    if (records.length > 0) await c.log(found.clinic.id, found.member.id, 'copy_ended', { target: copy.id, file: f.file_id });
    return reply.send({ ok: true });
  });

  // ---- The patient's side: by the copy's id alone, with no session ----

  /** The copy an id names, of a clinic whose app is open; null otherwise (counted for the address, so ids are not tried without end). */
  const readable = async (req: FastifyRequest<{ Params: { copy: string } }>, reply: FastifyReply): Promise<{ copy: BackboneCopy; clinic: BackboneClinic } | null> => {
    const copy = COPY.test(req.params.copy) ? await store().backbone.copy(req.params.copy) : null;
    const clinic = copy ? await store().backbone.clinicById(copy.clinic_id) : null;
    const open = clinic ? (await store().apps.byId(clinic.app_id))?.state === 'open' : false;
    // Only while its care file is there: a delete that stopped half-way leaves no copy that reads.
    const filed = copy && clinic && open ? !!(await store().backbone.file(clinic.id, copy.file_id)) : false;
    if (copy && clinic && filed) return { copy, clinic };
    if (await misses.over(`ip:${req.ip}`, MISSES)) reply.status(429).send({ error: 'too many requests, try again later', code: 'rate_limited' });
    else reply.status(404).send({ error: 'no such copy', code: 'not_found' });
    return null;
  };
  /**
   * A version's sealed bytes, streamed within a slot for the address (no more reads open at once than one account may have, S-58) and its bytes for the hour
   * (as a share's copy is read, S-57): a reader with no session is bounded where it reads from. A `Range` reads part of it, as a record is read (`If-Range`
   * with the version's id, which never changes).
   */
  const send = async (req: FastifyRequest, reply: FastifyReply, found: { copy: BackboneCopy; clinic: BackboneClinic }, r: BackboneRecord) => {
    const etag = `"${r.id}"`;
    const asked = rangeAsked(req.headers, etag);
    const span = asked ? spanOf(asked, r.size) : undefined;
    if (span === null) return rangeRefused(reply, r.size);
    const release = readSlots.take(`copy:${req.ip}`);
    if (!release) return reply.status(429).send({ error: 'too many reads are open at once; try again in a moment', code: 'too_many_reads' });
    let opened: Awaited<ReturnType<ReturnType<typeof objects>['stream']>>;
    try { opened = await objects().stream(recordKey(found.clinic.id, r.id), span ?? undefined); } catch (err) {
      release();
      if (err instanceof RangeNotSatisfiable) return rangeRefused(reply, err.size);
      throw err;
    }
    if (!opened) { release(); return reply.status(404).send({ error: 'no such copy', code: 'not_found' }); }
    if (!(await readBudget.take(`copy:${req.ip}`, bytesSent(opened), shareReadBytesPerHour()))) {
      opened.body.destroy();
      release();
      return reply.status(429).send({ error: 'this address has read all it may this hour; try again later', code: 'read_budget' });
    }
    opened.body.once('close', release);
    opened.body.on('error', err => req.log.error({ err }, 'a patient’s copy could not be read to the end'));
    try {
      // The clinic's log says the copy was read, and when (by whom it cannot say, as Spine does not know): once an hour for each version, so reads cannot bury it.
      if ((await store().maintenance.hitWindow('copy-read', `${found.copy.id}:${r.id}`, HOUR, Date.now())) === 1) {
        await c.log(found.clinic.id, 'patient', 'copy_read', { target: found.copy.id, file: found.copy.file_id, record: r.id });
      }
      await countUse(req.log, found.clinic.app_id, { records_read: 1, bytes_read: bytesSent(opened) });
    } catch (err) {
      // Nothing is sent: the file is closed and the slot given back, or the address would hold it for good.
      opened.body.destroy();
      release();
      throw err;
    }
    return streamedHeaders(reply.type('application/octet-stream').header('X-Copy-Version', r.id), opened, etag).send(opened.body);
  };

  app.get<{ Params: { copy: string } }>('/api/backbone/copies/:copy', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req, reply) => {
    const found = await readable(req, reply);
    if (!found) return reply;
    const r = await store().backbone.record(found.clinic.id, found.copy.version_id);
    if (!r) return reply.status(404).send({ error: 'no such copy', code: 'not_found' });
    return send(req, reply, found, r);
  });

  app.get<{ Params: { copy: string }; Querystring: { before?: string } }>('/api/backbone/copies/:copy/versions', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req, reply) => {
    const found = await readable(req, reply);
    if (!found) return reply;
    const before = beforeOf(req.query.before);
    const versions = await store().backbone.copyVersions(found.copy.id, before);
    return reply.send({ current: found.copy.version_id, versions: versions.map(r => ({ id: r.id, size: r.size, created_at: r.created_at })), next: nextOf(versions.map(r => ({ id: r.id, at: r.created_at })), LIST_PAGE) });
  });

  app.get<{ Params: { copy: string; version: string } }>('/api/backbone/copies/:copy/versions/:version', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req, reply) => {
    const found = await readable(req, reply);
    if (!found) return reply;
    // A version is read through its own copy: a record of the clinic that is not one of this copy's versions is none.
    const r = ID.test(req.params.version) ? await store().backbone.copyVersion(found.copy.id, req.params.version) : null;
    if (!r) return reply.status(404).send({ error: 'no such version of this copy', code: 'not_found' });
    return send(req, reply, found, r);
  });

  // A record the clinic shared with this copy: a visit's document or X-ray, read in parts as a viewer asks (`Range`), and opened with the key the copy carries for it.
  app.get<{ Params: { copy: string; record: string } }>('/api/backbone/copies/:copy/items/:record', { config: { rateLimit: { max: 600, timeWindow: '1 minute' } } }, async (req, reply) => {
    const found = await readable(req, reply);
    if (!found) return reply;
    const r = ID.test(req.params.record) ? await store().backbone.copyItem(found.copy.id, req.params.record) : null;
    if (!r) return reply.status(404).send({ error: 'not shared with this copy', code: 'not_found' });
    return send(req, reply, found, r);
  });
}
