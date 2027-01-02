/**
 * The people of clinic apps and how they sign in, one text for both engines: first among the backbone's tables, since a clinic's owner and members are of them, and run alone before a
 * database from when they were Spine accounts is moved (`store/clinics-to-people.ts`).
 */
export const clinicPeopleSchema = `
-- A person of an app's clinics, who signs in inside the app and has no Spine account (docs/clinic-backbone.md): one app's alone, by an address proved with a mailed code.
CREATE TABLE IF NOT EXISTS clinic_people (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL,
  email TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  language TEXT,
  secret_version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  UNIQUE (app_id, email)
);

-- How they sign in: passkeys, and one password at most. Each seals the person's secret, made on their device, under a key Spine never has.
CREATE TABLE IF NOT EXISTS clinic_ways (
  id TEXT PRIMARY KEY,
  person_id TEXT NOT NULL REFERENCES clinic_people(id),
  kind TEXT NOT NULL,
  secret_version INTEGER NOT NULL,
  wrapped TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  public_key TEXT,
  counter BIGINT NOT NULL DEFAULT 0,
  transports TEXT,
  auth_hash TEXT,
  kdf_salt TEXT,
  kdf_params TEXT,
  created_at TEXT NOT NULL,
  last_used_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_clinic_ways_person ON clinic_ways(person_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_clinic_ways_password ON clinic_ways(person_id, secret_version) WHERE kind = 'password';

-- A session of theirs in the app, by the hash of its token, for twelve hours: bound to the key their page made (DPoP), and to the secret they had, so starting again ends it.
CREATE TABLE IF NOT EXISTS clinic_sessions (
  token_hash TEXT PRIMARY KEY,
  person_id TEXT NOT NULL REFERENCES clinic_people(id),
  secret_version INTEGER NOT NULL,
  jkt TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_clinic_sessions_person ON clinic_sessions(person_id);

-- The six-digit codes mailed to them, as keyed hashes, each for one purpose, with the tries made at it.
CREATE TABLE IF NOT EXISTS clinic_codes (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL,
  email TEXT NOT NULL,
  purpose TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  tries INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
`;

/**
 * The clinic backbone's tables (docs/clinic-backbone.md, SECURITY.md **M-62**), one text for both engines: a clinic's own records kept for its app,
 * sealed by the app with the clinic's key, which Spine never holds. Each schema file puts it at its end.
 */
