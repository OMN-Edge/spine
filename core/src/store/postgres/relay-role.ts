import type { PgPool, PgQueryable } from './pool.js';

/**
 * The relay's own login to the accounts' database (SECURITY.md S-143): it may read what says which plan an account has and how much is left of it, count what is used, and nothing
 * else, so whoever took over the relay could not read how people sign in, or change an account. The server gives it exactly this each time it starts, so a query the relay gains is
 * granted here and by nobody's hand. A database without the login (a relay that shares the server's) is left as it is.
 */
export const RELAY_ROLE = 'spine_relay';

const MAY = [
  // Of an account, when its trial began; never its address or how it signs in.
  'SELECT (id, created_at, approved_at) ON users',
  // Spine's copy of each account's plan is what the relay reads; billing's own `subscriptions` stays readable until every relay in service reads the copy (a relay of the release
  // before, still running while the server of this one starts, reads it), and goes with the release after.
  'SELECT ON plan_state, subscriptions, family_members, support_holders, operator_settings',
  // Whose link a reader's pass is for.
  'SELECT (id, user_id, revoked_at) ON shared_bundles',
  'SELECT, INSERT, UPDATE, DELETE ON ai_usage, ai_seen, model_usage',
  'SELECT, INSERT, UPDATE ON metrics',
  'INSERT ON relay_alerts',
];

/** One statement, so the relay never meets a moment without what it needs. */
const GRANTS = `DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${RELAY_ROLE}') THEN
    REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ${RELAY_ROLE};
    ${MAY.map(what => `GRANT ${what} TO ${RELAY_ROLE};`).join('\n    ')}
  END IF;
END $$`;

export const grantRelay = async (db: PgQueryable): Promise<void> => { await db.query(GRANTS); };

/** Makes the login, or gives it another password; asked by the operator (`cli relay-login`). Letters and digits only: the password stands in an address as it is. */
export async function setRelayLogin(pool: PgPool, password: string): Promise<void> {
  if (!/^[A-Za-z0-9]{32,}$/.test(password)) throw new Error('the password must be at least 32 letters and digits');
  const there = (await pool.query('SELECT 1 AS yes FROM pg_roles WHERE rolname = $1', [RELAY_ROLE])).rows.length > 0;
  await pool.query(`${there ? 'ALTER' : 'CREATE'} ROLE ${RELAY_ROLE} LOGIN NOCREATEDB NOCREATEROLE PASSWORD '${password}'`);
  // Before the server has made its tables, or added the newest, there is nothing to give yet: it gives it when it starts.
  if ((await pool.query("SELECT to_regclass('public.relay_alerts') IS NOT NULL AS made")).rows[0]?.made) await grantRelay(pool);
}
