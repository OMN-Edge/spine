import { backboneSchema } from './backbone-schema.js';

/**
 * The tables of doctors on Spine (docs/doctors.md, SECURITY.md **M-60**), one text for both engines: every column is text or an integer, so
 * SQLite and Postgres read the same rows. Each schema file puts it at its end.
 */
/**
 * A clinic sign-in's approval kept before the two parts of a grant were apart, moved to its own part: it held no patient's scope and no inbox. Run at each start; once moved,
 * nothing is left to move, since `clinic` is never written to the patient's part.
 */
export const moveClinicScopes = `UPDATE app_grants SET clinic_scopes = scopes, scopes = '[]', approved_version = NULL WHERE scopes LIKE '%"clinic"%' AND inbox_id IS NULL`;

export const practiceSchema = `
-- A doctor's practice, beside their own records in the same account: the public profile a patient reads before connecting (meant to be
-- read by anyone with its address), the register entry the doctor gave and what the dentists' register said of it, and a person's review.
CREATE TABLE IF NOT EXISTS practices (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  slug TEXT NOT NULL UNIQUE,
  state TEXT NOT NULL DEFAULT 'draft',
  title TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT '',
  practises TEXT NOT NULL DEFAULT '',
  about TEXT NOT NULL DEFAULT '',
  languages TEXT NOT NULL DEFAULT '[]',
  hours TEXT NOT NULL DEFAULT '',
  places TEXT NOT NULL DEFAULT '[]',
  photo TEXT,
  register_body TEXT,
  register_number TEXT,
  register_link TEXT,
  register_found TEXT,
  register_at TEXT,
  review_note TEXT,
  reviewed_by TEXT,
  reviewed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_practices_state ON practices(state);

-- The college certificate a doctor gave for the register step: a photo or PDF in the object store under object_key, kept with the account and
-- not end-to-end encrypted, so a person with the support job opens it. One for each account; a new one replaces it.
CREATE TABLE IF NOT EXISTS practice_certificates (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  object_key TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size INTEGER NOT NULL,
  fingerprint TEXT NOT NULL,
  uploaded_at TEXT NOT NULL
);

-- What is kept of each register entry an account gave, so the same number or the same certificate seen again is flagged: the register, the
-- number, the name given and the certificate's fingerprint. It outlives the account (user_id is emptied when the account is deleted) with no end
-- date. A practice declined as a fraud keeps more (the account's email, the profile as written, the certificate itself under certificate_key)
-- until a person deletes it at the request of the doctor whose name was used; fraud_of names the account it came from, kept after user_id is emptied,
-- so the account's rows are kept and deleted together. No foreign key: the row is meant to outlive the account.
-- fingerprint is '' when no certificate was given, so the UNIQUE holds on both engines (a NULL never conflicts).
CREATE TABLE IF NOT EXISTS practice_trail (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  register_body TEXT NOT NULL,
  register_number TEXT NOT NULL,
  name TEXT NOT NULL,
  fingerprint TEXT NOT NULL DEFAULT '',
  fraud INTEGER NOT NULL DEFAULT 0,
  fraud_of TEXT,
  fraud_note TEXT,
  email TEXT,
  profile TEXT,
  certificate_key TEXT,
  certificate_type TEXT,
  account_gone INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (user_id, register_body, register_number, fingerprint)
);
CREATE INDEX IF NOT EXISTS idx_practice_trail_number ON practice_trail(register_body, register_number);
CREATE INDEX IF NOT EXISTS idx_practice_trail_print ON practice_trail(fingerprint);
CREATE INDEX IF NOT EXISTS idx_practice_trail_user ON practice_trail(user_id);
CREATE INDEX IF NOT EXISTS idx_practice_trail_fraud ON practice_trail(fraud_of);

-- A patient (user_id) connected with a practice. Who is connected with whom, and when they last wrote, is what the server sees of it.
CREATE TABLE IF NOT EXISTS practice_links (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  practice_user_id TEXT NOT NULL REFERENCES users(id),
  state TEXT NOT NULL DEFAULT 'open',
  via TEXT NOT NULL,
  patient_pin TEXT,
  doctor_pin TEXT,
  created_at TEXT NOT NULL,
  ended_at TEXT,
  ended_by TEXT,
  last_at TEXT,
  last_from TEXT,
  patient_seen_at TEXT,
  doctor_seen_at TEXT,
  UNIQUE (user_id, practice_user_id)
);
CREATE INDEX IF NOT EXISTS idx_practice_links_practice ON practice_links(practice_user_id);

-- A doctor who read a patient's link asks to connect: one ask for each link, its note in the doctor's words.
CREATE TABLE IF NOT EXISTS practice_asks (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  practice_user_id TEXT NOT NULL REFERENCES users(id),
  share_id TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL DEFAULT 'waiting',
  created_at TEXT NOT NULL,
  answered_at TEXT,
  UNIQUE (practice_user_id, share_id)
);
CREATE INDEX IF NOT EXISTS idx_practice_asks_user ON practice_asks(user_id, state);

-- A share addressed to a doctor: the share's key sealed to the doctor's public key on the patient's device. Goes with the share.
CREATE TABLE IF NOT EXISTS practice_grants (
  share_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  practice_user_id TEXT NOT NULL REFERENCES users(id),
  wrapped_key TEXT NOT NULL,
  ends_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_practice_grants_practice ON practice_grants(practice_user_id);

-- A conversation's sealed messages; user_id is the side that wrote it. The server sees their sizes and times.
CREATE TABLE IF NOT EXISTS practice_messages (
  link_id TEXT NOT NULL REFERENCES practice_links(id),
  seq INTEGER NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id),
  body TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (link_id, seq)
);

-- A clinic's software a patient connected at the desk (docs/integrations.md): an inbox only it can write to, by a token whose hash is kept here,
-- sealed to a key pair the patient's device made (its private half sealed under the account key). The clinic's signing key, once pinned, is
-- sealed under the account key too.
CREATE TABLE IF NOT EXISTS clinic_inboxes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  label TEXT NOT NULL DEFAULT '',
  profile_id TEXT NOT NULL,
  public_key TEXT NOT NULL,
  sealed_private_key TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  clinic_pin TEXT,
  app_id TEXT,
  state TEXT NOT NULL DEFAULT 'open',
  created_at TEXT NOT NULL,
  ended_at TEXT,
  last_at TEXT,
  history_until TEXT
);
CREATE INDEX IF NOT EXISTS idx_clinic_inboxes_user ON clinic_inboxes(user_id);

-- What a clinic sent, sealed to the inbox's key, until the patient's device takes it in.
CREATE TABLE IF NOT EXISTS clinic_deliveries (
  id TEXT PRIMARY KEY,
  inbox_id TEXT NOT NULL REFERENCES clinic_inboxes(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  size INTEGER NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_clinic_deliveries_inbox ON clinic_deliveries(inbox_id);

-- A large file a clinic sent with a visit, sealed in chunks the server cannot open, kept in the object store (inbox-studies/<inbox>/<id>) until the
-- patient's device has taken it in or the patient declined it: only its size is known here. A disk's pieces carry the token whose hash is kept, a bucket's
-- upload its session address. state is 'sending' until every byte is in and 'ready' once the clinic finished it; one not finished by expires_at, or one the
-- patient has not taken by then, goes (the hourly jobs).
CREATE TABLE IF NOT EXISTS inbox_studies (
  id TEXT PRIMARY KEY,
  inbox_id TEXT NOT NULL REFERENCES clinic_inboxes(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  size BIGINT NOT NULL,
  session TEXT,
  token_hash TEXT,
  state TEXT NOT NULL DEFAULT 'sending',
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_inbox_studies_inbox ON inbox_studies(inbox_id);
CREATE INDEX IF NOT EXISTS idx_inbox_studies_user ON inbox_studies(user_id);
CREATE INDEX IF NOT EXISTS idx_inbox_studies_expires ON inbox_studies(expires_at);

-- What the patient's device answered a clinic (a link for the visit, or no), boxed to the clinic's key, until the clinic takes it.
CREATE TABLE IF NOT EXISTS clinic_replies (
  id TEXT PRIMARY KEY,
  inbox_id TEXT NOT NULL REFERENCES clinic_inboxes(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_clinic_replies_inbox ON clinic_replies(inbox_id);

-- A clinic's app registered with Spine (docs/integrations.md): its name, the addresses it may send a person back to, its signing and box keys, and
-- a person's review (support). user_id is the account that registered it, or the one the support job gave it to; empty while it waits for a new developer,
-- its developer's account having been deleted: it keeps working for its clinics and patients, and nobody can change it until it is given to another.
-- Its id is the client_id of "Sign in with Spine".
CREATE TABLE IF NOT EXISTS clinic_apps (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users(id),
  name TEXT NOT NULL,
  contact TEXT NOT NULL DEFAULT '',
  redirect_uris TEXT NOT NULL DEFAULT '[]',
  sign_key TEXT NOT NULL,
  box_key TEXT NOT NULL,
  secret_hash TEXT,
  -- When its keys were last replaced (the support job asks why before opening it again), and the key file sealed under its owner's account key,
  -- if they chose to keep a copy here: Spine cannot open it.
  keys_changed_at TEXT,
  sealed_keys TEXT,
  -- Counted up each time what a person approves changes (its name, contact, return addresses or keys): an approval of an earlier one needs the window again (M-61).
  version INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'review',
  review_note TEXT,
  reviewed_by TEXT,
  reviewed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_clinic_apps_user ON clinic_apps(user_id);
CREATE INDEX IF NOT EXISTS idx_clinic_apps_state ON clinic_apps(state);

-- What a person allowed an app (user_id allowed app_id): the scopes ticked, whose records it sends to and the inbox made for it. One for each app.
CREATE TABLE IF NOT EXISTS app_grants (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  app_id TEXT NOT NULL REFERENCES clinic_apps(id),
  scopes TEXT NOT NULL DEFAULT '[]',
  profile_id TEXT,
  inbox_id TEXT,
  state TEXT NOT NULL DEFAULT 'open',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  ended_at TEXT,
  -- The app's version the person last approved in the window: one of an earlier version does not stand for the app as it is now. Null: before this was kept.
  approved_version INTEGER,
  -- Which of this person's keys for the app's copies of their chart is current (docs/clinic-backbone.md, step 10): their device makes it from their
  -- account key and this number, and approving the app again after ending it counts it up, so a key that leaked opens nothing sealed after.
  copy_key_version INTEGER NOT NULL DEFAULT 1,
  -- The app's signing key as the person's device pinned it at the approval, sealed under their account key: Spine keeps it and cannot change it (SECURITY.md M-62).
  app_pin TEXT,
  -- What the person allowed as someone of a clinic (scope clinic), apart from what they allowed as a patient (scopes, profile_id, inbox_id and approved_version):
  -- an approval of one replaces nothing of the other. Ending the app ends both.
  clinic_scopes TEXT NOT NULL DEFAULT '[]',
  UNIQUE (user_id, app_id)
);
CREATE INDEX IF NOT EXISTS idx_app_grants_app ON app_grants(app_id);

-- A sign-in's one-time code, by its hash, until the app exchanges it (a minute or two): the address it was given for, the PKCE challenge, the scopes, and
-- what the person's device sealed to the app's box key (never readable here).
CREATE TABLE IF NOT EXISTS oauth_codes (
  code_hash TEXT PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES clinic_apps(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  redirect_uri TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  nonce TEXT,
  scopes TEXT NOT NULL,
  sealed TEXT,
  -- The key for the app's copies of the person's chart, sealed by their device to a key the app's page made for this sign-in: only that page opens it.
  page_sealed TEXT,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_oauth_codes_user ON oauth_codes(user_id);

-- What each app used, month by month (\`YYYY-MM\`), for billing it later (docs/integrations.md, "What an app uses"): counts and bytes, never a person.
CREATE TABLE IF NOT EXISTS app_usage (
  app_id TEXT NOT NULL REFERENCES clinic_apps(id),
  month TEXT NOT NULL,
  metric TEXT NOT NULL,
  amount BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (app_id, month, metric)
);

-- The grants (a random id for one person and one app) that signed in to an app this month, only so each person counts once in \`people\`: a past
-- month's rows go within the hour after it ends (server/src/jobs.ts) or when the next is counted, and a person's go with their account.
CREATE TABLE IF NOT EXISTS app_usage_people (
  app_id TEXT NOT NULL REFERENCES clinic_apps(id),
  month TEXT NOT NULL,
  grant_id TEXT NOT NULL,
  PRIMARY KEY (app_id, month, grant_id)
);

-- What an app did with a person and what the person did about it (docs/integrations.md, "What happened"): the kind and the time, never what was sent.
-- The person reads theirs under Account; the app reads the kinds that are its business (a visit taken in, an inbox or the whole of it ended) by the
-- person's identifier for that app (\`sub\`, the same as in its ID token). An account's deletion removes its rows and keeps an "ended" one for each
-- app it allowed, without the account, for thirty days, so the app learns of it; every row goes after a year.
CREATE TABLE IF NOT EXISTS app_events (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users(id),
  app_id TEXT NOT NULL REFERENCES clinic_apps(id),
  grant_id TEXT NOT NULL,
  sub TEXT NOT NULL,
  inbox_id TEXT,
  kind TEXT NOT NULL,
  ref TEXT,
  at TEXT NOT NULL,
  detail TEXT
);
CREATE INDEX IF NOT EXISTS idx_app_events_app ON app_events(app_id, at);
CREATE INDEX IF NOT EXISTS idx_app_events_grant ON app_events(grant_id, at);

-- How an app stands with paying for its clinics (docs/billing.md, "Clinics"): the end of its free months, its subscription as the billing service last said
-- it, since when a month waits for a higher limit to be agreed to, and since when something is owed. \`payer\` is counted up when whoever pays leaves, since
-- the service takes no customer back; \`mailed\` holds the mails sent, by their kind, so each goes once. Never a card, a name or an address.
CREATE TABLE IF NOT EXISTS app_billing (
  app_id TEXT PRIMARY KEY REFERENCES clinic_apps(id),
  free_until TEXT NOT NULL,
  payer INTEGER NOT NULL DEFAULT 1,
  status TEXT,
  current_period_end TEXT,
  cancel_scheduled INTEGER NOT NULL DEFAULT 0,
  told_at TEXT,
  subscribed INTEGER NOT NULL DEFAULT 0,
  over_since TEXT,
  unpaid_since TEXT,
  month_unpaid INTEGER NOT NULL DEFAULT 0,
  mailed TEXT NOT NULL DEFAULT '{}'
);
${backboneSchema}`;

