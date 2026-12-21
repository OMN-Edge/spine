import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { getAccountsStore } from 'spine-core/store/index.js';
import { vaultLimits } from '../config.js';
import { vaultBytesFor } from '../plans/entitlements.js';
import { standingOf } from '../plans/seat.js';
import { chargeOwnRead } from '../plans/links.js';
import { billingOn } from '../billing/settings.js';
import { hashPassword, normaliseEmail } from '../identity/index.js';
import { AUTH_VALUE, DEFAULT_KDF, parseKdfParams, parseVaultKeys, pretendSalt, sealed } from '../vault-keys.js';
import { OBJECT_ID, StoredBytesDiffer, beingWritten, digestOf, readObject, removeObject, storedIntact, streamObject, writeObject } from '../vault-files.js';
import { objects } from '../objects/index.js';
import { RangeNotSatisfiable } from '../objects/types.js';
import { bytesSent, rangeAsked, rangeRefused, streamedHeaders } from '../ranges.js';
import { readSlots } from '../read-slots.js';
import { spaceFor } from '../disk-space.js';
import { endOtherSessions } from '../identity/index.js';
import { mailAfter, securityChangeMail } from '../identity/index.js';
import { requireAuth, requireRecentAuth } from 'spine-core/routes/middleware.js';
import { type SessionData } from '../identity/index.js';
import { logFailure } from '../failure.js';
import { keepForLinks } from '../link-objects.js';

/**
 * The vault (SECURITY.md M-34, docs/crypto-design.md): keys wrapped on the device, and objects sealed on the device. Nothing here can
 * read either. These routes check shapes, sizes, owners and sequence numbers; they never see a password, a key or a word of a record.
 *
 * `POST /api/auth/kdf` is public (a device needs the salt before it can sign in); the rest are the owner's.
 */
export interface VaultRouteOptions {
  kdfPerSource?: { max: number; timeWindow: string | number };
}

const KINDS = new Set(['profile', 'bundle', 'blob', 'library', 'embedding', 'log']);
const SEQ = /^\d{1,15}$/;

