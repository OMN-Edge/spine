import type { ReminderDateRepository } from '../types.js';
import { countOf, many, type Begin, type Query } from './query.js';
import { owner } from '../owner.js';
import { reminderDatesPlan } from '../account-rules.js';

/** Every statement filters by `user_id` (SECURITY.md P12). */
export function reminderDateRepository(q: Query, begin: Begin): ReminderDateRepository {
  return {
    async replace(userId, profileId, items, max) {
      const id = owner(userId);
      return begin(async run => {
        // The account's row is locked, so two devices telling the dates of one profile at once are taken one after the other.
        await run('SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [id]);
        const held = await many<{ id: string }>(run, 'SELECT id FROM reminder_dues WHERE user_id = $1 AND profile_id = $2', [id, profileId]);
        const total = await countOf(run, 'SELECT COUNT(*) AS n FROM reminder_dues WHERE user_id = $1', [id]);
        const plan = reminderDatesPlan(total, held.map(r => r.id), items, max);
        if (plan === 'too_many') return plan;
        if (plan.drop.length > 0) await run('DELETE FROM reminder_dues WHERE user_id = $1 AND id = ANY($2)', [id, plan.drop]);
        for (const i of items) {
          await run(`INSERT INTO reminder_dues (user_id, id, profile_id, due_on) VALUES ($1, $2, $3, $4)
            ON CONFLICT (user_id, id) DO UPDATE SET profile_id = excluded.profile_id, mailed_on = CASE WHEN reminder_dues.due_on <> excluded.due_on THEN NULL ELSE reminder_dues.mailed_on END, due_on = excluded.due_on`, [id, i.id, profileId, i.dueOn]);
        }
        return 'ok' as const;
      });
    },
    async count(userId) { return countOf(q, 'SELECT COUNT(*) AS n FROM reminder_dues WHERE user_id = $1', [owner(userId)]); },
  };
}
