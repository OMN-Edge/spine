import type { Database, OpenDatabase } from './driver.js';
import { openDatabase } from './connection.js';
import { documentRepository } from './documents.js';
import { extractedFieldRepository } from './fields.js';
import { measurementRepository } from './measurements.js';
import { doctorRepository } from './doctors.js';
import { maintenanceRepository } from './maintenance.js';
import { pageRepository } from './pages.js';
import { shareLinkRepository } from './share-links.js';
import { sourceFileRepository } from './source-files.js';
import { guideRepository } from './guide.js';
import { importReportRepository } from './import-reports.js';
import { exportRestoreRepository } from './export-restores.js';
import { keptFileRepository } from './kept-files.js';
import { emergencyRepository } from './emergency.js';
import { delegationRepository } from './delegations.js';
import { reminderRepository } from './reminders.js';
import { familyRepository } from './family.js';
import { reminderDateRepository } from './reminder-dates.js';
import { regroupPlanRepository } from './regroup-plans.js';
import { sessionRepository } from './sessions.js';
import { cookieSessionRepository } from './cookie-sessions.js';
import { enrolmentRepository } from './enrolments.js';
import { invitationRepository } from './invitations.js';
import { usageRepository } from './usage.js';
import { billingEventsRepository, metricsRepository, settingsRepository, waitlistRepository, allowanceRepository } from './billing.js';
import { planStateRepository } from './plans.js';
import { changeLog } from './changes.js';
import { fileRegistryRepository } from './file-registry.js';
import { matchDecisionRepository } from './match-decisions.js';
import { tagRepository } from './tags.js';
import { termTranslationRepository, translationRepository } from './translations.js';
import { embeddingRepository } from './embeddings.js';
import { linkRepository } from './links.js';
import { episodeRepository } from './episodes.js';
import { conversationRepository } from './conversations.js';
import { userRepository } from './users.js';
import { vaultRepository } from './vault.js';
import { sharedRepository } from './shared.js';
import { copySlice } from './slice.js';
import { staffRepository } from './staff.js';
import { supportRepository } from './support.js';
import { appRepository, backboneRepository, clinicBillingRepository, clinicPatientsRepository, clinicPeopleRepository, inboxRepository, practiceRepository } from './practices.js';
import type { AccountsStore, RecordsStore, Store, StoreConfig } from '../types.js';

/**
 * The SQLite adapter over any driver (`driver.ts`): the only adapter, and the intended state for now. The interface
 * exists so a second is possible, not because one is planned.
 *
 * SQLite has a single-writer model. The device's database has one owner and the server's holds accounts only, so that is not a limit
 * today; it is the first thing to revisit if one database had to serve many writers.
 */
export function createSqliteStoreWith(config: StoreConfig, open: OpenDatabase, schema?: string): Store {
  const db = openDatabase(config.location, open, schema, 'full');
  return recordsOver(db, 0, { open, schema }, { ...accountsOf(db), ...recordsOf(db) });
}

/** The server's store: the schema of accounts alone, so there is no table that could hold a record (SECURITY.md **M-37**). */
export function createSqliteAccountsStoreWith(config: StoreConfig, open: OpenDatabase): AccountsStore {
  const db = openDatabase(config.location, open, undefined, 'accounts');
  return accountsOver(db, 0, accountsOf(db));
}

/**
 * Explicit BEGIN/COMMIT rather than `db.transaction()`, which throws outright on a callback that returns a promise — and the
 * repositories are async, because the interface spans drivers that are.
 *
 * The callback gets a store over the same connection, so repository code reads identically inside and outside a transaction. Nesting is
 * handled with SAVEPOINT so an inner transaction cannot commit the outer one.
 *
 * Caveat worth knowing: this connection is shared, so any statement issued by *other* code while the callback is awaiting lands inside
 * this transaction. Several paths write in transactions (reading an upload, regrouping, moving a page, merging, restoring); that is the
 * reason the callback is handed a `tx` and should use nothing else and await nothing slow.
 */