export async function vaultRoutes(app: FastifyInstance, opts: VaultRouteOptions = {}) {
  // Ciphertext arrives as the request body, as it is. The body limit is the largest object an account may hold.
  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: vaultLimits().objectBytes }, (_req, body, done) => done(null, body));

  // What a device must know before it can sign in: the salt and the Argon2id cost its master key was made with. An address with no
  // account, or one not confirmed yet (S-99), gets a salt made from the address and the server's secret, so the answer does not say which addresses have accounts.
  app.post<{ Body: { email?: string } }>(
    '/api/auth/kdf',
    { preHandler: [app.rateLimit({ max: 30, timeWindow: '10 minutes', ...opts.kdfPerSource })] },
    async (req, reply) => {
      const address = typeof req.body?.email === 'string' ? normaliseEmail(req.body.email) : '';
      if (!address || address.length > 254) return reply.status(400).send({ error: 'email required' });
      const found = await getAccountsStore().users.findByEmail(address);
      const user = found?.email_verified_at ? found : null;
      const keys = user ? await getAccountsStore().vault.getKeys(user.id) : null;
      if (user && !keys) return reply.send({ vault: false });
      return reply.send({
        vault: true,
        salt: keys?.kdf_salt ?? pretendSalt(address),
        params: keys ? parseKdfParams(keys.kdf_params) : DEFAULT_KDF,
      });
    },
  );

  app.get('/api/vault/keys', { preHandler: requireAuth }, async (req, reply) => {
    const k = await getAccountsStore().vault.getKeys(req.userId);
    if (!k) return reply.status(404).send({ error: 'this account has no vault yet', code: 'no_vault' });
    return reply.send({
      kdf_salt: k.kdf_salt,
      kdf_params: parseKdfParams(k.kdf_params),
      wrapped_by_master: k.wrapped_by_master,
      wrapped_by_recovery: k.wrapped_by_recovery,
      public_key: k.public_key,
      wrapped_private_key: k.wrapped_private_key,
      reset_verifier: k.reset_verifier,
      seq: k.seq,
    });
  });

  // Making a vault for an account that has none (the operator made it, or it is from before the vault). The account's credential becomes
  // the value the device derived, so the password it had stops working: the person's master password is now the only one.
  app.put<{ Body: { auth_value?: string; keys?: unknown } }>(
    '/api/vault/keys',
    { preHandler: [requireAuth, requireRecentAuth, app.rateLimit({ max: 10, timeWindow: '10 minutes' })] },
    async (req, reply) => {
      const keys = parseVaultKeys(req.body?.keys);
      if (!keys || typeof req.body?.auth_value !== 'string' || !AUTH_VALUE.test(req.body.auth_value)) {
        return reply.status(400).send({ error: 'the keys are not in the expected form' });
      }
      const store = getAccountsStore();
      if (await store.vault.getKeys(req.userId)) return reply.status(409).send({ error: 'this account already has a vault' });
      await changeCredential(req, req.userId, req.body.auth_value, keys, false);
      req.log.info({ userId: req.userId }, 'vault created');
      return reply.send({ ok: true });
    },
  );

  // A new master password, or a new recovery kit: the same account key under new wrappings. The objects are not touched.
  app.post<{ Body: { auth_value?: string; keys?: unknown } }>(
    '/api/vault/keys/rewrap',
    { preHandler: [requireAuth, requireRecentAuth, app.rateLimit({ max: 10, timeWindow: '10 minutes' })] },
    async (req, reply) => {
      const keys = parseVaultKeys(req.body?.keys);
      const authValue = req.body?.auth_value;
      if (!keys || (authValue !== undefined && (typeof authValue !== 'string' || !AUTH_VALUE.test(authValue)))) {
        return reply.status(400).send({ error: 'the keys are not in the expected form' });
      }
      const held = await getAccountsStore().vault.getKeys(req.userId);
      if (!held) return reply.status(404).send({ error: 'this account has no vault yet', code: 'no_vault' });
      // A new password leaves the kit as it is, and a new kit the password: anything else is a device that last saw older keys, which would put them back (S-108).
      const kept = authValue ? (['wrapped_by_recovery'] as const) : (['kdf_salt', 'kdf_params', 'wrapped_by_master'] as const);
      if ([...kept, 'wrapped_private_key' as const].some(k => keys[k] !== held[k])) return reply.status(409).send({ error: 'the keys changed on another device; try again', code: 'conflict' });
      await changeCredential(req, req.userId, authValue ?? null, keys, true);
      const user = await getAccountsStore().users.findById(req.userId);
      if (user) mailAfter(user.id, securityChangeMail(user, authValue ? 'passwordChanged' : 'recoveryKitReplaced', new Date().toISOString()), 'vault change');
      req.log.info({ userId: req.userId }, 'vault keys rewrapped');
      return reply.send({ ok: true });
    },
  );

  // Which of the account's devices reads a waiting upload (SECURITY.md M-55): a device claims one before reading it, renews the claim while it reads and lets it go
  // after, so two devices open on one account do not both read it and pay twice. Ids only: an upload's (or `read:` and its id), and a random one the device made.
  const workId = /^(read:)?[A-Za-z0-9_-]{1,64}$/;
  const deviceId = /^[A-Za-z0-9_-]{8,64}$/;
  const CLAIM_MAX_SECONDS = 10 * 60;
  app.post<{ Body: { work?: unknown; device?: unknown; seconds?: unknown; release?: unknown } }>('/api/vault/work', { preHandler: requireAuth, config: { rateLimit: { max: 600, timeWindow: '10 minutes' } } }, async (req, reply) => {
    const { work, device, seconds, release } = req.body ?? {};
    if (typeof work !== 'string' || !workId.test(work) || typeof device !== 'string' || !deviceId.test(device)) return reply.status(400).send({ error: 'work and device must be ids' });
    const store = getAccountsStore();
    const now = new Date();
    if (release === true) { await store.usage.releaseWork(req.userId, work, device, now.toISOString()); return reply.send({ held: false }); }
    const span = typeof seconds === 'number' && Number.isInteger(seconds) && seconds > 0 ? Math.min(seconds, CLAIM_MAX_SECONDS) : CLAIM_MAX_SECONDS;
    const held = await store.usage.claimWork(req.userId, work, device, new Date(now.getTime() + span * 1000).toISOString(), now.toISOString());
    return reply.send({ held });
  });

  app.get<{ Querystring: { since?: string } }>('/api/vault/objects', { preHandler: requireAuth }, (req, reply) => listObjects(req, reply, req.userId));

  app.get<{ Params: { id: string } }>('/api/vault/objects/:id', { preHandler: requireAuth }, (req, reply) => getObject(req, reply, req.userId));

  app.put<{ Params: { id: string }; Body: Buffer }>(
    '/api/vault/objects/:id',
    { preHandler: [requireAuth, app.rateLimit({ max: 600, timeWindow: '1 minute' })] },
    (req, reply) => putObject(req, reply, req.userId),
  );

  app.delete<{ Params: { id: string }; Querystring: { base?: string } }>(
    '/api/vault/objects/:id',
    { preHandler: [requireAuth, app.rateLimit({ max: 600, timeWindow: '1 minute' })] },
    (req, reply) => deleteObject(req, reply, req.userId),
  );
}

