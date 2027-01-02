/**
 * A database from when a clinic's people were Spine accounts, moved to where they are people of the clinic's app (docs/clinic-backbone.md): each account at an app's clinics becomes a person
 * of that app, by the same address, with no way in yet. They begin inside the app with a code mailed to them, and are suspended in every clinic until it lets them back in, as anyone who
 * begins again is: their keys were made on the old sign-in, and a code from a mailbox alone must open nothing. Clinics, files, records, roles, care teams and the log stay as they are.
 *
 * Run before the schema, which then finds the tables in their new form; each engine has its own, since SQLite cannot change a column's reference in place.
 */
const ACCOUNTS_AT_CLINICS = `SELECT c.app_id, c.user_id FROM backbone_clinics c UNION SELECT c.app_id, m.user_id FROM backbone_members m JOIN backbone_clinics c ON c.id = m.clinic_id`;
/** The person an account became, for the app of the clinic \`c\`. */
const personOf = (account: string): string => `(SELECT p.id FROM clinic_people p JOIN users u ON lower(u.email) = p.email WHERE u.id = ${account} AND p.app_id = c.app_id)`;

export const movePeopleSqlite = {
  people: `INSERT INTO clinic_people (id, app_id, email, name, language, created_at)
    SELECT lower(hex(randomblob(16))), x.app_id, lower(u.email), COALESCE(NULLIF(u.display_name, ''), substr(u.email, 1, instr(u.email, '@') - 1)), u.language, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM (${ACCOUNTS_AT_CLINICS}) x JOIN users u ON u.id = x.user_id WHERE true ON CONFLICT DO NOTHING`,
  /** What a row's column holds in its new table, where it is not copied as it is. */
  values: {
    backbone_clinics: { user_id: personOf('c.user_id'), recovery_by: `CASE WHEN c.recovery_by = '' THEN '' ELSE COALESCE(${personOf('c.recovery_by')}, c.recovery_by) END` },
    backbone_members: { user_id: `(SELECT ${personOf('m.user_id')} FROM backbone_clinics c WHERE c.id = m.clinic_id)`, state: "CASE WHEN m.state = 'active' THEN 'suspended' ELSE m.state END" },
  } as Record<string, Record<string, string>>,
  /** What was sealed to keys nobody has any more, the invitations of people who are out, and sessions made from accounts. */
  after: `DELETE FROM backbone_keys;
    DELETE FROM backbone_invites;
    UPDATE backbone_clinics SET dropbox_stale = 1 WHERE EXISTS (SELECT 1 FROM backbone_dropbox_keys k WHERE k.clinic_id = backbone_clinics.id);
    DELETE FROM backbone_dropbox_keys;
    DROP TABLE IF EXISTS backbone_sessions;`,
};

export const movePeoplePostgres = `
DO $move$ BEGIN
IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'backbone_members' AND column_name = 'user_id') THEN
  ALTER TABLE backbone_clinics ADD COLUMN IF NOT EXISTS recovery_by TEXT NOT NULL DEFAULT '';
  ALTER TABLE backbone_clinics ADD COLUMN IF NOT EXISTS dropbox_stale INTEGER NOT NULL DEFAULT 0;
  INSERT INTO clinic_people (id, app_id, email, name, language, created_at)
    SELECT replace(gen_random_uuid()::text, '-', ''), x.app_id, lower(u.email), COALESCE(NULLIF(u.display_name, ''), split_part(u.email, '@', 1)), u.language, to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
    FROM (${ACCOUNTS_AT_CLINICS}) x JOIN users u ON u.id = x.user_id ON CONFLICT DO NOTHING;
  ALTER TABLE backbone_clinics ADD COLUMN person_id TEXT REFERENCES clinic_people(id);
  UPDATE backbone_clinics c SET person_id = ${personOf('c.user_id')}, recovery_by = CASE WHEN c.recovery_by = '' THEN '' ELSE COALESCE(${personOf('c.recovery_by')}, c.recovery_by) END;
  ALTER TABLE backbone_members ADD COLUMN person_id TEXT REFERENCES clinic_people(id);
  UPDATE backbone_members m SET person_id = (SELECT ${personOf('m.user_id')} FROM backbone_clinics c WHERE c.id = m.clinic_id), state = CASE WHEN m.state = 'active' THEN 'suspended' ELSE m.state END;
  ALTER TABLE backbone_clinics ALTER COLUMN person_id SET NOT NULL;
  ALTER TABLE backbone_clinics DROP COLUMN user_id;
  ALTER TABLE backbone_members ALTER COLUMN person_id SET NOT NULL;
  ALTER TABLE backbone_members DROP COLUMN user_id;
  ALTER TABLE backbone_members ADD UNIQUE (clinic_id, person_id);
  DELETE FROM backbone_keys;
  DELETE FROM backbone_invites;
  IF to_regclass('backbone_dropbox_keys') IS NOT NULL THEN
    UPDATE backbone_clinics c SET dropbox_stale = 1 WHERE EXISTS (SELECT 1 FROM backbone_dropbox_keys k WHERE k.clinic_id = c.id);
    DELETE FROM backbone_dropbox_keys;
  END IF;
  DROP TABLE IF EXISTS backbone_sessions;
END IF;
END $move$;
`;
