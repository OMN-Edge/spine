import { existsSync, readFileSync } from 'fs';
import { timingSafeEqual } from 'crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { v4 as uuidv4 } from 'uuid';
import type { SharedBundle } from 'spine-core/store/types.js';

declare module 'fastify' {
  interface FastifyRequest {
    /** The live link a reader's route is for: set by `liveShare` (below) before the handler runs. Unset on a route without it. */
    share: SharedBundle;
  }
}
import { getAccountsStore } from 'spine-core/store/index.js';
import { landingSetting, receiptKeysSetting, sharedLimits } from '../config.js';
import { accountEntitlements, liveSharesFor } from '../plans/entitlements.js';
import { BLOB_NAME, KEPT_LOOKUP, KEPT_NAME, SHARE_ID, blobNames, inboxNames, keptNames, blobSize, keptObjectIds, readKept, readObjectList, removeBlob, removeKeptObject, streamKeptObject, removeBlobs, removeInbox, removeShare, streamBlob, streamBundle, writeBlob, writeBundle, writeKept, writeObjectList } from '../shared-files.js';
import { createHash } from 'crypto';
import { RECEIPT_TASKS, receiptKeys, receiptMessage, receiptSchema, signedBy } from 'spine-core/relay/receipt.js';
import { readSlots } from '../read-slots.js';
import { readBudget } from '../read-budget.js';
import { spaceFor } from '../disk-space.js';
import { RangeNotSatisfiable } from '../objects/types.js';
import { bytesSent, rangeAsked, rangeRefused, streamedHeaders } from '../ranges.js';
import { OBJECT_ID, streamObject } from '../vault-files.js';
import { damagedOnDisk, keepsPerson } from './vault.js';

/** The most page images one share may hold. */
const MAX_BLOBS = 10_000;
import { requireAuth } from 'spine-core/routes/middleware.js';
import { countryOf } from '../geo.js';
import { accessRequestMail, cardOpenedMail, cardReviewMail } from '../identity/index.js';
import { getMailer, sendQuietly } from '../mail/index.js';
import { publicUrl } from 'spine-core/config.js';
import { issueToken } from '../relay/token.js';
import { relaySettings, relayEnv } from './relay.js';
import { FixedWindows, windowLimiter } from '../rate-limit.js';
import { chargeLink, linksRefuse } from '../plans/links.js';
import { logFailure } from '../failure.js';
import { utcDay } from '../plans/window.js';

/** What a link answers when its owner's plan has used up the month's views or bytes. */
const LINK_LIMIT = { error: 'this link has reached its limit for the month; it opens again next month', code: 'link_limit' } as const;
/** What it answers past a hidden fair-use ceiling: neutral, and with no number or time. */
const LINK_PAUSED = { error: 'this link is not available just now', code: 'fair_use' } as const;


/**
 * The server's part of an encrypted share (SECURITY.md M-36, docs/crypto-design.md stage 4). A link is a sealed copy of what it
 * shares, which the owner's device makes and uploads; the key is in the address after the `#` (or reaches one browser, wrapped to its
 * own key, when the owner approves), so **this side can open nothing**. It stores the bytes, ends them on time and on revoke, relays
 * the approval handshake, and notes where in the world and when the link was opened. Nothing here reads a record.
 *
 * The owner's routes need a session; the public ones are known only by the random id in the link and answer only with metadata and
 * sealed bytes. Rate limits are options so tests drive the real ones.
 */
export interface SharedRouteOptions {
  requestPerSource?: { max: number; timeWindow: string };
  requestPerLink?: { max: number; windowMs: number };
  readPerSource?: { max: number; timeWindow: string };
}

/** Requests waiting on one link at once. */
const MAX_WAITING = 5;
/** A row of a link that ended stays this long, so a late visitor is told it ended and the owner's device can still collect what happened. */
export const ENDED_GRACE_MS = 30 * 24 * 60 * 60 * 1000;

const VISITOR_KEY = /^[A-Za-z0-9_-]{43}$/;
const WRAPPED = /^[A-Za-z0-9_-]{60,400}$/;
/** The value a share's key makes for its pass: a 32-byte hash, base64url. */
const PASS_CHECK = /^[A-Za-z0-9_-]{43}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
const DOC_ID = /^[A-Za-z0-9-]{1,64}$/;
const PASS_MS = 10 * 60 * 1000;
/**
 * A share's pass is short: the relay cannot ask whether the link was revoked, so a pass already handed out works until it ends. The page asks
 * again as it goes (a pass is renewed with a minute left), and once the link is revoked or expired it is refused one.
 */
/** A card has no end of its own; this is the time the store holds for it. Its owner turns it off. */
const CARD_NO_END = '9999-12-31T00:00:00.000Z';
const CARD_MAX_BYTES = 64 * 1024;
const CARD_REVIEW_MS = 365 * 24 * 60 * 60 * 1000;
/** An owner is told of a card being opened at most this often, however often it is. */
const CARD_MAIL_EVERY_MS = 15 * 60 * 1000;
/** When each card's owner was last mailed of an opening, in the process: bounded and pruned as any window is (`rate-limit.ts`). */
const cardMailed = new FixedWindows(() => ({ mailed: false }));

export const SHARE_PASS_MS = 2 * 60 * 1000;

/**
 * A reader's kept translations (SECURITY.md M-56): one call sealed is at most this big; a link keeps at most so many (twice a day's calls of a
 * share at the relay's default), and a receipt older than an hour is not taken, so what is kept is what the relay answered for this link lately.
 */
const KEPT_MAX_BYTES = 256 * 1024;
const KEPT_PER_LINK = 400;
const KEPT_FRESH_MS = 60 * 60 * 1000;
const SEALED = /^[A-Za-z0-9_-]{24,}$/;

/**
 * Whether a receipt is the relay's, for a translation made with this link's pass, lately: what the server can check without the text, which
 * it never sees (the page that uses one checks the rest against its own text, `checkReceipt`). The keys are `SPINE_RECEIPT_KEYS`; the server
 * holds no key that signs.
 */
