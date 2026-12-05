import type { Database } from './driver.js';
import { owner } from '../owner.js';
import { monthOfKey, usageKeysToForget } from '../months.js';
import type { UsageRepository } from '../types.js';

/** Every statement filters by `user_id` (SECURITY.md P12). */
export function usageRepository(db: Database): UsageRepository {
  // One statement decides and counts: a row at the limit is not updated, so `changes` is 0 and two instances cannot both take the last call.
  const spend = db.prepare('INSERT INTO model_usage (user_id, day, calls) VALUES (?, ?, 1) ON CONFLICT (user_id, day) DO UPDATE SET calls = calls + 1 WHERE calls < ?');
  const count = db.prepare('SELECT calls FROM model_usage WHERE user_id = ? AND day = ?');
  const prune = db.prepare('DELETE FROM model_usage WHERE user_id = ? AND day < ?');
  const aiUsed = db.prepare('SELECT amount FROM ai_usage WHERE user_id = ? AND period = ?');
  const aiAdd = db.prepare('INSERT INTO ai_usage (user_id, period, amount) VALUES (?, ?, ?) ON CONFLICT (user_id, period) DO UPDATE SET amount = amount + excluded.amount');
  // A count more than thirteen months old is forgotten, whichever meter or pool it was for (the key holds the month); the trial's total and a once-only
  // allowance have no month and are kept. Which keys is decided by `usageKeysToForget`, the rule the Postgres adapter uses too.
  const aiKeys = db.prepare("SELECT period FROM ai_usage WHERE user_id = ? AND period GLOB '*[0-9][0-9][0-9][0-9]-[0-9][0-9]*'");
  const aiForget = db.prepare('DELETE FROM ai_usage WHERE user_id = ? AND period = ?');

  const seenRow = db.prepare('SELECT 1 AS yes FROM ai_seen WHERE user_id = ? AND key = ?');
  const claim = db.prepare(`INSERT INTO work_claims (user_id, work_id, device, until) VALUES (?, ?, ?, ?)
    ON CONFLICT (user_id, work_id) DO UPDATE SET device = excluded.device, until = excluded.until WHERE work_claims.until < ? OR work_claims.device = excluded.device`);
  const holder = db.prepare('SELECT device FROM work_claims WHERE user_id = ? AND work_id = ?');
  const release = db.prepare('DELETE FROM work_claims WHERE user_id = ? AND work_id = ? AND device = ?');
  const forgetClaims = db.prepare('DELETE FROM work_claims WHERE user_id = ? AND until < ?');
  const leaveAlert = db.prepare('INSERT OR IGNORE INTO relay_alerts (user_id, key, value, at) VALUES (?, ?, ?, ?)');
  const waitingAlerts = db.prepare('SELECT user_id, key, value FROM relay_alerts ORDER BY at');
  const forgetAlert = db.prepare('DELETE FROM relay_alerts WHERE user_id = ? AND key = ?');
  const see = db.prepare('INSERT OR IGNORE INTO ai_seen (user_id, key, at) VALUES (?, ?, ?)');
  const forgetSeen = db.prepare('DELETE FROM ai_seen WHERE user_id = ? AND at < ?');

  return {
    async seen(userId, key) { return seenRow.get(owner(userId), key) !== undefined; },
    async claimWork(userId, workId, device, until, now) {
      const id = owner(userId);
      claim.run(id, workId, device, until, now);
      return (holder.get(id, workId) as { device: string } | undefined)?.device === device;
    },
    async releaseWork(userId, workId, device, now) {
      const id = owner(userId);
      release.run(id, workId, device);
      forgetClaims.run(id, new Date(Date.parse(now) - 24 * 3600e3).toISOString());
    },

    async leaveAlert(userId, key, value, at) { leaveAlert.run(owner(userId), key, value, at); },
    async waitingAlerts() { return waitingAlerts.all() as Array<{ user_id: string; key: string; value: string }>; },
    async forgetAlert(userId, key) { forgetAlert.run(owner(userId), key); },
    async see(userId, key, at) {
      const id = owner(userId);
      const fresh = see.run(id, key, at).changes === 1;
      forgetSeen.run(id, new Date(Date.parse(at) - 2 * 24 * 3600e3).toISOString());
      return fresh;
    },

    async spend(userId, day, limit) {
      const id = owner(userId);
      if (limit <= 0) return null;
      if (spend.run(id, day, limit).changes === 0) return null;
      prune.run(id, day);
      return (count.get(id, day) as { calls: number }).calls;
    },

    async aiUsed(userId, period) {
      return (aiUsed.get(owner(userId), period) as { amount: number } | undefined)?.amount ?? 0;
    },

    async aiUsedMany(userId, periods) {
      if (periods.length === 0) return 0;
      const marks = periods.map(() => '?').join(', ');
      return Number((db.prepare(`SELECT COALESCE(SUM(amount), 0) AS n FROM ai_usage WHERE user_id = ? AND period IN (${marks})`).get(owner(userId), ...periods) as { n: number }).n);
    },

    async aiAdd(userId, period, amount) {
      const id = owner(userId);
      aiAdd.run(id, period, Math.max(0, Math.round(amount)));
      const month = monthOfKey(period);
      if (month) for (const key of usageKeysToForget((aiKeys.all(id) as Array<{ period: string }>).map(r => r.period), month)) aiForget.run(id, key);
      return (aiUsed.get(id, period) as { amount: number }).amount;
    },
  };
}
