/** Signing in and the account: passwords, passkeys, second factors, sessions, a new device let in, the account itself and the legal texts. */
import { credentialFor, deriveKey, vaultState } from '../crypto/vault-state';
import { prepareSignIn, type PasskeyUnlock } from '../crypto/vault-client';
import { rememberKdf } from '../crypto/kdf-trust';
import { getWithPrf, prfSupported, saidItOpensRecords } from '../crypto/passkey-prf';
import { checkPasswordPolicy, PasswordPolicyError } from '../crypto/password-policy';
import { rewrapForPassword, wrapForPasskey, type KdfParams, type VaultKeyPayload } from '../crypto/keys';
import { startAuthentication, startRegistration, type PublicKeyCredentialCreationOptionsJSON, type PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/browser';
import { fromCode, makeOffer, readEnrolmentCode } from '../crypto/enrolment';
import { clearSealedCache } from '../crypto/sealed-cache';
import { ApiError, path, req, post, put, patch, del, sleep } from './http';
import type { AuthOptions, EnrolmentOffer } from './types';

/** What this browser holds of the records, dropped after they were erased on the server: the open core and its memory, and the sealed copy. Nothing in it is worth saving. */
async function forgetThisDevice(): Promise<void> {
  await vaultState.lock(true).catch(() => undefined);
  await clearSealedCache();
}

export const accountApi = {
  auth: {
    /** Either signed in, or the password was right and a second factor is still needed. */
    login: async (email: string, password: string) => {
      // The password never leaves the device: what is sent in its place is derived from it (docs/crypto-design.md).
      const { credential, masterKey, kdf } = await prepareSignIn(email, password, undefined, deriveKey);
      vaultState.setEmail(email);
      try {
        const result = await req<{ ok?: boolean; email?: string; second_factor_required?: boolean; method?: 'authenticator' | 'email' }>('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({ email, password: credential }),
        });
        vaultState.stashMaster(masterKey);
        // The server accepted what was derived: this address has a vault at this cost, and a later answer is held to that (S-37).
        rememberKdf(email, kdf);
        vaultState.signedInAsTyped(kdf.vault ? null : password);
        return result;
      } catch (err) {
        vaultState.stashMaster(null);
        throw err;
      }
    },
    secondFactor: (code: string) =>
      post<{ ok: boolean; email: string }>('/api/auth/login/second-factor', { code }),
    /** Another mailed code for the sign-in that is waiting for one: the earlier code stops working, and a sign-in gets only a few. */
    resendCode: () => post<{ ok: boolean }>('/api/auth/login/resend-code', {}),
    /** Throws `UnsavedChangesError` (and signs nothing out) while changes are not in the vault; `force` is the person's choice to lose them. */
    logout: async (force = false) => {
      await vaultState.lock(force);
      // The copy of sealed objects kept for faster opening goes with the sign-in (SECURITY.md M-43).
      await clearSealedCache();
      return req('/api/auth/logout', { method: 'POST' });
    },
    me: () => req<{ authenticated: boolean; email: string; second_factor_enabled?: boolean; second_factor?: 'authenticator' | 'email' | null; email_recovery?: boolean; language?: string | null; vault?: boolean; consent_needed?: { health: boolean; terms: boolean } }>('/api/auth/me'),
    options: () => req<AuthOptions>('/api/auth/options'),
    /** Whether an emailed link may recover the account (SECURITY.md S-38). */
    setEmailRecovery: (enabled: boolean) => put<{ ok: boolean; email_recovery: boolean }>('/api/account/email-recovery', { enabled }),
    /** The language the account's mail is written in and its screens start in. */
    setLanguage: (language: string | null) => put<{ ok: boolean; language: string | null }>('/api/account/language', { language }),
    /** The browser's time zone, so a mail says a time on the reader's clock. */
    setTimeZone: (timeZone: string) => put<{ ok: boolean }>('/api/account/time-zone', { time_zone: timeZone }),
    setName: (name: string | null) => put<{ ok: boolean; name: string | null }>('/api/account/name', { name }),
    /** The keys are made on the device; the server gets the derived credential and the sealed keys, never the password. */
    register: (email: string, account: { authValue: string; keys: VaultKeyPayload }, consent: { health_data: boolean; terms: boolean }, ref?: string, language?: string, by?: string) =>
      post<{ ok: boolean; pending?: boolean }>('/api/auth/register', { email, auth_value: account.authValue, keys: account.keys, consent_health_data: consent.health_data, accept_terms: consent.terms, ref, language, by }),
    /** An account without a vault makes one: the new credential replaces the password the server knew. */
    createVault: (account: { authValue: string; keys: VaultKeyPayload }) => put<{ ok: boolean }>('/api/vault/keys', { auth_value: account.authValue, keys: account.keys }),
    rewrap: (change: { authValue?: string; keys: VaultKeyPayload }) => post<{ ok: boolean }>('/api/vault/keys/rewrap', { auth_value: change.authValue, keys: change.keys }),
    /** What a reset link is for: the recovery-wrapped key, to open with the kit. */
    resetKeys: (token: string) =>
      post<{ vault: false; second_factor: boolean; email_recovery: boolean } | { vault: true; second_factor: boolean; email_recovery: boolean; wrapped_by_recovery: string; public_key: string; wrapped_private_key: string; kdf_params: KdfParams }>('/api/auth/reset/keys', { token }),
    /** Passkeys: sign in with the device; manage them from the account page. */
    passkeys: {
      supported: () => typeof window !== 'undefined' && !!window.PublicKeyCredential,
      list: () => req<Array<{ id: string; name: string; backed_up: boolean; created_at: string; last_used_at: string | null; opens_vault: boolean }>>('/api/auth/passkeys'),
      add: async (name: string) => {
        const options = await post<PublicKeyCredentialCreationOptionsJSON>('/api/auth/passkeys/options', {});
        const response = await startRegistration({ optionsJSON: options });
        await post<{ ok: boolean }>('/api/auth/passkeys', { response, name });
        // What the passkey's maker answered, for the account page to say at once: a passkey kept by a password manager often cannot open the records.
        return { saidItOpensRecords: saidItOpensRecords(response) };
      },
      rename: (id: string, name: string) => patch<{ ok: boolean }>(path`/api/auth/passkeys/${id}`, { name }),
      remove: (id: string) => del<{ ok: boolean }>(path`/api/auth/passkeys/${id}`),
      /** `unlock` is there when this passkey opens the vault and the browser gave its PRF output: the records open without the password. */
      signIn: async (): Promise<{ ok: boolean; email: string; unlock: PasskeyUnlock | null }> => {
        const options = await post<PublicKeyCredentialRequestOptionsJSON>('/api/auth/passkey/options', {});
        const { response, prf } = prfSupported() ? await getWithPrf(options) : { response: await startAuthentication({ optionsJSON: options }), prf: null };
        const done = await post<{ ok: boolean; email: string; credential_id: string; wrapped_key: string | null }>('/api/auth/passkey/login', { response });
        return { ok: done.ok, email: done.email, unlock: prf && done.wrapped_key ? { prf, credentialId: done.credential_id, wrapped: done.wrapped_key } : null };
      },
      /** Lets a passkey open the vault: asks it for its PRF output, seals the account key under a key made from it, and sends only that. */
      enableVaultUnlock: async (id: string) => {
        const session = vaultState.session();
        if (!session) throw new ApiError('Open your records first.', 0);
        // A ceremony only to read the PRF output, so the challenge is made here and the answer is not sent anywhere (the server's own
        // challenge would also end this session, as a sign-in does).
        const challenge = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
        const { prf } = await getWithPrf({ challenge, allowCredentials: [{ id, type: 'public-key' }], userVerification: 'required' });
        if (!prf) throw new ApiError('This passkey cannot open your records on this device.', 0, 'passkey_no_prf');
        return put<{ ok: boolean }>(path`/api/auth/passkeys/${id}/vault-key`, { wrapped_key: await wrapForPasskey(session.unlocked, prf, id) });
      },
      disableVaultUnlock: (id: string) => put<{ ok: boolean }>(path`/api/auth/passkeys/${id}/vault-key`, { wrapped_key: null }),
    },
    /** `waiting` is an address confirmed for an account that is not approved yet: there is no signing in to offer. */
    verify: (token: string) => post<{ ok: boolean; waiting?: boolean }>('/api/auth/verify', { token }),
    // The server's own sentence comes with these answers and is read by no page: each says its own, in the reader's language.
    /** `salt` is the one of the keys this page signed up with, so the link sent again is this sign-up's and not another's for the same address. */
    resendVerification: (email: string, salt?: string) => post<{ ok: boolean }>('/api/auth/resend-verification', { email, salt }),
    forgot: (email: string) => post<{ ok: boolean }>('/api/auth/forgot', { email }),
    /** `code` is a second-factor code, for an account that has one (S-38). `proof` is the signature a reset by the recovery kit carries (`resetProof`); starting over (`erase`) has none to give. */
    resetVault: async (token: string, change: { authValue: string; keys: VaultKeyPayload }, erase = false, code?: string, proof?: string) => {
      const result = await post<{ ok: boolean }>('/api/auth/reset', { token, auth_value: change.authValue, keys: change.keys, erase: erase || undefined, code: code || undefined, proof });
      // Starting over erased the records: what this browser still holds of them (the open core, the sealed copy) goes too, or the next sign-in shows them.
      if (erase) await forgetThisDevice();
      return result;
    },
    /** A new password: the same keys sealed under a new master key, here, so the records stay readable. */
    changePassword: async (current: string, next: string) => {
      const session = await vaultState.unlock(current);
      await accountApi.auth.reauth(current);
      const problem = checkPasswordPolicy(next, { email: vaultState.email() });
      if (problem) throw new PasswordPolicyError(problem);
      const change = await rewrapForPassword(session.unlocked, session.keys, next);
      const done = await accountApi.auth.rewrap({ authValue: change.authValue, keys: change.keys });
      session.keys = change.keys;
      return done;
    },
    /** Whether the password was typed recently enough for the actions that ask for it again. */
    reauthStatus: () => req<{ fresh: boolean }>('/api/auth/reauth'),
    /** The same with the value already derived from the password the records were just opened with. */
    reauthWith: (value: string) => post<{ ok: boolean }>('/api/auth/reauth', { password: value }),
    reauth: async (password: string, code?: string) => {
      const credential = await credentialFor(password);
      return post<{ ok: boolean }>('/api/auth/reauth', code ? { password: credential, code } : { password: credential });
    },
    sessions: {
      list: () => req<Array<{ id: string; created_at: string; last_seen_at: string; user_agent: string; address: string; current: boolean }>>('/api/auth/sessions'),
      end: (id: string) => req<{ ok: boolean }>(path`/api/auth/sessions/${id}`, { method: 'DELETE' }),
      endOthers: () => post<{ ok: boolean; ended: number }>('/api/auth/sessions/end-others', {}),
    },
    totp: {
      status: () => req<{ enabled: boolean; recovery_codes_left: number }>('/api/auth/totp'),
      setup: async (password: string) =>
        post<{ secret: string; otpauth_uri: string }>('/api/auth/totp/setup', { password: await credentialFor(password) }),
      enable: (code: string) => post<{ ok: boolean; recovery_codes: string[] }>('/api/auth/totp/enable', { code }),
      disable: async (password: string, code: string) => post<{ ok: boolean }>('/api/auth/totp/disable', { password: await credentialFor(password), code }),
      newRecoveryCodes: async (password: string, code: string) =>
        post<{ ok: boolean; recovery_codes: string[] }>('/api/auth/totp/recovery-codes', { password: await credentialFor(password), code }),
    },
    /** A code sent to the address as the second step, for an account with no authenticator app (SECURITY.md S-20). */
    emailSecondFactor: {
      status: () => req<{ enabled: boolean; required: boolean; available: boolean }>('/api/auth/email-2fa'),
      start: async (password: string) => post<{ ok: boolean }>('/api/auth/email-2fa/start', { password: await credentialFor(password) }),
      enable: (code: string) => post<{ ok: boolean }>('/api/auth/email-2fa/enable', { code }),
      disable: async (password: string) => post<{ ok: boolean }>('/api/auth/email-2fa/disable', { password: await credentialFor(password) }),
    },
  },

  account: {
    /** Agree to the use of health data and the terms, given apart. */
    consent: (healthData: boolean, terms: boolean) => post<{ ok: boolean }>('/api/account/consent', { health_data: healthData, terms }),
    /** Delete the account and everything in it. Asks for the password again if it has not been typed lately. */
    remove: async (confirm: string) => {
      const result = await post<{ deleted: boolean }>('/api/account/delete', { confirm });
      await forgetThisDevice();
      return result;
    },
    /**
     * Start over: every record, file and share goes, the account stays as it is, with its password and recovery kit (the vault's keys are kept, so the
     * same password opens the emptied vault). Every device is signed out, this one too.
     */
    wipe: async (confirm: string) => {
      const result = await post<{ wiped: boolean }>('/api/account/wipe', { confirm });
      await forgetThisDevice();
      return result;
    },
  },

  /** Letting a new device in from one that is signed in (SECURITY.md M-41). The code never goes to the server. */
  enrol: {
    /** The signed-in device: a new one-time code, with its sealed key left at the server. */
    offer: async (): Promise<{ code: string; expiresAt: string }> => {
      const session = vaultState.session();
      if (!session) throw new ApiError('Open your records first.', 0);
      const made = await makeOffer(session.unlocked);
      const done = await post<{ expires_at: string }>('/api/enrol/offer', { id: made.id, wrapped: made.wrapped });
      return { code: made.code, expiresAt: done.expires_at };
    },
    current: () => req<{ offer: EnrolmentOffer | null }>('/api/enrol/offer'),
    decide: (approve: boolean) => post<{ ok: boolean }>('/api/enrol/decision', { approve }),
    cancel: () => del<{ ok: boolean }>('/api/enrol/offer'),
    /**
     * The new device: says it holds the code, waits for the owner to approve it on the other device, and is signed in. Returns what opens
     * the records, the way a passkey sign-in does. Throws `ApiError` with code `bad_code`, `refused` or `expired`.
     */
    join: async (typed: string, signal?: AbortSignal): Promise<{ email: string; unlock: PasskeyUnlock }> => {
      const read = await readEnrolmentCode(typed);
      if (!read.ok) throw new ApiError(read.reason === 'check' ? 'A character of the code is wrong.' : read.reason === 'length' ? 'The code has 18 characters.' : 'The code has a character it cannot have.', 0, 'bad_code');
      const { id, key } = await fromCode(read.code);
      const { token } = await post<{ token: string }>('/api/enrol/request', { id }).catch(err => {
        throw err instanceof ApiError && err.status === 404 ? new ApiError('This code is not valid, or it has expired.', 404, 'expired') : err;
      });
      // The owner has ten minutes from making the code; polled every two seconds, which the server's limit allows for.
      for (let waited = 0; waited < 11 * 60 * 1000; waited += 2000) {
        const got = await post<{ ok?: boolean; waiting?: boolean; email?: string; credential_id?: string; wrapped_key?: string }>('/api/enrol/claim', { id, token }).catch(err => {
          if (err instanceof ApiError && err.code === 'refused') throw new ApiError('The other device did not allow this one.', 403, 'refused');
          if (err instanceof ApiError && err.status === 404) throw new ApiError('This code has expired.', 404, 'expired');
          throw err;
        });
        if (got.ok && got.email && got.credential_id && got.wrapped_key) return { email: got.email, unlock: { prf: key, credentialId: got.credential_id, wrapped: got.wrapped_key } };
        await sleep(2000, signal);
      }
      throw new ApiError('This code has expired.', 404, 'expired');
    },
  },
  mail: {
    /** Stops the reminders and the trial's summary for the account a mail's link was made for. */
    unsubscribe: (token: string) => post<{ ok: boolean }>('/api/mail/unsubscribe', { token }),
    /** Whether Spine's notes about using it are sent to this account, and turning them on or off. */
    notes: () => req<{ on: boolean }>('/api/account/notes'),
    setNotes: (on: boolean) => put<{ on: boolean }>('/api/account/notes', { on }),
  },
  /** A legal text (the privacy notice, the terms, what Spine is for), public. */
  legal: (doc: 'privacy' | 'terms' | 'purpose' | 'refunds') => req<{ doc: string; version: string; markdown: string }>(path`/api/legal/${doc}`),
};
