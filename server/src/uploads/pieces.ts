import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { timingSafeEqual } from 'node:crypto';
import type { Readable } from 'node:stream';
import { hashOf } from '../apps/tokens.js';
import { objects } from '../objects/index.js';
import { windowCounter, type WindowLimit } from '../rate-limit.js';
import { spaceFor } from '../disk-space.js';

/**
 * The pieces of a large upload to Spine's own storage (docs/clinic-backbone.md, "Large records"; docs/integrations.md, "A large file in a visit"), shared by
 * the three that take one: a clinic's large record, a large file in a visit and a patient's deposit. On a bucket the app sends its pieces to the bucket's own session; on a disk
 * Spine takes them, with the same requests (`Content-Range`, `308` with `Range` until the last), authorised by the upload's token in `X-Upload-Token`.
 */
/** How long a large upload may take to arrive: a slow connection has a day; a bucket's own session would last a week, so Spine ends it sooner. */
export const UPLOAD_MS = 24 * 3_600_000;
/** Google's rule for a piece of a resumable upload, kept on a disk too so an app tried on one works on the other: all but the last a multiple of 256 KiB. */
export const PIECE_UNIT = 256 * 1024;
/** One piece on a disk: the proxy in front takes 200 MB (nginx/spine.conf); 8 to 64 MiB is what the guide advises. */
export const PIECE_BYTES = 128 * 1024 * 1024;

const MINUTE = 60_000;
const ID = /^[A-Za-z0-9_-]{16,64}$/;
/** Requests refused for want of a token, from one address: counted before any body is read, so none sends heavy bodies without one. */
const REFUSALS: WindowLimit = { max: 60, windowMs: MINUTE };

export interface PieceUpload { id: string; size: number; token_hash: string | null; expires_at: string }

/**
 * How many bytes of a large upload the store holds; null when it no longer has it (a bucket's session that ended). On a disk, what is staged, or, for an
 * upload whose bytes were put in their place and whose row was not marked after (a finish cut off between the two), the object: a finish sent again then
 * finds it whole, not empty.
 */
export async function receivedOfUpload(key: string, u: { session: string | null; size: number }): Promise<number | null> {
  const r = objects().resumable;
  if (r.kind === 'direct') return u.session ? r.received(u.session, u.size) : null;
  const staged = await r.received(key);
  return staged > 0 ? staged : ((await objects().size(key)) ?? 0);
}

/** One piece at a time for an upload: two copies of a piece sent at once (a retry) would otherwise both be written. */
const writing = new Map<string, Promise<unknown>>();

/**
 * Registers `PUT <path>` (with `:uid`) for the pieces of an upload on a disk. The token is checked before any of the body is read, and refusals are counted
 * for the address they come from; with it, the upload's own count. `find` reads the upload; `stillSending` says whether whoever started it still may (a
 * member removed, a grant ended, an inbox closed): the token proves the upload, not the person; `discard` ends an upload that may not go on.
 */
