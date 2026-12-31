import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import Database from 'better-sqlite3';
import { createAccountsStore } from '../store/index.js';
import { usePool } from '../store/postgres/pool.js';
import { openPglite } from '../testing/pglite-pool.js';
import type { AccountsStore, PlanStateInput } from '../store/types.js';

/**
 * Spine's copy of the plans (`plan_state`) is a table added to databases that are already in service: the next start makes it in place, with every account and row kept, and
 * no wipe. Each adapter is shown a database as it was before the table, and opened again.
 */
const AT = '2026-12-01T00:00:00.000Z';
const STATE: PlanStateInput = { plan: 'premium', status: 'active', interval: 'year', founding: false, current_period_end: '2027-12-01T00:00:00.000Z', cancel_scheduled: false, started_at: AT, kind: 'paid', biller: 'payments', awaiting: false };

async function seeded(store: AccountsStore): Promise<void> {
  await store.users.create({ id: 'kept', email: 'kept@spine.test', passwordHash: 'x', createdAt: AT, verifiedAt: AT, consent: undefined });
  await store.billingEvents.record('evt_kept', AT);
}

async function holdsTheCopy(store: AccountsStore): Promise<void> {
  expect((await store.users.findById('kept'))?.email).toBe('kept@spine.test');
  expect(await store.billingEvents.seen('evt_kept')).toBe(true);
  expect(await store.plans.get('kept')).toBeNull();
  expect(await store.plans.put('kept', STATE, AT)).toBe(true);
  expect(await store.plans.get('kept')).toMatchObject({ plan: 'premium', kind: 'paid', updated_at: AT });
}

describe('the copy of the plans in a database from before it', () => {
  let dir: string | null = null;
  afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = null; usePool(null); });

  it('is made in place in a SQLite file, everything else kept', async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'spine-plan-state-'));
    const file = path.join(dir, 'accounts.db');
    const first = createAccountsStore({ adapter: 'sqlite', location: file });
    await seeded(first);
    await first.close();
    const raw = new Database(file);
    raw.exec('DROP TABLE plan_state');
    raw.close();
    const again = createAccountsStore({ adapter: 'sqlite', location: file });
    await holdsTheCopy(again);
    await again.close();
  });

  it('opens a SQLite file from when Spine ran its own billing, and leaves that billing\u2019s rows where they are', async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'spine-old-billing-'));
    const file = path.join(dir, 'accounts.db');
    const first = createAccountsStore({ adapter: 'sqlite', location: file });
    await seeded(first);
    await first.close();
    const raw = new Database(file);
    raw.exec("CREATE TABLE invoice_queue (ref TEXT PRIMARY KEY, user_id TEXT, state TEXT NOT NULL); INSERT INTO invoice_queue VALUES ('ref-1', 'kept', 'done')");
    raw.close();
    const again = createAccountsStore({ adapter: 'sqlite', location: file });
    expect((await again.users.findById('kept'))?.email).toBe('kept@spine.test');
    await again.close();
    const after = new Database(file);
    expect(after.prepare('SELECT state FROM invoice_queue').get()).toEqual({ state: 'done' });
    after.close();
  });

  it('is made in place in a Postgres database, everything else kept', async () => {
    const db = openPglite('postgres://pglite/plan-state');
    usePool(() => db);
    const first = createAccountsStore({ adapter: 'postgres', location: 'postgres://pglite/plan-state' });
    await seeded(first);
    await db.query('DROP TABLE plan_state');
    const again = createAccountsStore({ adapter: 'postgres', location: 'postgres://pglite/plan-state' });
    await holdsTheCopy(again);
  });
});
