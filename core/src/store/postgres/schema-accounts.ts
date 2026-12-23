/**
 * The accounts' tables for Postgres: the same tables and columns as `sqlite/schema-accounts.ts`, so a repository reads the same row in
 * either. A flag is an integer (0 or 1) and a time is the ISO text the application writes, as there, so no code converts between engines.
 * What differs is the engine's own: an e-mail address is unique ignoring case through an index (SQLite's `COLLATE NOCASE`), a counter that
 * the engine hands out is `BIGSERIAL`, and sizes are `BIGINT` because a total of them passes two gigabytes.
 *
 * Idempotent `CREATE TABLE IF NOT EXISTS`, applied at every start under an advisory lock (two instances starting together must not both
 * run it). It cannot alter a table: a column added later is added with `ADD COLUMN IF NOT EXISTS` in `postgres/store.ts`, before this runs.
 */
import { fillRecordRoles } from '../backbone-schema.js';
import { moveClinicScopes, practiceSchema } from '../practice-schema.js';
export const accountsSchema = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  auth_version INTEGER NOT NULL DEFAULT 0,
  email_verified_at TEXT,
  approved INTEGER NOT NULL DEFAULT 1,
  email_recovery INTEGER NOT NULL DEFAULT 1,
  email_second_factor INTEGER NOT NULL DEFAULT 0,
  language TEXT,
  time_zone TEXT,
  display_name TEXT,
  created_at TEXT NOT NULL,
  approved_at TEXT,
  health_consent_at TEXT,
  health_consent_version TEXT,
  terms_accepted_at TEXT,
  terms_version TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email ON users (lower(email));

CREATE TABLE IF NOT EXISTS user_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT
);
-- The sign-up a 'verify' link confirms, where the address had one waiting already (SECURITY.md S-98).
ALTER TABLE user_tokens ADD COLUMN IF NOT EXISTS signup TEXT;