/**
 * The apps account `$1` registered that never served anyone: no row of any table that names an app says it was used (`practice-store.test.ts` holds
 * this list to the schema's tables with an `app_id`). Asked before the account's own rows go, so its own tries of its app count as use.
 */
export const UNSERVED_APPS = `SELECT a.id FROM clinic_apps a WHERE a.user_id = $1
  AND NOT EXISTS (SELECT 1 FROM app_grants x WHERE x.app_id = a.id)
  AND NOT EXISTS (SELECT 1 FROM app_usage x WHERE x.app_id = a.id)
  AND NOT EXISTS (SELECT 1 FROM app_events x WHERE x.app_id = a.id)
  AND NOT EXISTS (SELECT 1 FROM clinic_inboxes x WHERE x.app_id = a.id)
  AND NOT EXISTS (SELECT 1 FROM backbone_clinics x WHERE x.app_id = a.id)
  AND NOT EXISTS (SELECT 1 FROM backbone_sessions x WHERE x.app_id = a.id)
  AND NOT EXISTS (SELECT 1 FROM backbone_deposit_sessions x WHERE x.app_id = a.id)`;

/**
 * The links patients shared with practice `$1`, ended at `$2` as the owner's own revoke of a share ends one (and the keys kept for visitors waiting on them
 * dropped), where the practice's grants go without its patients' devices ending them: a practice declined as a fraud, or a doctor's account deleted. When a
 * connection ends the ordinary way, the patient's device ends its links itself, from the grants it is still shown; here none would be left to show.
 */