export async function relaySigned(raw: unknown, linkId: string, now = Date.now()): Promise<boolean> {
  const parsed = receiptSchema.safeParse(raw);
  if (!parsed.success) return false;
  const { sig, ...signed } = parsed.data;
  const key = (await receiptKeys(receiptKeysSetting())).get(signed.key);
  if (!key || signed.subject !== `share:${linkId}` || !(RECEIPT_TASKS as readonly string[]).includes(signed.task)) return false;
  if (signed.at < now - KEPT_FRESH_MS || signed.at > now + 5 * 60_000) return false;
  return signedBy(key, receiptMessage(signed), sig);
}

/**
 * The yearly reminder about an emergency card (FR-EMG-08): the owner of a card not sent or reviewed for a year is mailed once, neutrally, and
 * again a year after that if still nothing. The server knows only the date; it cannot see what is on the card. With no mailer nothing is
 * sent (the page asks the owner itself). Run at start and hourly.
 */
export async function remindCardReviews(now = new Date()): Promise<number> {
  const mailer = getMailer();
  if (!mailer.enabled) return 0;
  const store = getAccountsStore();
  const year = new Date(now.getTime() - CARD_REVIEW_MS).toISOString();
  let sent = 0;
  for (const due of await store.shared.cardsToRemind(year, year)) {
    const owner = await store.users.findById(due.userId);
    if (!owner) continue;
    // Marked first: a mail that fails is not tried every hour, and the next year's reminder is the retry. Whoever marks it is the one that mails it,
    // so several instances running this pass at once send one mail, not one each.
    if (!(await store.shared.markReminded(due.id, now.toISOString(), year))) continue;
    if (await sendQuietly(cardReviewMail(owner), 'the card-review mail', { account: owner.id })) sent++;
  }
  return sent;
}

/** Deletes the files of every share that has ended, and the rows long after. Run at start, hourly, and by a visit to an ended one. */
export async function sweepShares(now = new Date()): Promise<number> {
  const store = getAccountsStore();
  const ended = await store.shared.endedWithFiles(now.toISOString());
  for (const { id } of ended) await removeShare(id);
  await store.shared.forgetEnded(now.toISOString(), ENDED_GRACE_MS);
  return ended.length;
}