async function inTransaction<S, T>(db: Database, depth: number, inner: () => S, fn: (tx: S) => Promise<T>): Promise<T> {
  const savepoint = `spine_tx_${depth}`;
  const begin = depth === 0 ? 'BEGIN' : `SAVEPOINT ${savepoint}`;
  const commit = depth === 0 ? 'COMMIT' : `RELEASE ${savepoint}`;
  const rollback = depth === 0 ? 'ROLLBACK' : `ROLLBACK TO ${savepoint}`;

  db.exec(begin);
  try {
    const result = await fn(inner());
    db.exec(commit);
    return result;
  } catch (err) {
    db.exec(rollback);
    throw err;
  }
}

type AccountRepositories = Omit<AccountsStore, 'transaction' | 'close'>;
type RecordRepositories = Omit<RecordsStore, 'slice'>;

/**
 * The repositories are made once for a connection, each preparing its statements then; a transaction's store is the same repositories
 * with a deeper `transaction`, since the connection is the same. Making them again for each transaction prepared some hundreds of
 * statements every time.
 */
function accountsOf(db: Database): AccountRepositories {
  return {
    users: userRepository(db),
    sessions: sessionRepository(db),
    cookieSessions: cookieSessionRepository(db),
    enrolments: enrolmentRepository(db),
    invitations: invitationRepository(db),
    usage: usageRepository(db),
    vault: vaultRepository(db),
    shared: sharedRepository(db),
    maintenance: maintenanceRepository(db),
    billingEvents: billingEventsRepository(db),
    plans: planStateRepository(db),
    metrics: metricsRepository(db),
    waitlist: waitlistRepository(db),
    allowances: allowanceRepository(db),
    settings: settingsRepository(db),
    delegations: delegationRepository(db),
    family: familyRepository(db),
    reminderDates: reminderDateRepository(db),
    staff: staffRepository(db),
    support: supportRepository(db),
    practices: practiceRepository(db),
    inboxes: inboxRepository(db),
    apps: appRepository(db),
    backbone: backboneRepository(db),
    clinicBilling: clinicBillingRepository(db),
    clinicPeople: clinicPeopleRepository(db),
    clinicPatients: clinicPatientsRepository(db),
  };
}

function accountsOver(db: Database, depth: number, repositories: AccountRepositories): AccountsStore {
  return {
    ...repositories,
    transaction: fn => inTransaction(db, depth, () => accountsOver(db, depth + 1, repositories), fn),
    async close() {
      db.close();
    },
  };
}

function recordsOf(db: Database): RecordRepositories {
  return {
    sourceFiles: sourceFileRepository(db),
    pages: pageRepository(db),
    documents: documentRepository(db),
    fields: extractedFieldRepository(db),
    measurements: measurementRepository(db),
    doctors: doctorRepository(db),
    tags: tagRepository(db),
    shareLinks: shareLinkRepository(db),
    translations: translationRepository(db),
    termTranslations: termTranslationRepository(db),
    embeddings: embeddingRepository(db),
    links: linkRepository(db),
    episodes: episodeRepository(db),
    conversations: conversationRepository(db),
    regroupPlans: regroupPlanRepository(db),
    guide: guideRepository(db),
    importReports: importReportRepository(db),
    exportRestores: exportRestoreRepository(db),
    keptFiles: keptFileRepository(db),
    emergency: emergencyRepository(db),
    reminders: reminderRepository(db),
    matchDecisions: matchDecisionRepository(db),
    changes: changeLog(db),
    files: fileRegistryRepository(db),
  };
}

/** What a store needs to make another like itself: the driver and the schema it was opened with. */
interface Opened { open: OpenDatabase; schema: string | undefined }

function recordsOver(db: Database, depth: number, how: Opened, repositories: AccountRepositories & RecordRepositories): Store {
  return {
    ...accountsOver(db, depth, repositories),
    ...repositories,
    async slice(options) {
      // The copy is built in a database of its own, with the change log watching, and leaves it as changes: the form in which records travel.
      const stagingDb = openDatabase(':memory:', how.open, how.schema, 'full');
      const staging = recordsOver(stagingDb, 0, how, { ...accountsOf(stagingDb), ...recordsOf(stagingDb) });
      try {
        const result = copySlice(db, stagingDb, options);
        await options.finish?.(staging);
        return { ...result, changes: await staging.changes.drain() };
      } finally {
        await staging.close();
      }
    },
    transaction: fn => inTransaction(db, depth, () => recordsOver(db, depth + 1, how, repositories), fn),
  };
}
