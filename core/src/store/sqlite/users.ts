import { starterTagId } from '../ids.js';
import type { Database } from './driver.js';
import type { NewUser, TotpRecord, UserRecord, UserRepository, UserTokenKind } from '../types.js';

import { ACCOUNT_TABLES, WIPED_ACCOUNT_TABLES } from '../account-tables.js';
import { PRACTICE_END_SHARES, PRACTICE_ERASE, PRACTICE_WIPE } from '../practice-schema.js';
import { STARTER_TAGS } from '../../tags.js';
import { countOf } from './sql.js';
import { PASSKEY_COLUMNS, USER_COLUMNS, asPasskey } from '../account-rows.js';

/**
 * The records tables a user's deletion or wipe empties: children before parents, because foreign keys are enforced (the FTS triggers on documents
 * keep the search index in step). Every table of `REPLICATED` is here (`users.test.ts` holds the two together): one missing failed the delete on a foreign key.
 */
export const RECORD_TABLES = [
  'share_link_keys',
  'match_decisions',
  'share_link_events',
  'share_link_access_log',
  'share_access_requests',
  'share_links',
  'document_tags',
  'extracted_fields',
  'measurements',
  'measurement_aliases',
  'hidden_tests',
  'document_doctors',
  'document_translations',
  'term_translations',
  'document_embeddings',
  'chat_messages',
  'chat_conversations',
  'document_links',
  'episode_documents',
  'episodes',
  'removed_readings',
  'reminders',
  'documents',
  'doctors',
  'pages',
  'emergency_scans',
  'emergency_cards',
  'regroup_plans',
  'export_restores',
  'source_files',
  'tags',
  'guide_marks',
  'import_reports',
  'kept_files',
  'vault_files',
];

