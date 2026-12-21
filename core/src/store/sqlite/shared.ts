import type { Database } from './driver.js';
import type { SharedRepository } from '../types.js';
import { owner } from '../owner.js';
import { BUNDLE_COLUMNS, MAX_CARDS, MAX_PENDING_OPENS, OPEN_COLUMNS, SHARE_REQUEST_COLUMNS, bundleOf, openOf, requestOf } from '../account-rows.js';
import { sharePut } from '../account-rules.js';
import { countOf, marks } from './sql.js';

/** Of one person's links, where a person is named: each device collects those of the records it has open, and leaves the others for when they are (S-89). */
const OF_PERSON = '(? IS NULL OR bundle_id IN (SELECT id FROM shared_bundles WHERE profile_id = ? OR profile_id IS NULL))';

/** A bundle's rows in the three tables that hold it, each moved to another account by one statement. */
const BUNDLE_TABLES = [['shared_bundles', 'id'], ['shared_requests', 'bundle_id'], ['shared_opens', 'bundle_id']] as const;

/**
 * The owner's side filters by `user_id` (SECURITY.md P12), through `owner()`; the visitor's side (`get`, `ownerOf`, `createRequest`,
 * `getRequest`, `logOpen`) and the jobs (`cardsToRemind`, `markReminded`, `endedWithFiles`, `forgetEnded`) are exceptions of store/types.ts.
 */
