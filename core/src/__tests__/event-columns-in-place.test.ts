import { describe, it, expect, afterEach } from 'vitest';
import { createAccountsStore } from '../store/index.js';
import { usePool } from '../store/postgres/pool.js';
import { openPglite } from '../testing/pglite-pool.js';

/**
 * What an app's event adds to its kind (`app_events.detail`) and when a window the patient opened for sending their history ends (`clinic_inboxes.history_until`) are columns added
 * to databases already in service: the next start adds them with `ADD COLUMN IF NOT EXISTS`, with every account, inbox and row kept. A Postgres database is shown as it was before
 * the columns, and opened again (SQLite's way is `delivery-columns.test.ts`).
 */
const AT = '2026-12-01T00:00:00.000Z';
const LOCATION = 'postgres://pglite/event-columns';

describe('the columns of an event\'s detail and of a history window, in a Postgres database from before them', () => {
  afterEach(() => usePool(null));

  it('are added in place on the next start, everything else kept, and a window can then be opened on the inbox that was there', async () => {
    const db = openPglite(LOCATION);
    usePool(() => db);
    const first = createAccountsStore({ adapter: 'postgres', location: LOCATION });
    await first.users.create({ id: 'kept', email: 'kept@spine.test', passwordHash: 'x', createdAt: AT, verifiedAt: AT, consent: undefined });
    await first.inboxes.create('kept', { id: 'inbox-of-kept-0001', label: 'Clinica Albastră', profile_id: 'profile-1', public_key: 'pk', sealed_private_key: 'sk', token_hash: 'h'.repeat(64), created_at: AT });
    await db.query('ALTER TABLE app_events DROP COLUMN detail');
    await db.query('ALTER TABLE clinic_inboxes DROP COLUMN history_until');
    const columns = async (table: string) => ((await db.query('SELECT column_name FROM information_schema.columns WHERE table_name = $1', [table])).rows as Array<{ column_name: string }>).map(r => r.column_name);
    expect(await columns('app_events')).not.toContain('detail');
    expect(await columns('clinic_inboxes')).not.toContain('history_until');

    const again = createAccountsStore({ adapter: 'postgres', location: LOCATION });
    expect((await again.users.findById('kept'))?.email).toBe('kept@spine.test');
    expect(await columns('app_events')).toContain('detail');
    expect(await columns('clinic_inboxes')).toContain('history_until');
    // The inbox from before has opened no window of its own, and one can be opened once, and not again from the same start.
    const [inbox] = await again.inboxes.list('kept');
    expect(inbox).toMatchObject({ id: 'inbox-of-kept-0001', history_until: null });
    expect(await again.inboxes.openHistory('kept', inbox!.id, '2026-12-02T00:00:00.000Z', null)).toBe(true);
    expect(await again.inboxes.openHistory('kept', inbox!.id, '2026-12-03T00:00:00.000Z', null)).toBe(false);
    expect((await again.inboxes.list('kept'))[0]).toMatchObject({ history_until: '2026-12-02T00:00:00.000Z' });
  });
});