/**
 * What the object routes do, for the vault of `ownerId` and, when `only` is given, for one profile of it: the owner's own routes pass nothing,
 * and a delegate's pass the profile they were let into (`routes/delegation.ts`). One body for both, so a check cannot be in one and missing
 * from the other.
 */
export interface ObjectScope { profileId: string; write: boolean; /** The profile key sealed to the one let in, as it is now. */ grantKey?: () => Promise<string | null> }

/**
 * Whether `ownerId` is the one who keeps a person, against another account that may have an object of the same id in its own vault: any account may write any
 * id there, so the one who had it first is (S-75, S-114). A grant alone says only that the one who made it had such an object.
 */
export async function keepsPerson(ownerId: string, otherId: string, profileId: string): Promise<boolean> {
  const [own, theirs] = await Promise.all([ownerId, otherId].map(id => getAccountsStore().vault.get(id, profileId)));
  const live = (o: typeof own) => !!o && o.kind === 'profile' && !o.deleted;
  return live(own) && (!live(theirs) || own!.created_at < theirs!.created_at);
}
/** The requests the object handlers read, each typed on what it reads: a route with more in its address (a grant's) hands its own over as it is. */
type ObjectRead = FastifyRequest<{ Params: { id: string } }>;
type ObjectWrite = FastifyRequest<{ Params: { id: string }; Body: Buffer }>;
type ObjectRemoval = FastifyRequest<{ Params: { id: string }; Querystring: { base?: string } }>;

export async function listObjects(req: FastifyRequest<{ Querystring: { since?: string } }>, reply: FastifyReply, ownerId: string, only?: ObjectScope) {
  const since = req.query.since ?? '0';
  if (!SEQ.test(since)) return reply.status(400).send({ error: 'since must be a number' });
  const store = getAccountsStore();
  const [objects, usage, keys] = await Promise.all([store.vault.list(ownerId, Number(since)), store.vault.usage(ownerId), store.vault.getKeys(ownerId)]);
  // A delegate sees the objects of their profile and not the size of the owner's vault.
  return reply.send({ seq: keys?.seq ?? 0, usage: only ? { objects: 0, bytes: 0 } : usage, objects: only ? objects.filter(o => o.profile_id === only.profileId) : objects });
}