export function userRepository(db: Database): UserRepository {
  const insert = db.prepare(`
    INSERT INTO users (id, email, password_hash, created_at, email_verified_at, approved, health_consent_at, health_consent_version, terms_accepted_at, terms_version, language)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const listPasskeys = db.prepare(`SELECT ${PASSKEY_COLUMNS} FROM user_passkeys WHERE user_id = ? ORDER BY created_at, id`);
  const findPasskey = db.prepare(`SELECT ${PASSKEY_COLUMNS} FROM user_passkeys WHERE id = ?`);
  const addPasskey = db.prepare('INSERT OR IGNORE INTO user_passkeys (id, user_id, public_key, counter, transports, name, backed_up, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  const touchPasskey = db.prepare('UPDATE user_passkeys SET counter = MAX(counter, ?), last_used_at = ? WHERE id = ?');
  const renamePasskey = db.prepare('UPDATE user_passkeys SET name = ? WHERE id = ? AND user_id = ?');
  const removePasskey = db.prepare('DELETE FROM user_passkeys WHERE id = ? AND user_id = ?');
  const setPasskeyKey = db.prepare('UPDATE user_passkeys SET wrapped_key = ? WHERE id = ? AND user_id = ?');
  const setConsent = db.prepare('UPDATE users SET health_consent_at = ?, health_consent_version = ?, terms_accepted_at = ?, terms_version = ? WHERE id = ?');
  // Which tables exist: the server's database has none for records (scope `accounts`), so a user has no starter tags there and deleting
  // one has only the account's tables to empty.
  const tables = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map(t => t.name));
  const insertTag = tables.has('tags') ? db.prepare('INSERT OR IGNORE INTO tags (id, user_id, name) VALUES (?, ?, ?)') : null;
  const findByEmail = db.prepare(`SELECT ${USER_COLUMNS} FROM users WHERE email = ?`);
  const findById = db.prepare(`SELECT ${USER_COLUMNS} FROM users WHERE id = ?`);
  const datesOf = db.prepare('SELECT id, created_at, approved_at FROM users WHERE id = ?');
  const setPassword = db.prepare(
    'UPDATE users SET password_hash = ?, auth_version = auth_version + 1 WHERE id = ?',
  );
  const authVersion = db.prepare('SELECT auth_version FROM users WHERE id = ?');
  const list = db.prepare(
    'SELECT id, email, created_at, email_verified_at, approved FROM users ORDER BY created_at',
  );
  const waiting = db.prepare('SELECT id, email, created_at, email_verified_at, approved FROM users WHERE approved = 0 ORDER BY created_at, id LIMIT ? OFFSET ?');
  const waitingCount = db.prepare('SELECT COUNT(*) AS n FROM users WHERE approved = 0');
  const setEmailRecovery = db.prepare('UPDATE users SET email_recovery = ? WHERE id = ?');
  const setEmailSecondFactor = db.prepare('UPDATE users SET email_second_factor = ? WHERE id = ?');
  const setLanguage = db.prepare('UPDATE users SET language = ? WHERE id = ?');
  const setTimeZone = db.prepare('UPDATE users SET time_zone = ? WHERE id = ?');
  const setDisplayName = db.prepare('UPDATE users SET display_name = ? WHERE id = ?');
  const approve = db.prepare('UPDATE users SET approved = 1, approved_at = ?, email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ? AND approved = 0');
  const markVerified = db.prepare(
    'UPDATE users SET email_verified_at = ? WHERE id = ? AND email_verified_at IS NULL',
  );
  const insertToken = db.prepare(`
    INSERT INTO user_tokens (id, user_id, kind, token_hash, created_at, expires_at, signup)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  // Spending and checking are the same statement, which is what makes a token
  // single-use under concurrent requests.
  const consumeToken = db.prepare(`
    UPDATE user_tokens SET used_at = ?
    WHERE token_hash = ? AND kind = ? AND used_at IS NULL AND expires_at > ?
    RETURNING user_id
  `);
  const peekToken = db.prepare('SELECT user_id FROM user_tokens WHERE token_hash = ? AND kind = ? AND used_at IS NULL AND expires_at > ?');
  const invalidateTokens = db.prepare('UPDATE user_tokens SET used_at = COALESCE(used_at, ?), signup = NULL WHERE user_id = ? AND kind = ?');
  const invalidateSignup = db.prepare('UPDATE user_tokens SET used_at = ? WHERE user_id = ? AND kind = ? AND used_at IS NULL AND signup IS ?');
  const signupOf = db.prepare('SELECT signup FROM user_tokens WHERE token_hash = ?');
  const signups = db.prepare('SELECT DISTINCT signup FROM user_tokens WHERE user_id = ? AND signup IS NOT NULL');
  const removePasskeys = db.prepare('DELETE FROM user_passkeys WHERE user_id = ?');

  const getTotp = db.prepare('SELECT secret_enc, confirmed_at, last_step FROM user_totp WHERE user_id = ?');
  // Replaces an unconfirmed enrolment; the WHERE leaves a confirmed one alone.
  const beginTotp = db.prepare(`
    INSERT INTO user_totp (user_id, secret_enc, created_at, confirmed_at, last_step)
    VALUES (?, ?, ?, NULL, 0)
    ON CONFLICT(user_id) DO UPDATE SET secret_enc = excluded.secret_enc,
      created_at = excluded.created_at, last_step = 0
    WHERE user_totp.confirmed_at IS NULL
  `);
  const confirmTotp = db.prepare(
    'UPDATE user_totp SET confirmed_at = ?, last_step = ? WHERE user_id = ? AND confirmed_at IS NULL',
  );
  const bumpAuthVersion = db.prepare('UPDATE users SET auth_version = auth_version + 1 WHERE id = ?');
  // Newer than anything accepted, and only for a confirmed enrolment. This is the
  // replay guard: the check and the write are the same statement.
  const claimStep = db.prepare(
    'UPDATE user_totp SET last_step = ? WHERE user_id = ? AND confirmed_at IS NOT NULL AND last_step < ?',
  );
  const insertCode = db.prepare('INSERT OR IGNORE INTO user_recovery_codes (user_id, code_hash) VALUES (?, ?)');
  const useCode = db.prepare(
    'UPDATE user_recovery_codes SET used_at = ? WHERE user_id = ? AND code_hash = ? AND used_at IS NULL',
  );
  const deleteCodes = db.prepare('DELETE FROM user_recovery_codes WHERE user_id = ?');
  const countCodes = db.prepare(
    'SELECT COUNT(*) AS n FROM user_recovery_codes WHERE user_id = ? AND used_at IS NULL',
  );
  const deleteTotp = db.prepare('DELETE FROM user_totp WHERE user_id = ?');

  const enable = db.transaction((userId: string, step: number, hashes: string[], now: string) => {
    if (confirmTotp.run(now, step, userId).changes === 0) return null;
    deleteCodes.run(userId);
    for (const hash of hashes) insertCode.run(userId, hash);
    bumpAuthVersion.run(userId);
    return (authVersion.get(userId) as { auth_version: number }).auth_version;
  });
  const replaceCodes = db.transaction((userId: string, hashes: string[]) => {
    deleteCodes.run(userId);
    for (const hash of hashes) insertCode.run(userId, hash);
  });
  const disable = db.transaction((userId: string) => {
    deleteCodes.run(userId);
    deleteTotp.run(userId);
    bumpAuthVersion.run(userId);
    return (authVersion.get(userId) as { auth_version: number }).auth_version;
  });

  // The user and their tags are one unit. Synchronous, so better-sqlite3's own
  // transaction helper is fine here — unlike Store.transaction, which wraps
  // async callbacks.
  const createWithTags = db.transaction((user: NewUser) => {
    const c = user.consent;
    insert.run(user.id, user.email, user.passwordHash, user.createdAt, user.verifiedAt, user.approved === false ? 0 : 1, c ? user.createdAt : null, c?.healthVersion ?? null, c ? user.createdAt : null, c?.termsVersion ?? null, user.language ?? null);
    if (insertTag && user.starterTags !== false) for (const name of STARTER_TAGS) insertTag.run(starterTagId(user.id, name), user.id, name);
  });

  const emptying = (names: readonly string[]) => names.filter(table => tables.has(table)).map(table => db.prepare(`DELETE FROM ${table} WHERE user_id = ?`));
  const deleteFrom = emptying([...RECORD_TABLES, ...ACCOUNT_TABLES]);
  // Grants and invitations name the account as the owner or as the delegate, not as `user_id`.
  const deleteGrants = db.prepare('DELETE FROM delegations WHERE owner_user_id = ? OR delegate_user_id = ?');
  const deleteInvites = db.prepare('DELETE FROM profile_invites WHERE owner_user_id = ?');
  // A seat is held or shared by the account (SECURITY.md M-52): its own row, the seats of those it shares with, its invitations, the wait after it left.
  const deleteSeats = db.prepare('DELETE FROM family_members WHERE member_id = ? OR organizer_id = ?');
  const deleteSeatInvites = db.prepare('DELETE FROM family_invites WHERE organizer_id = ?');
  const deleteSeatLeft = db.prepare('DELETE FROM family_left WHERE member_id = ? OR organizer_id = ?');
  // An account that invited others: the links to them go with it.
  const deleteInviterLinks = tables.has('invitations') ? db.prepare('DELETE FROM invitations WHERE inviter_id = ?') : null;
  const deleteUser = db.prepare('DELETE FROM users WHERE id = ?');
  // Doctors on Spine name the account as the patient or as the practice (SECURITY.md M-60); they go first, before the tables keyed by `user_id`.
  // Each `$n` becomes a `?`, its value repeated where the statement repeats it: `$1` the account, `$2` the time (as `asQuery` in practices.ts).
  const practiceStatements = (texts: readonly string[]) => !tables.has('practices') ? [] : texts.map(t => {
    const order: number[] = [];
    const statement = db.prepare(t.replace(/\$(\d+)/g, (_, n: string) => { order.push(Number(n) - 1); return '?'; }));
    return (id: string, now = '') => statement.run(...order.map(i => [id, now][i]));
  });
  // A doctor's account deleted: the links its patients shared with it end before its grants go.
  const endShares = practiceStatements(PRACTICE_END_SHARES);
  const erasePractice = practiceStatements(PRACTICE_ERASE);
  const wipePractice = practiceStatements(PRACTICE_WIPE);
  const wipeFrom = emptying([...RECORD_TABLES, ...WIPED_ACCOUNT_TABLES]);
  const wipeEverything = db.transaction((id: string) => {
    for (const run of wipePractice) run(id);
    for (const statement of wipeFrom) statement.run(id);
    // Records shared with this account point at profiles that are gone, so the grant goes, both ways.
    deleteGrants.run(id, id);
    deleteInvites.run(id);
  });
  const deleteEverything = db.transaction((id: string) => {
    const now = new Date().toISOString();
    for (const run of endShares) run(id, now);
    for (const run of erasePractice) run(id);
    for (const statement of deleteFrom) statement.run(id);
    deleteGrants.run(id, id);
    deleteInvites.run(id);
    deleteSeats.run(id, id);
    deleteSeatInvites.run(id);
    deleteSeatLeft.run(id, id);
    deleteInviterLinks?.run(id);
    deleteUser.run(id);
  });

  return {
    async create(user) {
      createWithTags(user);
    },

    async findByEmail(email) {
      return (findByEmail.get(email) as UserRecord | undefined) ?? null;
    },

    async peekToken(tokenHash, kind, now) {
      return ((peekToken.get(tokenHash, kind, now) as { user_id: string } | undefined)?.user_id) ?? null;
    },

    async listPasskeys(userId) {
      return (listPasskeys.all(userId) as Array<Record<string, unknown>>).map(asPasskey);
    },

    async findPasskey(credentialId) {
      const row = findPasskey.get(credentialId) as Record<string, unknown> | undefined;
      return row ? asPasskey(row) : null;
    },

    async addPasskey(userId, p) {
      return addPasskey.run(p.id, userId, p.public_key, p.counter, p.transports ? JSON.stringify(p.transports) : null, p.name, p.backed_up ? 1 : 0, p.created_at).changes === 1;
    },

    async touchPasskey(credentialId, counter, at) {
      touchPasskey.run(counter, at, credentialId);
    },

    async renamePasskey(userId, id, name) {
      return renamePasskey.run(name, id, userId).changes === 1;
    },

    async removePasskey(userId, id) {
      return removePasskey.run(id, userId).changes === 1;
    },

    async setPasskeyWrappedKey(userId, id, wrapped) {
      return setPasskeyKey.run(wrapped, id, userId).changes === 1;
    },

    async recordConsent(id, consent, at) {
      setConsent.run(at, consent.healthVersion, at, consent.termsVersion, id);
    },

    async findById(id) {
      return (findById.get(id) as UserRecord | undefined) ?? null;
    },

    async datesOf(id) {
      return (datesOf.get(id) as Pick<UserRecord, 'id' | 'created_at' | 'approved_at'> | undefined) ?? null;
    },

    async setPassword(id, passwordHash) {
      setPassword.run(passwordHash, id);
      return (authVersion.get(id) as { auth_version: number }).auth_version;
    },

    async list() {
      return list.all() as Array<
        Pick<UserRecord, 'id' | 'email' | 'created_at' | 'email_verified_at' | 'approved'>
      >;
    },

    async listWaiting(limit, offset) {
      return waiting.all(limit, offset) as Array<Pick<UserRecord, 'id' | 'email' | 'created_at' | 'email_verified_at' | 'approved'>>;
    },

    async countWaiting() {
      return countOf(waitingCount);
    },

    async markVerified(id, at) {
      markVerified.run(at, id);
    },

    async setEmailRecovery(id, on) {
      setEmailRecovery.run(on ? 1 : 0, id);
    },

    async setEmailSecondFactor(id, on) {
      setEmailSecondFactor.run(on ? 1 : 0, id);
    },

    async setTimeZone(id, timeZone) {
      setTimeZone.run(timeZone, id);
    },
    async setDisplayName(id, name) {
      setDisplayName.run(name, id);
    },
    async setLanguage(id, language) {
      setLanguage.run(language, id);
    },

    async approve(id, at) {
      return approve.run(at, at, id).changes === 1;
    },

    async createToken(token) {
      insertToken.run(
        token.id, token.userId, token.kind, token.tokenHash, token.createdAt, token.expiresAt, token.signup ?? null,
      );
    },

    async consumeToken(tokenHash, kind: UserTokenKind, now) {
      const row = consumeToken.get(now, tokenHash, kind, now) as { user_id: string } | undefined;
      return row?.user_id ?? null;
    },

    async invalidateTokens(userId, kind: UserTokenKind, signup) {
      const now = new Date().toISOString();
      if (signup === undefined) invalidateTokens.run(now, userId, kind);
      else invalidateSignup.run(now, userId, kind, signup);
    },

    async signupOf(tokenHash) {
      return (signupOf.get(tokenHash) as { signup: string | null } | undefined)?.signup ?? null;
    },

    async signups(userId) {
      return (signups.all(userId) as Array<{ signup: string }>).map(r => r.signup);
    },

    async removePasskeys(userId) {
      removePasskeys.run(userId);
    },

    async delete(id) {
      deleteEverything(id);
    },

    async wipe(id) {
      wipeEverything(id);
    },

    async getTotp(userId) {
      return (getTotp.get(userId) as TotpRecord | undefined) ?? null;
    },

    async beginTotp(userId, secretEnc, now) {
      return beginTotp.run(userId, secretEnc, now).changes === 1;
    },

    async enableTotp(userId, step, codeHashes, now) {
      return enable(userId, step, codeHashes, now);
    },

    async claimTotpStep(userId, step) {
      return claimStep.run(step, userId, step).changes === 1;
    },

    async useRecoveryCode(userId, codeHash, now) {
      return useCode.run(now, userId, codeHash).changes === 1;
    },

    async replaceRecoveryCodes(userId, codeHashes) {
      replaceCodes(userId, codeHashes);
    },

    async countRecoveryCodes(userId) {
      return countOf(countCodes, userId);
    },

    async disableTotp(userId) {
      return disable(userId);
    },
  };
}
