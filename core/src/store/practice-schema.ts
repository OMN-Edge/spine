/**
 * The tables of doctors on Spine (docs/doctors.md, SECURITY.md **M-60**), one text for both engines: every column is text or an integer, so
 * SQLite and Postgres read the same rows. Each schema file puts it at its end.
 */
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
  state TEXT NOT NULL DEFAULT 'open',
  created_at TEXT NOT NULL,
  ended_at TEXT,
  last_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_clinic_inboxes_user ON clinic_inboxes(user_id);

-- What a clinic sent, sealed to the inbox's key, until the patient's device takes it in.
CREATE TABLE IF NOT EXISTS clinic_deliveries (
  id TEXT PRIMARY KEY,
  inbox_id TEXT NOT NULL REFERENCES clinic_inboxes(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  body TEXT NOT NULL,
  size INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_clinic_deliveries_inbox ON clinic_deliveries(inbox_id);

-- What the patient's device answered a clinic (a link for the visit, or no), boxed to the clinic's key, until the clinic takes it.
CREATE TABLE IF NOT EXISTS clinic_replies (
  id TEXT PRIMARY KEY,
  inbox_id TEXT NOT NULL REFERENCES clinic_inboxes(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_clinic_replies_inbox ON clinic_replies(inbox_id);
`;

/**
 * What an account's deletion removes of these, both sides: a connection, its messages, an ask and a grant name the account as the patient
 * or as the practice. `$1` is the account; each store writes it in its own way.
 */
export const PRACTICE_ERASE = [
  'DELETE FROM clinic_replies WHERE user_id = $1',
  'DELETE FROM clinic_deliveries WHERE user_id = $1',
  'DELETE FROM clinic_inboxes WHERE user_id = $1',
  'DELETE FROM practice_messages WHERE link_id IN (SELECT id FROM practice_links WHERE user_id = $1 OR practice_user_id = $1)',
  'DELETE FROM practice_grants WHERE user_id = $1 OR practice_user_id = $1',
  'DELETE FROM practice_asks WHERE user_id = $1 OR practice_user_id = $1',
  'DELETE FROM practice_links WHERE user_id = $1 OR practice_user_id = $1',
  'DELETE FROM practices WHERE user_id = $1',
] as const;

/**
 * What starting over removes: the shares are gone, so the grants made of them go too; a clinic's inbox names a person whose records are gone, so it is
 * ended with what waits in it; the practice and its conversations stay.
 */
export const PRACTICE_WIPE = [
  'DELETE FROM practice_grants WHERE user_id = $1',
  'DELETE FROM clinic_replies WHERE user_id = $1',
  'DELETE FROM clinic_deliveries WHERE user_id = $1',
  "UPDATE clinic_inboxes SET state = 'ended' WHERE user_id = $1",
] as const;