/**
 * Whether an object's bytes on the machine's own disk are not those its row's digest names (S-159): read twice, since a wrong read can pass, and not while
 * a write over it has not landed yet (its row is written before its bytes) or landed meanwhile, which is changing, not damaged. Not in a bucket, where each
 * read is fetched and paid for again, nor for an object stored before digests were kept. For a whole read only: a part would cost the whole object.
 */
export async function damagedOnDisk(ownerId: string, id: string, meta: { digest: string; seq: number }): Promise<boolean> {
  if (!meta.digest || objects().kind !== 'filesystem') return false;
  const intact = (await storedIntact(ownerId, id, meta.digest)) || (await storedIntact(ownerId, id, meta.digest));
  if (intact !== false) return false;
  return !(beingWritten(ownerId, id) || (await getAccountsStore().vault.get(ownerId, id))?.seq !== meta.seq);
}

export async function getObject(req: ObjectRead, reply: FastifyReply, ownerId: string, only?: ObjectScope) {
  if (!OBJECT_ID.test(req.params.id)) return reply.status(404).send({ error: 'not found' });
  const meta = await getAccountsStore().vault.get(ownerId, req.params.id);
  if (meta && only && meta.profile_id !== only.profileId) return reply.status(404).send({ error: 'not found' });
  if (!meta || meta.deleted) return reply.status(404).send({ error: 'not found' });
  // Streamed, and no more reads open at once than one account may have (S-58): the object is never held whole in memory.
  // Counted for whoever reads: someone let in does not use up the owner's (S-115).
  const release = readSlots.take(`vault:${req.userId}`);
  if (!release) return reply.status(429).send({ error: 'too many reads are open at once; try again in a moment', code: 'too_many_reads' });
  // On a disk of the machine's own, the bytes are checked against what was stored before any is sent, within the account's read slot: a disk can
  // change a stored byte, or read one wrongly, and say nothing. Read again once, since a wrong read can pass; still wrong, the device is told it is
  // damaged (and leaves it out of a link) rather than given bytes that will not open. Not in a bucket, where each read is fetched and paid for again.
  // Only a whole read, which is what a device opens: a part (`Range`) or a `HEAD` would make the server read the whole object for a byte.
  if (req.method === 'GET' && !req.headers.range) {
    let damaged: boolean;
    try { damaged = await damagedOnDisk(ownerId, req.params.id, meta); } catch (err) { release(); throw err; }
    if (damaged) {
      release();
      req.log.error({ account: ownerId, object: req.params.id }, 'a sealed object is not what was stored: its bytes changed on the disk');
      return reply.status(500).send({ error: 'this object’s stored bytes are damaged', code: 'damaged' });
    }
  }
  let opened: Awaited<ReturnType<typeof streamObject>>;
  // A `Range` reads part of it, so a large object's download cut off goes on from where it stopped.
  try { opened = await streamObject(ownerId, req.params.id, rangeAsked(req.headers, `"${meta.seq}"`)); } catch (err) {
    release();
    if (err instanceof RangeNotSatisfiable) return rangeRefused(reply, err.size);
    throw err;
  }
  if (!opened) { release(); return reply.status(404).send({ error: 'not found' }); }
  // What the owner's own devices read is counted with what their links send (plans/links.ts), and never refused: the bytes sent.
  if (!only) void chargeOwnRead(ownerId, bytesSent(opened)).catch(logFailure('counting an owner\'s read of the vault', { account: ownerId }));
  opened.body.once('close', release);
  opened.body.on('error', err => req.log.error({ err }, 'a sealed object could not be read to the end'));
  return streamedHeaders(reply, opened, `"${meta.seq}"`)
    .header('content-type', 'application/octet-stream')
    .header('cache-control', 'no-store')
    .header('x-spine-seq', String(meta.seq))
    .header('x-spine-kind', meta.kind)
    .header('x-spine-profile', meta.profile_id)
    .header('x-spine-wrapped-key', meta.wrapped_key)
    .send(opened.body);
}

