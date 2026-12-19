import type { FastifyReply } from 'fastify';
import type { ByteRange, Streamed } from './objects/types.js';

/**
 * Reading part of a sealed object again (an HTTP `Range`), so a download that was cut off goes on from where it stopped instead of starting over: a
 * record of gigabytes, a vault object, a share's copy. One range only; a header this does not read (several ranges, another unit, a malformed one)
 * is ignored and the whole object is sent, as HTTP allows.
 */
export function rangeOf(header: unknown): ByteRange | undefined {
  if (typeof header !== 'string') return undefined;
  const m = /^bytes=(\d{0,16})-(\d{0,16})$/.exec(header.trim());
  if (!m || (m[1] === '' && m[2] === '')) return undefined;
  if (m[1] === '') {
    const suffix = Number(m[2]);
    return suffix > 0 ? { suffix } : undefined;
  }
  const start = Number(m[1]);
  if (m[2] === '') return { start };
  const end = Number(m[2]);
  return end >= start ? { start, end } : undefined;
}

/**
 * The range a request asks for, unless it is conditional on a version (`If-Range`) that is not the object's now: then the whole object is sent, so a
 * download resumed after the object was replaced (a vault object saved again, a share's copy made again) never joins old bytes to new. `etag` is the
 * object's version as a quoted string; an object with none (a share's copy) is not read in part when `If-Range` is sent.
 */
export function rangeAsked(headers: { range?: unknown; 'if-range'?: unknown }, etag?: string): ByteRange | undefined {
  const asked = rangeOf(headers.range);
  if (!asked) return undefined;
  const version = headers['if-range'];
  if (version !== undefined && (typeof version !== 'string' || etag === undefined || version.trim() !== etag)) return undefined;
  return asked;
}

/** How many bytes a read sends: the span asked for, or the whole object. */
export const bytesSent = (opened: Streamed): number => (opened.span ? opened.span.end - opened.span.start + 1 : opened.size);

/** The headers of a read: `206` with `Content-Range` for a span, `200` otherwise; both say ranges are taken and how long the body is, and the version (`ETag`) to send back as `If-Range`. */
export function streamedHeaders(reply: FastifyReply, opened: Streamed, etag?: string): FastifyReply {
  reply.header('Accept-Ranges', 'bytes').header('Content-Length', String(bytesSent(opened)));
  if (etag) reply.header('ETag', etag);
  if (opened.span) reply.status(206).header('Content-Range', `bytes ${opened.span.start}-${opened.span.end}/${opened.size}`);
  return reply;
}

/** A range past the end of the object: `416`, with the object's size, so the app knows where it ends. */
export function rangeRefused(reply: FastifyReply, size: number): FastifyReply {
  if (Number.isFinite(size)) reply.header('Content-Range', `bytes */${size}`);
  return reply.status(416).send({ error: 'the range asked for is past the end of the object', code: 'range' });
}