CREATE TABLE IF NOT EXISTS user_totp (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  secret_enc TEXT NOT NULL,
  created_at TEXT NOT NULL,
  confirmed_at TEXT,
  last_step BIGINT NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS user_passkeys (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  public_key TEXT NOT NULL,
  counter BIGINT NOT NULL DEFAULT 0,
  transports TEXT,
  name TEXT NOT NULL,
  backed_up INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  wrapped_key TEXT
);
CREATE INDEX IF NOT EXISTS idx_user_passkeys_user ON user_passkeys(user_id);

CREATE TABLE IF NOT EXISTS device_enrolments (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  wrapped TEXT NOT NULL,
  auth_version INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'offered',
  token_hash TEXT,
  requested_at TEXT,
  requester_agent TEXT,
  requester_country TEXT
);
CREATE INDEX IF NOT EXISTS idx_device_enrolments_user ON device_enrolments(user_id);

-- Who invited an account, until it first buys a plan or ninety days pass (store/types.ts, InvitationRepository). The invitee's row; deleted with either account.
-- bought_at: when it first bought a plan; the inviter is rewarded once the withdrawal window after it has passed (S-79).
CREATE TABLE IF NOT EXISTS invitations (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  inviter_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  bought_at TEXT
);

CREATE TABLE IF NOT EXISTS user_recovery_codes (
  user_id TEXT NOT NULL REFERENCES users(id),
  code_hash TEXT NOT NULL,
  used_at TEXT,
  PRIMARY KEY (user_id, code_hash)
);

CREATE TABLE IF NOT EXISTS cookie_sessions (
  sid_hash TEXT PRIMARY KEY,
  user_id TEXT,
  data TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cookie_sessions_user ON cookie_sessions(user_id);

CREATE TABLE IF NOT EXISTS user_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  user_agent TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_user_sessions_user ON user_sessions(user_id);

CREATE TABLE IF NOT EXISTS model_usage (
  user_id TEXT NOT NULL,
  day TEXT NOT NULL,
  calls BIGINT NOT NULL,
  PRIMARY KEY (user_id, day)
);

CREATE TABLE IF NOT EXISTS user_devices (
  user_id TEXT NOT NULL REFERENCES users(id),
  device_hash TEXT NOT NULL,
  first_seen_at TEXT NOT NULL,
  PRIMARY KEY (user_id, device_hash)
);

CREATE TABLE IF NOT EXISTS vault_keys (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  kdf_salt TEXT NOT NULL,
  kdf_params TEXT NOT NULL,
  wrapped_by_master TEXT NOT NULL,
  wrapped_by_recovery TEXT NOT NULL,
  public_key TEXT NOT NULL,
  wrapped_private_key TEXT NOT NULL,
  reset_verifier TEXT,
  seq BIGINT NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
ALTER TABLE vault_keys ADD COLUMN IF NOT EXISTS reset_verifier TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_recovery INTEGER NOT NULL DEFAULT 1;
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_second_factor INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS language TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS time_zone TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS display_name TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS approved_at TEXT;

CREATE TABLE IF NOT EXISTS vault_objects (
  user_id TEXT NOT NULL REFERENCES users(id),
  id TEXT NOT NULL,
  profile_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  seq BIGINT NOT NULL,
  size BIGINT NOT NULL,
  wrapped_key TEXT NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  digest TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (user_id, id)
);
CREATE INDEX IF NOT EXISTS idx_vault_objects_seq ON vault_objects(user_id, seq);
-- The SHA-256 of an object's sealed bytes as they were stored, checked before they are served or backed up: '' for one stored before.
ALTER TABLE vault_objects ADD COLUMN IF NOT EXISTS digest TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS shared_bundles (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  require_approval INTEGER NOT NULL DEFAULT 0,
  size BIGINT NOT NULL DEFAULT 0,
  blobs INTEGER NOT NULL DEFAULT 0,
  blob_bytes BIGINT NOT NULL DEFAULT 0,
  revoked_at TEXT,
  kind TEXT NOT NULL DEFAULT 'share', -- 'share' | 'card' (an emergency card, with no end)
  reviewed_at TEXT, -- a card: when its owner last sent it or said it is still right
  reminded_at TEXT -- a card: when the yearly reminder was last sent
);
ALTER TABLE shared_bundles ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'share';
ALTER TABLE shared_bundles ADD COLUMN IF NOT EXISTS reviewed_at TEXT;
ALTER TABLE shared_bundles ADD COLUMN IF NOT EXISTS reminded_at TEXT;
ALTER TABLE shared_bundles ADD COLUMN IF NOT EXISTS pass_check TEXT;
-- Which person's records a share is of (a random id): their owner may end it, and it ends with its maker's access (T-101).
ALTER TABLE shared_bundles ADD COLUMN IF NOT EXISTS profile_id TEXT;
-- When the copy starts to open (a link for an appointment); null: at once.
ALTER TABLE shared_bundles ADD COLUMN IF NOT EXISTS opens_at TEXT;

-- The addresses of shares and cards that ended and whose rows are gone: random ids, of nobody, so that none is ever published under again (SECURITY.md S-90).
CREATE TABLE IF NOT EXISTS ended_shares (id TEXT PRIMARY KEY);

CREATE TABLE IF NOT EXISTS shared_requests (
  id TEXT PRIMARY KEY,
  bundle_id TEXT NOT NULL REFERENCES shared_bundles(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  visitor_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  wrapped_key TEXT,
  note TEXT,
  country TEXT,
  requested_at TEXT NOT NULL,
  decided_at TEXT,
  pulled INTEGER NOT NULL DEFAULT 0,
  UNIQUE (bundle_id, visitor_key)
);

CREATE TABLE IF NOT EXISTS shared_opens (
  id BIGSERIAL PRIMARY KEY,
  bundle_id TEXT NOT NULL REFERENCES shared_bundles(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  at TEXT NOT NULL,
  country TEXT,
  document_id TEXT,
  count_view INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_shared_bundles_user ON shared_bundles(user_id);
CREATE INDEX IF NOT EXISTS idx_shared_requests_user ON shared_requests(user_id, pulled);
CREATE INDEX IF NOT EXISTS idx_shared_opens_user ON shared_opens(user_id);

-- What an account pays for (docs/billing.md, SECURITY.md M-45). One row per account, written by the payment provider's webhooks and by the
-- operator's CLI. No card number and no address is ever here: the provider keeps those; this keeps only which plan, until when.
CREATE TABLE IF NOT EXISTS subscriptions (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  provider TEXT NOT NULL, -- 'stripe' | 'operator'
  customer_id TEXT,
  subscription_id TEXT,
  billing_interval TEXT, -- 'month' | 'year'
  plan TEXT NOT NULL DEFAULT 'premium', -- 'essential' | 'premium' | 'family'
  status TEXT NOT NULL,
  founding INTEGER NOT NULL DEFAULT 0,
  current_period_end TEXT,
  cancel_scheduled INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS plan TEXT NOT NULL DEFAULT 'premium';
-- When this subscription was bought (kept through renewals; the fourteen days to withdraw start here). Null on a row from before it was kept.
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS started_at TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_subscriptions_subscription ON subscriptions(subscription_id) WHERE subscription_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_subscriptions_customer ON subscriptions(customer_id);

-- Spine's own copy of each account's plan (server/src/billing/subscription.ts): what the plans, seats, meters and gates read, written from billing's events and, once, from
-- billing's list at start-up; never from billing's tables. Created in place in an existing database. founding_taken marks a founding place taken, kept when the plan ends;
-- withdrawal_requested_at is the account's request to withdraw that billing has not decided yet. Removed with the account.
CREATE TABLE IF NOT EXISTS plan_state (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  plan TEXT NOT NULL, -- 'essential' | 'premium' | 'family'
  status TEXT NOT NULL,
  billing_interval TEXT, -- 'month' | 'year'
  founding INTEGER NOT NULL DEFAULT 0,
  current_period_end TEXT,
  cancel_scheduled INTEGER NOT NULL DEFAULT 0,
  started_at TEXT,
  kind TEXT NOT NULL DEFAULT 'paid', -- 'paid' | 'granted'
  biller TEXT,
  awaiting INTEGER NOT NULL DEFAULT 0,
  founding_taken INTEGER NOT NULL DEFAULT 0,
  withdrawal_requested_at TEXT,
  updated_at TEXT NOT NULL
);

-- The ids of the provider's events already applied, so a delivery repeated is applied once. Pruned after a few weeks.
CREATE TABLE IF NOT EXISTS billing_events (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL
);

-- The payment provider's customer record for an account, made when the account gave its billing details (docs/billing.md): only the provider's id. The name, address and
-- county are at the provider and are read from there (SECURITY.md M-45). Removed with the account.
CREATE TABLE IF NOT EXISTS billing_customers (
  user_id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Payments whose invoice the operator issues (Stripe is not the seller): the provider's reference for the payment, where its invoice has got to, and the
-- issuing service's number once it is made. No name, address or amount: they are read from the provider each time. Kept, since an invoice is owed for a deleted account too.
CREATE TABLE IF NOT EXISTS invoice_queue (
  ref TEXT PRIMARY KEY,
  user_id TEXT,
  state TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT NOT NULL,
  last_error TEXT,
  issuer_ref TEXT,
  series TEXT,
  number TEXT,
  -- The state to go back to when the operator retries one that stopped (where it had got to), and what the invoice counts for in the EU consumer threshold (minor units of EUR; negative for a storno).
  resume TEXT,
  eu_minor BIGINT,
  -- For a storno of part of a payment: the part it reverses (minor units, tax included); null for a whole invoice.
  refund_minor BIGINT,
  issuer TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
ALTER TABLE invoice_queue ADD COLUMN IF NOT EXISTS refund_minor BIGINT;
ALTER TABLE invoice_queue ADD COLUMN IF NOT EXISTS issuer TEXT;
ALTER TABLE invitations ADD COLUMN IF NOT EXISTS bought_at TEXT;
CREATE INDEX IF NOT EXISTS idx_invoice_queue_due ON invoice_queue(state, next_attempt_at);

-- The operator's e-Factura link (anaf/): ANAF's authorisation sealed with a key that is not here, the authorisation being asked for, the
-- numbered documents and each series' next number. Nothing here is an account's, and the documents are kept (an invoice is kept ten years).
CREATE TABLE IF NOT EXISTS efactura_auth (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  sealed TEXT NOT NULL,
  access_expires_at TEXT NOT NULL,
  refresh_expires_at TEXT NOT NULL,
  authorised_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS efactura_pending (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  state TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS efactura_series (
  series TEXT PRIMARY KEY,
  next_number BIGINT NOT NULL
);
-- The invoice as a person reads it, kept for each payment whose invoice the operator issues through a service (Spine's own e-Factura keeps its documents in efactura_documents): the buyer, the lines, the date and the number the service gave, as JSON. It is what Spine's own PDF is made from, so a buyer who later changes their billing details does not change an invoice already issued. Kept ten years with the invoice, not removed with the account.
CREATE TABLE IF NOT EXISTS invoice_documents (
  ref TEXT PRIMARY KEY,
  document TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS efactura_documents (
  draft_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  series TEXT NOT NULL,
  number BIGINT NOT NULL,
  issue_date TEXT NOT NULL,
  reverses TEXT,
  xml TEXT,
  input TEXT,
  anaf_index TEXT,
  anaf_state TEXT,
  anaf_message TEXT,
  signed TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (series, number)
);

-- A buyer's withdrawal from a purchase (the EU's fourteen days): who, when, and what the operator decided and refunded. Kept with the account's accounting, not removed with it.
CREATE TABLE IF NOT EXISTS withdrawal_requests (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  state TEXT NOT NULL,
  requested_at TEXT NOT NULL,
  decided_at TEXT,
  refunded_minor BIGINT,
  note TEXT
);
-- What it withdraws from: paid back though the account is deleted (SECURITY.md S-137).
ALTER TABLE withdrawal_requests ADD COLUMN IF NOT EXISTS subscription_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_withdrawal_open ON withdrawal_requests(user_id) WHERE state = 'requested';

-- AI processing an account has used in a period ('trial', or 'YYYY-MM'), in thousandths of a page. Only a number, never what was read.
-- Which of an account's devices is reading a waiting upload, until when (SECURITY.md M-55): an upload's id and a device's random id, nothing of what is
-- in it. A device claims one before reading it and lets it go after, so two devices open on one account do not both read it and pay twice.
CREATE TABLE IF NOT EXISTS work_claims (
  user_id TEXT NOT NULL,
  work_id TEXT NOT NULL,
  device TEXT NOT NULL,
  until TEXT NOT NULL,
  PRIMARY KEY (user_id, work_id)
);

CREATE TABLE IF NOT EXISTS ai_usage (
  user_id TEXT NOT NULL,
  period TEXT NOT NULL,
  amount BIGINT NOT NULL,
  PRIMARY KEY (user_id, period)
);

-- The dates of the follow-up reminders an account's devices have told it (SECURITY.md M-53): an id and a day for each, and which profile it is of, never
-- the words, which stay sealed in the records. It is how the server knows whom to mail on the day, and it mails without saying what it is about.
CREATE TABLE IF NOT EXISTS reminder_dues (
  user_id TEXT NOT NULL REFERENCES users(id),
  id TEXT NOT NULL,
  profile_id TEXT NOT NULL,
  due_on TEXT NOT NULL,
  mailed_on TEXT, -- when the mail for it was sent (or claimed): null until then
  PRIMARY KEY (user_id, id)
);
CREATE INDEX IF NOT EXISTS idx_reminder_dues_due ON reminder_dues(due_on);

-- Random ids of the chat questions an account asked lately (the device makes one for each question and sends it with every call of it), so a question
-- is counted once however many calls it takes; kept two days. Only a random id, never a word of the question.
CREATE TABLE IF NOT EXISTS ai_seen (
  user_id TEXT NOT NULL,
  key TEXT NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (user_id, key)
);

-- What the relay noticed of an account and cannot mail itself (plans/watch.ts): the server's hourly work mails it to the operator and deletes it. Numbers only.
CREATE TABLE IF NOT EXISTS relay_alerts (
  user_id TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (user_id, key)
);

-- Whether the loops in the marketing plan work: a sign-up that came from a shared page, a share opened. A number a day under a name, never who.
CREATE TABLE IF NOT EXISTS metrics (
  name TEXT NOT NULL,
  day TEXT NOT NULL,
  n BIGINT NOT NULL,
  PRIMARY KEY (name, day)
);

-- The operator's side by job (SECURITY.md M-57): who holds which job, set person by person on the People page (the administrator is named in the
-- settings, not here), and each person's notice hours in their own zone. A job is not a key: it opens pages, never a record.
CREATE TABLE IF NOT EXISTS staff_roles (
  user_id TEXT NOT NULL PRIMARY KEY REFERENCES users(id),
  support INTEGER NOT NULL DEFAULT 0,
  billing TEXT NOT NULL DEFAULT 'off',
  marketing TEXT NOT NULL DEFAULT 'off',
  given_by TEXT,
  given_at TEXT NOT NULL,
  notice_days TEXT NOT NULL DEFAULT '1111111',
  notice_from INTEGER NOT NULL DEFAULT 480,
  notice_to INTEGER NOT NULL DEFAULT 1080,
  notice_mode TEXT NOT NULL DEFAULT 'each',
  read_languages TEXT NOT NULL DEFAULT '',
  morning_on TEXT,
  last_notice_at TEXT
);

-- The operator's log: who gave or took a job, who received the support key, that a person deleted a conversation with support. Times, ids and the
-- names of jobs; never a word of a request. Kept a year.
CREATE TABLE IF NOT EXISTS operator_log (
  id BIGSERIAL PRIMARY KEY,
  at TEXT NOT NULL,
  actor_id TEXT,
  subject_id TEXT,
  kind TEXT NOT NULL,
  detail TEXT
);
CREATE INDEX IF NOT EXISTS idx_operator_log_at ON operator_log(at);

-- The desk's key pair (SECURITY.md M-58): its public half, which every signed-in device is given to seal a request to. The private half is with each
-- person who answers, sealed under their own account key (support_holders). A retired key is kept for the requests sealed to it.
CREATE TABLE IF NOT EXISTS support_keys (
  id TEXT NOT NULL PRIMARY KEY,
  public_key TEXT NOT NULL,
  made_by TEXT NOT NULL,
  made_at TEXT NOT NULL,
  retired_at TEXT
);
CREATE TABLE IF NOT EXISTS support_holders (
  key_id TEXT NOT NULL REFERENCES support_keys(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  sealed TEXT,
  boxed TEXT,
  given_by TEXT,
  given_at TEXT NOT NULL,
  PRIMARY KEY (key_id, user_id)
);

-- A person's requests for help (SECURITY.md M-58): who, which support key, the request's key wrapped twice, the times and the state. What was said and
-- what came with it are sealed on the person's device; the server keeps bytes it cannot read. Erased a year after closing, by the person, or with the account.
CREATE TABLE IF NOT EXISTS support_requests (
  id TEXT NOT NULL PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  key_id TEXT NOT NULL,
  wrapped_user TEXT NOT NULL,
  wrapped_support TEXT NOT NULL,
  context TEXT NOT NULL,
  state TEXT NOT NULL,
  opened_at TEXT NOT NULL,
  last_at TEXT NOT NULL,
  last_from TEXT NOT NULL,
  answered_by TEXT,
  closed_at TEXT,
  closed_by TEXT,
  person_seen_at TEXT,
  access TEXT
);
CREATE INDEX IF NOT EXISTS idx_support_requests_user ON support_requests(user_id);
CREATE INDEX IF NOT EXISTS idx_support_requests_state ON support_requests(state, last_at);
CREATE TABLE IF NOT EXISTS support_messages (
  request_id TEXT NOT NULL REFERENCES support_requests(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  seq INTEGER NOT NULL,
  author TEXT NOT NULL,
  author_id TEXT,
  kind TEXT NOT NULL,
  body TEXT NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (request_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_support_messages_user ON support_messages(user_id, at);

-- The few settings the operator changes from the admin page, by name (server/src/operator-settings.ts lists them and checks each value): the
-- dashboard's targets, the AI budget, the reminder interval. Not an account's data.
CREATE TABLE IF NOT EXISTS operator_settings (
  key TEXT NOT NULL PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- The operator's product catalog (billing/service/src/domain/products.ts): what is sold, each price as a version that is never changed (a new amount is a new version), and the
-- provider's own ids for each version once it has been sent there. Not an account's data. A version a subscriber bought stays, so an old subscription still says what it was.
CREATE TABLE IF NOT EXISTS catalog_products (
  id TEXT NOT NULL PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  on_sale INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS catalog_prices (
  id TEXT NOT NULL PRIMARY KEY,
  product_id TEXT NOT NULL,
  period TEXT NOT NULL,
  currency TEXT NOT NULL,
  amount_minor INTEGER NOT NULL,
  version INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (product_id, period, currency, version)
);
CREATE TABLE IF NOT EXISTS catalog_links (
  price_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  provider_product_id TEXT NOT NULL,
  provider_price_id TEXT NOT NULL,
  synced_at TEXT NOT NULL,
  archived_at TEXT,
  PRIMARY KEY (price_id, provider)
);
CREATE INDEX IF NOT EXISTS idx_catalog_links_provider_price ON catalog_links(provider, provider_price_id);


-- The windows a limiter counts in, shared by every instance of the server (SPINE_LIMITS=store): see sqlite/schema-accounts.ts.
CREATE TABLE IF NOT EXISTS rate_windows (
  limiter TEXT NOT NULL,
  subject TEXT NOT NULL,
  started BIGINT NOT NULL,
  window_ms BIGINT NOT NULL,
  hits INTEGER NOT NULL,
  PRIMARY KEY (limiter, subject)
);

-- The first answer to a request an app may send again (its Idempotency-Key): see sqlite/schema-accounts.ts.
CREATE TABLE IF NOT EXISTS request_keys (
  scope TEXT NOT NULL,
  request_key TEXT NOT NULL,
  body_hash TEXT NOT NULL,
  status INTEGER,
  answer TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (scope, request_key)
);
CREATE INDEX IF NOT EXISTS idx_request_keys_created ON request_keys(created_at);

-- People who asked to be told when Spine opens: an address and a time, not accounts.
CREATE TABLE IF NOT EXISTS waitlist (
  email TEXT NOT NULL ,
  created_at TEXT NOT NULL,
  source TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_waitlist_email ON waitlist (lower(email));

-- Addresses the operator let in before they asked, under SPINE_REGISTRATION=approval (SECURITY.md M-44): not accounts. Spent when an account at the
-- address is confirmed by its link; removed by the hourly work when until has passed.
CREATE TABLE IF NOT EXISTS signup_allowances (
  email TEXT NOT NULL ,
  created_at TEXT NOT NULL,
  until TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_signup_allowances_email ON signup_allowances (lower(email));

-- Another account's access to one profile of an owner's vault (SECURITY.md M-49). An invitation holds the profile key sealed under a key that
-- only the code makes (the server holds an id and a hash of a proof it cannot reverse); a grant holds it sealed to the delegate's public key.
CREATE TABLE IF NOT EXISTS profile_invites (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL REFERENCES users(id),
  profile_id TEXT NOT NULL,
  role TEXT NOT NULL,
  wrapped TEXT NOT NULL,
  proof_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'offered'
);
CREATE INDEX IF NOT EXISTS idx_profile_invites_owner ON profile_invites(owner_user_id);

CREATE TABLE IF NOT EXISTS delegations (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL REFERENCES users(id),
  profile_id TEXT NOT NULL,
  delegate_user_id TEXT NOT NULL REFERENCES users(id),
  role TEXT NOT NULL,
  wrapped_key TEXT,
  state TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_delegations_owner ON delegations(owner_user_id);
CREATE INDEX IF NOT EXISTS idx_delegations_delegate ON delegations(delegate_user_id);
-- Each side's key bound to the other through the invitation code, never through the server (S-39, S-41): sealed on a device, opaque here.
ALTER TABLE profile_invites ADD COLUMN IF NOT EXISTS owner_blob TEXT;
-- The names an invitation carries (the person's, the one who invites, the one invited), sealed under a key only the code makes: opaque here.
ALTER TABLE profile_invites ADD COLUMN IF NOT EXISTS note TEXT;
ALTER TABLE delegations ADD COLUMN IF NOT EXISTS note TEXT;
ALTER TABLE delegations ADD COLUMN IF NOT EXISTS delegate_hello TEXT;
ALTER TABLE delegations ADD COLUMN IF NOT EXISTS owner_blob TEXT;
ALTER TABLE delegations ADD COLUMN IF NOT EXISTS delegate_pin TEXT;
ALTER TABLE delegations ADD COLUMN IF NOT EXISTS owner_pin TEXT;

-- Accounts that share one subscription (SECURITY.md M-52). The organizer is the account that pays and is not listed; a member is listed once, so an
-- account holds one seat. An invitation holds the hash of a secret the organizer tells the invited person; nothing here is a record or a key.
CREATE TABLE IF NOT EXISTS family_members (
  member_id TEXT PRIMARY KEY REFERENCES users(id),
  organizer_id TEXT NOT NULL REFERENCES users(id),
  joined_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_family_members_organizer ON family_members(organizer_id);

CREATE TABLE IF NOT EXISTS family_invites (
  id TEXT PRIMARY KEY,
  organizer_id TEXT NOT NULL REFERENCES users(id),
  secret_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'offered'
);
CREATE INDEX IF NOT EXISTS idx_family_invites_organizer ON family_invites(organizer_id);

-- When an account last gave up a seat and in whose plan: the wait before it can take one in another (the same plan is not held).
CREATE TABLE IF NOT EXISTS family_left (
  member_id TEXT PRIMARY KEY REFERENCES users(id),
  organizer_id TEXT NOT NULL,
  left_at TEXT NOT NULL
);
${practiceSchema}
-- A clinic app outlives the account that registered it: \`user_id\` is emptied when that account is deleted, until the support job gives the app to another.
ALTER TABLE clinic_apps ALTER COLUMN user_id DROP NOT NULL;
ALTER TABLE backbone_clinics ADD COLUMN IF NOT EXISTS pending BIGINT NOT NULL DEFAULT 0;
ALTER TABLE backbone_clinics ADD COLUMN IF NOT EXISTS dropbox_version INTEGER NOT NULL DEFAULT 0;
ALTER TABLE backbone_clinics ADD COLUMN IF NOT EXISTS dropbox_stale INTEGER NOT NULL DEFAULT 0;
ALTER TABLE backbone_clinics ADD COLUMN IF NOT EXISTS deposit_roles TEXT NOT NULL DEFAULT 'owner,admin,doctor';
ALTER TABLE backbone_clinics ADD COLUMN IF NOT EXISTS deposit_confirm_mb INTEGER NOT NULL DEFAULT 100;
ALTER TABLE backbone_clinics ADD COLUMN IF NOT EXISTS recovery_set INTEGER NOT NULL DEFAULT 1;
ALTER TABLE backbone_clinics ADD COLUMN IF NOT EXISTS recovery_by TEXT NOT NULL DEFAULT '';
ALTER TABLE backbone_members ADD COLUMN IF NOT EXISTS key_slot TEXT;
ALTER TABLE backbone_members ADD COLUMN IF NOT EXISTS start_mark TEXT;
ALTER TABLE backbone_clinics ADD COLUMN IF NOT EXISTS recovery_mark TEXT;
ALTER TABLE backbone_sessions ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'clinic';
ALTER TABLE backbone_sessions ADD COLUMN IF NOT EXISTS jkt TEXT NOT NULL DEFAULT '';
ALTER TABLE backbone_records ADD COLUMN IF NOT EXISTS copy_id TEXT;
ALTER TABLE backbone_records ADD COLUMN IF NOT EXISTS created_by_role TEXT;
ALTER TABLE backbone_log ADD COLUMN IF NOT EXISTS role_before TEXT;
ALTER TABLE backbone_log ADD COLUMN IF NOT EXISTS role_after TEXT;
ALTER TABLE backbone_deposits ADD COLUMN IF NOT EXISTS opened_by TEXT;
ALTER TABLE backbone_deposits ADD COLUMN IF NOT EXISTS secret_hash TEXT;
ALTER TABLE backbone_dropbox ADD COLUMN IF NOT EXISTS certificate TEXT;
ALTER TABLE backbone_deposits DROP COLUMN IF EXISTS user_id;
ALTER TABLE backbone_deposits DROP COLUMN IF EXISTS grant_id;
ALTER TABLE backbone_deposits DROP COLUMN IF EXISTS sub;
-- No clinic opens every file to every member any more: one that had chosen it keeps the default, and makes its patients' care files from now on.
UPDATE backbone_clinics SET access = 'care_team_and_admins' WHERE access = 'everyone';
-- The role each record's writer held, for the records kept before roles were, where the log can tell it (\`fillRecordRoles\`).
${fillRecordRoles};
-- A patient's copy's versions, found by the copy (its id is read with no session): after the column, which an older database gains in place.
CREATE INDEX IF NOT EXISTS idx_backbone_records_copy ON backbone_records(copy_id);
ALTER TABLE app_events ADD COLUMN IF NOT EXISTS detail TEXT;
ALTER TABLE clinic_inboxes ADD COLUMN IF NOT EXISTS history_until TEXT;
ALTER TABLE clinic_apps ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 0;
ALTER TABLE app_grants ADD COLUMN IF NOT EXISTS approved_version INTEGER;
ALTER TABLE app_grants ADD COLUMN IF NOT EXISTS copy_key_version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE oauth_codes ADD COLUMN IF NOT EXISTS page_sealed TEXT;
ALTER TABLE app_grants ADD COLUMN IF NOT EXISTS app_pin TEXT;
ALTER TABLE app_grants ADD COLUMN IF NOT EXISTS clinic_scopes TEXT NOT NULL DEFAULT '[]';
${moveClinicScopes};
-- Patients' keys are no longer made on an app's server from a half Spine kept: the halves, the addresses an app asked for them from and their count go.
ALTER TABLE clinic_apps DROP COLUMN IF EXISTS share_from;
DROP TABLE IF EXISTS backbone_key_shares;
DELETE FROM app_usage WHERE metric = 'key_shares';`;