export async function putObject(req: ObjectWrite, reply: FastifyReply, ownerId: string, only?: ObjectScope) {
  const { id } = req.params;
  const header = (name: string) => {
    const v = req.headers[name];
    return typeof v === 'string' ? v : '';
  };
  const kind = header('x-spine-kind');
  const profile = header('x-spine-profile');
  const wrappedKey = header('x-spine-wrapped-key');
  const base = header('x-spine-base-seq') || '0';
  const body = req.body;
  if (!OBJECT_ID.test(id) || !KINDS.has(kind) || !OBJECT_ID.test(profile) || !/^[A-Za-z0-9_-]{90,200}$/.test(wrappedKey) || !SEQ.test(base) || !Buffer.isBuffer(body) || body.length === 0) {
    return reply.status(400).send({ error: 'an object needs an id, a kind, a profile, a wrapped key, the sequence you last saw and a body' });
  }
  const store = getAccountsStore();
  const held = await store.vault.get(ownerId, id);
  if (only) {
    // A delegate writes into the one profile they were let into, never the profile record, and only as a guardian.
    if (!only.write) return reply.status(403).send({ error: 'this access is read-only', code: 'read_only' });
    if (profile !== only.profileId || kind === 'profile') return reply.status(403).send({ error: 'not part of this access', code: 'forbidden' });
    if (held && held.profile_id !== only.profileId) return reply.status(404).send({ error: 'not found' });
  }
  // An object keeps its kind: a person's record written over as something else took their key with it, and something else made a person passed the plan's limit (S-110).
  if (held && held.kind !== kind) return reply.status(400).send({ error: 'an object keeps its kind' });
  // A device that has not heard that the key was replaced would seal under the one it had, which whoever was let out has too (S-111). It says which it has.
  const under = header('x-spine-profile-key');
  let profileWrapped: string | undefined;
  if (under && kind !== 'profile') {
    profileWrapped = (await store.vault.get(ownerId, profile))?.wrapped_key ?? '';
    // The grant is read after the profile: both change in one step, so an old one of either is noticed here or as the object is stored.
    if (under !== (only ? await only.grantKey?.() : profileWrapped)) return reply.status(409).send({ error: 'the key of these records was replaced; fetch it again', code: 'key_replaced' });
  }
  // Another person's records (a profile) is part of the plan: a new one is refused past what it allows (billing off: no limit but the instance's).
  // On a plan with seats the limit is the plan's, over every account that holds one (SECURITY.md M-52); the server counts objects of the kind.
  if (kind === 'profile' && (!held || held.deleted)) {
    const standing = billingOn() ? await standingOf(store, ownerId, new Date()) : null;
    if (standing) {
      // Only a new one is asked: a replaced profile is not another person.
      if ((await store.family.profilesHeld(standing.holder)) >= standing.entitlements.profiles) return reply.status(402).send({ error: standing.seat === 'none' ? 'another person is not part of the account’s plan' : 'the plan’s people are all taken', code: 'plan_required' });
    }
  }
  // The disk is the whole instance's: while writing this would leave less than the reserve, it waits (S-56).
  if (!(await spaceFor(body.length))) return reply.status(507).send({ error: 'the server is short of room just now; try again later', code: 'storage_low' });
  // The quota counts bytes, so a million one-byte objects would fit: the number of objects is bounded too (S-58). One that is already there may be written again.
  if ((!held || held.deleted) && (await store.vault.usage(ownerId)).objects >= vaultLimits().objects) {
    return reply.status(413).send({ error: 'the vault holds as many objects as it may', code: 'full' });
  }
  // What a write over an object replaces (the index, a person's record: small ones), kept until the new bytes are stored.
  const before = held && !held.deleted && held.seq === Number(base) ? await readObject(ownerId, id) : null;
  const result = await store.vault.put(ownerId, { id, profileId: profile, kind, size: body.length, wrappedKey, digest: digestOf(body), baseSeq: Number(base), profileWrapped }, new Date().toISOString(), await vaultBytesFor(ownerId));
  if (result === 'no_vault') return reply.status(404).send({ error: 'this account has no vault yet', code: 'no_vault' });
  if (result === 'key_replaced') return reply.status(409).send({ error: 'the key of these records was replaced; fetch it again', code: 'key_replaced' });
  if (result === 'conflict') return reply.status(409).send({ error: 'this object changed elsewhere; fetch it again', code: 'conflict' });
  if (result === 'quota') return reply.status(413).send({ error: 'the vault is full', code: 'quota' });
  try {
    await writeObject(ownerId, id, body);
  } catch (err) {
    // The row says the object exists and its bytes are not there. An object that was there before is put back as it was, row and bytes (S-104); a new
    // one is taken back. The device refetches the list and tries again instead of finding an object that cannot be read.
    const now = new Date().toISOString();
    if (held && before) {
      // The row first: if another device has written since, the bytes there are its own.
      try { if (await store.vault.restore(ownerId, held, result.seq, now)) await writeObject(ownerId, id, before); } catch (e) { req.log.error({ err: e }, 'the earlier object could not be put back'); }
    } else {
      await store.vault.remove(ownerId, id, result.seq, now).catch(logFailure('taking back the row of an object that was not stored', { account: ownerId }));
      // Bytes that did not read back as sent are not left behind under the name of an object that is not there.
      if (err instanceof StoredBytesDiffer) await removeObject(ownerId, id).catch(logFailure('removing bytes that did not read back', { account: ownerId }));
    }
    req.log.error({ err }, 'a sealed object could not be stored');
    return reply.status(503).send({ error: 'the object could not be stored; try again', code: 'storage' });
  }
  return reply.send({ seq: result.seq });
}

