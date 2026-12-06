import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createAccountsStore } from 'spine-core/store/index.js';
import { openPool, usePool, type PgClient, type PgPool } from 'spine-core/store/postgres/pool.js';
import { RELAY_ROLE, setRelayLogin } from 'spine-core/store/postgres/relay-role.js';
import { openPglite } from 'spine-core/testing/pglite-pool.js';
import type { AccountsStore } from 'spine-core/store/types.js';
import type { RelayTask } from 'spine-core/billing/plans.js';
import { createRelayGate } from '../plans/gate.js';
import { resetWatch } from '../plans/watch.js';
import { euroKey, readersEuroKey } from '../plans/cost.js';
import { storedModels } from '../relay/ai-models.js';
import { resetMailer, type Mailer } from '../mail/index.js';
import { putSubscription } from './helpers/plans.js';

/**
 * SECURITY.md S-143: the relay signs in to the database as a login of its own, which may do what the relay does and nothing else. Everything the relay asks of the store runs here
 * as that login, on the real engine (PGlite), so a query it gains without its grant (`relay-role.ts`) fails here and not on the live service.
 */
const NOW = new Date();
const at = NOW.toISOString();
const TASKS: RelayTask[] = ['extraction', 'page', 'translation', 'chat', 'agent', 'linking', 'help', 'desk'];

describe('the relay’s own login to the database', () => {
  let db: PgPool;
  let server: AccountsStore;
  let relay: AccountsStore;
  const refused: string[] = [];

  /** The same database, with every statement run as the relay's login; what the database refuses is noted, since the relay itself goes on past some failures. */
  const asRelay = (pool: PgPool): PgPool => {
    const connect = async (): Promise<PgClient> => {
      const client = await pool.connect();
      await client.query(`SET ROLE ${RELAY_ROLE}`);
      return {
        query: async (text, params) => { try { return await client.query(text, params); } catch (err) { refused.push(`${String(err)}: ${text}`); throw err; } },
        release: () => { void client.query('RESET ROLE').then(() => client.release()); },
      };
    };
    return { connect, query: async (text, params) => { const c = await connect(); try { return await c.query(text, params); } finally { c.release(); } }, end: async () => {} };
  };

  beforeAll(async () => {
    db = openPglite('postgres://pglite/relay');
    usePool(() => db);
    server = createAccountsStore({ adapter: 'postgres', location: 'postgres://pglite/relay' });
    for (const id of ['payer', 'member', 'alone', 'answers']) await server.users.create({ id, email: `${id}@spine.test`, passwordHash: 'secret-hash', createdAt: at, verifiedAt: at });
    await putSubscription(server, { user_id: 'payer', provider: 'stripe', customer_id: 'c', subscription_id: 's', interval: 'year', plan: 'family', status: 'active', founding: false, current_period_end: new Date(NOW.getTime() + 9e9).toISOString(), cancel_scheduled: false, updated_at: at });
    await db.query(`INSERT INTO family_members (member_id, organizer_id, joined_at) VALUES ('member', 'payer', '${at}')`);
    await server.shared.put('payer', { id: 'link', expiresAt: '2999-01-01T00:00:00.000Z', requireApproval: false, size: 1, blobs: 0, blobBytes: 0 }, at);
    await setRelayLogin(openPool('postgres://pglite/relay'), 'a'.repeat(48));
    usePool(() => asRelay(db));
    relay = createAccountsStore({ adapter: 'postgres', location: 'postgres://pglite/relay' });
    const none: Mailer = { enabled: false, async send() {} };
    resetMailer(none);
  });
  afterEach(() => { refused.length = 0; });
  afterAll(async () => { resetMailer(null); usePool(null); await db.end(); });

  it('can do everything the relay does: each kind of call, for each kind of account, counted and watched', async () => {
    const month = at.slice(0, 7);
    // Near their ceilings, so that the relay has something to leave for the operator.
    for (const id of ['payer', 'member', 'alone']) { await server.usage.aiAdd(id, euroKey(month), 5e8); await server.usage.aiAdd(id, readersEuroKey(month), 5e8); }
    const gate = createRelayGate(() => relay);
    for (const who of ['payer', 'member', 'alone', 'answers', 'share:link']) {
      for (const task of TASKS) {
        resetWatch();
        const call = { work: `${who}-${task}`, pages: 1, reads: task === 'extraction' ? { upload: 'u', pages: [1, 2] } : null, outBytes: 10, usage: { inputTokens: 1000, outputTokens: 100 } };
        await gate.admit(who, task, call);
        await gate.settle(who, task, 1000, call);
      }
    }
    expect(await gate.ownerOf!('share:link')).toBe('payer');
    expect(await relay.usage.spend('alone', at.slice(0, 10), 5)).toBe(1);
    await storedModels(relay);
    await vi.waitFor(async () => expect((await server.usage.waitingAlerts()).length).toBeGreaterThan(0));
    expect(refused).toEqual([]);
  });

  it('can read nothing of how people sign in, and change no account, plan or setting', async () => {
    const pool = asRelay(db);
    for (const text of [
      'SELECT email FROM users', 'SELECT password_hash FROM users', 'SELECT * FROM users', "UPDATE users SET password_hash = 'x'", 'DELETE FROM users',
      'SELECT * FROM user_sessions', 'SELECT * FROM cookie_sessions', 'SELECT * FROM user_tokens', 'SELECT * FROM user_totp', 'SELECT * FROM vault_keys', 'SELECT * FROM efactura_documents', 'SELECT customer_id, subscription_id FROM subscriptions', 'SELECT * FROM billing_customers',
      "UPDATE subscriptions SET plan = 'family'", "INSERT INTO operator_settings (key, value, updated_at) VALUES ('a', 'b', 'c')", "UPDATE operator_settings SET value = 'x'",
      'SELECT * FROM relay_alerts', 'SELECT * FROM shared_bundles', 'CREATE TABLE mine (id TEXT)', 'DROP TABLE users',
    ]) await expect(pool.query(text), text).rejects.toThrow(/permission denied|must be owner/);
  });

  it('keeps just that when the server starts again, whatever was given by hand', async () => {
    await db.query(`GRANT SELECT ON users TO ${RELAY_ROLE}`);
    usePool(() => db);
    await createAccountsStore({ adapter: 'postgres', location: 'postgres://pglite/relay' }).users.datesOf('alone');
    await expect(asRelay(db).query('SELECT email FROM users')).rejects.toThrow(/permission denied/);
  });

  it('can be made before the server has made its tables, and is given its rights when it does', async () => {
    const fresh = openPglite('postgres://pglite/fresh');
    await setRelayLogin(fresh, 'b'.repeat(48));
    usePool(() => fresh);
    await createAccountsStore({ adapter: 'postgres', location: 'postgres://pglite/fresh' }).users.datesOf('nobody');
    expect((await asRelay(fresh).query('SELECT key FROM operator_settings')).rows).toEqual([]);
    await fresh.end();
  });

  it('refuses a password that could not stand in an address, or is short', async () => {
    for (const bad of ['short', `${'a'.repeat(40)}'; DROP TABLE users; --`]) await expect(setRelayLogin(db, bad)).rejects.toThrow(/letters and digits/);
  });
});
