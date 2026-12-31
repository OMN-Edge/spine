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

/** The tables of the billing Spine ran itself, as they were, with one row finished and one not of each. */
const OLD_BILLING = [
  `INSERT INTO subscriptions (user_id, provider, status, founding, updated_at) VALUES ('a', 'stripe', 'active', 1, '${AT}'), ('b', 'stripe', 'past_due', 0, '${AT}'), ('c', 'stripe', 'canceled', 1, '${AT}'), ('d', 'operator', 'active', 0, '${AT}')`,
  'CREATE TABLE invoice_queue (ref TEXT PRIMARY KEY, user_id TEXT, state TEXT NOT NULL)',
  "INSERT INTO invoice_queue VALUES ('1', 'a', 'done'), ('2', 'a', 'pending'), ('3', 'b', 'issued'), ('4', NULL, 'failed'), ('5', 'b', 'check')",
  'CREATE TABLE withdrawal_requests (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, state TEXT NOT NULL)',
  "INSERT INTO withdrawal_requests VALUES ('1', 'a', 'requested'), ('2', 'b', 'refunded'), ('3', 'c', 'declined')",
];
const buyers = async (store: AccountsStore) => { for (const id of ['a', 'b', 'c', 'd']) await store.users.create({ id, email: `${id}@spine.test`, passwordHash: 'x', createdAt: AT, verifiedAt: AT, consent: undefined }); };
const LEFT = { subscriptions: 2, invoices: 4, withdrawals: 1, founding: 3 };

describe('what the old billing left unfinished', () => {
  let dir: string | null = null;
  afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = null; usePool(null); });

  it('is counted in a SQLite file, and is nothing in one that never had it', async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'spine-old-counts-'));
    const file = path.join(dir, 'accounts.db');
    const store = createAccountsStore({ adapter: 'sqlite', location: file });
    expect(await store.maintenance.oldBilling()).toBeNull();
    await buyers(store);
    // Three places sold: two are held still, and one went with an account that was deleted.
    for (let sold = 0; sold < 3; sold++) await store.metrics.bump('founding_taken', '2026-11-01');
    const raw = new Database(file);
    for (const statement of OLD_BILLING) raw.exec(statement);
    raw.close();
    expect(await store.maintenance.oldBilling()).toEqual(LEFT);
    await store.close();
  });

  it('is counted in a Postgres database, and is nothing in one that never had it', async () => {
    const db = openPglite('postgres://pglite/old-counts');
    usePool(() => db);
    const store = createAccountsStore({ adapter: 'postgres', location: 'postgres://pglite/old-counts' });
    expect(await store.maintenance.oldBilling()).toBeNull();
    await buyers(store);
    for (let sold = 0; sold < 3; sold++) await store.metrics.bump('founding_taken', '2026-11-01');
    for (const statement of OLD_BILLING) await db.query(statement);
    expect(await store.maintenance.oldBilling()).toEqual(LEFT);
  });
});
