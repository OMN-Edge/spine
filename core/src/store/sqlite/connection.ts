import { clinicPeopleSchema, fillRecordRoles } from '../backbone-schema.js';
import { movePeopleSqlite } from '../clinics-to-people.js';
import { endStaffApprovals } from '../practice-schema.js';
import type { Database, OpenDatabase } from './driver.js';
import { accountsSchema } from './schema-accounts.js';
import { recordsSchema } from './schema-records.js';
import { countOf } from './sql.js';

/**
 * Opening the database, applying the idempotent schema, and setting pragmas.
 * Moved here from `db/index.ts` so that every SQLite-specific detail lives
 * inside the adapter.
 */
export function openDatabase(location: string, open: OpenDatabase, schema: string | undefined, scope: 'full' | 'accounts'): Database {
  const db = open(location);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');

  refuseOutdatedDatabase(db, location);
  addColumnsInPlace(db);

  // Idempotent `CREATE TABLE IF NOT EXISTS`, re-applied every boot. The text is SQLite-specific DDL and sits beside this adapter.
  db.exec(schema ?? schemaOf(scope));

  return db;
}

/** The accounts' tables, then (unless the scope is only accounts) the records'. */
function schemaOf(scope: 'full' | 'accounts'): string {
  return scope === 'accounts' ? accountsSchema : `${accountsSchema}\n${recordsSchema}`;
}

const columnsOf = (db: Database, table: string): string[] =>
  (db.prepare(`SELECT name FROM pragma_table_info('${table}')`).all() as Array<{ name: string }>).map(column => column.name);

/**
 * The one kind of change that needs no emptying: a new column with a default. Each step here is
 * idempotent and lists what it adds, so a database from before it is brought forward on open and
 * a new one (made whole by the schema files) is left alone. Anything that is not additive still has to
 * be refused by `refuseOutdatedDatabase`.
 *
 *  - `pages.source_page`: where a page is in its file, separate from where it sits in the upload. Filled from `page_number`, which
 *    was always that until pages could be moved.
 *  - `documents.language`, `share_links.language`: the language a document is written in, and the one a share page starts in.
 *    Both may be null, so existing rows need nothing filled in.
 *  - `share_links.include_scans`: whether a link also shows the page images. Nothing names it but the queries.
 *  - `share_links.require_approval`: whether a visitor's browser must be approved by the owner. Off for every earlier link.
 *  - `share_links.allow_chat`: whether the recipient may ask questions about what the link shares. Off for every earlier link.
 *  - `share_links.overview`: what the owner tells the doctor about a link (whose records, a note, what they take now). Null for every earlier link.
 *  - `document_doctors.printed_code`: the code a document printed for a doctor, kept so a clash with the directory's can be asked about. Null for earlier links.
 *  - `source_files.chat_conversation_id`: the conversation a file was attached in. Null for every earlier upload.
 *  - `chat_conversations.unread`/`origin`, `chat_messages.kind`/`data`: conversations the app starts when an upload finishes, and the notice in them. Nothing earlier has them.
 *  - `documents.owner_edited`, `extracted_fields.owner_edited`, `measurements.owner_edited`, `source_files.grouping_confirmed`: what the
 *    owner changed (kept through a re-reading) and whether an upload's grouping has been confirmed (every earlier upload counts as confirmed).
 *  - `source_files.photo_set`: an upload made of several photos bundled into one PDF, which a model reads. Earlier uploads are not.
 *  - `documents.needs_reading`: a document whose fields have not been read yet because its upload's grouping is not confirmed. Earlier documents were read.
 *  - `documents.read_failure`: why a document could not be read. Null for every earlier document: one still unread is waiting.
 *  - `pages.hidden`: pages the owner has set aside. The search view and one trigger name the column,
 *    and `CREATE ... IF NOT EXISTS` would keep the old versions, so they are dropped here and
 *    the schema, which runs next, makes them again.
 */
type InPlace = [table: string, column: string, definition: string];
const textColumns = (table: string, columns: string[]): InPlace[] => columns.map(column => [table, column, 'TEXT']);

