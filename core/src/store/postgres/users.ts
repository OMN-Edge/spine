import type { NewUser, TotpRecord, UserRecord, UserRepository, UserTokenKind } from '../types.js';
import { ACCOUNT_TABLES, WIPED_ACCOUNT_TABLES } from '../account-tables.js';
import { PRACTICE_END_SHARES, PRACTICE_ERASE, PRACTICE_WIPE } from '../practice-schema.js';
import { changed, countOf, many, one, type Begin, type Query } from './query.js';
import { PASSKEY_COLUMNS, USER_COLUMNS, asPasskey } from '../account-rows.js';

/**
 * `begin` runs `work` in a transaction on one connection (the store's `transaction`), so the steps that must be one unit are, as the SQLite
 * adapter's synchronous `db.transaction` makes them.
 */
export function userRepository(q: Query, begin: Begin): UserRepository {
  const authVersion = async (run: Query, id: string) => Number((await one<{ auth_version: number }>(run, 'SELECT auth_version FROM users WHERE id = $1', [id]))!.auth_version);
  const bump = (run: Query, id: string) => run('UPDATE users SET auth_version = auth_version + 1 WHERE id = $1', [id]);
  const insertCodes = async (run: Query, userId: string, hashes: string[]) => {
    for (const hash of hashes) await run('INSERT INTO user_recovery_codes (user_id, code_hash) VALUES ($1, $2) ON CONFLICT DO NOTHING', [userId, hash]);
  };

  return {
    async create(user: NewUser) {
      const c = user.consent;
      // An account the server keeps has no records, so there are no starter tags to make.
      await q(
        `INSERT INTO users (id, email, password_hash, created_at, email_verified_at, approved, health_consent_at, health_consent_version, terms_accepted_at, terms_version, language)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [user.id, user.email, user.passwordHash, user.createdAt, user.verifiedAt, user.approved === false ? 0 : 1, c ? user.createdAt : null, c?.healthVersion ?? null, c ? user.createdAt : null, c?.termsVersion ?? null, user.language ?? null],
      );
    },

    async findByEmail(email) {
      return one<UserRecord>(q, `SELECT ${USER_COLUMNS} FROM users WHERE lower(email) = lower($1)`, [email]);
    },

    async findById(id) {
      return one<UserRecord>(q, `SELECT ${USER_COLUMNS} FROM users WHERE id = $1`, [id]);
    },

    async datesOf(id) {
      return one<Pick<UserRecord, 'id' | 'created_at' | 'approved_at'>>(q, 'SELECT id, created_at, approved_at FROM users WHERE id = $1', [id]);
    },

    async list() {
      return many<Pick<UserRecord, 'id' | 'email' | 'created_at' | 'email_verified_at' | 'approved'>>(q, 'SELECT id, email, created_at, email_verified_at, approved FROM users ORDER BY created_at');
    },

    async listWaiting(limit, offset) {
      return many<Pick<UserRecord, 'id' | 'email' | 'created_at' | 'email_verified_at' | 'approved'>>(q, 'SELECT id, email, created_at, email_verified_at, approved FROM users WHERE approved = 0 ORDER BY created_at, id LIMIT $1 OFFSET $2', [limit, offset]);
    },

    async countWaiting() {
      return countOf(q, 'SELECT COUNT(*) AS n FROM users WHERE approved = 0', []);
    },

    async setPassword(id, passwordHash) {
      return begin(async run => {
        await run('UPDATE users SET password_hash = $1, auth_version = auth_version + 1 WHERE id = $2', [passwordHash, id]);
        return authVersion(run, id);
      });
    },

    async markVerified(id, at) {
      await q('UPDATE users SET email_verified_at = $1 WHERE id = $2 AND email_verified_at IS NULL', [at, id]);
    },

    async setEmailRecovery(id, on) {
      await q('UPDATE users SET email_recovery = $1 WHERE id = $2', [on ? 1 : 0, id]);
    },

    async setEmailSecondFactor(id, on) {
      await q('UPDATE users SET email_second_factor = $1 WHERE id = $2', [on ? 1 : 0, id]);
    },

    async setTimeZone(id, timeZone) {
      await q('UPDATE users SET time_zone = $1 WHERE id = $2', [timeZone, id]);
    },
    async setDisplayName(id, name) {
      await q('UPDATE users SET display_name = $1 WHERE id = $2', [name, id]);
    },
    async setLanguage(id, language) {
      await q('UPDATE users SET language = $1 WHERE id = $2', [language, id]);
    },

    async approve(id, at) {
      return (await changed(q, 'UPDATE users SET approved = 1, approved_at = $1, email_verified_at = COALESCE(email_verified_at, $1) WHERE id = $2 AND approved = 0', [at, id])) === 1;
    },

    async recordConsent(id, consent, at) {
      await q('UPDATE users SET health_consent_at = $1, health_consent_version = $2, terms_accepted_at = $3, terms_version = $4 WHERE id = $5', [at, consent.healthVersion, at, consent.termsVersion, id]);
    },

    async createToken(token) {
      await q('INSERT INTO user_tokens (id, user_id, kind, token_hash, created_at, expires_at, signup) VALUES ($1, $2, $3, $4, $5, $6, $7)', [token.id, token.userId, token.kind, token.tokenHash, token.createdAt, token.expiresAt, token.signup ?? null]);
    },

    // Checking and spending are the same statement, which is what makes a token single-use under concurrent requests.
    async consumeToken(tokenHash, kind: UserTokenKind, now) {
      const row = await one<{ user_id: string }>(q, 'UPDATE user_tokens SET used_at = $1 WHERE token_hash = $2 AND kind = $3 AND used_at IS NULL AND expires_at > $1 RETURNING user_id', [now, tokenHash, kind]);
      return row?.user_id ?? null;
    },

    async peekToken(tokenHash, kind, now) {
      return (await one<{ user_id: string }>(q, 'SELECT user_id FROM user_tokens WHERE token_hash = $1 AND kind = $2 AND used_at IS NULL AND expires_at > $3', [tokenHash, kind, now]))?.user_id ?? null;
    },

    async invalidateTokens(userId, kind: UserTokenKind, signup) {
      const now = new Date().toISOString();
      if (signup === undefined) await q('UPDATE user_tokens SET used_at = COALESCE(used_at, $1), signup = NULL WHERE user_id = $2 AND kind = $3', [now, userId, kind]);
      else await q('UPDATE user_tokens SET used_at = $1 WHERE user_id = $2 AND kind = $3 AND used_at IS NULL AND signup IS NOT DISTINCT FROM $4', [now, userId, kind, signup]);
    },

    async signupOf(tokenHash) {
      return (await one<{ signup: string | null }>(q, 'SELECT signup FROM user_tokens WHERE token_hash = $1', [tokenHash]))?.signup ?? null;
    },

    async signups(userId) {
      return (await many<{ signup: string }>(q, 'SELECT DISTINCT signup FROM user_tokens WHERE user_id = $1 AND signup IS NOT NULL', [userId])).map(r => r.signup);
    },

    async listPasskeys(userId) {
      return (await many(q, `SELECT ${PASSKEY_COLUMNS} FROM user_passkeys WHERE user_id = $1 ORDER BY created_at, id`, [userId])).map(asPasskey);
    },

    async findPasskey(credentialId) {
      const row = await one(q, `SELECT ${PASSKEY_COLUMNS} FROM user_passkeys WHERE id = $1`, [credentialId]);
      return row ? asPasskey(row) : null;
    },

    async addPasskey(userId, p) {
      return (await changed(q, 'INSERT INTO user_passkeys (id, user_id, public_key, counter, transports, name, backed_up, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT DO NOTHING', [p.id, userId, p.public_key, p.counter, p.transports ? JSON.stringify(p.transports) : null, p.name, p.backed_up ? 1 : 0, p.created_at])) === 1;
    },

    async touchPasskey(credentialId, counter, at) {
      await q('UPDATE user_passkeys SET counter = GREATEST(counter, $1), last_used_at = $2 WHERE id = $3', [counter, at, credentialId]);
    },

    async renamePasskey(userId, id, name) {
      return (await changed(q, 'UPDATE user_passkeys SET name = $1 WHERE id = $2 AND user_id = $3', [name, id, userId])) === 1;
    },

    async removePasskey(userId, id) {
      return (await changed(q, 'DELETE FROM user_passkeys WHERE id = $1 AND user_id = $2', [id, userId])) === 1;
    },

    async removePasskeys(userId) {
      await q('DELETE FROM user_passkeys WHERE user_id = $1', [userId]);
    },

    async setPasskeyWrappedKey(userId, id, wrapped) {
      return (await changed(q, 'UPDATE user_passkeys SET wrapped_key = $1 WHERE id = $2 AND user_id = $3', [wrapped, id, userId])) === 1;
    },

    async getTotp(userId) {
      const row = await one<{ secret_enc: string; confirmed_at: string | null; last_step: number }>(q, 'SELECT secret_enc, confirmed_at, last_step FROM user_totp WHERE user_id = $1', [userId]);
      return row ? ({ ...row, last_step: Number(row.last_step) } as TotpRecord) : null;
    },

    // Replaces an unconfirmed enrolment; the WHERE leaves a confirmed one alone.
    async beginTotp(userId, secretEnc, now) {
      return (await changed(q, `INSERT INTO user_totp (user_id, secret_enc, created_at, confirmed_at, last_step) VALUES ($1, $2, $3, NULL, 0)
        ON CONFLICT (user_id) DO UPDATE SET secret_enc = excluded.secret_enc, created_at = excluded.created_at, last_step = 0
        WHERE user_totp.confirmed_at IS NULL`, [userId, secretEnc, now])) === 1;
    },

    async enableTotp(userId, step, codeHashes, now) {
      return begin(async run => {
        if ((await changed(run, 'UPDATE user_totp SET confirmed_at = $1, last_step = $2 WHERE user_id = $3 AND confirmed_at IS NULL', [now, step, userId])) === 0) return null;
        await run('DELETE FROM user_recovery_codes WHERE user_id = $1', [userId]);
        await insertCodes(run, userId, codeHashes);
        await bump(run, userId);
        return authVersion(run, userId);
      });
    },

    // Newer than anything accepted, and only for a confirmed enrolment: the replay guard, the check and the write one statement.
    async claimTotpStep(userId, step) {
      return (await changed(q, 'UPDATE user_totp SET last_step = $1 WHERE user_id = $2 AND confirmed_at IS NOT NULL AND last_step < $1', [step, userId])) === 1;
    },

    async useRecoveryCode(userId, codeHash, now) {
      return (await changed(q, 'UPDATE user_recovery_codes SET used_at = $1 WHERE user_id = $2 AND code_hash = $3 AND used_at IS NULL', [now, userId, codeHash])) === 1;
    },

    async replaceRecoveryCodes(userId, codeHashes) {
      await begin(async run => {
        await run('DELETE FROM user_recovery_codes WHERE user_id = $1', [userId]);
        await insertCodes(run, userId, codeHashes);
      });
    },

    async countRecoveryCodes(userId) {
      return countOf(q, 'SELECT COUNT(*) AS n FROM user_recovery_codes WHERE user_id = $1 AND used_at IS NULL', [userId]);
    },

    async disableTotp(userId) {
      return begin(async run => {
        await run('DELETE FROM user_recovery_codes WHERE user_id = $1', [userId]);
        await run('DELETE FROM user_totp WHERE user_id = $1', [userId]);
        await bump(run, userId);
        return authVersion(run, userId);
      });
    },

    async delete(id) {
      await begin(async run => {
        // Doctors on Spine name the account as the patient or as the practice (SECURITY.md M-60); they go before the tables keyed by `user_id`.
        // A doctor's account: the links its patients shared with it end before its grants go.
        const now = new Date().toISOString();
        for (const text of PRACTICE_END_SHARES) await run(text, [id, now]);
        for (const text of PRACTICE_ERASE) await run(text, [id]);
        for (const table of ACCOUNT_TABLES) await run(`DELETE FROM ${table} WHERE user_id = $1`, [id]);
        // Grants and invitations name the account as the owner or as the delegate, not as `user_id`.
        await run('DELETE FROM delegations WHERE owner_user_id = $1 OR delegate_user_id = $1', [id]);
        await run('DELETE FROM profile_invites WHERE owner_user_id = $1', [id]);
        // A seat is held or shared by the account (SECURITY.md M-52).
        await run('DELETE FROM family_members WHERE member_id = $1 OR organizer_id = $1', [id]);
        await run('DELETE FROM family_invites WHERE organizer_id = $1', [id]);
        await run('DELETE FROM family_left WHERE member_id = $1 OR organizer_id = $1', [id]);
        await run('DELETE FROM invitations WHERE inviter_id = $1', [id]);
        await run('DELETE FROM users WHERE id = $1', [id]);
      });
    },

    async wipe(id) {
      await begin(async run => {
        for (const text of PRACTICE_WIPE) await run(text, [id]);
        for (const table of WIPED_ACCOUNT_TABLES) await run(`DELETE FROM ${table} WHERE user_id = $1`, [id]);
        await run('DELETE FROM delegations WHERE owner_user_id = $1 OR delegate_user_id = $1', [id]);
        await run('DELETE FROM profile_invites WHERE owner_user_id = $1', [id]);
      });
    },
  };
}