export async function registerPieceRoute<U extends PieceUpload>(app: FastifyInstance, o: {
  path: string;
  /** Names the counters of this route, so two that use it count apart. */
  name: string;
  find: (uploadId: string) => Promise<U | null>;
  stillSending: (u: U) => Promise<boolean>;
  discard: (u: U) => Promise<unknown>;
  keyOf: (u: U) => string;
}): Promise<void> {
  const pieceRefusals = windowCounter(`${o.name} piece refused calls`);
  const piecesOf = windowCounter(`${o.name} upload pieces`);
  await app.register(async scope => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser('*', (_req, payload, done) => done(null, payload));
    const pieceUpload = async (req: FastifyRequest<{ Params: { uid: string } }>, reply: FastifyReply) => {
      const token = req.headers['x-upload-token'];
      const u = ID.test(req.params.uid) ? await o.find(req.params.uid) : null;
      const given = typeof token === 'string' ? Buffer.from(hashOf(token)) : null;
      const kept = u?.token_hash ? Buffer.from(u.token_hash) : null;
      const valid = objects().resumable.kind === 'pieces' && u && given && kept && given.length === kept.length && timingSafeEqual(given, kept) && u.expires_at > new Date().toISOString();
      if (!valid || !u) {
        if (await pieceRefusals.over(`ip:${req.ip}`, REFUSALS)) return reply.status(429).send({ error: 'too many requests, try again later', code: 'rate_limited' });
        return reply.status(404).send({ error: 'no such upload, or its time has passed', code: 'not_found' });
      }
      if (!(await o.stillSending(u))) {
        await o.discard(u);
        return reply.status(404).send({ error: 'no such upload, or its time has passed', code: 'not_found' });
      }
      if (await piecesOf.over(`upload:${u.id}`, { max: 1200, windowMs: MINUTE })) return reply.status(429).send({ error: 'too many requests, try again later', code: 'rate_limited' });
      (req as FastifyRequest & { upload?: U }).upload = u;
    };
    scope.put<{ Params: { uid: string }; Body: Readable }>(o.path, { onRequest: pieceUpload, config: { rateLimit: { max: 2400, timeWindow: '1 minute' } } }, async (req, reply) => {
      const drain = () => { const b = req.body as Readable | undefined; if (b && typeof b.resume === 'function') b.resume(); };
      const resumable = objects().resumable;
      const u = (req as FastifyRequest & { upload?: U }).upload!;
      if (resumable.kind !== 'pieces') { drain(); return reply.status(404).send({ error: 'no such upload, or its time has passed', code: 'not_found' }); }
      const range = /^bytes (?:(\d+)-(\d+)|\*)\/(\d+)$/.exec(String(req.headers['content-range'] ?? ''));
      const length = Number(req.headers['content-length'] ?? 0);
      const key = o.keyOf(u);
      const answer = (have: number) => have >= u.size
        ? reply.status(200).send({ received: have, size: u.size })
        : (have > 0 ? reply.header('Range', `bytes=0-${have - 1}`) : reply).status(308).send({ received: have, size: u.size });
      if (!range || Number(range[3]) !== u.size) { drain(); return reply.status(400).send({ error: 'Content-Range: bytes <first>-<last>/<size>, or bytes */<size> to ask how far it got', code: 'range' }); }
      // `bytes */<size>`: how far it got.
      if (range[1] === undefined) { drain(); return answer(await resumable.received(key)); }
      const first = Number(range[1]), last = Number(range[2]);
      if (last < first || last >= u.size || length !== last - first + 1 || length > PIECE_BYTES || (last + 1 < u.size && length % PIECE_UNIT !== 0)) {
        drain();
        return reply.status(400).send({ error: `a piece's Content-Length is its range's; at most ${PIECE_BYTES / 1024 / 1024} MiB, and all but the last a multiple of 256 KiB`, code: 'piece' });
      }
      const write = async () => {
        const have = await resumable.received(key);
        // A gap is not taken (send from what is held); a piece held already is not written twice; one that overlaps adds only what is new.
        if (first > have || last < have) { drain(); return have; }
        if (!(await spaceFor(last + 1 - have))) { drain(); return 'storage_low' as const; }
        // One pipeline from the request to the file (`append`): a request cut off, or quiet too long, settles it, so the next piece is not kept waiting.
        return resumable.append(key, have, req.body as Readable, last + 1 - have, have - first);
      };
      // After the one before, whether it was written or not: its failure was its own request's answer.
      const before = writing.get(u.id) ?? Promise.resolve();
      const turn = before.then(write, write);
      writing.set(u.id, turn);
      try {
        const have = await turn;
        if (have === 'storage_low') return reply.status(507).send({ error: 'the server is short of room just now; try again later', code: 'storage_low' });
        return answer(have);
      } catch {
        // A piece that broke off is not kept: the next asks from where the last whole piece ended.
        drain();
        return reply.status(400).send({ error: 'the piece did not arrive whole; send it again from what is held', code: 'piece', received: await resumable.received(key) });
      } finally {
        if (writing.get(u.id) === turn) writing.delete(u.id);
      }
    });
  });
}