const IN_PLACE: InPlace[] = [
  // The SHA-256 of a vault object's sealed bytes as they were stored, checked before they are served or backed up: none for an object stored before.
  ['vault_objects', 'digest', "TEXT NOT NULL DEFAULT ''"],
  // When a file restored from an export arrived in this archive (its `uploaded_at` is when it was first uploaded, elsewhere): none for any other upload.
  ['source_files', 'received_at', 'TEXT'],
  // How many times an app changed what a person approves, and which of those each person approved (SECURITY.md M-61): none before.
  ['clinic_apps', 'version', 'INTEGER NOT NULL DEFAULT 0'],
  ['app_grants', 'approved_version', 'INTEGER'],
  // A person's key for an app's copies of their chart, made on their device (docs/clinic-backbone.md, step 10): every approval before is at the first.
  ['app_grants', 'copy_key_version', 'INTEGER NOT NULL DEFAULT 1'],
  ['oauth_codes', 'page_sealed', 'TEXT'],
  // The app's signing key, pinned by the person's device with the approval (SECURITY.md M-62): none before.
  ['app_grants', 'app_pin', 'TEXT'],
  // What an app's event adds to its kind (a study, a reason, a count; docs/integrations.md, "What happened"): events from before have none.
  ['app_events', 'detail', 'TEXT'],
  // When a window for sending the whole of a patient's history, which the patient opened under Account, ends (docs/integrations.md, "Sending a history"): none opened before.
  ['clinic_inboxes', 'history_until', 'TEXT'],
  // The room a clinic keeps for its large records on their way (docs/clinic-backbone.md, "Large records").
  ['backbone_clinics', 'pending', 'BIGINT NOT NULL DEFAULT 0'],
  // The drop box patients send files to for review, and the sessions that may only do that (docs/clinic-backbone.md, "Deposits from patients").
  ['backbone_clinics', 'dropbox_version', 'INTEGER NOT NULL DEFAULT 0'],
  // The clinic's printed recovery key replaced, and a member's key kept in their Spine account (docs/clinic-backbone.md): none before.
  ['backbone_clinics', 'recovery_set', 'INTEGER NOT NULL DEFAULT 1'],
  ['backbone_clinics', 'recovery_by', "TEXT NOT NULL DEFAULT ''"],
  ['backbone_copies', 'items_version', 'INTEGER NOT NULL DEFAULT 0'],
  ['backbone_members', 'key_slot', 'TEXT'],
  // What a member's device and the printed key check version 1 of the clinic's key with: none before, and a device then writes under no version (docs/clinic-backbone.md).
  ['backbone_members', 'start_mark', 'TEXT'],
  ['backbone_clinics', 'recovery_mark', 'TEXT'],
  ['backbone_clinics', 'dropbox_stale', 'INTEGER NOT NULL DEFAULT 0'],
  ['backbone_clinics', 'deposit_roles', "TEXT NOT NULL DEFAULT 'owner,admin,doctor'"],
  ['backbone_clinics', 'deposit_confirm_mb', 'INTEGER NOT NULL DEFAULT 100'],
  // An invitation that lets one suspended member back in, and nobody else: none before.
  ['backbone_invites', 'member_id', 'TEXT'],
  // A patient's copy's versions are records that name it (docs/clinic-backbone.md, "A patient's copy"), and a deposit names the drop-box session it was
  // started in, not an account (docs/clinic-backbone.md, "Deposits from patients").
  ['backbone_records', 'copy_id', 'TEXT'],
  // The role a record's writer held when it was stored, and the roles a log entry gives or changes (docs/clinic-backbone.md, step 4): `fillRecordRoles`
  // gives the records from before theirs where the log can tell it.
  ['backbone_records', 'created_by_role', 'TEXT'],
  ['backbone_log', 'role_before', 'TEXT'],
  ['backbone_log', 'role_after', 'TEXT'],
  ['backbone_deposits', 'opened_by', 'TEXT'],
  // A deposit's own secret, by its hash, and the app's certificate of a drop-box key (docs/clinic-backbone.md, step 9): none for those from before.
  ['backbone_deposits', 'secret_hash', 'TEXT'],
  ['backbone_dropbox', 'certificate', 'TEXT'],
  // A passkey that opens the vault holds the account key sealed under a key its PRF output makes; the server cannot open it.
  ['user_passkeys', 'wrapped_key', 'TEXT'],
  // The sign-up a confirmation link is for (S-98): links from before are for the account's own.
  ['user_tokens', 'signup', 'TEXT'],
  // The lock a reset must be signed for (S-38): a vault made before it has none until a device adds it.
  ['vault_keys', 'reset_verifier', 'TEXT'],
  // Each side's key bound to the other through the invitation code (S-39, S-41): grants and invitations from before have none.
  ['profile_invites', 'owner_blob', 'TEXT'],
  ['profile_invites', 'note', 'TEXT'],
  ...textColumns('delegations', ['delegate_hello', 'owner_blob', 'delegate_pin', 'owner_pin', 'note']),
  // When an invited account bought (S-79): links from before have none.
  ['invitations', 'bought_at', 'TEXT'],
  // Where a value was before two tests were joined, so a join can be taken back ("Separate"): values from before have none.
  ['measurements', 'merged_from', 'TEXT'],
  ['share_links', 'overview', 'TEXT'],
  // Whether a link's reader may download the pages (T-68): every earlier link may not.
  ['share_links', 'allow_download', 'INTEGER NOT NULL DEFAULT 0'],
  // When a link starts to open (a link for an appointment): every earlier link opens at once.
  ['share_links', 'opens_at', 'TEXT'],
  ['share_links', 'include_scans', 'INTEGER NOT NULL DEFAULT 0'],
  ['share_links', 'language', 'TEXT'],
  ['share_links', 'allow_chat', 'INTEGER NOT NULL DEFAULT 0'],
  ['share_links', 'require_approval', 'INTEGER NOT NULL DEFAULT 0'],
  // How far the owner has turned the page image. Every earlier page is as its file has it.
  ['pages', 'rotation', 'INTEGER NOT NULL DEFAULT 0'],
  // Consent and acceptance, recorded with the version shown. Accounts from before are asked at their next sign-in.
  ...textColumns('users', ['health_consent_at', 'health_consent_version', 'terms_accepted_at', 'terms_version']),
  // Whether the administrator has approved the account (SPINE_REGISTRATION=approval). Every account from before is.
  ['users', 'approved', 'INTEGER NOT NULL DEFAULT 1'],
  // Whether an emailed link may recover the account (S-38): on for every account from before.
  ['users', 'email_recovery', 'INTEGER NOT NULL DEFAULT 1'],
  // Whether a code sent to the address is the account's second step (S-20): off for every account from before.
  ['users', 'email_second_factor', 'INTEGER NOT NULL DEFAULT 0'],
  // The language the account's mail and screens start in: unset for every account from before.
  ['users', 'language', 'TEXT'],
  // The time zone a mail writes times in: unset for every account from before.
  ['users', 'time_zone', 'TEXT'],
  // The account holder's own name ("Me"): unset for every account from before, until the app sends it.
  ['users', 'display_name', 'TEXT'],
  // When an account that waited was approved, so its trial is counted from that day: unset for every account from before.
  ['users', 'approved_at', 'TEXT'],
  // The emergency card is a sealed bundle of its own kind; every earlier bundle is a share.
  ['shared_bundles', 'kind', "TEXT NOT NULL DEFAULT 'share'"],
  // When a card was last reviewed and last reminded about (the yearly reminder). Null for every earlier bundle.
  ...textColumns('shared_bundles', ['reviewed_at', 'reminded_at', 'pass_check', 'profile_id', 'opens_at']),
  // What a subscription is to (Premium, or the family plan). Every earlier one is Premium.
  ['subscriptions', 'plan', "TEXT NOT NULL DEFAULT 'premium'"],
  // When a subscription was bought (the fourteen days to withdraw start there): rows from before have none.
  ['subscriptions', 'started_at', 'TEXT'],
  // Which key of the records a link's key was made under: not known of an earlier one, which no longer follows the records (SECURITY.md S-88).
  ['share_link_keys', 'made_under', 'TEXT'],
  // Where a read came from and which document it opened, for the owner's view of who read a link (FR-SHR-04). Earlier rows have neither.
  ['share_link_access_log', 'country', 'TEXT'],
  ['share_link_access_log', 'document_id', 'TEXT'],
  ['documents', 'language', 'TEXT'],
  // What the owner edited stays through a re-reading, and an upload's grouping waits for the owner to confirm it. Existing
  // rows get the defaults: nothing edited, and every earlier upload confirmed.
  ['documents', 'owner_edited', "TEXT NOT NULL DEFAULT ''"],
  // Reading a document waits for the grouping to be confirmed; every earlier document was read when it was made.
  ['documents', 'needs_reading', 'INTEGER NOT NULL DEFAULT 0'],
  ['documents', 'read_failure', 'TEXT'],
  ['extracted_fields', 'owner_edited', 'INTEGER NOT NULL DEFAULT 0'],
  ['measurements', 'owner_edited', 'INTEGER NOT NULL DEFAULT 0'],
  // Conversations the app starts (an upload finished) and the notices in them.
  ['chat_conversations', 'unread', 'INTEGER NOT NULL DEFAULT 0'],
  ['chat_conversations', 'origin', 'TEXT'],
  ['chat_messages', 'kind', 'TEXT'],
  ['chat_messages', 'data', 'TEXT'],
  ['document_doctors', 'printed_code', 'TEXT'],
  ['source_files', 'chat_conversation_id', 'TEXT'],
  ['source_files', 'photo_set', 'INTEGER NOT NULL DEFAULT 0'],
  // Sample records are told apart from real ones so they can be removed together. Every earlier upload is real.
  ['source_files', 'sample', 'INTEGER NOT NULL DEFAULT 0'],
  // How many unprocessed photos an upload keeps beside its PDF (a scan session). Earlier uploads keep none.
  ['source_files', 'raw_count', 'INTEGER NOT NULL DEFAULT 0'],
  // Told apart from an upload read by the pipeline, so one interrupted by a reload is read again and a restore is not. Every earlier upload was read.
  ['source_files', 'from_export', 'INTEGER NOT NULL DEFAULT 0'],
  ['source_files', 'grouping_confirmed', 'INTEGER NOT NULL DEFAULT 1'],
  // A visit's record a clinic sent with the file. Every earlier upload has none.
  ['source_files', 'clinic_record', 'TEXT'],
  // Who sent a clinic's file, and whose words a summary is. Every earlier upload is the owner's, every earlier summary a model's.
  ['source_files', 'sent_by', 'TEXT'],
  // The visit a clinic's app sent a file in, and the visit that replaced it ("Correcting a visit"): files from before are in none.
  // A file taken in whose taking Spine has not been told yet (the call failed), so the device tells it again at its next look: none before.
  ['kept_files', 'untold', 'TEXT'],
  // The visit a kept file came with, and its entry among the documents: files kept before have neither, and the device has their entries made (`makeMissingEntries`).
  ['kept_files', 'delivery_id', 'TEXT'],
  ['kept_files', 'source_file_id', 'TEXT'],
  ['source_files', 'delivery_id', 'TEXT'],
  ['source_files', 'replaced_by', 'TEXT'],
  ['documents', 'summary_by', 'TEXT'],
];