export const PRACTICE_END_SHARES = [
  'UPDATE shared_bundles SET revoked_at = $2 WHERE revoked_at IS NULL AND id IN (SELECT g.share_id FROM practice_grants g WHERE g.practice_user_id = $1 AND g.user_id = shared_bundles.user_id)',
  'UPDATE shared_requests SET wrapped_key = NULL WHERE bundle_id IN (SELECT b.id FROM shared_bundles b JOIN practice_grants g ON g.share_id = b.id AND g.user_id = b.user_id WHERE g.practice_user_id = $1 AND b.revoked_at = $2)',
] as const;

/**
 * What an account's deletion removes of these, both sides: a connection, its messages, an ask and a grant name the account as the patient
 * or as the practice. `$1` is the account; each store writes it in its own way. The register trail is not removed but loses the account: it is
 * what flags the same number or certificate on another account later (docs/doctors.md, "What is kept").
 */
export const PRACTICE_ERASE = [
  // An app the account registered that never served anyone goes with it: nobody ever allowed it (the developer included), no clinic or inbox was made for
  // it, nothing was counted for it and nothing happened with it (an app still waiting for review, or declined, usually). Asked first, while the
  // account's own sessions, grants and inboxes are still there to count as use. Its codes not taken go first.
  `DELETE FROM oauth_codes WHERE app_id IN (${UNSERVED_APPS})`,
  `DELETE FROM app_usage_people WHERE app_id IN (${UNSERVED_APPS})`,
  `DELETE FROM app_billing WHERE app_id IN (${UNSERVED_APPS})`,
  `DELETE FROM clinic_apps WHERE id IN (${UNSERVED_APPS})`,
  // The clinic backbone (docs/clinic-backbone.md): the server first passes each clinic the account owns to its next member, or deletes one with nobody
  // else with its records' files (`server/src/backbone/erase.ts`); what is left is the account's own memberships and sessions.
  'DELETE FROM backbone_sessions WHERE user_id = $1',
  // Large records the account was sending (the server discards them first, with their bytes: `server/src/backbone/erase.ts`); any row left, and its room.
  'UPDATE backbone_clinics SET pending = CASE WHEN pending >= (SELECT COALESCE(SUM(u.size), 0) FROM backbone_uploads u WHERE u.clinic_id = backbone_clinics.id AND u.member_id IN (SELECT id FROM backbone_members WHERE user_id = $1)) THEN pending - (SELECT COALESCE(SUM(u.size), 0) FROM backbone_uploads u WHERE u.clinic_id = backbone_clinics.id AND u.member_id IN (SELECT id FROM backbone_members WHERE user_id = $1)) ELSE 0 END',
  'DELETE FROM backbone_uploads WHERE member_id IN (SELECT id FROM backbone_members WHERE user_id = $1)',
  // The drop box's keys sealed to the account's memberships: a reviewer who leaves takes theirs, and the drop box waits for a new version without them.
  'UPDATE backbone_clinics SET dropbox_stale = 1 WHERE EXISTS (SELECT 1 FROM backbone_dropbox_keys k WHERE k.clinic_id = backbone_clinics.id AND k.member_id IN (SELECT id FROM backbone_members WHERE user_id = $1))',
  'DELETE FROM backbone_dropbox_keys WHERE member_id IN (SELECT id FROM backbone_members WHERE user_id = $1)',
  'DELETE FROM backbone_keys WHERE member_id IN (SELECT id FROM backbone_members WHERE user_id = $1)',
  // A care file whose key the account held is stale: its next record waits for a new version of the key, without them.
  'UPDATE backbone_files SET stale = 1 WHERE EXISTS (SELECT 1 FROM backbone_file_keys k WHERE k.clinic_id = backbone_files.clinic_id AND k.file_id = backbone_files.file_id AND k.holder IN (SELECT id FROM backbone_members WHERE user_id = $1))',
  'DELETE FROM backbone_file_keys WHERE holder IN (SELECT id FROM backbone_members WHERE user_id = $1)',
  'DELETE FROM backbone_care WHERE member_id IN (SELECT id FROM backbone_members WHERE user_id = $1)',
  'DELETE FROM backbone_asks WHERE member_id IN (SELECT id FROM backbone_members WHERE user_id = $1)',
  'DELETE FROM backbone_members WHERE user_id = $1',
  // The apps it registered outlive it: each keeps its keys, grants, clinics, inboxes and counts, and waits for the support job to give it to another account
  // (docs/integrations.md, "When its developer's account is deleted"). Only the account goes from it, with the key file sealed under that account's key,
  // which nobody else could open.
  'UPDATE clinic_apps SET user_id = NULL, sealed_keys = NULL WHERE user_id = $1',
  // The account as a person: its codes, who it counted as for an app this month, its own log of what apps did (the "ended" rows kept without an account stay) and what it allowed.
  'DELETE FROM oauth_codes WHERE user_id = $1',
  'DELETE FROM app_usage_people WHERE grant_id IN (SELECT id FROM app_grants WHERE user_id = $1)',
  'DELETE FROM app_events WHERE user_id = $1',
  'DELETE FROM app_grants WHERE user_id = $1',
  'DELETE FROM inbox_studies WHERE user_id = $1',
  'DELETE FROM clinic_replies WHERE user_id = $1',
  'DELETE FROM clinic_deliveries WHERE user_id = $1',
  'DELETE FROM clinic_inboxes WHERE user_id = $1',
  'DELETE FROM practice_messages WHERE link_id IN (SELECT id FROM practice_links WHERE user_id = $1 OR practice_user_id = $1)',
  'DELETE FROM practice_grants WHERE user_id = $1 OR practice_user_id = $1',
  'DELETE FROM practice_asks WHERE user_id = $1 OR practice_user_id = $1',
  'DELETE FROM practice_links WHERE user_id = $1 OR practice_user_id = $1',
  'DELETE FROM practice_certificates WHERE user_id = $1',
  'DELETE FROM practices WHERE user_id = $1',
  // Kept, without the account: the register, the number, the name and the certificate's fingerprint (and, for a fraud, everything it held).
  'UPDATE practice_trail SET user_id = NULL, account_gone = 1 WHERE user_id = $1',
] as const;

/**
 * What starting over removes: the shares are gone, so the grants made of them go too; a clinic's inbox names a person whose records are gone, so it is
 * ended with what waits in it; the practice and its conversations stay.
 */
export const PRACTICE_WIPE = [
  'DELETE FROM practice_grants WHERE user_id = $1',
  'DELETE FROM inbox_studies WHERE user_id = $1',
  'DELETE FROM clinic_replies WHERE user_id = $1',
  'DELETE FROM clinic_deliveries WHERE user_id = $1',
  "UPDATE clinic_inboxes SET state = 'ended' WHERE user_id = $1",
] as const;