export const backboneSchema = `${clinicPeopleSchema}
-- A clinic using the backbone: its name, the app it was made through, and the public half of the key pair its printed recovery key makes. Sizes are
-- BIGINT: a clinic passes 2 GB.
CREATE TABLE IF NOT EXISTS backbone_clinics (
  id TEXT PRIMARY KEY,
  -- Its owner, one of the app's people.
  person_id TEXT NOT NULL REFERENCES clinic_people(id),
  app_id TEXT NOT NULL,
  name TEXT NOT NULL,
  key_version INTEGER NOT NULL DEFAULT 1,
  recovery_key TEXT NOT NULL,
  access TEXT NOT NULL DEFAULT 'care_team_and_admins',
  bytes BIGINT NOT NULL DEFAULT 0,
  -- Bytes of large records on their way: room kept for them, in this row so that a reservation is one statement on both engines.
  pending BIGINT NOT NULL DEFAULT 0,
  -- The drop box patients send files to for the clinic's review (docs/clinic-backbone.md, "Deposits from patients"): the version of its key pair now
  -- in use (0: none yet), whether it waits for a new version after a reviewer left, who may review, and the size above which accepting needs a
  -- confirmation.
  dropbox_version INTEGER NOT NULL DEFAULT 0,
  dropbox_stale INTEGER NOT NULL DEFAULT 0,
  deposit_roles TEXT NOT NULL DEFAULT 'owner,admin,doctor',
  deposit_confirm_mb INTEGER NOT NULL DEFAULT 100,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  -- Which printed recovery key the clinic has now, from 1, and who made it ('' for one made before it was kept): a new one replaces the
  -- clinic's key sealed to the old, and each care file's as it is sealed again (docs/clinic-backbone.md, "Replacing the recovery key").
  recovery_set INTEGER NOT NULL DEFAULT 1,
  recovery_by TEXT NOT NULL DEFAULT '',
  -- The clinic's check code under a key only the printed recovery key makes: what the owner's device checks version 1 of the clinic's key with (docs/clinic-backbone.md,
  -- "Which versions a device believes"). Null for a clinic made before there were any.
  recovery_mark TEXT
);
CREATE INDEX IF NOT EXISTS idx_backbone_clinics_person ON backbone_clinics(person_id);
CREATE INDEX IF NOT EXISTS idx_backbone_clinics_app ON backbone_clinics(app_id);

-- The bytes read of a clinic's records each day, for what its month costs (docs/billing.md, "Clinics"): by the day, since a month of billing begins on any.
CREATE TABLE IF NOT EXISTS clinic_reads (
  clinic_id TEXT NOT NULL REFERENCES backbone_clinics(id),
  day TEXT NOT NULL,
  bytes BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (clinic_id, day)
);

-- A person of the clinic: who they are, their role, and the public half of the key pair their device made for this clinic. 'suspended': they began again with a new secret, and open
-- nothing until the clinic lets them back in.
CREATE TABLE IF NOT EXISTS backbone_members (
  id TEXT PRIMARY KEY,
  clinic_id TEXT NOT NULL REFERENCES backbone_clinics(id),
  person_id TEXT NOT NULL REFERENCES clinic_people(id),
  role TEXT NOT NULL,
  public_key TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL,
  removed_at TEXT,
  -- The label their key for this clinic is made from, with the person's own secret: random, and nothing without that secret. Null only for someone who has yet to come back since a clinic's people had Spine accounts.
  key_slot TEXT,
  -- The clinic's check code under a key made from the member's own private key: what their devices check version 1 of the clinic's key with. Spine keeps it and can make no other.
  start_mark TEXT,
  UNIQUE (clinic_id, person_id)
);
CREATE INDEX IF NOT EXISTS idx_backbone_members_person ON backbone_members(person_id);

-- The clinic's key of each version, sealed to each member's public key: what a member's device opens to read and write.
CREATE TABLE IF NOT EXISTS backbone_keys (
  clinic_id TEXT NOT NULL REFERENCES backbone_clinics(id),
  version INTEGER NOT NULL,
  member_id TEXT NOT NULL REFERENCES backbone_members(id),
  wrapped TEXT NOT NULL,
  PRIMARY KEY (clinic_id, version, member_id)
);

-- Each version of the clinic's key sealed to the recovery key's public half: written once for each version, and replaced only when the owner makes a new
-- recovery key (all of them at once), so nobody else (an admin included) can take the owner's way back from them.
CREATE TABLE IF NOT EXISTS backbone_recovery (
  clinic_id TEXT NOT NULL REFERENCES backbone_clinics(id),
  version INTEGER NOT NULL,
  wrapped TEXT NOT NULL,
  PRIMARY KEY (clinic_id, version)
);

-- What ties a version of the clinic's key (file_id '') or of a care file's to an earlier one: which one it follows, and a proof made with that one's key over the new
-- key, which Spine cannot make or check, so a device believes no version Spine made up. Version 1 follows none. 'passed': the latest version
-- does not build on it (its proof did not hold), so nobody is asked for it.
CREATE TABLE IF NOT EXISTS backbone_key_links (
  clinic_id TEXT NOT NULL REFERENCES backbone_clinics(id),
  file_id TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL,
  follows INTEGER NOT NULL,
  proof TEXT NOT NULL,
  passed INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (clinic_id, file_id, version)
);

-- An invitation to join a clinic, by the hash of its code, for a week; with a member, one that lets that suspended member back in and nobody else.
CREATE TABLE IF NOT EXISTS backbone_invites (
  code_hash TEXT PRIMARY KEY,
  clinic_id TEXT NOT NULL REFERENCES backbone_clinics(id),
  role TEXT NOT NULL,
  member_id TEXT,
  created_by TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- A session for sending files to one clinic's drop box, by the hash of its token, for two hours: opened by the clinic's app's server, proving itself
-- with its own key, for a patient it signed in its own way. It names no account and no patient: Spine does not learn who sends.
CREATE TABLE IF NOT EXISTS backbone_deposit_sessions (
  token_hash TEXT PRIMARY KEY,
  app_id TEXT NOT NULL,
  clinic_id TEXT NOT NULL REFERENCES backbone_clinics(id),
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_backbone_deposit_sessions_clinic ON backbone_deposit_sessions(clinic_id);

-- A file of the clinic: shared (sealed with the clinic's key, which every member holds) or a patient's care file (sealed with a key of its own, in
-- versions, sealed to whoever opens it). A care file is stale when someone who held its key left it, until a new version is made. state_id is the
-- record that is the file's current state, if the app keeps one.
CREATE TABLE IF NOT EXISTS backbone_files (
  clinic_id TEXT NOT NULL REFERENCES backbone_clinics(id),
  file_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  key_version INTEGER NOT NULL DEFAULT 0,
  stale INTEGER NOT NULL DEFAULT 0,
  state_id TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (clinic_id, file_id)
);

-- Who is on a care file's care team: they open and write it.
CREATE TABLE IF NOT EXISTS backbone_care (
  clinic_id TEXT NOT NULL REFERENCES backbone_clinics(id),
  file_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  added_by TEXT NOT NULL,
  added_at TEXT NOT NULL,
  PRIMARY KEY (clinic_id, file_id, member_id)
);
CREATE INDEX IF NOT EXISTS idx_backbone_care_member ON backbone_care(member_id);

-- A care file's key of each version, sealed to a member who opens it, or to a recovery key's public half (holder 'recovery' for the clinic's first, 'recovery:<n>'
-- for its nth): replaced only by the owner, once a new recovery key was made, and the earlier recovery key's copies then go (a member adds, and replaces nothing).
CREATE TABLE IF NOT EXISTS backbone_file_keys (
  clinic_id TEXT NOT NULL REFERENCES backbone_clinics(id),
  file_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  holder TEXT NOT NULL,
  wrapped TEXT NOT NULL,
  PRIMARY KEY (clinic_id, file_id, version, holder)
);
CREATE INDEX IF NOT EXISTS idx_backbone_file_keys_holder ON backbone_file_keys(holder);

-- A member's ask to open a care file they are not on, and its answer: given until a time, or declined.
CREATE TABLE IF NOT EXISTS backbone_asks (
  id TEXT PRIMARY KEY,
  clinic_id TEXT NOT NULL REFERENCES backbone_clinics(id),
  file_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'waiting',
  decided_by TEXT,
  until TEXT,
  created_at TEXT NOT NULL,
  decided_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_backbone_asks_file ON backbone_asks(clinic_id, file_id, member_id);

-- A record of a clinic's file (the clinic's own id for a patient's file, which Spine does not read), sealed by the app; its bytes are in the object
-- store. Records are never changed: a new version is a new record. A state (state 1) is a record the app replaces as a whole: the file's
-- state_id names the current one, and the ones it replaced stay as its history. A version of a patient's copy (state 2) names its copy (copy_id):
-- it is sealed to the patient, not under the file's key (key_version 0), and is in neither the file's records nor its states.
CREATE TABLE IF NOT EXISTS backbone_records (
  id TEXT PRIMARY KEY,
  clinic_id TEXT NOT NULL REFERENCES backbone_clinics(id),
  file_id TEXT NOT NULL,
  key_version INTEGER NOT NULL,
  size BIGINT NOT NULL,
  state INTEGER NOT NULL DEFAULT 0,
  copy_id TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  created_by_role TEXT
);
CREATE INDEX IF NOT EXISTS idx_backbone_records_file ON backbone_records(clinic_id, file_id, created_at);

-- A large record on its way (docs/clinic-backbone.md, "Large records"): the record's id and size were fixed when it started, and it becomes a record only
-- when every byte is there. A bucket's session address is kept to ask how far it got and to end it; on a disk, the hash of the token its pieces carry.
-- One not finished by expires_at goes (the hourly jobs), and nothing of it counts as stored.
CREATE TABLE IF NOT EXISTS backbone_uploads (
  id TEXT PRIMARY KEY,
  clinic_id TEXT NOT NULL REFERENCES backbone_clinics(id),
  file_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  record_id TEXT NOT NULL,
  key_version INTEGER NOT NULL,
  size BIGINT NOT NULL,
  session TEXT,
  token_hash TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_backbone_uploads_clinic ON backbone_uploads(clinic_id);
CREATE INDEX IF NOT EXISTS idx_backbone_uploads_expires ON backbone_uploads(expires_at);

-- Who opened or wrote what, and when, written by the server from the requests: the clinic reads it, Spine keeps it with the clinic.
CREATE TABLE IF NOT EXISTS backbone_log (
  id TEXT PRIMARY KEY,
  clinic_id TEXT NOT NULL REFERENCES backbone_clinics(id),
  member_id TEXT NOT NULL,
  action TEXT NOT NULL,
  target_id TEXT,
  file_id TEXT,
  record_id TEXT,
  at TEXT NOT NULL,
  role_before TEXT,
  role_after TEXT
);
CREATE INDEX IF NOT EXISTS idx_backbone_log_clinic ON backbone_log(clinic_id, at);

-- The public half of each version of a clinic's drop-box key pair: a patient's device seals the header of a deposit to the latest. certificate is the
-- app's signature over it (core/src/dropbox-certificate.ts), which a patient's device checks with the app's key it pinned; none for a version made before.
CREATE TABLE IF NOT EXISTS backbone_dropbox (
  clinic_id TEXT NOT NULL REFERENCES backbone_clinics(id),
  version INTEGER NOT NULL,
  public_key TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  certificate TEXT,
  PRIMARY KEY (clinic_id, version)
);

-- The private half of each version, sealed to each member who may review deposits: what a reviewer's device opens to read a deposit's header.
CREATE TABLE IF NOT EXISTS backbone_dropbox_keys (
  clinic_id TEXT NOT NULL REFERENCES backbone_clinics(id),
  version INTEGER NOT NULL,
  member_id TEXT NOT NULL REFERENCES backbone_members(id),
  wrapped TEXT NOT NULL,
  PRIMARY KEY (clinic_id, version, member_id)
);
CREATE INDEX IF NOT EXISTS idx_backbone_dropbox_keys_member ON backbone_dropbox_keys(member_id);

-- A file a patient sent to a clinic, waiting for a person of the clinic to accept or reject it (docs/clinic-backbone.md, "Deposits from patients"). The
-- bytes are in the object store, sealed by the patient's device under a key of the file's own; header (its name, type, size and that key) is sealed to
-- the clinic's drop-box key, so Spine reads none of it. States: uploading (its bytes are on their way, until expires_at), pending (waiting for review,
-- until expires_at), accepted (a care file's record names it), rejected and expired (the bytes are gone). It names no account and no patient:
-- opened_by is the hash of the drop-box session it was started in (backbone_deposit_sessions), which bounds what one session has open and waiting;
-- secret_hash the hash of the deposit's own secret, told once to the browser that started it, which every later call of the patient's side carries.
CREATE TABLE IF NOT EXISTS backbone_deposits (
  id TEXT PRIMARY KEY,
  clinic_id TEXT NOT NULL REFERENCES backbone_clinics(id),
  opened_by TEXT,
  size BIGINT NOT NULL,
  state TEXT NOT NULL DEFAULT 'uploading',
  dropbox_version INTEGER NOT NULL,
  header TEXT NOT NULL,
  session TEXT,
  token_hash TEXT,
  file_id TEXT,
  record_id TEXT,
  decided_by TEXT,
  decided_at TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  secret_hash TEXT
);
CREATE INDEX IF NOT EXISTS idx_backbone_deposits_clinic ON backbone_deposits(clinic_id, state, created_at);
CREATE INDEX IF NOT EXISTS idx_backbone_deposits_expires ON backbone_deposits(expires_at);

-- A file the owner or an admin deleted (docs/clinic-backbone.md, "Deleting a file"): its id is not made again, so a write sent late, from a page
-- that still had it open, is refused instead of making a shared file under a care file's id. Only the ids and when; nothing of what it held.
CREATE TABLE IF NOT EXISTS backbone_deleted_files (
  clinic_id TEXT NOT NULL REFERENCES backbone_clinics(id),
  file_id TEXT NOT NULL,
  deleted_at TEXT NOT NULL,
  PRIMARY KEY (clinic_id, file_id)
);

-- A patient's copy of what a care file holds (docs/clinic-backbone.md, "A patient's copy"): written by those who write the care file, sealed on their
-- device to the patient's own public key, and read by its id alone, with no session, by the patient's browser. Its id is the only thing that names it:
-- Spine keeps no patient, no key and no account for it. version_id is the record that is its current version; every version is a record (state 2).
CREATE TABLE IF NOT EXISTS backbone_copies (
  id TEXT PRIMARY KEY,
  clinic_id TEXT NOT NULL REFERENCES backbone_clinics(id),
  file_id TEXT NOT NULL,
  version_id TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  -- Counted up at each change of the records shared with it, so a page that read an earlier list replaces nothing.
  items_version INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_backbone_copies_file ON backbone_copies(clinic_id, file_id);

-- The records of the care file a copy's reader may read besides it: a visit's documents and X-rays, each sealed once under a key of its own, which the copy carries. The bytes stay the
-- file's own record; this only says that the copy's id reads them.
CREATE TABLE IF NOT EXISTS backbone_copy_items (
  copy_id TEXT NOT NULL,
  record_id TEXT NOT NULL,
  clinic_id TEXT NOT NULL REFERENCES backbone_clinics(id),
  file_id TEXT NOT NULL,
  shared_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (copy_id, record_id)
);
CREATE INDEX IF NOT EXISTS idx_backbone_copy_items_file ON backbone_copy_items(clinic_id, file_id);

-- A patient of a clinic app who opens their copies with a passkey or a password and has no Spine account: a random id the app keeps beside its patient, and which secret they have now. Not
-- who they are, which clinic's or which copy's: Spine is told none of it.
CREATE TABLE IF NOT EXISTS clinic_patients (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  created_at TEXT NOT NULL
);

-- How they open it: passkeys, and one password at most, each sealing the patient's secret under a key Spine never has. 'id' is a passkey's credential id, or random for a password.
CREATE TABLE IF NOT EXISTS clinic_patient_ways (
  patient_id TEXT NOT NULL REFERENCES clinic_patients(id),
  id TEXT NOT NULL,
  version INTEGER NOT NULL,
  kind TEXT NOT NULL,
  wrapped TEXT NOT NULL,
  transports TEXT,
  auth_hash TEXT,
  kdf_salt TEXT,
  kdf_params TEXT,
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  PRIMARY KEY (patient_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_clinic_patient_password ON clinic_patient_ways(patient_id, version) WHERE kind = 'password';
`;

