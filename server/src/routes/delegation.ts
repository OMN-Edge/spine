import type { FastifyInstance, FastifyRequest } from 'fastify';
import { createHash, randomUUID } from 'node:crypto';
import { getAccountsStore } from 'spine-core/store/index.js';
import type { DelegationRecord, DelegationRole } from 'spine-core/store/types.js';
import { requireAuth, requireRecentAuth } from 'spine-core/routes/middleware.js';
import { vaultLimits } from '../config.js';
import { accountEntitlements } from '../plans/entitlements.js';
import { windowLimiter } from '../rate-limit.js';
import { accessMail, mailAfter } from '../identity/index.js';
import { named } from '../mail/i18n.js';
import { removeShare } from '../shared-files.js';
import { endOtherSessions } from '../identity/index.js';
import { digestOf, OBJECT_ID, readObject, removeObject, writeObject } from '../vault-files.js';
import { sealed } from '../vault-keys.js';
import { tellDates } from './reminders.js';
import { PASS_MS, relaySettings } from './relay.js';
import { issueToken } from '../relay/token.js';
import { deleteObject, getObject, keepsPerson, listObjects, putObject, type ObjectScope } from './vault.js';
import { logFailure } from '../failure.js';

/**
 * Letting another account into one profile (FR-PRF-02, SECURITY.md **M-49**). The owner's device seals the profile key under a key a one-time
 * code makes and leaves it here with an id the code also makes; the code is told to the other person, never sent. The other person's
 * device collects it, opens it, and seals the profile key to its own key pair for the grant. From then on it reads (and, as a guardian,
 * writes) that one profile's objects through `/api/delegated/:grant/…`, which are the vault's own handlers with the profile fixed. The
 * server holds sealed keys it cannot open and decides only who may reach which profile; ending a grant is followed by a rotation of the
 * profile key (`POST /api/vault/profiles/:id/rotate`) so a former delegate's key opens nothing that is stored later.
 */
export const INVITE_MS = 7 * 24 * 60 * 60 * 1000;
const ID = /^[A-Za-z0-9_-]{43}$/;
const PROOF = /^[A-Za-z0-9_-]{43}$/;
const HEX = /^[0-9a-f]{64}$/;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
/** The sealed names an invitation carries: three names of sixty characters at most, as JSON, sealed and in base64. */
const NOTE_MAX = 1200;
const MAX_INVITES = 10;
const MAX_GRANTS_PER_PROFILE = 6;
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const roleOf = (r: unknown): DelegationRole | null => (r === 'guardian' || r === 'viewer' || r === 'self' ? r : null);

export interface DelegationRouteOptions {
  claimsPerSource?: number;
  /** Promotions per source per ten minutes (an irreversible step, so few). */
  promotionsPerSource?: number;
  /** Replaced keys per source per ten minutes. */
  rotationsPerSource?: number;
  instanceWide?: number;
}

