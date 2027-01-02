import type { AccountsStore, StoreConfig } from '../types.js';
import { accountsSchema } from './schema-accounts.js';
import { RELAY_ROLE, grantRelay } from './relay-role.js';
import type { PgPool, PgQueryable } from './pool.js';
import type { Begin, Query } from './query.js';
import { billingEventsRepository, metricsRepository, settingsRepository, waitlistRepository, allowanceRepository } from './billing.js';
import { planStateRepository } from './plans.js';
import { maintenanceRepository } from './maintenance.js';
import { sharedRepository } from './shared.js';
import { delegationRepository } from './delegations.js';
import { familyRepository } from './family.js';
import { reminderDateRepository } from './reminder-dates.js';
import { cookieSessionRepository, enrolmentRepository, invitationRepository, sessionRepository, usageRepository } from './small.js';
import { userRepository } from './users.js';
import { vaultRepository } from './vault.js';
import { staffRepository } from './staff.js';
import { supportRepository } from './support.js';
import { appRepository, inboxRepository, practiceRepository } from '../practices.js';
import { backboneRepository } from '../backbone.js';
import { clinicBillingRepository } from '../clinic-billing.js';
import { clinicPatientsRepository } from '../clinic-patients.js';
import { clinicPeopleRepository } from '../clinic-people.js';

/** Held while the schema is applied, so two instances starting together do not both run it. */
const SCHEMA_LOCK = 7377001;

/**
 * The Postgres adapter over any pool (`pool.ts`): the server's store, accounts only, for a deployment that runs more than one instance or
 * on a host with no disk of its own. It has no `records`: those are on the device (SECURITY.md **M-37**), and this database has no table
 * for one, as the server's SQLite has none.
 *
 * Opening is synchronous, as the other adapter's is, so the schema is applied in the background and every statement waits for it. A
 * failure to connect or to apply it fails each call, in words, instead of an unhandled rejection at start.
 */
export function createPostgresAccountsStoreWith(_config: StoreConfig, pool: PgPool): AccountsStore {
  const ready = applySchema(pool);
  ready.catch(() => {});
  const q: Query = async (text, params) => { await ready; return pool.query(text, params); };
  const begin: Begin = async work => {
    await ready;
    const client = await pool.connect();
    let broken: Error | undefined;
    try {
      return await inside(client, 0, work, err => { broken = err; });
    } finally {
      client.release(broken);
    }
  };
  return {
    ...accountsOver(q, begin),
    async close() { await pool.end(); },
  };
}

async function applySchema(pool: PgPool): Promise<void> {
  const client = await pool.connect();
  try {
    // The relay's login may not make tables: the server, which starts first, has.
    if ((await client.query('SELECT current_user::text AS me')).rows[0]?.me === RELAY_ROLE) return;
    await client.query('SELECT pg_advisory_lock($1)', [SCHEMA_LOCK]);
    try { await client.query(accountsSchema); await grantRelay(client); } finally { await client.query('SELECT pg_advisory_unlock($1)', [SCHEMA_LOCK]); }
  } finally {
    client.release();
  }
}

/**
 * One transaction on one connection: `BEGIN`, or a savepoint inside another, so an inner transaction cannot commit the outer one. Unlike
 * the SQLite adapter's single shared connection, nothing else's statements can land inside it.
 *
 * A rollback that fails (the connection lost) must not hide why the transaction failed, so the work's own error is the one thrown; the
 * connection, in a state nobody knows, is reported through `broken` so it is not handed back to the pool.
 */
async function inside<T>(client: PgQueryable, depth: number, work: (q: Query, nested: Begin) => Promise<T>, broken: (err: Error) => void): Promise<T> {
  const savepoint = `spine_tx_${depth}`;
  await client.query(depth === 0 ? 'BEGIN' : `SAVEPOINT ${savepoint}`);
  try {
    const result = await work((text, params) => client.query(text, params), nested => inside(client, depth + 1, nested, broken));
    await client.query(depth === 0 ? 'COMMIT' : `RELEASE SAVEPOINT ${savepoint}`);
    return result;
  } catch (err) {
    try {
      await client.query(depth === 0 ? 'ROLLBACK' : `ROLLBACK TO SAVEPOINT ${savepoint}`);
    } catch (rollbackFailed) {
      broken(rollbackFailed instanceof Error ? rollbackFailed : new Error(String(rollbackFailed)));
    }
    throw err;
  }
}

function accountsOver(q: Query, begin: Begin): Omit<AccountsStore, 'close'> {
  return {
    users: userRepository(q, begin),
    sessions: sessionRepository(q),
    cookieSessions: cookieSessionRepository(q),
    enrolments: enrolmentRepository(q),
    invitations: invitationRepository(q),
    usage: usageRepository(q),
    vault: vaultRepository(q, begin),
    shared: sharedRepository(q, begin),
    maintenance: maintenanceRepository(q),
    billingEvents: billingEventsRepository(q),
    plans: planStateRepository(q),
    metrics: metricsRepository(q),
    waitlist: waitlistRepository(q),
    allowances: allowanceRepository(q),
    settings: settingsRepository(q),
    delegations: delegationRepository(q, begin),
    family: familyRepository(q, begin),
    reminderDates: reminderDateRepository(q, begin),
    staff: staffRepository(q, begin),
    support: supportRepository(q, begin),
    practices: practiceRepository(q),
    inboxes: inboxRepository(q),
    apps: appRepository(q),
    backbone: backboneRepository(q),
    clinicBilling: clinicBillingRepository(q),
    clinicPeople: clinicPeopleRepository(q),
    clinicPatients: clinicPatientsRepository(q),
    transaction: fn => begin((tq, nested) => fn({ ...accountsOver(tq, nested), async close() {} })),
  };
}
