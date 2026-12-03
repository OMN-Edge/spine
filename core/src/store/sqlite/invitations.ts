import type { Database } from './driver.js';
import { owner } from '../owner.js';
import type { InvitationRepository } from '../types.js';

/** Who invited an account, until it buys or the link is old (`store/types.ts`). Every statement is for the invitee's `user_id`, but `awaitedBy` (the inviter's own) and the sweep and `due`, which are for the whole instance. */
export function invitationRepository(db: Database): InvitationRepository {
  const insert = db.prepare('INSERT OR IGNORE INTO invitations (user_id, inviter_id, created_at) VALUES (?, ?, ?)');
  const find = db.prepare('SELECT inviter_id FROM invitations WHERE user_id = ? AND (created_at >= ? OR bought_at IS NOT NULL)');
  const drop = db.prepare('DELETE FROM invitations WHERE user_id = ?');
  const bought = db.prepare('UPDATE invitations SET bought_at = ? WHERE user_id = ? AND bought_at IS NULL AND created_at >= ?');
  const due = db.prepare('SELECT user_id FROM invitations WHERE bought_at IS NOT NULL AND bought_at <= ? ORDER BY bought_at LIMIT 1000');
  const awaited = db.prepare('SELECT user_id, bought_at FROM invitations WHERE inviter_id = ? AND bought_at IS NOT NULL ORDER BY bought_at LIMIT 50');
  const sweep = db.prepare('DELETE FROM invitations WHERE created_at < ? AND bought_at IS NULL');
  return {
    async record(userId, inviterId, at) { return insert.run(owner(userId), inviterId, at).changes > 0; },
    async take(userId, notBefore) {
      const found = find.get(owner(userId), notBefore) as { inviter_id: string } | undefined;
      // The row is deleted by the call that finds it: a second call, or a second payment, finds nothing.
      return drop.run(owner(userId)).changes > 0 && found ? found.inviter_id : null;
    },
    async markBought(userId, at, notBefore) { return bought.run(at, owner(userId), notBefore).changes > 0; },
    async due(before) { return (due.all(before) as Array<{ user_id: string }>).map(r => r.user_id); },
    async awaitedBy(userId) { return (awaited.all(owner(userId)) as Array<{ user_id: string; bought_at: string }>).map(r => ({ buyerId: r.user_id, boughtAt: r.bought_at })); },
    async sweep(before) { return sweep.run(before).changes; },
  };
}