export async function delegationRoutes(app: FastifyInstance, opts: DelegationRouteOptions = {}) {
  // Ciphertext arrives as the request body, as it is, as for the vault's own routes.
  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: vaultLimits().objectBytes }, (_req, body, done) => done(null, body));
  const repo = () => getAccountsStore().delegations;
  const sessionOf = (req: FastifyRequest) => req.session;

  // --- The owner ----------------------------------------------------------------------------------------------------------

  app.post<{ Body: { id?: unknown; profile_id?: unknown; role?: unknown; wrapped?: unknown; proof_hash?: unknown; owner_blob?: unknown; note?: unknown } }>(
    '/api/delegations/invites',
    { preHandler: [requireAuth, requireRecentAuth, app.rateLimit({ max: 20, timeWindow: '10 minutes' })] },
    async (req, reply) => {
      const { id, profile_id: profileId, role: rawRole, wrapped, proof_hash: proofHash, owner_blob: ownerBlob, note } = req.body ?? {};
      const role = roleOf(rawRole);
      if (typeof id !== 'string' || !ID.test(id) || typeof profileId !== 'string' || !OBJECT_ID.test(profileId) || !role || !sealed(wrapped, 90, 200) || typeof proofHash !== 'string' || !HEX.test(proofHash) || !sealed(ownerBlob, 40, 400) || (note !== undefined && !sealed(note, 40, NOTE_MAX))) {
        return reply.status(400).send({ error: 'the invitation is not what it should be' });
      }
      const plan = await accountEntitlements(req.userId);
      if (plan && !plan.delegation) return reply.status(402).send({ error: 'letting another account in is not part of the account’s plan', code: 'plan_required' });
      const store = getAccountsStore();
      const profile = await store.vault.get(req.userId, profileId);
      if (!profile || profile.kind !== 'profile' || profile.deleted) return reply.status(404).send({ error: 'not found' });
      const now = new Date();
      if ((await repo().invites(req.userId, now.toISOString())).length >= MAX_INVITES) return reply.status(409).send({ error: 'too many invitations are waiting; cancel one first', code: 'too_many' });
      if ((await repo().ownedBy(req.userId)).filter(g => g.profile_id === profileId).length >= MAX_GRANTS_PER_PROFILE) return reply.status(409).send({ error: 'this person already has as many people let in as is allowed', code: 'too_many' });
      // The person themselves: one, and only one account at a time (a second invitation would be for someone else).
      if (role === 'self' && ((await repo().ownedBy(req.userId)).some(g => g.profile_id === profileId && g.role === 'self') || (await repo().invites(req.userId, now.toISOString())).some(i => i.profile_id === profileId && i.role === 'self'))) {
        return reply.status(409).send({ error: 'this person already has an account of their own, or an invitation for one is waiting', code: 'self_exists' });
      }
      await repo().invite(req.userId, { id, profileId, role, wrapped, proofHash, ownerBlob, note: (note as string | undefined) ?? null, now: now.toISOString(), expiresAt: new Date(now.getTime() + INVITE_MS).toISOString() });
      return reply.status(201).header('Cache-Control', 'no-store').send({ ok: true, expires_at: new Date(now.getTime() + INVITE_MS).toISOString() });
    },
  );

  app.delete<{ Params: { id: string } }>('/api/delegations/invites/:id', { preHandler: [requireAuth] }, async (req, reply) => {
    if (!ID.test(req.params.id) || !(await repo().cancelInvite(req.userId, req.params.id))) return reply.status(404).send({ error: 'not found' });
    return reply.send({ ok: true });
  });

  // Who may reach what: the grants of the owner's profiles (with the address of whoever was let in), the invitations still waiting, and the
  // grants made to this account (with the key sealed to it, which only this account's keys open).
  app.get('/api/delegations', { preHandler: [requireAuth] }, async (req, reply) => {
    const now = new Date().toISOString();
    const [owned, invites, received, everLetIn] = await Promise.all([repo().ownedBy(req.userId), repo().invites(req.userId, now), repo().madeTo(req.userId), repo().everLetIn(req.userId)]);
    // The keeper's name as well as the address, so the one let in reads who keeps the records as the code screen named them (F-13).
    const names = new Map(await Promise.all([...new Set(received.map(g => g.owner_user_id))].map(async id => [id, (await getAccountsStore().users.findById(id))?.display_name ?? null] as const)));
    return reply.header('Cache-Control', 'no-store').send({
      // What binds each side's key to the other through the code (S-39, S-41), all sealed on a device.
      owned: owned.map(g => ({ id: g.id, profile_id: g.profile_id, delegate_email: g.delegate_email, delegate_public_key: g.delegate_public_key, role: g.role, state: g.state, created_at: g.created_at, delegate_hello: g.delegate_hello, owner_blob: g.owner_blob, delegate_pin: g.delegate_pin, note: g.note })),
      invites,
      ever_let_in: everLetIn,
      received: received.map(g => ({ id: g.id, owner_email: g.owner_email, owner_name: names.get(g.owner_user_id) ?? null, owner_public_key: g.owner_public_key, profile_id: g.profile_id, role: g.role, state: g.state, wrapped_key: g.wrapped_key, owner_pin: g.owner_pin, delegate_pinned: g.delegate_pin !== null, others: g.others })),
    });
  });

  // Pause or resume a grant (an owner's call: a paused grant opens nothing and keeps its key).
  app.post<{ Params: { id: string }; Body: { state?: unknown } }>('/api/delegations/:id/state', { preHandler: [requireAuth, app.rateLimit({ max: 60, timeWindow: '10 minutes' })] }, async (req, reply) => {
    const state = req.body?.state;
    if (state !== 'active' && state !== 'paused') return reply.status(400).send({ error: 'state must be active or paused' });
    const grant = await repo().getFor(req.userId, req.params.id);
    if (!grant || grant.owner_user_id !== req.userId || grant.state === 'revoked' || grant.state === 'promoted' || grant.state === 'pending') return reply.status(404).send({ error: 'not found' });
    await repo().setState(req.userId, grant.id, state, new Date().toISOString());
    if (grant.state !== state) await tellDelegate(req, grant, state === 'paused' ? 'paused' : 'resumed');
    return reply.send({ ok: true, profile_id: grant.profile_id });
  });

  /** The links someone made of a person's records end with their access to them: the owner did not make them and could not see them end (T-101). */
  const endLinksOf = async (userId: string, profileId: string, ownerId: string) => {
    // Not the links of someone who keeps that person themselves and was only invited to another of the same id (S-114).
    if (!(await keepsPerson(ownerId, userId, profileId))) return;
    // An emergency card they published stays on, for whoever scans it, and is the owner's from now on (S-85).
    await getAccountsStore().shared.handBackCards(userId, profileId, ownerId);
    for (const id of await getAccountsStore().shared.revokeOf(userId, profileId, new Date().toISOString())) await removeShare(id);
  };

  /** The one let in is told, by mail, what the owner did to their access: they would otherwise learn it only on opening the records. */
  const tellDelegate = async (req: FastifyRequest, grant: DelegationRecord, event: 'letIn' | 'paused' | 'resumed' | 'ended') => {
    const store = getAccountsStore();
    const [delegate, owner] = await Promise.all([store.users.findById(grant.delegate_user_id), store.users.findById(grant.owner_user_id)]);
    if (delegate) mailAfter(delegate.id, accessMail(delegate, event, { email: named(owner) }), `access ${event}`);
  };

  // Ends a grant. It changes who can open a profile, so the password is asked again, as for the other settings that do. The answer names the
  // profile, because its key must be replaced next (the rotation route below).
  app.post<{ Params: { id: string } }>('/api/delegations/:id/revoke', { preHandler: [requireAuth, requireRecentAuth, app.rateLimit({ max: 60, timeWindow: '10 minutes' })] }, async (req, reply) => {
    const grant = await repo().getFor(req.userId, req.params.id);
    if (!grant || grant.owner_user_id !== req.userId || grant.state === 'revoked' || grant.state === 'promoted') return reply.status(404).send({ error: 'not found' });
    await repo().setState(req.userId, grant.id, 'revoked', new Date().toISOString());
    // One that never started (the code was not the same) was never access: it made no links, and there is nothing to tell of.
    if (grant.delegate_pin) {
      await endLinksOf(grant.delegate_user_id, grant.profile_id, grant.owner_user_id);
      await tellDelegate(req, grant, 'ended');
    }
    return reply.send({ ok: true, profile_id: grant.profile_id });
  });

  // The delegate gives the access up. The owner is mailed, and the owner's device replaces the key the next time it opens the records (S-109).
  app.delete<{ Params: { id: string } }>('/api/delegations/:id', { preHandler: [requireAuth] }, async (req, reply) => {
    const grant = await repo().getFor(req.userId, req.params.id);
    if (!grant || grant.delegate_user_id !== req.userId || !(await repo().leave(req.userId, grant.id, new Date().toISOString()))) return reply.status(404).send({ error: 'not found' });
    if (grant.delegate_pin) {
      await endLinksOf(req.userId, grant.profile_id, grant.owner_user_id);
      const [owner, me] = await Promise.all([getAccountsStore().users.findById(grant.owner_user_id), getAccountsStore().users.findById(req.userId)]);
      if (owner) mailAfter(owner.id, accessMail(owner, 'left', { email: named(me) }), 'access left');
    }
    return reply.send({ ok: true });
  });

  // --- The one let in -----------------------------------------------------------------------------------------------------

  const limits = [
    app.rateLimit({ max: opts.claimsPerSource ?? 10, timeWindow: '10 minutes' }),
    windowLimiter({ max: opts.instanceWide ?? 2000, windowMs: 10 * 60 * 1000 }, () => 'instance', 'too many attempts, try again later', 'delegation instance'),
  ];

  // Who an invitation is from and what it lets the person do, so they can decide before using it. Shown only to whoever holds the code (the
  // proof), signed in; nothing changes. Limited like using a code, with a count of its own so looking does not use up the tries to accept.
  app.post<{ Body: { id?: unknown; proof?: unknown } }>('/api/delegations/invites/preview', {
    preHandler: [requireAuth, app.rateLimit({ max: opts.claimsPerSource ?? 10, timeWindow: '10 minutes' }), limits[1]!],
  }, async (req, reply) => {
    const { id, proof } = req.body ?? {};
    if (typeof id !== 'string' || !ID.test(id) || typeof proof !== 'string' || !PROOF.test(proof)) return reply.status(400).send({ error: 'the code is not what it should be' });
    const found = await repo().peek(req.userId, id, sha256(proof), new Date().toISOString());
    if (!found) return reply.status(404).send({ error: 'this code is not valid, or it has been used or has expired', code: 'invalid_code' });
    const from = await getAccountsStore().users.findById(found.owner_user_id);
    return reply.header('Cache-Control', 'no-store').send({ owner_email: from?.email ?? '', role: found.role, expires_at: found.expires_at, note: found.note });
  });

  // The same, for whoever follows the link before signing in (the owner's decision, 2026-11-28; SECURITY.md S-39): what it allows, until when, and
  // the names it carries, sealed under a key only the code makes, so the server hands over what it cannot read. Not who sent it: the address is
  // the account's, and only someone signed in sees it. Limited like the preview.
  app.post<{ Body: { id?: unknown; proof?: unknown } }>('/api/delegations/invites/note', {
    preHandler: [app.rateLimit({ max: opts.claimsPerSource ?? 10, timeWindow: '10 minutes' }), limits[1]!],
  }, async (req, reply) => {
    const { id, proof } = req.body ?? {};
    if (typeof id !== 'string' || !ID.test(id) || typeof proof !== 'string' || !PROOF.test(proof)) return reply.status(400).send({ error: 'the code is not what it should be' });
    const found = await repo().peekNote(id, sha256(proof), new Date().toISOString());
    if (!found) return reply.status(404).send({ error: 'this code is not valid, or it has been used or has expired', code: 'invalid_code' });
    return reply.header('Cache-Control', 'no-store').send({ role: found.role, expires_at: found.expires_at, note: found.note });
  });

  // Spends an invitation: the grant starts pending and the sealed profile key is handed over once. The code is never here, only the id it
  // makes and a proof it makes, of which the server held only a hash.
  app.post<{ Body: { id?: unknown; proof?: unknown } }>('/api/delegations/claim', { preHandler: [requireAuth, ...limits] }, async (req, reply) => {
    const { id, proof } = req.body ?? {};
    if (typeof id !== 'string' || !ID.test(id) || typeof proof !== 'string' || !PROOF.test(proof)) return reply.status(400).send({ error: 'the code is not what it should be' });
    const claimed = await repo().claim(req.userId, id, sha256(proof), new Date().toISOString(), randomUUID());
    if (!claimed) return reply.status(404).send({ error: 'this code is not valid, or it has been used or has expired', code: 'invalid_code' });
    const owner = await getAccountsStore().users.findById(claimed.grant.owner_user_id);
    const delegate = await getAccountsStore().users.findById(req.userId);
    if (owner) mailAfter(owner.id, accessMail(owner, 'accepted', { email: named(delegate) }), 'delegation accepted');
    return reply.header('Cache-Control', 'no-store').send({ grant: { id: claimed.grant.id, profile_id: claimed.grant.profile_id, role: claimed.grant.role, owner_email: owner?.email ?? '' }, wrapped: claimed.wrapped });
  });

  app.put<{ Params: { id: string }; Body: { wrapped_key?: unknown; hello?: unknown; owner_pin?: unknown } }>('/api/delegations/:id/key', { preHandler: [requireAuth, app.rateLimit({ max: 30, timeWindow: '10 minutes' })] }, async (req, reply) => {
    if (!sealed(req.body?.wrapped_key, 40, 400)) return reply.status(400).send({ error: 'the sealed key is not what it should be' });
    // The hello (this account's key under the code's key) and the pin of the owner's key (S-39, S-41), always: a grant with no binding is not made any more.
    const { hello, owner_pin: ownerPin } = req.body;
    if (!sealed(hello, 40, 400) || !sealed(ownerPin, 40, 400)) return reply.status(400).send({ error: 'the sealed key is not what it should be' });
    if (!(await repo().complete(req.userId, req.params.id, req.body.wrapped_key, new Date().toISOString(), { hello, ownerPin }))) return reply.status(404).send({ error: 'not found' });
    return reply.send({ ok: true });
  });

  // The owner's device writes down the delegate's key as it verified it through the code, sealed under the owner's account key, so that no device
  // has to open the hello again and a key the server lists is only ever compared with it (S-39).
  // The owner confirms the code: the key it bound is pinned, and with `activate` the access starts, which the one let in is told of once.
  app.put<{ Params: { id: string }; Body: { pin?: unknown; activate?: unknown; wrapped_key?: unknown } }>('/api/delegations/:id/pin', { preHandler: [requireAuth, app.rateLimit({ max: 60, timeWindow: '10 minutes' })] }, async (req, reply) => {
    const key = req.body?.wrapped_key;
    if (!sealed(req.body?.pin, 40, 400) || (key !== undefined && !sealed(key, 40, 400))) return reply.status(400).send({ error: 'the pin is not what it should be' });
    const grant = await repo().getFor(req.userId, req.params.id);
    if (!grant || grant.owner_user_id !== req.userId || !(await repo().setPin(req.userId, req.params.id, req.body.pin))) return reply.status(404).send({ error: 'not found' });
    // The key as it is now, sealed to the one confirmed: it may have been replaced since the invitation was made (S-109).
    if (key !== undefined) await repo().rewrap(req.userId, grant.profile_id, [{ id: grant.id, wrappedKey: key }], new Date().toISOString());
    if (req.body.activate === true && grant.state === 'paused') {
      await repo().setState(req.userId, grant.id, 'active', new Date().toISOString());
      if (!grant.delegate_pin) await tellDelegate(req, grant, 'letIn');
    }
    return reply.send({ ok: true });
  });

  // --- The profile's objects, for a delegate ------------------------------------------------------------------------------

  /** The grant the request names, if it is this account's and live; the owner's vault and the profile it may reach. */
  const scopeOf = async (req: FastifyRequest<{ Params: { grant: string } }>): Promise<{ ownerId: string; scope: ObjectScope; grant: DelegationRecord } | null> => {
    const grant = await repo().getFor(req.userId, req.params.grant);
    if (!grant || grant.delegate_user_id !== req.userId || grant.state !== 'active') return null;
    return { ownerId: grant.owner_user_id, scope: { profileId: grant.profile_id, write: grant.role !== 'viewer', grantKey: async () => (await repo().getFor(req.userId, grant.id))?.wrapped_key ?? null }, grant };
  };
  const gate = [requireAuth, app.rateLimit({ max: 600, timeWindow: '1 minute' })];

  app.get<{ Params: { grant: string }; Querystring: { since?: string } }>('/api/delegated/:grant/objects', { preHandler: gate }, async (req, reply) => {
    const s = await scopeOf(req);
    if (!s) return reply.status(404).send({ error: 'not found' });
    return listObjects(req, reply, s.ownerId, s.scope);
  });
  app.get<{ Params: { grant: string; id: string } }>('/api/delegated/:grant/objects/:id', { preHandler: gate }, async (req, reply) => {
    const s = await scopeOf(req);
    if (!s) return reply.status(404).send({ error: 'not found' });
    return getObject(req, reply, s.ownerId, s.scope);
  });
  app.put<{ Params: { grant: string; id: string }; Body: Buffer }>('/api/delegated/:grant/objects/:id', { preHandler: gate }, async (req, reply) => {
    const s = await scopeOf(req);
    if (!s) return reply.status(404).send({ error: 'not found' });
    return putObject(req, reply, s.ownerId, s.scope);
  });
  app.delete<{ Params: { grant: string; id: string }; Querystring: { base?: string } }>('/api/delegated/:grant/objects/:id', { preHandler: gate }, async (req, reply) => {
    const s = await scopeOf(req);
    if (!s) return reply.status(404).send({ error: 'not found' });
    return deleteObject(req, reply, s.ownerId, s.scope);
  });

  // The pass to the relay for reading in this profile: in the name of the account that holds the profile, so what is read here is charged to the owner's plan and
  // ceiling, never to the one let in (a guardian who also has records of their own keeps their own pages for those). Only a grant that may write reads; a viewer's does not.
  // The pass lasts minutes, so a grant ended or paused stops the charging at the next one.
  app.get<{ Params: { grant: string } }>('/api/delegated/:grant/relay-token', { preHandler: gate }, async (req, reply) => {
    const s = await scopeOf(req);
    if (!s || !s.scope.write) return reply.status(404).send({ error: 'not found' });
    const settings = relaySettings();
    if (!settings) return reply.status(503).send({ error: 'this instance has no relay for model calls', code: 'no_relay' });
    const { token, expiresAt } = issueToken(settings.secret, s.ownerId, PASS_MS);
    return reply.header('Cache-Control', 'no-store').send({ token, expires_at: expiresAt });
  });

  // A guardian's device, or the person's own, tells the dates of the reminders of that profile, which are the owner's to be mailed (SECURITY.md M-53).
  app.put<{ Params: { grant: string }; Body: { items?: unknown } }>('/api/delegated/:grant/reminder-dates', { preHandler: gate }, async (req, reply) => {
    const s = await scopeOf(req);
    if (!s || !s.scope.write) return reply.status(404).send({ error: 'not found' });
    const done = await tellDates(s.ownerId, s.scope.profileId, req.body);
    return reply.status(done.status).header('Cache-Control', 'no-store').send(done.body);
  });

  // --- Promotion at eighteen ----------------------------------------------------------------------------------------------

  // The person a profile is of takes it into their own vault (CR-FAM-02, SECURITY.md **M-51**), as one step: a new profile key, every data key
  // and the profile record sealed under it, and the new key sealed to everyone else who had the profile, whose access waits, paused, until
  // the new owner chooses. It is irreversible and changes who owns the records, so the password is asked again. The owner it came from is mailed.
  app.post<{ Params: { id: string }; Body: { profile_wrapped?: unknown; profile_body?: unknown; objects?: unknown; grants?: unknown; former_wrapped_key?: unknown; former_grant_id?: unknown } }>(
    '/api/delegations/:id/promote',
    { preHandler: [requireAuth, requireRecentAuth, app.rateLimit({ max: opts.promotionsPerSource ?? 5, timeWindow: '10 minutes' })] },
    async (req, reply) => {
      const { profile_wrapped: profileWrapped, profile_body: body, objects, grants, former_wrapped_key: formerKey, former_grant_id: formerId } = req.body ?? {};
      const asList = (v: unknown) => (Array.isArray(v) && v.length <= 100_000 ? (v as Array<{ id?: unknown; wrapped_key?: unknown }>) : null);
      const objectList = asList(objects);
      const grantList = asList(grants);
      if (!sealed(profileWrapped, 90, 200) || typeof body !== 'string' || !/^[A-Za-z0-9_-]{16,}$/.test(body) || !objectList || !grantList
        || !objectList.every(o => typeof o.id === 'string' && sealed(o.wrapped_key, 40, 400))
        // A key for each other grant the new owner could vouch for, or null: that grant ends and its holder is invited again (S-39).
        || !grantList.every(o => typeof o.id === 'string' && (o.wrapped_key === null || sealed(o.wrapped_key, 40, 400))) || !sealed(formerKey, 40, 400) || (formerId !== undefined && (typeof formerId !== 'string' || !UUID.test(formerId)))) {
        return reply.status(400).send({ error: 'the new keys are not in the expected form' });
      }
      const bytes = Buffer.from(body, 'base64url');
      const store = getAccountsStore();
      const grant = await repo().getFor(req.userId, req.params.id);
      if (!grant || grant.delegate_user_id !== req.userId) return reply.status(404).send({ error: 'not found' });
      // The owner has to have confirmed this person's key through the code (which pins it) before they can take the profile over: a grant made by hand
      // without the binding is live and would otherwise be promotable at once (S-44).
      if (grant.delegate_pin === null) return reply.status(409).send({ error: 'the owner has not confirmed this person yet', code: 'not_confirmed' });
      // Who else looked after the person, read before the grant becomes the taker's own and is no longer listed.
      const others = (await repo().madeTo(req.userId)).find(g => g.id === grant.id)?.others ?? [];
      if (!(await store.vault.getKeys(req.userId))) return reply.status(409).send({ error: 'this account has no vault yet', code: 'no_vault' });
      const conflict = () => reply.status(409).send({ error: 'the records changed; try again', code: 'conflict' });
      // The sealed files are copied across before the step, so the database's rows are not held locked while up to 100,000 of them are; the step
      // then checks again under its locks, and whatever it refuses is taken back. Only the owner's live objects of this profile are copied, and only
      // to ids the taker's vault has never held, whose files a copy cannot write over (S-112).
      const from = grant.owner_user_id;
      const ids = objectList.map(o => o.id as string);
      const theirs = new Map((await store.vault.list(from, 0)).map(o => [o.id, o]));
      const mine = new Set((await store.vault.list(req.userId, 0)).map(o => o.id));
      if (new Set(ids).size !== ids.length || ids.some(id => { const o = theirs.get(id); return !o || o.deleted || o.kind === 'profile' || o.profile_id !== grant.profile_id; }) || [...ids, grant.profile_id].some(id => mine.has(id))) return conflict();
      const copied: string[] = [];
      const takeBack = async () => { for (const id of copied) await removeObject(req.userId, id).catch(logFailure('taking back a sealed object copied for a promotion that did not happen', { account: req.userId })); };
      let done: Awaited<ReturnType<ReturnType<typeof repo>['promote']>>;
      try {
        for (const id of ids) {
          const file = await readObject(from, id);
          if (!file) throw new Error('a sealed object is missing');
          copied.push(id);
          await writeObject(req.userId, id, file);
        }
        copied.push(grant.profile_id);
        await writeObject(req.userId, grant.profile_id, bytes);
        done = await repo().promote(req.userId, grant.id, { profileWrapped, profileSize: bytes.length, profileDigest: digestOf(bytes), objects: objectList.map(o => ({ id: o.id as string, wrappedKey: o.wrapped_key as string })), grants: grantList.map(g => ({ id: g.id as string, wrappedKey: g.wrapped_key === null ? null : (g.wrapped_key as string) })), former: { grantId: (formerId as string | undefined) ?? randomUUID(), wrappedKey: formerKey } }, new Date().toISOString(),
          // Under the step's locks: what moves is what was copied, from the owner it was copied from, or nothing changes.
          async move => {
            const moving = [...move.objectIds].sort();
            if (move.fromUserId !== from || move.profileId !== grant.profile_id || moving.length !== ids.length || [...ids].sort().some((id, i) => id !== moving[i])) throw new Error('the records changed during the promotion');
          });
      } catch (err) {
        await takeBack();
        throw err;
      }
      if (done === 'no_vault' || !done) await takeBack();
      if (done === 'no_vault') return reply.status(409).send({ error: 'this account has no vault yet', code: 'no_vault' });
      if (!done) return conflict();
      // The others who looked after the person lose their access here, and the links they made of these records go with it (T-101).
      for (const other of others) {
        const holder = await getAccountsStore().users.findByEmail(other.delegate_email);
        if (holder) await endLinksOf(holder.id, grant.profile_id, req.userId);
      }
      // Committed: the copies in the old owner's vault are gone (their rows are tombstones). A failure here leaves stray sealed bytes nothing refers to.
      for (const id of [...done.objectIds, grant.profile_id]) await removeObject(done.fromUserId, id).catch(err => req.log.error({ err }, 'a sealed object could not be removed after a promotion'));
      const former = await store.users.findById(done.fromUserId);
      if (former) mailAfter(former.id, accessMail(former, 'promoted', { email: named(await store.users.findById(req.userId)) }), 'promotion');
      return reply.send({ seq: done.seq, profile_id: grant.profile_id });
    },
  );

  // --- Replacing a profile's key ------------------------------------------------------------------------------------------

  // After access was ended (or a person leaves), the owner's device makes a new profile key and seals again what it protects: every data key
  // of the profile, the profile record itself, and the key each remaining grant holds. All of it in one step. The owner's other sign-ins end,
  // so no device goes on writing under the old key. Content a former delegate already read cannot be recalled.
  app.addContentTypeParser('application/json', { parseAs: 'string', bodyLimit: 8 * 1024 * 1024 }, (_req, body, done) => {
    try { done(null, body === '' ? {} : JSON.parse(body as string)); } catch (err) { done(err as Error, undefined); }
  });
  app.post<{ Params: { profile: string }; Body: { profile_wrapped?: unknown; profile_body?: unknown; objects?: unknown; grants?: unknown } }>(
    '/api/vault/profiles/:profile/rotate',
    { preHandler: [requireAuth, requireRecentAuth, app.rateLimit({ max: opts.rotationsPerSource ?? 10, timeWindow: '10 minutes' })] },
    async (req, reply) => {
      const { profile_wrapped: profileWrapped, profile_body: body, objects, grants } = req.body ?? {};
      const asList = (v: unknown) => (Array.isArray(v) && v.length <= 100_000 ? (v as Array<{ id?: unknown; wrapped_key?: unknown }>) : null);
      const objectList = asList(objects);
      const grantList = asList(grants);
      if (!OBJECT_ID.test(req.params.profile) || !sealed(profileWrapped, 90, 200) || typeof body !== 'string' || !/^[A-Za-z0-9_-]{20,}$/.test(body) || !objectList || !grantList
        || ![...objectList, ...grantList].every(o => typeof o.id === 'string' && sealed(o.wrapped_key, 90, 200))) {
        return reply.status(400).send({ error: 'the new keys are not in the expected form' });
      }
      const bytes = Buffer.from(body, 'base64url');
      const now = new Date().toISOString();
      const store = getAccountsStore();
      // Every confirmed grant of the profile must come with its new key, and no other: a grant left out could no longer open the profile. One not confirmed yet gets the key then.
      const held = (await store.delegations.ownedBy(req.userId)).filter(g => g.profile_id === req.params.profile && g.delegate_pin !== null && (g.state === 'active' || g.state === 'paused')).map(g => g.id).sort();
      const given = grantList.map(g => g.id as string).sort();
      if (held.length !== given.length || held.some((id, i) => id !== given[i])) return reply.status(409).send({ error: 'the grants changed; try again', code: 'grants_changed' });
      // The new profile record is stored inside the step; if the database step then fails, the old record is put back, so the profile is never
      // left sealed under a key the database does not hold.
      const before = await readObject(req.userId, req.params.profile);
      let done: Awaited<ReturnType<typeof store.vault.rotateProfile>>;
      try {
        done = await store.vault.rotateProfile(req.userId, req.params.profile, { profileWrapped, profileSize: bytes.length, profileDigest: digestOf(bytes), objects: objectList.map(o => ({ id: o.id as string, wrappedKey: o.wrapped_key as string })), grants: grantList.map(g => ({ id: g.id as string, wrappedKey: g.wrapped_key as string })) }, now,
          () => writeObject(req.userId, req.params.profile, bytes));
      } catch (err) {
        if (before) await writeObject(req.userId, req.params.profile, before).catch(e => req.log.error({ err: e }, 'the old profile record could not be put back'));
        throw err;
      }
      if (!done) return reply.status(409).send({ error: 'the vault changed; try again', code: 'conflict' });
      await endOtherSessions(req.userId, sessionOf(req));
      return reply.send({ seq: done.seq });
    },
  );
}