export async function sharedRoutes(app: FastifyInstance, opts: SharedRouteOptions = {}) {
  // Sealed bytes arrive as the body, as they are.
  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: sharedLimits().partBytes }, (_req, body, done) => done(null, body));

  /**
   * Whether a request shows what only the share's key makes (S-48, S-54). The id is in every address and in logs, so it proves nothing. A copy
   * with none stored (one made before it existed) is refused: it is made again, which sends one.
   */
  const showsKey = (bundle: { passCheck: string | null }, given: unknown): boolean => {
    if (!bundle.passCheck) return false;
    const a = Buffer.from(typeof given === 'string' ? given : '');
    const b = Buffer.from(bundle.passCheck);
    return a.length === b.length && timingSafeEqual(a, b);
  };

  /**
   * Sends a sealed copy or page image as a stream (S-58), with no more reads of one share open at once from one source than that source may
   * have, so the copy is never held whole in memory however often it is asked for.
   */
  const sendSealed = async (req: { ip?: string; log: { error: (o: unknown, m: string) => void } }, reply: import('fastify').FastifyReply, what: string, open: () => Promise<{ body: import('node:stream').Readable; size: number } | null>, counted?: { userId: string; view: boolean }) => {
    const release = readSlots.take(`${what}:${req.ip ?? ''}`);
    if (!release) return reply.status(429).send({ error: 'too many reads are open at once; try again in a moment', code: 'too_many_reads' });
    let opened: Awaited<ReturnType<typeof open>>;
    try { opened = await open(); } catch (err) {
      release();
      if (err instanceof RangeNotSatisfiable) return rangeRefused(reply, err.size);
      throw err;
    }
    if (!opened) { release(); return reply.status(404).send({ error: 'not found' }); }
    // In bytes an hour for this source and share, so a known id does not let one source pull a large copy again and again (S-57): the bytes sent.
    if (!(await readBudget.take(`${what}:${req.ip ?? ''}`, bytesSent(opened)))) {
      opened.body.destroy();
      release();
      return reply.status(429).send({ error: 'this has been read a great deal from here; try again later', code: 'read_budget' });
    }
    // What a link sends is counted against the owner's plan (`plans/links.ts`), as it starts: a read that is cut short still cost what it sent.
    if (counted) await chargeLink(counted.userId, bytesSent(opened), counted.view).catch(logFailure('counting what a link sent', { account: counted.userId }));
    opened.body.once('close', release);
    opened.body.on('error', err => req.log.error({ err }, 'a sealed copy could not be read to the end'));
    return streamedHeaders(reply.type('application/octet-stream'), opened).header('Cache-Control', 'no-store').header('X-Robots-Tag', 'noindex, nofollow').send(opened.body);
  };

  const live = async (id: string) => {
    if (!SHARE_ID.test(id)) return null;
    const bundle = await getAccountsStore().shared.get(id);
    if (!bundle) return null;
    if (bundle.revokedAt || Date.parse(bundle.expiresAt) <= Date.now()) {
      // Ended: nothing of it should be left on disk, whenever this is noticed.
      if (bundle.size > 0 || bundle.blobs > 0) void sweepShares().catch(logFailure('removing an ended share'));
      return 'ended' as const;
    }
    return bundle;
  };

  /**
   * A route of a link's reader, before its handler: a link that is no share answers 404, one that ended 410 (and says so, `ended`), and where
   * `key` names where the value only the share's key makes is sent (S-48, S-91), a request without it answers 403. `card` says what a card is
   * to the route: refused (it has no model calls nor translations), read without the key (it is opened from a printed code), or held to the
   * key as a share is. The live link is `req.share`.
   */
  const liveShare = (opts: { key?: 'header' | 'body'; card?: 'refused' | 'keyless' | 'checked' } = {}) => async (req: FastifyRequest, reply: FastifyReply) => {
    const bundle = await live((req.params as { id: string }).id);
    if (!bundle) return reply.status(404).send({ error: 'not found' });
    if (bundle === 'ended') return reply.status(410).send({ error: 'this link is no longer active', ended: true });
    // A link for an appointment opens only from its time (made when the appointment was booked): until then nothing of it is given, and the
    // reader's page says when it opens.
    if (bundle.opensAt && Date.parse(bundle.opensAt) > Date.now()) return reply.status(403).send({ error: 'this link opens later', code: 'not_yet', opens_at: bundle.opensAt });
    if (bundle.kind === 'card' && opts.card === 'refused') return reply.status(404).send({ error: 'not found' });
    if (opts.key && !(bundle.kind === 'card' && opts.card === 'keyless')) {
      const given = opts.key === 'header' ? req.headers['x-spine-check'] : (req.body as { check?: unknown } | undefined)?.check;
      if (!showsKey(bundle, given)) return reply.status(403).send({ error: 'the share’s key is needed for this', code: 'share_key_needed' });
    }
    req.share = bundle;
  };

  /** What the owner's device sends with a copy or a card beside its bytes: the value only its key makes, and whose records it is of. */
  const readShareHeaders = (req: FastifyRequest): { passCheck: string; profile: string | null } | { error: string } => {
    const passCheck = req.headers['x-spine-pass-check'];
    if (typeof passCheck !== 'string' || !PASS_CHECK.test(passCheck)) return { error: 'the pass check is needed, in the expected form' };
    const profile = req.headers['x-spine-profile'];
    if (profile !== undefined && (typeof profile !== 'string' || !OBJECT_ID.test(profile))) return { error: 'the person is not named in the expected form' };
    return { passCheck, profile: profile ?? null };
  };

  /** What the store's refusal of a copy or a card answers. */
  const refusedPut = (reply: FastifyReply, put: 'taken' | 'revoked' | 'too_many_cards', what: 'card' | 'share') => {
    if (put === 'too_many_cards') return reply.status(409).send({ error: 'too many cards are on; turn one off first', code: 'too_many_cards' });
    return reply.status(put === 'taken' ? 404 : 409).send({ error: put === 'taken' ? 'not found' : what === 'card' ? 'this card was turned off' : 'this share was revoked' });
  };

  const noRoom = (reply: FastifyReply) => reply.status(507).send({ error: 'the server is short of room just now; try again later', code: 'storage_low' });

  // ── The owner's ──────────────────────────────────────────────────────────────────────────────────────────────────────────

  app.put<{ Params: { id: string }; Body: Buffer }>('/api/shared/:id', { preHandler: requireAuth }, async (req, reply) => {
    const limits = sharedLimits();
    const { id } = req.params;
    // The emergency card: one sealed bundle with no end of its own, outside the plan's share limits (it is on every plan), small, and never waiting for approval.
    if (req.headers['x-spine-kind'] === 'card') {
      if (!SHARE_ID.test(id) || !Buffer.isBuffer(req.body) || req.body.length === 0 || req.body.length > CARD_MAX_BYTES) return reply.status(400).send({ error: 'an id and a sealed card of at most 64 KB are needed' });
      if (!(await spaceFor(req.body.length))) return noRoom(reply);
      const sent = readShareHeaders(req);
      if ('error' in sent) return reply.status(400).send(sent);
      const put = await getAccountsStore().shared.put(req.userId, { id, expiresAt: CARD_NO_END, requireApproval: false, size: req.body.length, blobs: 0, blobBytes: 0, kind: 'card', passCheck: sent.passCheck, profileId: sent.profile }, new Date().toISOString());
      if (put !== 'ok') return refusedPut(reply, put, 'card');
      await writeBundle(id, req.body);
      return reply.status(201).send({ ok: true });
    }
    const expires = String(req.headers['x-spine-expires'] ?? '');
    if (!SHARE_ID.test(id) || !ISO.test(expires) || Date.parse(expires) <= Date.now() || !Buffer.isBuffer(req.body) || req.body.length === 0) {
      return reply.status(400).send({ error: 'an id, an end time in the future and the sealed copy are needed' });
    }
    if (Date.parse(expires) - Date.now() > 31 * 24 * 60 * 60 * 1000) return reply.status(400).send({ error: 'a share may last at most 31 days' });
    const store = getAccountsStore();
    const used = await store.shared.usage(req.userId, new Date().toISOString());
    const existing = await store.shared.get(id);
    // One past its end takes a place again: it is not being replaced.
    const replacing = existing && existing.userId === req.userId && !existing.revokedAt && Date.parse(existing.expiresAt) > Date.now();
    // A plan with a share of its own limits how many are live, and which can wait for approval (billing off: the instance's ceiling only).
    const plan = await accountEntitlements(req.userId);
    const requireApproval = req.headers['x-spine-approval'] === '1';
    if (requireApproval && plan && !plan.approvalMode) return reply.status(402).send({ error: 'approving visitors is not part of the account’s plan', code: 'plan_required' });
    if (!replacing && used.bundles >= (await liveSharesFor(req.userId))) {
      const byPlan = plan?.liveShares != null && used.bundles >= plan.liveShares;
      return reply.status(byPlan ? 402 : 409).send({ error: byPlan ? 'another live share is not part of the account’s plan' : 'too many shares are live; revoke one first', code: byPlan ? 'plan_required' : 'too_many' });
    }
    // A device that names its page images (`x-spine-keep-images: 1`) sends the new ones first and this last, so the copy is never without
    // the pages it names: the images stay, and `blobs/keep` then removes what the new copy no longer uses. Without it (a page from before),
    // the images of the earlier copy go, and the new ones follow.
    const keep = replacing && req.headers['x-spine-keep-images'] === '1';
    if (used.bytes - (replacing ? existing.size + (keep ? 0 : existing.blobBytes) : 0) + req.body.length > limits.totalBytes) return reply.status(413).send({ error: 'the shares hold too much; revoke one first', code: 'full' });
    // What a recipient's browser must show to get the pass for its model calls: a value only the share's key makes, which the owner's device
    // sends with the copy (S-48). A copy sent again without one keeps the value it has.
    if (!(await spaceFor(req.body.length))) return noRoom(reply);
    // Which person's records the copy is of, as the device that made it says: their owner may end it, and it ends with its maker's access (T-101).
    const sent = readShareHeaders(req);
    if ('error' in sent) return reply.status(400).send(sent);
    // A device that has not heard of a key changed on another would put the copy back under the old one, and the old address would open again (S-96).
    if (replacing && existing.passCheck && existing.passCheck !== sent.passCheck && req.headers['x-spine-new-key'] !== '1') return reply.status(409).send({ error: 'this link’s key was changed on another device; open the records again and retry', code: 'key_changed' });
    // When the copy starts to open (a link for an appointment): before its end, or none.
    const opens = req.headers['x-spine-opens'];
    if (opens !== undefined && (typeof opens !== 'string' || !ISO.test(opens) || Date.parse(opens) >= Date.parse(expires))) return reply.status(400).send({ error: 'x-spine-opens must be a time before the end' });
    const put = await store.shared.put(req.userId, { id, expiresAt: expires, requireApproval, size: req.body.length, blobs: keep ? existing.blobs : 0, blobBytes: keep ? existing.blobBytes : 0, passCheck: sent.passCheck, profileId: sent.profile, opensAt: typeof opens === 'string' ? new Date(opens).toISOString() : null }, new Date().toISOString());
    if (put !== 'ok') return refusedPut(reply, put, 'share');
    if (!keep) await removeBlobs(id);
    await writeBundle(id, req.body);
    return reply.status(201).send({ ok: true });
  });

  // After a promotion (SECURITY.md **M-51**): the person who took a profile takes over the card the old owner's account published for it, so the
  // printed code goes on working and is theirs to replace or turn off. Only an account holding a promoted grant from the card's owner, naming its id.
  app.post<{ Params: { id: string } }>('/api/shared/:id/take', { preHandler: [requireAuth, app.rateLimit({ max: 20, timeWindow: '10 minutes' })] }, async (req, reply) => {
    if (!SHARE_ID.test(req.params.id)) return reply.status(404).send({ error: 'not found' });
    const done = await getAccountsStore().shared.take(req.userId, req.params.id, new Date().toISOString());
    if (done === 'not_found') return reply.status(404).send({ error: 'not found' });
    if (done === 'too_many') return reply.status(409).send({ error: 'too many cards are on; turn one off first', code: 'too_many_cards' });
    return reply.send({ ok: true });
  });

  // The owner says their card is still right: the year for the reminder starts over. (Sending the card again does the same.)
  app.post<{ Params: { id: string } }>('/api/shared/:id/review', { preHandler: requireAuth }, async (req, reply) => {
    if (!SHARE_ID.test(req.params.id) || !(await getAccountsStore().shared.touchCard(req.userId, req.params.id, new Date().toISOString()))) return reply.status(404).send({ error: 'not found' });
    return reply.send({ ok: true });
  });

  /** The owner's own live share, or null. Not a card, which has no page images and whose size no limit counts (S-84). */
  const ownBundle = async (userId: string, id: string) => {
    const bundle = SHARE_ID.test(id) ? await getAccountsStore().shared.get(id) : null;
    return bundle && bundle.userId === userId && bundle.kind === 'share' && !bundle.revokedAt && Date.parse(bundle.expiresAt) > Date.now() ? bundle : null;
  };

  // A page image, under the name the owner's device gave it. One sent again under the same name replaces the first, counted once.
  app.put<{ Params: { id: string; n: string }; Body: Buffer }>('/api/shared/:id/blob/:n', { preHandler: requireAuth }, async (req, reply) => {
    const limits = sharedLimits();
    const name = req.params.n;
    const store = getAccountsStore();
    const bundle = await ownBundle(req.userId, req.params.id);
    if (!bundle) return reply.status(404).send({ error: 'not found' });
    if (!BLOB_NAME.test(name) || !Buffer.isBuffer(req.body) || req.body.length === 0) return reply.status(400).send({ error: 'a name and the sealed file are needed' });
    if (!(await spaceFor(req.body.length))) return noRoom(reply);
    // Only its size: an image sent again replaces the one before, which is counted out (a size, never read: it can be large).
    const old = await blobSize(bundle.id, name);
    if (old === null && bundle.blobs >= MAX_BLOBS) return reply.status(413).send({ error: 'a share holds at most 10,000 page images', code: 'full' });
    const used = await store.shared.usage(req.userId, new Date().toISOString());
    if (used.bytes - (old ?? 0) + req.body.length > limits.totalBytes) return reply.status(413).send({ error: 'the shares hold too much; revoke one first', code: 'full' });
    await writeBlob(bundle.id, name, req.body);
    if (old !== null) await store.shared.removeBlob(req.userId, bundle.id, old);
    await store.shared.addBlob(req.userId, bundle.id, req.body.length);
    return reply.status(201).send({ ok: true });
  });

  // Which page images the share holds, so a copy sent again sends only the ones it lacks.
  app.get<{ Params: { id: string } }>('/api/shared/:id/blobs', { preHandler: requireAuth }, async (req, reply) => {
    const bundle = await ownBundle(req.userId, req.params.id);
    if (!bundle) return reply.status(404).send({ error: 'not found' });
    return reply.header('Cache-Control', 'no-store').send({ names: await blobNames(bundle.id) });
  });

  // After a new copy: the images it names stay, every other goes, and stops counting against the account's limit.
  app.post<{ Params: { id: string }; Body: { names?: unknown } }>('/api/shared/:id/blobs/keep', { preHandler: requireAuth }, async (req, reply) => {
    const names = req.body?.names;
    if (!Array.isArray(names) || names.length > MAX_BLOBS || !names.every(n => typeof n === 'string' && BLOB_NAME.test(n))) return reply.status(400).send({ error: 'the names of the images to keep are needed' });
    const bundle = await ownBundle(req.userId, req.params.id);
    if (!bundle) return reply.status(404).send({ error: 'not found' });
    const kept = new Set(names as string[]);
    let removed = 0;
    for (const name of await blobNames(bundle.id)) {
      if (kept.has(name)) continue;
      const size = await blobSize(bundle.id, name);
      await removeBlob(bundle.id, name);
      if (size !== null) await getAccountsStore().shared.removeBlob(req.userId, bundle.id, size);
      removed++;
    }
    return reply.send({ removed });
  });

  /**
   * A vault object a link may serve (SECURITY.md S-160): a file (`blob`) of the owner's own vault, live, and of the person the link is of. Asked when the
   * list is written, and again at every read together with the digest kept when it was listed, so an object written again under its id is not served.
   */
  const servable = (bundle: SharedBundle, meta: import('spine-core/store/types.js').VaultObjectMeta | null | undefined) =>
    !!meta && !meta.deleted && meta.kind === 'blob' && !!bundle.profileId && meta.profile_id === bundle.profileId;

  // Which of the owner's vault objects the link serves its reader: the page images its copy names, whose keys it carries. `add` puts them beside
  // those listed (before a copy that names them is sent); without it the list is exactly these (after), and what was kept of one no longer named
  // goes. One the link may not serve refuses them all. Only a link that says whose records it is of may list any.
  app.put<{ Params: { id: string }; Body: { ids?: unknown; add?: unknown } }>('/api/shared/:id/objects', { preHandler: requireAuth, config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { ids, add } = req.body ?? {};
    if (!Array.isArray(ids) || ids.length > MAX_BLOBS || !ids.every(i => typeof i === 'string' && OBJECT_ID.test(i)) || (add !== undefined && typeof add !== 'boolean')) {
      return reply.status(400).send({ error: 'the ids of the vault objects the link serves are needed' });
    }
    const bundle = await ownBundle(req.userId, req.params.id);
    if (!bundle) return reply.status(404).send({ error: 'not found' });
    const wanted = [...new Set(ids as string[])];
    // The owner's vault listed once, not one read for each object.
    const vault = wanted.length > 0 ? new Map((await getAccountsStore().vault.list(req.userId, 0)).map(o => [o.id, o])) : new Map();
    const refused = wanted.filter(id => !servable(bundle, vault.get(id)));
    if (refused.length > 0) return reply.status(409).send({ error: 'a link serves only files of the records it is of, as the vault holds them now', code: 'objects_refused', refused });
    const fresh = wanted.map(id => ({ id, digest: vault.get(id)!.digest }));
    const listed = add === true ? [...new Map([...(await readObjectList(bundle.id)), ...fresh].map(o => [o.id, o])).values()] : fresh;
    if (listed.length > MAX_BLOBS) return reply.status(413).send({ error: 'a share holds at most 10,000 page images', code: 'full' });
    await writeObjectList(bundle.id, listed);
    if (add !== true) {
      const named = new Set(listed.map(o => o.id));
      for (const kept of await keptObjectIds(bundle.id)) if (!named.has(kept)) await removeKeptObject(bundle.id, kept);
    }
    return reply.send({ ok: true, objects: listed.length });
  });

  app.patch<{ Params: { id: string }; Body: { expires_at?: unknown; require_approval?: unknown } }>('/api/shared/:id', { preHandler: requireAuth }, async (req, reply) => {
    const { expires_at: expires, require_approval: approval } = req.body ?? {};
    if (expires !== undefined && (typeof expires !== 'string' || !ISO.test(expires) || Date.parse(expires) <= Date.now() || Date.parse(expires) - Date.now() > 31 * 24 * 60 * 60 * 1000)) return reply.status(400).send({ error: 'expires_at must be a time within the next 31 days' });
    if (approval !== undefined && typeof approval !== 'boolean') return reply.status(400).send({ error: 'require_approval must be true or false' });
    if (approval === true && (await accountEntitlements(req.userId))?.approvalMode === false) return reply.status(402).send({ error: 'approving visitors is not part of the account’s plan', code: 'plan_required' });
    // Giving one that ended a new end makes it live again, so it takes a place among the live ones.
    const ended = expires !== undefined && SHARE_ID.test(req.params.id) ? await getAccountsStore().shared.get(req.params.id) : null;
    // A link that opens later never ends before it opens.
    if (ended?.opensAt && Date.parse(expires as string) <= Date.parse(ended.opensAt)) return reply.status(400).send({ error: 'this link opens later; it must end after it opens', code: 'ends_before_it_opens' });
    if (ended && ended.userId === req.userId && Date.parse(ended.expiresAt) <= Date.now() && (await getAccountsStore().shared.usage(req.userId, new Date().toISOString())).bundles >= (await liveSharesFor(req.userId))) {
      return reply.status(409).send({ error: 'too many shares are live; revoke one first', code: 'too_many' });
    }
    if (!SHARE_ID.test(req.params.id) || !(await getAccountsStore().shared.update(req.userId, req.params.id, { expiresAt: expires as string | undefined, requireApproval: approval as boolean | undefined }))) return reply.status(404).send({ error: 'not found' });
    return reply.send({ ok: true });
  });

  // Ended by the account that made it, or by the owner of the person whose records it is of: a link someone let in made of them is the owner's
  // to end too (T-101). The owner is the account that let the link's maker into that person's records: a grant of theirs names both. An object in the
  // requester's own vault proves nothing, since any account may write any id there (SECURITY.md S-75).
  app.delete<{ Params: { id: string } }>('/api/shared/:id', { preHandler: requireAuth }, async (req, reply) => {
    const store = getAccountsStore();
    if (!SHARE_ID.test(req.params.id)) return reply.status(404).send({ error: 'not found' });
    const found = await store.shared.get(req.params.id);
    const keeper = found?.profileId && found.userId !== req.userId && (await store.delegations.ownedBy(req.userId)).some(g => g.delegate_pin !== null && g.delegate_user_id === found.userId && g.profile_id === found.profileId) && (await keepsPerson(req.userId, found.userId, found.profileId));
    const by = keeper && found ? found.userId : req.userId;
    if (!(await store.shared.revoke(by, req.params.id, new Date().toISOString()))) return reply.status(404).send({ error: 'not found' });
    await removeShare(req.params.id);
    return reply.send({ ok: true });
  });

  // What the link's visitors did, for the owner's device to collect: browsers asking to be let in, and openings. Collected once.
  // Those of the person whose records are open, where the device names one: what is another person's waits for theirs (S-89).
  app.get<{ Querystring: { profile?: string } }>('/api/shared/events', { preHandler: requireAuth }, async (req, reply) => {
    const store = getAccountsStore();
    const profile = typeof req.query.profile === 'string' && OBJECT_ID.test(req.query.profile) ? req.query.profile : undefined;
    const [requests, opens] = await Promise.all([store.shared.pendingRequests(req.userId, profile), store.shared.pendingOpens(req.userId, 500, profile)]);
    return reply.header('Cache-Control', 'no-store').send({ requests, opens });
  });

  app.post<{ Body: { requests?: unknown; opens?: unknown } }>('/api/shared/events/ack', { preHandler: requireAuth }, async (req, reply) => {
    const { requests = [], opens = [] } = req.body ?? {};
    if (!Array.isArray(requests) || !Array.isArray(opens) || requests.length > 1000 || opens.length > 1000 || !requests.every(r => typeof r === 'string') || !opens.every(o => Number.isInteger(o))) {
      return reply.status(400).send({ error: 'ids of requests and openings are needed' });
    }
    await getAccountsStore().shared.ackRequests(req.userId, requests as string[]);
    await getAccountsStore().shared.ackOpens(req.userId, opens as number[]);
    return reply.send({ ok: true });
  });

  // What readers of the owner's links had translated, for the owner's device to take into the records (M-56): the links it names that are its own,
  // each call sealed with the link's key, collected once. The device checks each against its own text before it keeps anything.
  app.get<{ Querystring: { links?: string } }>('/api/shared/translations/inbox', { preHandler: requireAuth }, async (req, reply) => {
    const ids = (req.query.links ?? '').split(',').filter(id => SHARE_ID.test(id)).slice(0, 100);
    const calls: Array<{ link: string; name: string; kept: unknown }> = [];
    for (const id of ids) {
      const bundle = await getAccountsStore().shared.get(id);
      if (!bundle || bundle.userId !== req.userId || bundle.kind !== 'share') continue;
      for (const name of await inboxNames(id)) {
        if (calls.length >= 200) break;
        const bytes = await readKept(id, name);
        if (!bytes) { await removeInbox(id, name); continue; }
        try { calls.push({ link: id, name, kept: JSON.parse(bytes.toString('utf8')) }); } catch { await removeInbox(id, name); }
      }
    }
    return reply.header('Cache-Control', 'no-store').send({ calls });
  });

  app.post<{ Body: { taken?: unknown } }>('/api/shared/translations/inbox/ack', { preHandler: requireAuth }, async (req, reply) => {
    const taken = req.body?.taken;
    if (!Array.isArray(taken) || taken.length > 500 || !taken.every(t => t && typeof t === 'object' && SHARE_ID.test(String((t as { link?: unknown }).link)) && KEPT_NAME.test(String((t as { name?: unknown }).name)))) {
      return reply.status(400).send({ error: 'the links and names of what was taken are needed' });
    }
    for (const { link, name } of taken as Array<{ link: string; name: string }>) {
      const bundle = await getAccountsStore().shared.get(link);
      if (bundle?.userId === req.userId) await removeInbox(link, name);
    }
    return reply.send({ ok: true });
  });

  // The owner's device answers a browser's request: for an approval, the share key wrapped to that browser's own key.
  app.post<{ Params: { rid: string }; Body: { decision?: unknown; wrapped_key?: unknown } }>('/api/shared/requests/:rid/decision', { preHandler: requireAuth }, async (req, reply) => {
    const { decision, wrapped_key: wrapped } = req.body ?? {};
    if (decision !== 'approved' && decision !== 'denied') return reply.status(400).send({ error: 'decision must be approved or denied' });
    if (decision === 'approved' && (typeof wrapped !== 'string' || !WRAPPED.test(wrapped))) return reply.status(400).send({ error: 'an approval carries the wrapped key' });
    const done = await getAccountsStore().shared.decide(req.userId, req.params.rid, decision, decision === 'approved' ? (wrapped as string) : null, new Date().toISOString());
    if (!done) return reply.status(404).send({ error: 'not found, already answered, or the link has ended' });
    return reply.send({ ok: true });
  });

  // ── The public ───────────────────────────────────────────────────────────────────────────────────────────────────────────

  // The plan's views and bytes for a month (plans/links.ts): past them a link stays live and refuses its readers until the next month; a card never.
  const limited = async (bundle: { kind: string; userId: string }) => (bundle.kind === 'share' ? await linksRefuse(bundle.userId) : null);

  const read = { config: { rateLimit: opts.readPerSource ?? { max: 60, timeWindow: '1 minute' } } };

  app.get<{ Params: { id: string } }>('/api/shared/:id/meta', { ...read, preHandler: liveShare() }, async (req, reply) => {
    const bundle = req.share;
    return reply.header('Cache-Control', 'no-store').send({ kind: bundle.kind, expires_at: bundle.kind === 'card' ? null : bundle.expiresAt, approval: bundle.requireApproval, size: bundle.size, blobs: bundle.blobs, relay: relaySettings() !== null });
  });

  // What it reads is counted on the owner's plan, so the id alone (it is in the address and in logs) reads nothing: the browser shows what only the key makes (S-91).
  app.get<{ Params: { id: string } }>('/api/shared/:id/bundle', { ...read, preHandler: liveShare({ key: 'header', card: 'keyless' }) }, async (req, reply) => {
    const bundle = req.share;
    const refused = await limited(bundle);
    if (refused) return reply.status(429).send(refused === 'plan' ? LINK_LIMIT : LINK_PAUSED);
    return sendSealed(req, reply, `bundle:${bundle.id}`, () => streamBundle(bundle.id, rangeAsked(req.headers)), bundle.kind === 'share' ? { userId: bundle.userId, view: true } : undefined);
  });

  app.get<{ Params: { id: string; n: string } }>('/api/shared/:id/blob/:n', { config: { rateLimit: opts.readPerSource ?? { max: 600, timeWindow: '1 minute' } }, preHandler: liveShare({ key: 'header', card: 'keyless' }) }, async (req, reply) => {
    const bundle = req.share;
    const name = req.params.n;
    if (!BLOB_NAME.test(name)) return reply.status(404).send({ error: 'not found' });
    const refused = await limited(bundle);
    if (refused) return reply.status(429).send(refused === 'plan' ? LINK_LIMIT : LINK_PAUSED);
    return sendSealed(req, reply, `blob:${bundle.id}`, () => streamBlob(bundle.id, name, rangeAsked(req.headers)), bundle.kind === 'share' ? { userId: bundle.userId, view: false } : undefined);
  });

  // A page the vault holds, served to a link's reader if the link lists it (S-160): sealed under that object's own key, which only the link's copy
  // carries. As the vault holds it, when it is still what was listed (checked as the vault's own reads are, S-159); else the copy the link kept when
  // the owner removed it. Read, counted and limited as the link's own page images are.
  app.get<{ Params: { id: string; o: string } }>('/api/shared/:id/object/:o', { config: { rateLimit: opts.readPerSource ?? { max: 600, timeWindow: '1 minute' } }, preHandler: liveShare({ key: 'header', card: 'refused' }) }, async (req, reply) => {
    const bundle = req.share;
    const objectId = req.params.o;
    const listed = OBJECT_ID.test(objectId) ? (await readObjectList(bundle.id)).find(o => o.id === objectId) : undefined;
    if (!listed) return reply.status(404).send({ error: 'not found' });
    const refused = await limited(bundle);
    if (refused) return reply.status(429).send(refused === 'plan' ? LINK_LIMIT : LINK_PAUSED);
    const meta = await getAccountsStore().vault.get(bundle.userId, objectId);
    if (servable(bundle, meta) && meta!.digest === listed.digest) {
      if (!req.headers.range && (await damagedOnDisk(bundle.userId, objectId, meta!))) {
        req.log.error({ account: bundle.userId, object: objectId }, 'a sealed object a link serves is not what was stored: its bytes changed on the disk');
        return reply.status(500).send({ error: 'this page’s stored bytes are damaged', code: 'damaged' });
      }
      return sendSealed(req, reply, `blob:${bundle.id}`, () => streamObject(bundle.userId, objectId, rangeAsked(req.headers, `"${meta!.seq}"`)), { userId: bundle.userId, view: false });
    }
    return sendSealed(req, reply, `blob:${bundle.id}`, () => streamKeptObject(bundle.id, objectId, rangeAsked(req.headers)), { userId: bundle.userId, view: false });
  });

  // A browser asks to be let in. It sends its own public key; on approval the owner's device wraps the share key to it, so a leaked
  // link alone opens nothing. The same browser asking again changes nothing and sends nothing.
  const perLink = windowLimiter(opts.requestPerLink ?? { max: 10, windowMs: 60 * 60 * 1000 }, req => (req.params as { id?: string }).id ?? '', 'too many requests for this link, try again later', 'share access request per link');
  app.post<{ Params: { id: string }; Body: { key?: unknown; note?: unknown } }>(
    '/api/shared/:id/access-request',
    { config: { rateLimit: opts.requestPerSource ?? { max: 10, timeWindow: '1 minute' } }, preHandler: [perLink, liveShare()] },
    async (req, reply) => {
      const bundle = req.share;
      const key = req.body?.key;
      if (typeof key !== 'string' || !VISITOR_KEY.test(key)) return reply.status(400).send({ error: 'a public key is needed' });
      if (!bundle.requireApproval) return reply.status(409).send({ error: 'this link does not need approval' });
      // Text from a stranger: cut short, control characters out. The owner sees it as text and it is not in the mail.
      const raw = typeof req.body?.note === 'string' ? req.body.note : '';
      const note = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 120) || null;
      const country = await countryOf(req.ip ?? null);
      const id = uuidv4();
      const requestedAt = new Date().toISOString();
      const made = await getAccountsStore().shared.createRequest(bundle.id, { id, visitorKey: key, note, country, requestedAt }, MAX_WAITING);
      if (made === 'waiting') return reply.status(429).send({ error: 'too many requests are waiting for this link' });
      if (made === 'known') {
        // Asking again: the browser's own earlier request, found by its key.
        const again = (await getAccountsStore().shared.pendingRequests(bundle.userId)).find(r => r.bundleId === bundle.id && r.visitorKey === key);
        return reply.header('Cache-Control', 'no-store').send({ request_id: again?.id ?? null, status: again?.status ?? 'pending', known: true });
      }
      if (getMailer().enabled) {
        const owner = await getAccountsStore().users.findById(bundle.userId);
        if (owner) void sendQuietly(accessRequestMail(owner, publicUrl(`/share-requests/${id}`), requestedAt, country), 'the mail of a request to open a share', { account: owner.id });
      }
      return reply.status(202).header('Cache-Control', 'no-store').send({ request_id: id, status: 'pending' });
    },
  );

  // The browser asks what became of its request; an approval carries the share key wrapped to its own key.
  app.get<{ Params: { id: string; rid: string } }>('/api/shared/:id/access-request/:rid', { ...read, preHandler: liveShare() }, async (req, reply) => {
    const bundle = req.share;
    const found = await getAccountsStore().shared.getRequest(bundle.id, req.params.rid);
    if (!found) return reply.status(404).send({ error: 'not found' });
    return reply.header('Cache-Control', 'no-store').send({ status: found.status, wrapped_key: found.status === 'approved' ? found.wrappedKey : null });
  });

  // The recipient's browser says it opened the link, or a document of it (what is in a share only it can know). Only where in the
  // world and when are kept; never an address.
  // It takes the value only the share's key makes, as the pass does, and the store keeps at most a thousand openings waiting to be collected
  // for a share, so the owner's record of who read a link cannot be filled by someone who holds only its id (S-54).
  app.post<{ Params: { id: string }; Body: { document_id?: unknown; check?: unknown } }>('/api/shared/:id/opened', { config: { rateLimit: opts.readPerSource ?? { max: 120, timeWindow: '1 minute' } }, preHandler: liveShare({ key: 'body' }) }, async (req, reply) => {
    const bundle = req.share;
    const doc = req.body?.document_id;
    if (doc !== undefined && doc !== null && (typeof doc !== 'string' || !DOC_ID.test(doc))) return reply.status(400).send({ error: 'document_id must be an id' });
    await getAccountsStore().shared.logOpen(bundle.id, new Date().toISOString(), await countryOf(req.ip ?? null), (doc as string | null | undefined) ?? null, typeof doc === 'string');
    if (typeof doc !== 'string') await getAccountsStore().metrics.bump(bundle.kind === 'card' ? 'card_opened' : 'share_opened', utcDay(new Date())).catch(logFailure('counting a link opened'));
    if (bundle.kind === 'card' && typeof doc !== 'string') {
      // Every opening is logged (above); the owner is mailed the first in a while, so a card shown ten times at a desk is one mail.
      const last = cardMailed.current(bundle.id, Date.now(), CARD_MAIL_EVERY_MS);
      if (getMailer().enabled && !last.mailed) {
        cardMailed.keep(bundle.id, { ...last, mailed: true });
        const owner = await getAccountsStore().users.findById(bundle.userId);
        if (owner) void sendQuietly(cardOpenedMail(owner, new Date().toISOString(), await countryOf(req.ip ?? null)), 'the mail of a card being opened', { account: owner.id });
      }
    }
    return reply.status(204).send();
  });

  // How the recipient's browser should behave when it translates or asks a question: the same settings as the owner's device is given, with
  // the relay as the model's host. Settings only (model names, switches), nothing secret.
  app.get<{ Params: { id: string } }>('/api/shared/:id/config', { ...read, preHandler: liveShare() }, async (_req, reply) => {
    const settings = relaySettings();
    // Where the footer leads is the operator's to name, relay or no relay: the recipient's core cannot read this process's environment.
    const landing = landingSetting();
    return reply.header('Cache-Control', 'no-store').send({ env: { ...(landing ? { SPINE_LANDING_URL: landing } : {}), ...(settings ? relayEnv(settings) : {}) } });
  });

  // A pass for the model calls a recipient's browser makes while reading (translating, asking): good for the share's own time only,
  // counted against the share. Whoever holds the link may make them, as they may read what it shares: the id is in the address and in logs,
  // so it is not enough, and the browser shows a value only the key makes (S-48); a copy with none stored is refused.
  // A card is read, never asked about: it has no model calls.
  app.post<{ Params: { id: string }; Body: { check?: unknown } }>('/api/shared/:id/relay-token', { config: { rateLimit: opts.readPerSource ?? { max: 30, timeWindow: '1 minute' } }, preHandler: liveShare({ key: 'body', card: 'refused' }) }, async (req, reply) => {
    const bundle = req.share;
    const settings = relaySettings();
    if (!settings) return reply.status(503).send({ error: 'this instance has no relay for model calls', code: 'no_relay' });
    const left = Date.parse(bundle.expiresAt) - Date.now();
    const { token, expiresAt } = issueToken(settings.secret, `share:${bundle.id}`, Math.min(SHARE_PASS_MS, left));
    return reply.header('Cache-Control', 'no-store').send({ token, expires_at: expiresAt });
  });

  // A reader's page keeps a translation it caused (SECURITY.md M-56): one call, sealed with the link's key (the server cannot open it), beside the
  // relay's receipt, under a lookup made from the key. Only with the value only the key makes, for a live link that is not a card, with a receipt
  // the relay signed for this link's pass lately, once a receipt, within the link's count and the free-space reserve (S-56). Gone with the link.
  app.post<{ Params: { id: string }; Body: { check?: unknown; lookup?: unknown; receipt?: unknown; sealed?: unknown } }>('/api/shared/:id/translations', { config: { rateLimit: opts.readPerSource ?? { max: 120, timeWindow: '1 minute' } }, preHandler: liveShare({ key: 'body', card: 'refused' }) }, async (req, reply) => {
    const bundle = req.share;
    const { lookup, receipt, sealed } = req.body ?? {};
    if (typeof lookup !== 'string' || !KEPT_LOOKUP.test(lookup) || typeof sealed !== 'string' || !SEALED.test(sealed) || sealed.length > Math.ceil(KEPT_MAX_BYTES * 4 / 3)) {
      return reply.status(400).send({ error: 'a lookup and a sealed call of at most 256 KB are needed' });
    }
    if (!(await relaySigned(receipt, bundle.id))) return reply.status(422).send({ error: 'not a receipt of the relay for this link', code: 'receipt_refused' });
    const name = `${lookup}.${createHash('sha256').update(String((receipt as { sig: string }).sig)).digest('hex').slice(0, 32)}`;
    const held = await keptNames(bundle.id);
    if (held.includes(name)) return reply.send({ ok: true });
    if (held.length >= KEPT_PER_LINK) return reply.status(429).send({ error: 'this link keeps no more translations', code: 'kept_full' });
    const bytes = Buffer.from(JSON.stringify({ receipt, sealed }));
    if (!(await spaceFor(bytes.length))) return noRoom(reply);
    await writeKept(bundle.id, name, bytes);
    return reply.status(201).send({ ok: true });
  });

  // What is kept for a lookup, for the next reader's page to check against its own text before it asks the model (M-56).
  app.get<{ Params: { id: string }; Querystring: { lookup?: string } }>('/api/shared/:id/translations', { ...read, preHandler: liveShare({ key: 'header', card: 'refused' }) }, async (req, reply) => {
    const bundle = req.share;
    const lookup = req.query.lookup;
    if (typeof lookup !== 'string' || !KEPT_LOOKUP.test(lookup)) return reply.status(400).send({ error: 'a lookup is needed' });
    const calls: unknown[] = [];
    for (const name of (await keptNames(bundle.id, lookup)).slice(0, 100)) {
      const bytes = await readKept(bundle.id, name);
      if (bytes) try { calls.push(JSON.parse(bytes.toString('utf8'))); } catch { /* not one of ours */ }
    }
    return reply.header('Cache-Control', 'no-store').send({ calls });
  });
}

const ENDED_PAGE =
  '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
  '<title>Link unavailable</title></head><body>' +
  '<p>This link is no longer active.</p></body></html>';

/**
 * `GET /share/:id`, the address a recipient is given: the app shell, which opens the sealed copy itself and says if it ended. For an address
 * that is no share, the same shell with status 410: its page tells the reader so in their language (a plain English line did before). It reads no record and keeps no log; the visit is noted when the page opens
 * the copy. Registered by the server only.
 */
export async function shareShellRoutes(app: FastifyInstance, opts: { appShellPath: string }) {
  app.get<{ Params: { id: string } }>('/share/:id', async (req, reply) => {
    const known = SHARE_ID.test(req.params.id) && !!(await getAccountsStore().shared.get(req.params.id));
    if (!existsSync(opts.appShellPath)) {
      req.log.error({ appShellPath: opts.appShellPath }, 'share view requested but the web build is missing');
      return reply.status(500).type('text/html').send(ENDED_PAGE);
    }
    return reply.status(known ? 200 : 410).type('text/html').send(readFileSync(opts.appShellPath, 'utf8'));
  });
}