function addColumnsInPlace(db: Database): void {
  // Each table is looked at once; a table the database does not have (an accounts-only one has no records) is left to the schema.
  const seen = new Map<string, string[]>();
  const columns = (table: string): string[] => {
    if (!seen.has(table)) seen.set(table, columnsOf(db, table));
    return seen.get(table)!;
  };
  for (const [table, column, definition] of IN_PLACE) {
    const present = columns(table);
    if (present.length > 0 && !present.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }

  // A deposit named its patient's account, their grant and their identifier for the app; it names none of them now, so they go, with the index on the account.
  const deposits = columns('backbone_deposits');
  if (deposits.includes('grant_id')) {
    db.transaction(() => {
      db.exec('DROP INDEX IF EXISTS idx_backbone_deposits_user');
      for (const column of ['user_id', 'grant_id', 'sub']) db.exec(`ALTER TABLE backbone_deposits DROP COLUMN ${column}`);
    })();
  }

  // Patients' keys are no longer made on an app's server from a half Spine kept: the halves, the addresses an app asked for them from and their count go.
  if (columns('clinic_apps').includes('share_from')) db.exec('ALTER TABLE clinic_apps DROP COLUMN share_from');
  db.exec('DROP TABLE IF EXISTS backbone_key_shares');
  if (columns('app_usage').length > 0) db.exec("DELETE FROM app_usage WHERE metric = 'key_shares'");

  // A clinic app outlives the account that registered it: its `user_id` is emptied when that account is deleted, until the support job gives it to another.
  if ((db.prepare("SELECT \"notnull\" AS required FROM pragma_table_info('clinic_apps') WHERE name = 'user_id'").get() as { required: number } | undefined)?.required === 1) relaxAppOwner(db);

  // A clinic's people are its app's own, with no Spine account: from before, each account at a clinic becomes one of them.
  if (columns('backbone_members').includes('user_id')) moveClinicsToPeople(db);

  // No clinic opens every file to every member any more: one that had chosen it keeps the default, and makes its patients' care files from now on.
  if (columns('backbone_clinics').length > 0) db.exec("UPDATE backbone_clinics SET access = 'care_team_and_admins' WHERE access = 'everyone'");

  if (columns('backbone_records').length > 0) db.exec(fillRecordRoles);
  if (columns('app_grants').length > 0) db.exec(endStaffApprovals);
  if (columns('app_grants').includes('clinic_scopes')) db.exec('ALTER TABLE app_grants DROP COLUMN clinic_scopes');

  // The two that do more than add a column, each in a transaction of its own.
  const pages = columns('pages');
  if (pages.length > 0 && !pages.includes('hidden')) {
    db.transaction(() => {
      db.exec('ALTER TABLE pages ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0');
      db.exec('DROP VIEW IF EXISTS document_search_source');
      db.exec('DROP TRIGGER IF EXISTS pages_fts_update');
    })();
  }
  // The index of a page in its file, kept apart from its place in the upload so pages can be moved: the
  // parser, the sidecar and the stamp reader all count pages of the file. Every page was in file order until now.
  if (pages.length > 0 && !pages.includes('source_page')) {
    db.transaction(() => {
      db.exec('ALTER TABLE pages ADD COLUMN source_page INTEGER NOT NULL DEFAULT 0');
      db.exec('UPDATE pages SET source_page = page_number');
    })();
  }
}

/**
 * `clinic_apps.user_id` made optional in a database from before it was. SQLite cannot drop a NOT NULL in place, so the table is made again from its own
 * definition (the columns added in place since are in it, in their order) with that one constraint taken out, the rows copied, the old table dropped and
 * the new one renamed: the way sqlite.org's ALTER TABLE page gives for any other change. Foreign keys are off while it runs, as that page says they must be,
 * since the apps' grants, codes and clinics name the table; they are checked before the change is committed. The table's indexes go with it and the schema,
 * which runs next, makes them again.
 */
function relaxAppOwner(db: Database): void {
  db.pragma('foreign_keys = OFF');
  try {
    db.transaction(() => {
      // Read inside the transaction: a second process starting at the same time finds the table already made again, and leaves it.
      const made = (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'clinic_apps'").get() as { sql: string }).sql;
      const relaxed = made.replace(/\buser_id TEXT NOT NULL REFERENCES users\(id\)/, 'user_id TEXT REFERENCES users(id)');
      if (relaxed === made) {
        if (/\buser_id TEXT REFERENCES users\(id\)/.test(made)) return;
        throw new Error('clinic_apps.user_id is NOT NULL in a form this version does not know how to relax: the database was not changed');
      }
      db.exec(relaxed.replace(/^CREATE TABLE (?:IF NOT EXISTS )?"?clinic_apps"?/, 'CREATE TABLE clinic_apps_relaxed'));
      db.exec('INSERT INTO clinic_apps_relaxed SELECT * FROM clinic_apps');
      db.exec('DROP TABLE clinic_apps');
      db.exec('ALTER TABLE clinic_apps_relaxed RENAME TO clinic_apps');
      // Only the table and those that name it: a fault elsewhere in the database is not this change's to refuse.
      const naming = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND sql LIKE '%REFERENCES clinic_apps(%'").all() as Array<{ name: string }>).map(t => t.name);
      const broken = ['clinic_apps', ...naming].some(t => db.prepare(`PRAGMA foreign_key_check("${t}")`).all().length > 0);
      if (broken) throw new Error('making clinic_apps.user_id optional would break a foreign key: the database was not changed');
    })();
  } finally {
    db.pragma('foreign_keys = ON');
  }
}

/** `clinics-to-people.ts` on SQLite: both tables made again from their own definitions, as `relaxAppOwner` does and for the same reason, with who they name changed. */
function moveClinicsToPeople(db: Database): void {
  db.pragma('foreign_keys = OFF');
  try {
    db.transaction(() => {
      // Read inside the transaction: a second process starting at the same time finds them moved already.
      if (!columnsOf(db, 'backbone_members').includes('user_id')) return;
      db.exec(clinicPeopleSchema);
      db.exec(movePeopleSqlite.people);
      // The members first: their person is found through their clinic's app, and the clinics' own rows are still as they were.
      for (const [table, alias] of [['backbone_members', 'm'], ['backbone_clinics', 'c']] as const) {
        const made = (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) as { sql: string }).sql;
        const moved = made.replace(/\buser_id TEXT NOT NULL REFERENCES users\(id\)/, 'person_id TEXT NOT NULL REFERENCES clinic_people(id)').replace('UNIQUE (clinic_id, user_id)', 'UNIQUE (clinic_id, person_id)');
        if (/\buser_id\b/.test(moved.replace(/--.*$/gm, ''))) throw new Error(`${table} names its account in a form this version does not know how to move: the database was not changed`);
        const from = columnsOf(db, table);
        db.exec(moved.replace(new RegExp(`^CREATE TABLE (?:IF NOT EXISTS )?"?${table}"?`), `CREATE TABLE ${table}_moved`));
        db.exec(`INSERT INTO ${table}_moved (${from.map(c => (c === 'user_id' ? 'person_id' : c)).join(', ')}) SELECT ${from.map(c => movePeopleSqlite.values[table][c] ?? `${alias}.${c}`).join(', ')} FROM ${table} ${alias}`);
        db.exec(`DROP TABLE ${table}`);
        db.exec(`ALTER TABLE ${table}_moved RENAME TO ${table}`);
      }
      db.exec(movePeopleSqlite.after);
      const naming = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND sql LIKE '%REFERENCES backbone_%'").all() as Array<{ name: string }>).map(t => t.name);
      if (['backbone_members', 'backbone_clinics', ...naming].some(t => db.prepare(`PRAGMA foreign_key_check("${t}")`).all().length > 0)) throw new Error('moving the clinics to their people would break a foreign key: the database was not changed');
    })();
  } finally {
    db.pragma('foreign_keys = ON');
  }
}

/**
 * `CREATE TABLE IF NOT EXISTS` cannot add a column to a table that already
 * exists, so a database made by an earlier version would fail partway through the
 * schema with "no such column" — an error that points nowhere useful. Refuse up
 * front, and say what is in it, because the way out is to delete it and that is
 * only safe if it is empty (SECURITY.md M-10).
 *
 * Four earlier shapes are recognised: before multi-user (uploads have no
 * `user_id`), before email verification (users have no `email_verified_at`),
 * before document titles (documents have no `title`), and before structured
 * extraction (fields have no `group_no`, doctors no `license_code`, the search index no `body`, or doctor links no `source`).
 */
function refuseOutdatedDatabase(db: Database, location: string): void {
  const uploads = columnsOf(db, 'source_files');
  const users = columnsOf(db, 'users');
  const documentColumns = columnsOf(db, 'documents');
  const fieldColumns = columnsOf(db, 'extracted_fields');
  const doctorColumns = columnsOf(db, 'doctors');
  const searchColumns = columnsOf(db, 'documents_fts');
  const linkColumns = columnsOf(db, 'document_doctors');

  const beforeMultiUser = uploads.length > 0 && !uploads.includes('user_id');
  const beforeVerification = users.length > 0 && !users.includes('email_verified_at');
  const beforeTitles = documentColumns.length > 0 && !documentColumns.includes('title');
  const beforeStructure =
    (fieldColumns.length > 0 && !fieldColumns.includes('group_no')) ||
    (doctorColumns.length > 0 && !doctorColumns.includes('license_code')) ||
    (searchColumns.length > 0 && !searchColumns.includes('body')) ||
    (linkColumns.length > 0 && !linkColumns.includes('source'));
  if (!beforeMultiUser && !beforeVerification && !beforeTitles && !beforeStructure) return;

  // A table the database does not have holds nothing: an accounts-only database has no uploads and no documents.
  const count = (table: string, columns: string[]): number =>
    columns.length === 0 ? 0 : countOf(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`));
  const uploadsHeld = count('source_files', uploads);
  const documents = count('documents', documentColumns);
  const held = `${uploadsHeld} uploads and ${documents} documents`;

  throw new Error(
    `${location} was made by an earlier version of Spine and cannot be upgraded in place ` +
      `(it holds ${held}).\n` +
      (uploadsHeld === 0 && documents === 0
        ? 'It is empty, so it is safe to delete: remove the spine.db, spine.db-wal and spine.db-shm files and restart.'
        : 'It holds records. Do NOT delete it until they are exported or no longer needed — ' +
          'upgrading a populated database needs a migration runner, which does not exist yet.'),
  );
}