export async function deleteObject(req: ObjectRemoval, reply: FastifyReply, ownerId: string, only?: ObjectScope) {
  const base = req.query.base ?? '';
  if (!OBJECT_ID.test(req.params.id) || !SEQ.test(base)) return reply.status(400).send({ error: 'an id and the sequence you last saw are needed' });
  const store = getAccountsStore();
  if (only) {
    if (!only.write) return reply.status(403).send({ error: 'this access is read-only', code: 'read_only' });
    const meta = await store.vault.get(ownerId, req.params.id);
    if (!meta || meta.profile_id !== only.profileId || meta.kind === 'profile') return reply.status(404).send({ error: 'not found' });
  }
  const before = await store.vault.get(ownerId, req.params.id);
  const done = await store.vault.remove(ownerId, req.params.id, Number(base), new Date().toISOString());
  if (!done) return reply.status(409).send({ error: 'no such object, or it changed elsewhere', code: 'conflict' });
  // A file a live link lists is kept with that link before its bytes go (SECURITY.md S-160); failing to, the link loses that page, not the removal.
  if (before?.kind === 'blob' && !before.deleted) await keepForLinks(ownerId, req.params.id, before.digest).catch(logFailure('keeping a page a link lists before it left the vault', { account: ownerId }));
  await removeObject(ownerId, req.params.id);
  return reply.send({ seq: done.seq });
}

/**
 * Stores keys and, when a value is given, makes it the account's credential in the same step, ending the other sign-ins and keeping this
 * one. Used by the vault's own routes and by a reset.
 */
export async function changeCredential(
  req: { session: SessionData },
  userId: string,
  authValue: string | null,
  keys: NonNullable<ReturnType<typeof parseVaultKeys>>,
  replace: boolean,
): Promise<void> {
  const store = getAccountsStore();
  const now = new Date().toISOString();
  if (authValue) await store.users.setPassword(userId, await hashPassword(authValue));
  if (replace) await store.vault.replaceKeys(userId, keys, now);
  else await store.vault.putKeys(userId, keys, now);
  if (authValue) {
    const session = req.session;
    session.authVersion = (await store.users.findById(userId))?.auth_version ?? session.authVersion;
    await endOtherSessions(userId, session);
  }
}