export function sharedRepository(db: Database): SharedRepository {
  const get = db.prepare(`SELECT ${BUNDLE_COLUMNS} FROM shared_bundles WHERE id = ?`);
  const ownerOf = db.prepare('SELECT user_id FROM shared_bundles WHERE id = ? AND revoked_at IS NULL');
  const wasEnded = db.prepare('SELECT 1 FROM ended_shares WHERE id = ?');
  const insert = db.prepare('INSERT INTO shared_bundles (id, user_id, created_at, expires_at, require_approval, size, blobs, blob_bytes, kind, reviewed_at, pass_check, profile_id, opens_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  const cards = db.prepare("SELECT COUNT(*) AS n FROM shared_bundles WHERE user_id = ? AND kind = 'card' AND revoked_at IS NULL");
  const replace = db.prepare('UPDATE shared_bundles SET expires_at = ?, require_approval = ?, size = ?, blobs = ?, blob_bytes = ?, pass_check = COALESCE(?, pass_check), profile_id = COALESCE(?, profile_id), opens_at = COALESCE(?, opens_at) WHERE id = ? AND user_id = ?');
  const reviewed = db.prepare('UPDATE shared_bundles SET reviewed_at = ?, reminded_at = NULL WHERE id = ?');
  const touchCard = db.prepare("UPDATE shared_bundles SET reviewed_at = ?, reminded_at = NULL WHERE id = ? AND user_id = ? AND kind = 'card' AND revoked_at IS NULL");
  const toRemind = db.prepare("SELECT id, user_id FROM shared_bundles WHERE kind = 'card' AND revoked_at IS NULL AND COALESCE(reviewed_at, created_at) < ? AND (reminded_at IS NULL OR reminded_at < ?)");
  const liveCard = db.prepare("SELECT user_id FROM shared_bundles WHERE id = ? AND kind = 'card' AND revoked_at IS NULL");
  const promoted = db.prepare("SELECT 1 FROM delegations WHERE owner_user_id = ? AND delegate_user_id = ? AND state = 'promoted' AND role = 'self'");
  const moveFrom = BUNDLE_TABLES.map(([table, key]) => db.prepare(`UPDATE ${table} SET user_id = ? WHERE ${key} = ? AND user_id = ?`));
  const moveAll = BUNDLE_TABLES.map(([table, key]) => db.prepare(`UPDATE ${table} SET user_id = ? WHERE ${key} = ?`));
  const markReminded = db.prepare('UPDATE shared_bundles SET reminded_at = ? WHERE id = ? AND (reminded_at IS NULL OR reminded_at < ?)');
  const addBlob = db.prepare('UPDATE shared_bundles SET blobs = blobs + 1, blob_bytes = blob_bytes + ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL');
  const removeBlob = db.prepare('UPDATE shared_bundles SET blobs = MAX(blobs - 1, 0), blob_bytes = MAX(blob_bytes - ?, 0) WHERE id = ? AND user_id = ?');
  const update = db.prepare('UPDATE shared_bundles SET expires_at = ?, require_approval = ? WHERE id = ?');
  const revoke = db.prepare('UPDATE shared_bundles SET revoked_at = ? WHERE id = ?');
  const liveOf = db.prepare("SELECT id FROM shared_bundles WHERE user_id = ? AND profile_id = ? AND kind = ? AND revoked_at IS NULL");
  const liveIds = db.prepare("SELECT id FROM shared_bundles WHERE user_id = ? AND kind = 'share' AND revoked_at IS NULL AND expires_at > ?");
  const usage = db.prepare("SELECT COUNT(*) AS bundles, COALESCE(SUM(size + blob_bytes), 0) AS bytes FROM shared_bundles WHERE user_id = ? AND kind = 'share' AND revoked_at IS NULL AND expires_at > ?");
  const ended = db.prepare('INSERT OR IGNORE INTO ended_shares (id) VALUES (?)');
  const dropKeys = db.prepare('UPDATE shared_requests SET wrapped_key = NULL WHERE bundle_id = ?');
  const endedWithFiles = db.prepare('SELECT id, user_id FROM shared_bundles WHERE (size > 0 OR blobs > 0) AND (revoked_at IS NOT NULL OR expires_at <= ?)');
  const emptyFiles = db.prepare('UPDATE shared_bundles SET size = 0, blobs = 0, blob_bytes = 0 WHERE id = ?');
  const forgettable = db.prepare('SELECT id FROM shared_bundles WHERE (revoked_at IS NOT NULL AND revoked_at < ?) OR expires_at < ?');
  const forget = ['shared_requests', 'shared_opens'].map(t => db.prepare(`DELETE FROM ${t} WHERE bundle_id = ?`));
  const forgetBundle = db.prepare('DELETE FROM shared_bundles WHERE id = ?');
  const idsOf = db.prepare('SELECT id FROM shared_bundles WHERE user_id = ?');
  const eraseOf = ['shared_requests', 'shared_opens', 'shared_bundles'].map(t => db.prepare(`DELETE FROM ${t} WHERE user_id = ?`));
  const waiting = db.prepare("SELECT COUNT(*) AS n FROM shared_requests WHERE bundle_id = ? AND status = 'pending'");
  const byVisitor = db.prepare('SELECT 1 FROM shared_requests WHERE bundle_id = ? AND visitor_key = ?');
  const insertRequest = db.prepare('INSERT INTO shared_requests (id, bundle_id, user_id, visitor_key, note, country, requested_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const requestById = db.prepare(`SELECT ${SHARE_REQUEST_COLUMNS} FROM shared_requests WHERE id = ?`);
  const request = db.prepare(`SELECT ${SHARE_REQUEST_COLUMNS} FROM shared_requests WHERE bundle_id = ? AND id = ?`);
  const pendingRequests = db.prepare(`SELECT ${SHARE_REQUEST_COLUMNS} FROM shared_requests WHERE user_id = ? AND pulled = 0 AND ${OF_PERSON} ORDER BY requested_at`);
  const decide = db.prepare("UPDATE shared_requests SET status = ?, wrapped_key = ?, decided_at = ? WHERE user_id = ? AND id = ? AND status <> 'denied' AND bundle_id IN (SELECT id FROM shared_bundles WHERE revoked_at IS NULL AND expires_at > ?)");
  const opens = db.prepare('SELECT COUNT(*) AS n FROM shared_opens WHERE bundle_id = ?');
  const logOpen = db.prepare('INSERT INTO shared_opens (bundle_id, user_id, at, country, document_id, count_view) VALUES (?, ?, ?, ?, ?, ?)');
  const pendingOpens = db.prepare(`SELECT ${OPEN_COLUMNS} FROM shared_opens WHERE user_id = ? AND ${OF_PERSON} ORDER BY id LIMIT ?`);

  type Have = { user_id: string; kind: string; revoked_at: string | null; expires_at: string; require_approval: number };
  const ids = (rows: unknown[]) => (rows as Array<{ id: string }>).map(r => r.id);

  const putTx = db.transaction((userId: string, b: Parameters<SharedRepository['put']>[1], now: string) => {
    const kind = b.kind ?? 'share';
    const have = (get.get(b.id) as Have | undefined) ?? null;
    const ended = !have && wasEnded.get(b.id) !== undefined;
    const decision = sharePut({ have, ended, liveCards: !have && kind === 'card' ? countOf(cards, userId) : 0 }, userId, kind);
    if (decision === 'insert') {
      insert.run(b.id, userId, now, b.expiresAt, b.requireApproval ? 1 : 0, b.size, b.blobs, b.blobBytes, kind, kind === 'card' ? now : null, b.passCheck ?? null, b.profileId ?? null, b.opensAt ?? null);
      return 'ok' as const;
    }
    if (decision !== 'replace') return decision;
    // Sending a card again is looking at it: the year for the reminder starts over.
    if (kind === 'card') reviewed.run(now, b.id);
    replace.run(b.expiresAt, b.requireApproval ? 1 : 0, b.size, b.blobs, b.blobBytes, b.passCheck ?? null, b.profileId ?? null, b.opensAt ?? null, b.id, userId);
    return 'ok' as const;
  });

  const takeTx = db.transaction((callerId: string, id: string, now: string): 'ok' | 'not_found' | 'too_many' => {
    const b = liveCard.get(id) as { user_id: string } | undefined;
    if (!b) return 'not_found';
    if (b.user_id === callerId) return 'ok';
    if (!promoted.get(b.user_id, callerId)) return 'not_found';
    if (countOf(cards, callerId) >= MAX_CARDS) return 'too_many';
    for (const move of moveFrom) move.run(callerId, id, b.user_id);
    reviewed.run(now, id);
    return 'ok';
  });

  const updateTx = db.transaction((userId: string, id: string, patch: Parameters<SharedRepository['update']>[2]) => {
    const have = get.get(id) as Have | undefined;
    if (!have || have.user_id !== userId || have.revoked_at) return false;
    update.run(patch.expiresAt ?? have.expires_at, (patch.requireApproval ?? have.require_approval === 1) ? 1 : 0, id);
    return true;
  });

  const revokeTx = db.transaction((userId: string, id: string, now: string) => {
    const have = get.get(id) as Have | undefined;
    if (!have || have.user_id !== userId || have.revoked_at) return false;
    revoke.run(now, id);
    dropKeys.run(id);
    return true;
  });

  const revokeOfTx = db.transaction((userId: string, profileId: string, now: string) => {
    const live = ids(liveOf.all(userId, profileId, 'share'));
    for (const id of live) revokeTx(userId, id, now);
    return live;
  });

  const handBackTx = db.transaction((userId: string, profileId: string, ownerId: string) => {
    for (const id of ids(liveOf.all(userId, profileId, 'card'))) for (const move of moveAll) move.run(ownerId, id);
  });

  const endedTx = db.transaction((now: string) => {
    const rows = endedWithFiles.all(now) as Array<{ id: string; user_id: string }>;
    for (const r of rows) {
      dropKeys.run(r.id);
      emptyFiles.run(r.id);
    }
    return rows.map(r => ({ id: r.id, userId: r.user_id }));
  });

  const forgetTx = db.transaction((cutoff: string) => {
    const gone = ids(forgettable.all(cutoff, cutoff));
    for (const id of gone) {
      for (const drop of forget) drop.run(id);
      ended.run(id);
      forgetBundle.run(id);
    }
    return gone.length;
  });

  const eraseTx = db.transaction((userId: string) => {
    const gone = ids(idsOf.all(userId));
    for (const id of gone) ended.run(id);
    for (const drop of eraseOf) drop.run(userId);
    return gone;
  });

  const createRequestTx = db.transaction((bundleId: string, r: Parameters<SharedRepository['createRequest']>[1], maxWaiting: number) => {
    if (byVisitor.get(bundleId, r.visitorKey)) return 'known' as const;
    if (countOf(waiting, bundleId) >= maxWaiting) return 'waiting' as const;
    const holder = (get.get(bundleId) as Have | undefined)?.user_id;
    if (!holder) return 'waiting' as const;
    insertRequest.run(r.id, bundleId, holder, r.visitorKey, r.note, r.country, r.requestedAt);
    return requestOf(requestById.get(r.id) as Record<string, unknown>);
  });

  // Collected rows are taken back in one statement for each few hundred, not one each.
  const inChunks = (list: number[] | string[], run: (chunk: Array<number | string>) => void) => {
    for (let i = 0; i < list.length; i += 500) run(list.slice(i, i + 500));
  };

  return {
    async ownerOf(id) { return (ownerOf.get(id) as { user_id: string } | undefined)?.user_id ?? null; },

    async get(id) {
      const r = get.get(id) as Record<string, unknown> | undefined;
      return r ? bundleOf(r) : null;
    },
    async put(userId, bundle, now) { return putTx(owner(userId), bundle, now); },
    async touchCard(userId, id, now) { return touchCard.run(now, id, owner(userId)).changes === 1; },
    async cardsToRemind(reviewedBefore, remindedBefore) {
      return (toRemind.all(reviewedBefore, remindedBefore) as Array<{ id: string; user_id: string }>).map(r => ({ id: r.id, userId: r.user_id }));
    },
    async take(callerId, id, now) { return takeTx(owner(callerId), id, now); },
    async markReminded(id, now, remindedBefore) { return markReminded.run(now, id, remindedBefore).changes === 1; },
    async addBlob(userId, id, bytes) { return addBlob.run(bytes, id, owner(userId)).changes === 1; },
    async removeBlob(userId, id, bytes) { return removeBlob.run(bytes, id, owner(userId)).changes === 1; },
    async update(userId, id, patch) { return updateTx(owner(userId), id, patch); },
    async revoke(userId, id, now) { return revokeTx(owner(userId), id, now); },
    async revokeOf(userId, profileId, now) { return revokeOfTx(owner(userId), profileId, now); },
    async handBackCards(userId, profileId, ownerId) { handBackTx(owner(userId), profileId, owner(ownerId)); },
    async liveIds(userId, now) { return (liveIds.all(owner(userId), now) as Array<{ id: string }>).map(r => r.id); },
    async usage(userId, now) {
      const r = usage.get(owner(userId), now) as { bundles: number; bytes: number };
      return { bundles: Number(r.bundles), bytes: Number(r.bytes) };
    },
    async endedWithFiles(now) { return endedTx(now); },
    async forgetEnded(now, graceMs) { return forgetTx(new Date(Date.parse(now) - graceMs).toISOString()); },
    async eraseFor(userId) { return eraseTx(owner(userId)); },

    async createRequest(bundleId, r, maxWaiting) { return createRequestTx(bundleId, r, maxWaiting); },
    async getRequest(bundleId, id) {
      const r = request.get(bundleId, id) as Record<string, unknown> | undefined;
      return r ? requestOf(r) : null;
    },
    async pendingRequests(userId, profileId) {
      return (pendingRequests.all(owner(userId), profileId ?? null, profileId ?? null) as Array<Record<string, unknown>>).map(requestOf);
    },
    async ackRequests(userId, list) {
      const uid = owner(userId);
      inChunks(list, chunk => db.prepare(`UPDATE shared_requests SET pulled = 1 WHERE user_id = ? AND id IN (${marks(chunk.length)})`).run(uid, ...chunk));
    },
    async decide(userId, id, status, wrappedKey, now) {
      return decide.run(status, status === 'approved' ? wrappedKey : null, now, owner(userId), id, now).changes === 1;
    },

    async logOpen(bundleId, at, country, documentId, countView) {
      const holder = (get.get(bundleId) as Have | undefined)?.user_id;
      if (!holder) return;
      if (countOf(opens, bundleId) >= MAX_PENDING_OPENS) return;
      logOpen.run(bundleId, holder, at, country, documentId, countView ? 1 : 0);
    },
    async pendingOpens(userId, limit, profileId) {
      return (pendingOpens.all(owner(userId), profileId ?? null, profileId ?? null, limit) as Array<Record<string, unknown>>).map(openOf);
    },
    async ackOpens(userId, list) {
      const uid = owner(userId);
      inChunks(list, chunk => db.prepare(`DELETE FROM shared_opens WHERE user_id = ? AND id IN (${marks(chunk.length)})`).run(uid, ...chunk));
    },
  };
}
