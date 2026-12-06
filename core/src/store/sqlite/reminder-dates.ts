import type { Database } from './driver.js';
import { owner } from '../owner.js';
import type { ReminderDateRepository } from '../types.js';
import { countOf } from './sql.js';
import { reminderDatesPlan } from '../account-rules.js';

/** Every statement filters by `user_id` (SECURITY.md P12). */
export function reminderDateRepository(db: Database): ReminderDateRepository {
  const total = db.prepare('SELECT COUNT(*) AS n FROM reminder_dues WHERE user_id = ?');
  const held = db.prepare('SELECT id FROM reminder_dues WHERE user_id = ? AND profile_id = ?');
  const drop = db.prepare('DELETE FROM reminder_dues WHERE user_id = ? AND id = ?');
  // A changed date is mailed again; the same one is left as it was (and as mailed or not).
  const put = db.prepare(`INSERT INTO reminder_dues (user_id, id, profile_id, due_on) VALUES (?, ?, ?, ?)
    ON CONFLICT (user_id, id) DO UPDATE SET profile_id = excluded.profile_id, mailed_on = CASE WHEN reminder_dues.due_on <> excluded.due_on THEN NULL ELSE reminder_dues.mailed_on END, due_on = excluded.due_on`);
  const replace = db.transaction((userId: string, profileId: string, items: Array<{ id: string; dueOn: string }>, max: number): 'ok' | 'too_many' => {
    const plan = reminderDatesPlan(countOf(total, userId), (held.all(userId, profileId) as Array<{ id: string }>).map(r => r.id), items, max);
    if (plan === 'too_many') return plan;
    for (const id of plan.drop) drop.run(userId, id);
    for (const i of items) put.run(userId, i.id, profileId, i.dueOn);
    return 'ok';
  });
  return {
    async replace(userId, profileId, items, max) { return replace(owner(userId), profileId, items, max); },
    async count(userId) { return countOf(total, owner(userId)); },
  };
}