/**
 * The role each record's writer held, for the records kept before roles were (docs/clinic-backbone.md, step 4), run at every start and changing only
 * those. No role changed in place before roles were logged, so a writer's role then is their role now, unless the log has a change of theirs with no
 * role in it: a role changed, the clinic passed to them, or a return after a removal, which takes the invitation's role. Those, and a writer whose
 * membership went with their account, are left without one.
 */
export const fillRecordRoles = `UPDATE backbone_records SET created_by_role = (SELECT m.role FROM backbone_members m WHERE m.id = backbone_records.created_by AND m.clinic_id = backbone_records.clinic_id)
WHERE created_by_role IS NULL
  AND EXISTS (SELECT 1 FROM backbone_members m WHERE m.id = backbone_records.created_by AND m.clinic_id = backbone_records.clinic_id)
  AND NOT EXISTS (SELECT 1 FROM backbone_log l WHERE l.clinic_id = backbone_records.clinic_id AND l.target_id = backbone_records.created_by
    AND l.action IN ('role_changed', 'owner_changed') AND l.role_after IS NULL)
  AND NOT EXISTS (SELECT 1 FROM backbone_log j JOIN backbone_log r ON r.clinic_id = j.clinic_id AND r.target_id = j.member_id AND r.action = 'removed' AND r.at <= j.at
    WHERE j.clinic_id = backbone_records.clinic_id AND j.member_id = backbone_records.created_by AND j.action = 'joined' AND j.role_after IS NULL)`;
